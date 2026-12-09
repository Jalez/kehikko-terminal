import { statSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { homedir, userInfo } from 'node:os'
import type { Duplex } from 'node:stream'

import type { RunSockets } from 'kehikot-module-protocol/run'
import { launched, launchSecret, mintTicket, personEnv, sameTicket } from 'kehikot-module-protocol/serve'

import { spawnPty, type Pty } from './pty.ts'
import { statusFrame, statusOf, statusWatch, type ShellStatus } from './status.ts'
import * as trace from './trace.ts'

/**
 * A real terminal, and the fence in front of it.
 *
 * ## The objection this answers
 *
 * The orchestrator module refused to build this, and wrote down why
 * (`kehikko-orchestrator/transcript.ts`, around line 35):
 *
 *   "A websocket that carries keystrokes into a shell is a shell on this
 *    machine reachable by anything that can reach this port — and loopback is a
 *    fence around the machine, not around the programs on it."
 *
 * That sentence is true and is not deleted here. What follows is the part it
 * leaves out, which changes what the fence has to be.
 *
 * There are two attackers, and only one of them is real.
 *
 * **A hostile web page in another tab.** This is the one that matters, and it
 * is the one that is actually stoppable. A browser always sends `Origin` on a
 * WebSocket handshake and page JavaScript cannot forge it, so an origin check
 * refuses `https://evil.example` outright. It cannot read a ticket out of this
 * module's page either, because this module serves no CORS headers at all —
 * a cross-origin `fetch` may be sent but its response may not be read. And a
 * `Host` check closes DNS rebinding, which is the clever way around both.
 *
 * **Another program already running as this user.** Loopback does not fence
 * this one, exactly as the orchestrator says. But the conclusion does not
 * follow, because a process running as you can already run `claude`, or `rm`,
 * or anything else — it does not need this port to do it. This socket hands
 * such a program NO privilege it did not already hold. It is not a hole; it is
 * a door into a room whose walls that attacker is already inside.
 *
 * So the fence is: loopback bind, `Origin` and `Host` checked on upgrade, and a
 * ticket the page is served with. What it does NOT do — and this is the part a
 * README must not fudge — is protect you from software already running under
 * your own account. Nothing at this layer can, and a desktop app with an IPC
 * channel instead of a socket would only move that same boundary.
 *
 * ## The ticket is per-process, not per-connection
 *
 * One string, minted at start, embedded in the page. Not single-use, because a
 * container legitimately opens many terminals over its life and a one-shot ticket
 * would mean a round trip before every one of them for no gain: an attacker who
 * can read the ticket once can read it again, since it comes from the same
 * place. It dies with the process, so it cannot outlive the program it
 * authorises.
 */

export const TICKET = mintTicket()

/** How long a connection may stay silent before it has proved itself. */
const MUST_SPEAK_WITHIN = 5_000

/** What the shell is told it is, so programs inside it behave. */
const TERM = 'xterm-256color'

/**
 * A shell's environment: the person's (`personEnv`, without the host's own `bun` this module was
 * started with first on its PATH and `BUN_BE_BUN`), with `TERM`. A shell given the host's `bun`
 * without `BUN_BE_BUN` boots the host on every `bun` typed in it. With no locale named
 * (`LC_ALL`, `LC_CTYPE`, `LANG`), as when the desktop started the host, `personEnv` names a UTF-8
 * one (`utf8Locale`, protocol 2.75.0): otherwise `pbcopy` and friends read UTF-8 as Mac Roman.
 */
export function shellEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  return { ...personEnv(env), TERM }
}

export interface Fenced {
  ok: boolean
  /** Why not, in words a person can act on. Empty when ok. */
  why: string
}

/**
 * Is this handshake coming from this module's own page?
 *
 * Both spellings of loopback are accepted because they are genuinely different
 * origins to a browser and a person may have opened either. Everything else is
 * refused, including a missing `Origin` — a WebSocket from a browser always has
 * one, so its absence means the caller is not a browser, and a caller that is
 * not a browser is not this module's page.
 *
 * `Host` is checked against the same list for DNS rebinding: a name that
 * resolves to 127.0.0.1 would otherwise let a page on `evil.example` reach this
 * port with its own origin intact.
 *
 * Started by a host that keeps a launch secret (protocol 2.148.0), the handshake
 * also carries the person's session cookie — the one the module set on its own
 * origin when its frame opened (`frameCodes`) — or the secret itself. A browser
 * sends the cookie on a same-site WebSocket handshake; another account or a
 * container on this machine can forge an `Origin`, but cannot read the secret.
 * Without a secret (an older host, or started by hand) nothing more is asked.
 */
