import { isAbsolute } from 'node:path'

import { LIMITS, SPACE_ID } from 'kehikot-module-protocol'
import { establishBuild, events, refuseTicket, type Reply, type Stream } from 'kehikot-module-protocol/serve'

import { spaceFolder } from './folder.ts'

import { MANIFEST } from './manifest.ts'
import { TICKET } from './shell.ts'
import { fromPage, pageFollowed, pageLeft, readStanding, report, standing } from './trace.ts'

/**
 * The HTTP doors, which are four, because almost everything this module does
 * happens on a socket rather than on a request.
 *
 * The manifest, the health check, and the two that exist because of the freeze:
 * `GET /api/trace`, which prints what every layer of this module was doing in
 * the seconds before somebody looked, and `POST /api/trace/page`, which is how
 * the page tells this process it is still alive. Nothing here spawns.
 *
 * ## There used to be a third, and it was deleted for a reason that applies here
 *
 * `GET /api/chats` listed every Claude Code conversation on this machine, for a
 * sidebar that has since been cut. It went with it, and that was a small
 * security improvement rather than only a deletion: it was the one door here
 * that reported on somebody's own activity — what they had been working on, and
 * where. It carried no ticket, on the argument that a program running as this
 * user could read `~/.claude/projects` directly anyway. That argument was true
 * and it is better not to have needed it.
 *
 * `GET /api/trace` is the first door since then that reports on activity at
 * all, so the same question has to be answered rather than skipped.
 *
 * **What it says.** Counts, sizes, timings, pids, and the working directory
 * each shell was opened in. Not one byte of what anybody typed or what any
 * program printed — see the essay in `trace.ts`; the contents are the thing it
 * deliberately does not have, and the one switch that changes that
 * (`TERMINAL_TRACE_BYTES=1`) is off, is an environment variable somebody sets on
 * purpose, and is announced at the bottom of every report while it is on.
 *
 * **Why it carries no ticket.** Because the one command a person runs while
 * their terminal is frozen has to work, and the ticket is minted per process
 * into a page they cannot read when the page is the frozen half. A diagnostic
 * reachable only when you do not need it is not a diagnostic. Weigh that
 * against what is actually exposed: the working directory of a shell, which
 * this module already prints to its own stdout on every spawn, and which the
 * process list on this machine already carries.
 *
 * **What still fences it.** The same three things that fence everything else
 * here, and they are the ones that were ever load-bearing: the server is bound
 * to 127.0.0.1, so nothing on the network reaches it; there are no CORS headers
 * anywhere, so a page in another tab may send this GET and may not read the
 * answer; and the attacker who is left — a program already running as you —
 * could read all of it out of `ps` and this module's own log without asking.
 * The boundary is unchanged. It is worth writing down that it was checked
 * rather than assumed.
 *
 * **`POST /api/trace/page` does carry the ticket**, and that asymmetry is the
 * right way round. Reading a report changes nothing; writing into one is how
 * somebody else's page would fill this process's memory with lines of its own
 * choosing. The ticket is printed into this module's page, so its page has it
 * and nothing cross-origin does. It rides the header every module uses,
 * `x-module-ticket`, and the refusal is the protocol's — marked, so a page
 * that is older than this process can tell and reload itself.
 *
 * ## What serves these
 *
 * The protocol's `doors()`, named in `vite.config.ts`: the manifest at both
 * well-known paths, the page (generated, with the ticket and this process's
 * build printed into it), and `answer` below for the rest. The socket is not a
 * door of that kind and stays this module's own — see `shell.ts`.
 */

export { TICKET } from './shell.ts'

/**
 * What this process is built from, established once so it is one identity for
 * the life of the process. `doors()` says it in the manifest, in the health
 * check's answer, in the page, and as a stamp on every answer — which is how a
 * page whose shells all ended at once tells a server that restarted from one
 * that is simply gone.
 */
export const BUILD = establishBuild({ version: MANIFEST.version, dir: import.meta.dirname })

export type { Reply }

/** What a beacon without this process's ticket is told. */
const NO_TICKET = 'That did not carry this module’s ticket.'

/**
 * Answer one request, or say this is not ours.
 *
 * `null` rather than a 404, so that Vite's own middleware keeps its chance at
 * the path. A module that 404'd everything it did not recognise would break its
 * own client, its own source, and its own HMR socket.
 */