export function fenced(
  headers: { origin?: string; host?: string; cookie?: string; authorization?: string },
  port: number,
  secret: string | null = launchSecret(),
): Fenced {
  const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`])

  const origin = headers.origin
  if (!origin) {
    return {
      ok: false,
      why: 'That handshake carried no Origin. Every browser sends one, so this did not come from a page.',
    }
  }
  if (!allowed.has(origin)) {
    return { ok: false, why: `${origin} is not this module's own page, and only its own page may open a terminal.` }
  }

  const host = headers.host
  if (!host || !allowed.has(`http://${host}`)) {
    return {
      ok: false,
      why: `That request asked for host ${host ?? '(none)'}, which is not this module's address. A name that resolves here is still not here.`,
    }
  }

  if (!launched(headers, secret, true)) {
    return {
      ok: false,
      why: 'That handshake carried neither the session Kehikot gives this module’s page nor its launch key, so it was not opened from the person’s own Kehikot.',
    }
  }

  return { ok: true, why: '' }
}

/** The first frame a client must send, before anything is spawned. */
export interface Opening {
  ticket: string
  /** Where to start. Null means the user's home directory. */
  cwd: string | null
  cols: number
  rows: number
}

/**
 * Read the opening frame, refusing anything that is not one.
 *
 * Returns a string when it is not acceptable — the sentence to close the socket
 * with. The ticket is compared before anything else is looked at, and compared
 * whole rather than by prefix.
 */
export function opening(raw: unknown, ticket: string = TICKET): Opening | string {
  if (typeof raw !== 'string') return 'The first frame must be text.'
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return 'The first frame must be JSON naming a ticket.'
  }
  if (typeof parsed !== 'object' || parsed === null) return 'The first frame must be a JSON object.'
  const held = parsed as Record<string, unknown>

  /* The protocol's comparison: constant-time, so neither the length nor a
     matching prefix of the real ticket shows in how long the refusal took. */
  if (typeof held.ticket !== 'string' || !sameTicket(held.ticket, ticket)) {
    return 'That did not carry this module’s ticket. The ticket is printed into the page this module serves, and only that page has it.'
  }

  const cols = Number(held.cols)
  const rows = Number(held.rows)
  return {
    ticket,
    cwd: typeof held.cwd === 'string' && held.cwd ? held.cwd : null,
    /* Clamped rather than trusted. A pty told it is one column wide wraps every
       character onto its own line; told it is a million, programs allocate for
       it. Neither is worth crashing over, and neither is worth obeying. */
    cols: Number.isFinite(cols) ? Math.min(500, Math.max(20, Math.trunc(cols))) : 80,
    rows: Number.isFinite(rows) ? Math.min(200, Math.max(5, Math.trunc(rows))) : 24,
  }
}

/**
 * The command a new terminal runs.
 *
 * The user's own login shell, interactive, exactly as a terminal emulator would
 * start it — this is a terminal, not a launcher for one program. `claude` is
 * something you type in it, and the chat list types it for you.
 *
 * `-i` and no `-l`: an interactive shell reads the rc file people actually put
 * their aliases and PATH in, and a login shell additionally re-runs profile
 * files that assume they are running once at login. Terminal emulators differ
 * on this; interactive-only is the choice that surprises fewest people.
 */
export function command(shell: string = userInfo().shell || '/bin/zsh'): { file: string; args: string[] } {
  return { file: shell, args: ['-i'] }
}

export interface Live {
  /** Kill the process and everything it started. */
  close: () => void
}

/**
 * Attach the terminal to an HTTP server's upgrade event.
 *
 * `noServer` and a manual upgrade rather than letting `ws` own the port,
 * because the port belongs to Vite: a module is ONE ORIGIN, and a second
 * listener would make this module's own terminal cross-origin to its own page.
 *
 * Everything native is imported lazily, inside the handler. `node-pty` and `ws`
 * are native and CommonJS respectively, and importing them at module scope
 * would drag them into anything that imports this file — including the tests,
 * which are about the fence and must run without a compiled binary present.
 */
/**
 * A close reason short enough that closing does not throw.
 *
 * The WebSocket protocol caps a close reason at **123 bytes**, and `ws`
 * enforces it by throwing — inside the `message` handler, where there is
 * nothing to catch it, so the throw reaches the top and takes the whole Vite
 * process with it.
 *
 * This module found that the hard way. The refusal sentences here are written
 * to be read by a person, which makes them long, and the ticket refusal is 150
 * bytes. So sending a wrong ticket did not get you refused: it killed the
 * server, for everybody, from an unauthenticated frame. The careful prose was
 * the bug.
 *
 * Clipped by BYTES and not by characters, because these sentences contain `—`
 * and `’`, which are three bytes each — a character count would pass its own
 * check and still throw. Cut on a codepoint boundary so the result is not
 * invalid UTF-8, which `ws` would also refuse.
 *
 * The full sentence still goes to the log. The socket gets the short form; the
 * person running the module gets the whole thing.
 */
export function sayable(reason: string, limit = 123): string {
  const bytes = Buffer.from(reason, 'utf8')
  if (bytes.length <= limit) return reason
  let cut = limit
  /* Back off to a codepoint boundary: continuation bytes are 0b10xxxxxx. */
  while (cut > 0 && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut -= 1
  return Buffer.from(bytes.subarray(0, cut)).toString('utf8')
}

/**
 * The least a server has to be for this to attach to it.
 *
 * Not `http.Server`, and that is not fussiness: Vite's `httpServer` is typed as
 * possibly an HTTP/2 server, which is not assignable to it. Naming the one
 * event this actually uses is both honest and portable — nothing here touches a
 * server's timeouts, its headers, or its sockets except the one it is handed.
 */
export interface Upgradable {
  on(
    event: 'upgrade',
    listener: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
  ): unknown
  /**
   * Optional, and read only by the trace.
   *
   * Every `EventEmitter` has it and nothing here needs it to work, so it is
   * declared optional rather than required: a server that does not have it
   * gets a zero on the report instead of a crash, which is the right trade for
   * a diagnostic. What it answers is whether TWO terminals have attached
   * themselves to one HTTP server — which an HMR reload of this plugin would
   * do, and which degrades the way "it gets worse after a while" describes.
   */
  listenerCount?(event: string): number
}

/**
 * Where a shell may actually be opened.
 *
 * The page asks for the open project's folder, so that a terminal beside a
 * project does not begin with the same `cd` every time. What arrives here is
 * still a string off a socket, and `spawn` with a directory that does not exist
 * fails in a way nobody can read: node-pty throws from inside the fork, the
 * socket closes with a message about a file, and the container says the shell
 * would not start. The path is the thing that was wrong and nothing would have
 * said so.
 *
 * So the answer is checked before it is used. No folder asked for is the home
 * directory — which is where every shell opened before any of this. A folder
 * asked for that is not there is REFUSED, with a sentence that names it: it
 * used to fall back to the home directory silently, and a project renamed or
 * moved while the page still held its old path then opened a shell in `~`
 * that looked like the project's — the next command ran in the wrong place
 * and nothing had said so. The page writes the sentence into the terminal and
 * shows the shell as ended, with New shell.
 *
 * It is deliberately NOT confined to a root. The fence around this socket is
 * the ticket and the origin check in `fenced`, and past those the caller is
 * this module's own page; a person who can reach it can already type `cd`
 * anywhere the shell can go. A confinement here would suggest a boundary the
 * shell itself does not have.
 */
export function openable(
  asked: string | null,
  fallback = homedir(),
): { ok: true; cwd: string } | { ok: false; why: string } {
  if (!asked) return { ok: true, cwd: fallback }
  try {
    if (statSync(asked).isDirectory()) return { ok: true, cwd: asked }
    return { ok: false, why: `${asked} is not a folder, so no shell was opened there.` }
  } catch {
    /* Gone, unreadable, or never there. All the same answer. */
    return { ok: false, why: `The folder ${asked} is not there any more (renamed, moved or deleted), so no shell was opened.` }
  }
}

/**
 * One terminal connection as `session` needs it, whichever server holds the socket: `ws` on Vite's
 * HTTP server in development, Bun's own WebSocket on the built server (`terminalSockets`).
 */
export interface Connection {
  /** `connecting`, `open`, `closing` or `closed`, read when the trace is rendered. */
  state: () => string
  open: () => boolean
  /** Bytes queued on the socket and not yet sent. */
  buffered: () => number
  /** Text is pty output; bytes are a status frame (`status.ts`), which pty output can never be. */
  send: (text: string | Uint8Array) => void
  close: (code: number, reason: string) => void
  terminate: () => void
}

/** What a server tells a session: a frame heard, the socket gone, or the server stopping. */
export interface Session {
  heard: (text: string) => void
  ended: (why: string) => void
  stop: () => void
}

/** Said once the socket is listening, by either server. */
function listening(port: number, listeners: () => number, log: (line: string) => void): void {
  /*
   * How many `upgrade` listeners this server carries, read at report time.
   *
   * One. If it is ever two, something has attached a second terminal to the
   * same HTTP server — an HMR reload of this plugin would do it — and the
   * symptom of that is two handlers racing to answer one handshake, which
   * degrades exactly the way "it gets worse after a while" describes. It is
   * a single number on the report and it costs nothing until asked.
   */
  trace.attached()
  trace.watchListeners(listeners)
  trace.beat()
  trace.note('server', `the terminal socket is listening on ${port}`)
  log(`terminal: ready on ws://127.0.0.1:${port}/terminal`)
}

/**
 * The terminal socket on the BUILT server (`serve.ts`), as the protocol's `run` takes it.
 *
 * The same session as the dev server's, on Bun's own WebSocket. The fence is
 * `run`'s `socketFence`, which is `fenced` above in the protocol's words: an
 * `Origin` and a `Host` naming this server's own loopback address, and a bare
 * 403 otherwise, the reason logged and not sent. The ticket is still the first
 * frame's, read by `session`.
 */
export function terminalSockets(log: (line: string) => void): {
  sockets: RunSockets<{ held: Session | null }>
  listening: (port: number) => void
  stopAll: () => void
} {
  const live = new Set<Session>()
  return {
    sockets: {
      paths: ['/terminal'],
      data: () => ({ held: null }),
      open: (ws) => {
        trace.accepted()
        const held = session(
          {
            state: () => ['connecting', 'open', 'closing', 'closed'][ws.readyState] ?? String(ws.readyState),
            open: () => ws.readyState === 1,
            buffered: () => ws.getBufferedAmount(),
            send: (text) => {
              ws.send(text)
            },
            close: (code, reason) => ws.close(code, reason),
            terminate: () => ws.terminate(),
          },
          log,
        )
        ws.data.held = held
        live.add(held)
      },
      message: (ws, message) => ws.data.held?.heard(typeof message === 'string' ? message : new TextDecoder().decode(message)),
      close: (ws, code, reason) => {
        const held = ws.data.held
        if (!held) return
        live.delete(held)
        held.ended(reason ? reason : `code ${code}`)
      },
      refused: (why) => {
        trace.refused(why)
        log(`terminal: refused an upgrade — ${why}`)
      },
      /* A keystroke frame is a few bytes and a paste a few KiB; past this a frame is not a terminal's. */
      maxPayloadLength: 1024 * 1024,
    },
    /* One `upgrade` handler by construction: `run` holds the socket, and nothing can attach a second. */
    listening: (port) => listening(port, () => 1, log),
    /* Every shell this process started ends with it. */
    stopAll: () => {
      for (const held of live) held.stop()
      live.clear()
    },
  }
}

export function serveTerminals(server: Upgradable, port: number, log: (line: string) => void): void {
  void (async () => {
    const { WebSocketServer } = await import('ws')
    const sockets = new WebSocketServer({ noServer: true })

    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
      /* Vite's own HMR websocket shares this server. Anything not ours is left
         alone rather than refused — refusing it would break the dev client. */
      if (url.pathname !== '/terminal') return

      const gate = fenced(
        {
          origin: request.headers.origin,
          host: request.headers.host,
          cookie: request.headers.cookie,
          authorization: request.headers.authorization,
        },
        port,
      )
      if (!gate.ok) {
        trace.refused(gate.why)
        log(`terminal: refused an upgrade — ${gate.why}`)
        /* A bare 403 and no websocket. The reason is logged here and not sent:
           the caller failed a check about who it is, and telling it which check
           it failed is telling it what to send next. */
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }

      trace.accepted()
      sockets.handleUpgrade(request, socket, head, (ws) => {
        const held = session(
          {
            state: () => ['connecting', 'open', 'closing', 'closed'][ws.readyState] ?? String(ws.readyState),
            open: () => ws.readyState === ws.OPEN,
            buffered: () => ws.bufferedAmount,
            send: (text) => ws.send(text),
            close: (code, reason) => ws.close(code, reason),
            terminate: () => ws.terminate(),
          },
          log,
        )
        ws.on('message', (data: unknown) => held.heard(typeof data === 'string' ? data : String(data)))
        ws.on('close', (code: number, reason: Buffer) => held.ended(reason.length > 0 ? reason.toString('utf8') : `code ${code}`))
        ws.on('error', (error: Error) => held.ended(error.message))
      })
    })

    listening(port, () => server.listenerCount?.('upgrade') ?? 0, log)
  })().catch((error: unknown) => {
    log(`terminal: could not start — ${error instanceof Error ? error.message : String(error)}`)
  })
}