export function answer(
  method: string,
  path: string,
  query: URLSearchParams = new URLSearchParams(),
  body: Record<string, unknown> | null = null,
  ticket: string | null = null,
): Reply | null {
  if (path === '/healthz') {
    if (method !== 'GET') {
      return {
        status: 405,
        body: { ok: false, error: `${path} answers GET, and this was a ${method}.` },
      }
    }
    return { status: 200, body: { ok: true, id: MANIFEST.id, version: MANIFEST.version } }
  }

  /*
   * The one command, and it is a GET so that it can BE one command.
   *
   * Plain text unless `?json` is asked for. The point of this door is that
   * somebody whose terminal has stopped can read the answer without piping it
   * through anything, from a shell that is not the frozen one.
   */
  if (path === '/api/trace') {
    if (method !== 'GET') {
      return { status: 405, body: { ok: false, error: `${path} answers GET, and this was a ${method}.` } }
    }
    if (query.has('json')) return { status: 200, body: standing() }
    /* Text, because a report somebody reads with `curl` should not need a
       second tool to make it legible. */
    return { status: 200, body: null, raw: { bytes: report(), type: 'text/plain; charset=utf-8' } }
  }

  /*
   * The page saying it is still here.
   *
   * The reply is deliberately empty and always the same shape. This is not a
   * channel: nothing this process knows travels back on it. The container draws a
   * terminal, and a container that could read this module's trace would be one more
   * place the trace could leak from for no gain at all.
   */
  if (path === '/api/trace/page') {
    if (method !== 'POST') {
      return { status: 405, body: { ok: false, error: `${path} answers POST, and this was a ${method}.` } }
    }
    /* Deliberately not saying which part was wrong. The refusal to a caller
       with no ticket and to one with the wrong ticket is the same sentence,
       for the same reason the upgrade refusal in `shell.ts` is a bare 403. */
    const refused = refuseTicket(ticket, TICKET, NO_TICKET)
    if (refused) return refused
    const said = readStanding(body?.standing)
    if (!said) return { status: 400, body: { ok: false, error: 'That was not a standing.' } }
    fromPage(said)
    return { status: 200, body: { ok: true } }
  }

  return null
}

/** The page's held stream: its being open is the page being here. */
export const PAGE_EVENTS_PATH = '/api/trace/page/events'

const held = events((path) => (path === PAGE_EVENTS_PATH ? { topic: 'page', initial: { here: true } } : null))

/**
 * The page's half of "still here", as one held connection instead of a beacon on a clock
 * (protocol 2.32.0, `events`/`subscribe`). It opens with one event and then carries nothing but the
 * doors' heartbeat comment; what matters is that it is OPEN. Its open and close go in the trace's
 * ring (`pageFollowed`, `pageLeft`), so the report says when the page arrived and when it left, was
 * hidden, or lost this server — and the page's `subscribe` notices the close from its side and asks
 * the health check, which is how its cover learns the server went.
 *
 * Ticketed like the beacon: every open and close writes a line into the ring, and only this module's
 * own page may do that. The page's stream sends the ticket as `x-module-ticket` (protocol 2.152.0
 * reads a stream with `fetch`); the query is still read for a page served before that.
 */
export const stream: Stream = (method, path, query, emit, ticket) => {
  if (path !== PAGE_EVENTS_PATH) return null
  const refused = refuseTicket(ticket ?? query.get('ticket'), TICKET, NO_TICKET)
  if (refused) return { reply: refused }
  const live = held(method, path, query, emit, ticket)
  if (!live || !('close' in live)) return live
  pageFollowed()
  return {
    close: () => {
      live.close()
      pageLeft()
    },
  }
}

/** Where the page asks for a space's work folder (protocol 2.133.0: a shell per space). */
export const FOLDER_PATH = '/api/folder'

/**
 * Every door: `answer` above, and the one that has to wait on the host. A space's shell opens in the
 * space's own work folder (`folder.ts`), which only the host knows (`checkouts.list`), so the page asks
 * here with `project` (the absolute folder the context named) and `space` (its ids, joined by `/`).
 * Ticketed: the answer names folders on this machine. `folder` is null for the project's own folder.
 */
export function answerAll(
  method: string,
  path: string,
  query: URLSearchParams = new URLSearchParams(),
  body: Record<string, unknown> | null = null,
  ticket: string | null = null,
  lookup: typeof spaceFolder = spaceFolder,
): Reply | null | Promise<Reply> {
  if (path !== FOLDER_PATH) return answer(method, path, query, body, ticket)
  if (method !== 'GET') return { status: 405, body: { ok: false, error: `${path} answers GET, and this was a ${method}.` } }
  const refused = refuseTicket(ticket, TICKET, NO_TICKET)
  if (refused) return refused
  const project = query.get('project') ?? ''
  const space = (query.get('space') ?? '').split('/').filter(Boolean)
  if (!isAbsolute(project) || space.length > LIMITS.SPACE_DEPTH || !space.every((id) => SPACE_ID.test(id))) {
    return { status: 400, body: { ok: false, error: 'Ask with project, an absolute folder, and space, its ids joined by /.' } }
  }
  return lookup(project, space).then((folder) => ({ status: 200, body: { ok: true, folder } }))
}