/**
 * One connection, from silence to a running shell to a dead one.
 *
 * The socket is open before the ticket has been seen, which is unavoidable —
 * a browser cannot put a header on a WebSocket handshake, and a ticket in the
 * URL would be a secret in a query string, which is the one place secrets are
 * most reliably written to somebody's logs. So the socket opens, and NOTHING is
 * spawned until the first frame proves itself. A connection that never speaks
 * is closed.
 */
export function session(ws: Connection, log: (line: string) => void, status: (pid: number, file: string) => Promise<ShellStatus> = statusOf): Session {
  let pty: Pty | null = null
  /* The footer's readout of the shell (`status.ts`): read after output, sent when it changed. */
  let watch: { poke: () => void; stop: () => void } | null = null

  /*
   * The record of this one connection, opened HERE rather than at spawn.
   *
   * A socket that connects and never says its ticket, and a socket that says it
   * and gets no shell, are both states somebody would report as a freeze — and
   * a record that only came into being once a pty existed could describe
   * neither. The readyState and the send buffer are handed over as functions so
   * they are read when the report is rendered rather than sampled on a timer:
   * a `bufferedAmount` that only rises between samples is the transport failure
   * this workspace keeps meeting, and it is worth seeing exactly.
   */
  const held = trace.connected(ws.state, ws.buffered)

  /* Closing must not be able to throw. Every call goes through here, because
     this is a `ws` handler and an exception in one reaches the top of the
     process — see `sayable`. */
  const shut = (code: number, reason: string) => {
    try {
      ws.close(code, sayable(reason))
    } catch {
      /* Already closing, or a code `ws` will not send. Either way the socket is
         going; there is nothing left to say on it. */
      try {
        ws.terminate()
      } catch {
        /* Gone. */
      }
    }
  }

  const silent = setTimeout(() => {
    if (!pty) shut(4408, 'nothing was said')
  }, MUST_SPEAK_WITHIN)

  const stop = () => {
    clearTimeout(silent)
    watch?.stop()
    watch = null
    trace.reaped(held)
    if (!pty) return
    const doomed = pty
    pty = null
    /*
     * The process AND everything it started.
     *
     * `pty.kill()` signals the process; the shell's children are in the same
     * process group and get SIGHUP when the pty closes, which is how a real
     * terminal window ends its jobs. The explicit group kill is a belt on top,
     * because a child that detached itself would otherwise outlive the container
     * that started it and there would be no way left to reach it.
     */
    try {
      process.kill(-doomed.pid, 'SIGHUP')
    } catch {
      /* Already gone, or never had its own group. Nothing to do and nothing
         worth saying — this runs on every close, including the ordinary one. */
    }
    try {
      doomed.kill()
    } catch {
      /* Same. */
    }
  }

  /**
   * Whether the opening frame has been read and accepted, and what arrived
   * between that and the shell existing.
   *
   * Starting the shell is not instant — `node-pty` is imported and a process is
   * spawned — and the page does not wait for it: it sends its first resize a
   * millisecond behind the opening frame, often in the same packet. This used
   * to ask `!pty` to decide whether a frame was the opening one, so that
   * resize was read as a SECOND opening frame, found to carry no ticket, and
   * the socket was closed in the words for a wrong ticket — to a page whose
   * ticket was right, while the shell it had been promised started behind the
   * closing socket with nothing left to end it. Seen in two of four cold
   * starts while this module was moved onto the shared plumbing. So admission
   * is its own fact, and what arrives while the shell is starting waits for it.
   */
  let admitted = false
  const early: string[] = []

  const heard = (text: string) => {
    if (!admitted) {
      clearTimeout(silent)
      const said = opening(text)
      if (typeof said === 'string') {
        trace.note('socket', `#${held.n} the opening frame was refused — ${said}`)
        log(`terminal: ${said}`)
        shut(4403, said)
        return
      }
      admitted = true
      void (async () => {
        try {
          const { file, args } = command()
          const place = openable(said.cwd)
          if (!place.ok) {
            /* Said in the terminal itself, where the person is looking, and as the close reason,
               which the page shows on the Run item. */
            trace.wouldNotStart(held, place.why)
            log(`terminal: ${place.why}`)
            if (ws.open()) ws.send(`\r\n\x1b[31m${place.why}\x1b[0m\r\n`)
            shut(4404, place.why)
            return
          }
          const where = place.cwd
          const started = await spawnPty(file, args, {
            name: TERM,
            cols: said.cols,
            rows: said.rows,
            cwd: where,
            env: shellEnv(),
          })
          pty = started
          trace.spawned(held, started.pid, where, said.cols, said.rows)
          watch = statusWatch(
            () => status(started.pid, file),
            (now) => {
              if (ws.open()) ws.send(statusFrame(now))
            },
          )
          watch.poke()
          started.onData((chunk: string) => {
            /*
             * The hot path, and the whole cost of the tracer on it is two
             * increments, a `Date.now()` and a `bufferedAmount` read. No string
             * is built, nothing is allocated, and the chunk itself is never
             * kept — see the essay in `trace.ts` on why the bytes are not a
             * thing to record.
             *
             * `delivered` is the interesting half: a chunk the pty produced
             * that was NOT handed to the socket is output the person will never
             * see, and until now it left no trace anywhere.
             */
            const alive = ws.open()
            if (alive) ws.send(chunk)
            watch?.poke()
            trace.fromPty(held, chunk.length, ws.buffered(), alive, chunk)
          })
          started.onExit(({ exitCode }: { exitCode: number }) => {
            watch?.stop()
            watch = null
            trace.exited(held, exitCode)
            if (ws.open()) shut(4000, `the shell exited (${exitCode})`)
          })
          log(`terminal: a shell in ${where}`)
          /* The socket ended while the shell was starting: nobody is left to
             end the shell, so it is ended here. */
          if (!ws.open()) return stop()
          for (const waiting of early.splice(0)) heard(waiting)
        } catch (error: unknown) {
          const why = error instanceof Error ? error.message : String(error)
          trace.wouldNotStart(held, why)
          log(`terminal: could not start a shell — ${why}`)
          shut(4500, 'a shell could not be started on this machine')
        }
      })()
      return
    }

    if (!pty) {
      /* Admitted, and the shell is still starting. Bounded, like everything a
         socket can make this process hold. */
      if (early.length < 64) early.push(text)
      return
    }

    /*
     * Every frame after the opening one is an envelope, and that is not
     * ceremony — it is the fix for a bug this had first.
     *
     * The first cut sent keystrokes as bare text and marked a resize with a
     * leading space. But a keystroke CAN be a space: typing " ls" sends exactly
     * that frame, which would have been read as a malformed resize and
     * swallowed. A person would have watched a leading space go missing,
     * occasionally, with nothing in any log, and would reasonably have blamed
     * the terminal emulator.
     *
     * There is no prefix a keyboard cannot produce, so there is no prefix-based
     * answer. Everything is wrapped instead: `d` is data, `r` is a resize, and
     * a frame that is neither is DROPPED rather than typed — feeding an
     * unrecognised control frame into somebody's shell is worse than ignoring
     * it.
     */
    let said: unknown
    try {
      said = JSON.parse(text)
    } catch {
      return
    }
    if (typeof said !== 'object' || said === null) return
    const frame = said as Record<string, unknown>

    if (typeof frame.d === 'string') {
      trace.toPty(held, frame.d.length)
      pty.write(frame.d)
      return
    }

    if (typeof frame.r === 'object' && frame.r !== null) {
      const size = frame.r as { cols?: unknown; rows?: unknown }
      const cols = Math.min(500, Math.max(20, Math.trunc(Number(size.cols) || 80)))
      const rows = Math.min(200, Math.max(5, Math.trunc(Number(size.rows) || 24)))
      try {
        pty.resize(cols, rows)
        trace.resized(held, cols, rows)
      } catch {
        /* A resize the pty refuses is dropped. The alternative is closing
           somebody's shell because a number arrived wrong. */
      }
    }
  }

  return {
    heard,
    ended: (why: string) => {
      trace.closed(held, why)
      stop()
    },
    stop: () => {
      if (ws.open()) shut(1001, 'the terminal is stopping')
      stop()
    },
  }
}
