import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { Covered, FooterItemInput, HeaderItemInput } from 'kehikot-module-protocol'
import { probeServer, type FindCount } from 'kehikot-module-protocol/client'
import { COVER_WORDS, Cover, TRY_AGAIN, coverFor, useHost, useServerStanding, type CoverState } from 'kehikot-module-protocol/client/react'

import { TerminalView, type Standing } from './view/terminal-view.tsx'
import { findSlot, type FindSlot } from 'kehikot-module-protocol/client/find'
import { FOOTER_DISMISS_RENAMED, FOOTER_TRY_AGAIN, footerItems } from './view/footer.ts'
import { PROJECT_SHELL, headerItems } from './view/header.ts'
import type { ShellStatus } from './view/status-frame.ts'
import { NOTHING_HELD, dismiss, forget, label, moved, restart, show, spaceOf, wanted, type Held } from './view/sessions.ts'
import { note, seen } from './view/trace.ts'
import { useSpaceFolders, type FolderOf } from './view/space-folder.ts'
import { Button } from '@/components/ui/button'
import { HeaderFallback, headerDrawn, rememberHeaderDrawn } from '@/header-fallback'

/**
 * One press on a header item, or on a footer item (`place: 'footer'`, protocol 2.38.0): nothing or
 * `true` for taken, a sentence for not taken, and why.
 */
type Press = (press: { item: string; value?: string | boolean; place?: 'header' | 'footer' }) => string | boolean | void

const ID = 'kehikot.terminal'
/** No space: the whole project. */
const NO_SPACE: readonly string[] = []
/** Every space in the project's folder: `Shells` with nothing to ask. */
const PROJECT_FOLDER: FolderOf = () => null
/** What the shared sentences call this module. */
const NAME = 'Terminal'

/** Try again: ask whether this module's own server is there now. The standing it reports is what redraws. */
const knock = () => void probeServer()

/**
 * A terminal. That is the whole of it.
 *
 * ## What was here and is deliberately gone
 *
 * A list of every Claude Code chat on the machine, down the left, with a press
 * to reopen one. It worked, and it was cut, because the person it was built for
 * said: "just a terminal was enough, no need for the separate chats list. Just a
 * smooth, simple terminal that's not encumbered by anything that it doesn't
 * need."
 *
 * That is the right call and it is worth writing down why rather than only
 * that it happened. The chat list was a second thing competing for a container that
 * has exactly one job, and everything it offered was already reachable by
 * typing — `claude --resume` is a command, and this is a terminal. A container that
 * lists what you could type instead of letting you type it has added a menu in
 * front of a keyboard.
 *
 * What went with it: `/api/chats`, the reader that walked `~/.claude/projects`,
 * and the resume plumbing on the wire. If it ever comes back it should come
 * back as its own module, framed beside this one, rather than as a sidebar
 * inside it.
 *
 * ## What the host is for here, which is two things
 *
 * This module asks the host for nothing — `uses` is empty — and reads two
 * facts off the context it is sent: the theme, and the project's folder. The
 * second is a reversal of what this comment used to say. It said the canvas
 * switching subject "has no bearing on what you are typing", and that is still
 * true of the EPIC. It was never true of the project, because a project is a
 * folder and a shell is in one: a person looking at two projects through one
 * shell was running every command in whichever folder they had looked at
 * last. `Shells` below keeps a session per project and shows the one the
 * canvas is about. `src/view/sessions.ts` has the whole argument, including
 * why the epic is deliberately not a key.
 *
 * The greeting is still answered, because a module that stays silent is a
 * module a host reports as broken.
 */

export function App() {
  /**
   * The whole conversation with the host, in one line.
   *
   * What used to stand here was `mailbox.ts` and `host.ts` — 418 lines of
   * handshake, byte-identical to the copy in eleven sibling modules, two of
   * which had independently grown the same two bugs. It is one import now, and
   * the essays that explain the orderings live with the code that depends on
   * them rather than in twelve places that can drift apart. `useHost` is also
   * what puts the host's theme on `<html>` — the document element rather than
   * a wrapper, because the shadcn tokens are defined on `:root` and `.dark` —
   * and what reloads this page, once, when it finds it is older than its
   * server.
   *
   * Nothing about what this page says on the wire changed: it answers `ready`
   * to every greeting, refuses every `goto` at once, and asks the host nothing,
   * because `uses` is empty and a terminal has no questions.
   */
  const presses = useRef<Press | null>(null)
  /** The search of the shell on screen, for the host's find bar (`TerminalView`). */
  const finder = useMemo(findSlot, [])
  /* Whether a host has ever pressed a header item: such a host draws the header, and this page draws none of its own. */
  const [drawn, setDrawn] = useState(headerDrawn)
  const { where, context, projectPath, projectId, theme, header, footer, drawsFooter, covered, findResult, ready } = useHost(ID, {
    /* The host's find bar (protocol 2.69.0): the session on screen searches its screen and scrollback
       (`xtermFind`, protocol 2.74.0, set in the slot by `TerminalView`). No session on screen is nothing to search. */
    onFind: finder.onFind,
    onPress: (press) => {
      /* A press on the footer says the host draws the footer; only a header press says it draws the header. */
      if (press.place !== 'footer') {
        rememberHeaderDrawn()
        setDrawn(true)
      }
      return presses.current ? presses.current(press) : 'There is no shell here yet.'
    },
    /*
     * A walk, answered immediately and always with `found: false`.
     *
     * There is nothing in a terminal for a reference to land on — it holds a
     * shell, not a document with anchors. Answering at once rather than staying
     * silent is the point: the protocol says `goto` is the one place a host
     * WAITS on a module, and a host's reference index decides between walking
     * in place and falling back to an ordinary link by whether the walk found
     * anything. Silence would make every reference pointing here sit out the
     * host's timeout first.
     */
    onGoto: (_goto, answer) => {
      answer(false, 'A terminal holds a shell, not a document: there is nothing here to walk to.')
    },
  }, {
    /* The kept view (protocol 2.70.0) has nothing to keep here: the header is one run (New shell), the
       document does not scroll, and the shell's scrollback is the emulator's own, drawn again from the
       session on every attach (so it is not marked `data-kehikot-scroll`). It would need
       `uses: ['state:keep']`, a capability this module would never exercise (manifest.ts). */
    keepView: false,
  })

  /**
   * The states every module has, drawn by the cover every module shares:
   * waiting to be greeted, this module's own server gone, and a page older than
   * its server. `{}` because a terminal works with nothing framing it — opened
   * on its own it is a shell in the home directory — so "nothing is framing
   * this page" is not a state it covers.
   *
   * A page learns its server has gone from its held stream (`view/trace.ts`) and
   * from a socket ending (`view/terminal-view.tsx`). Where it is drawn is
   * `Shells`' to decide, because a shell that has ended still has a screen
   * worth reading.
   */
  const server = useServerStanding()
  const cover = coverFor({ where, projectPath, server }, {})

  /* The space on screen and where its work folder is asked for (protocol 2.133.0: a shell per space; `view/sessions.ts`). */
  const folderOf = useSpaceFolders(where === 'hosted' ? projectPath : null)
  return <Shells theme={theme} where={where} projectPath={projectPath} projectId={projectId} space={spaceOf(context)} instance={context?.instance ?? null} folderOf={folderOf}cover={cover} header={header} presses={presses} drawn={where === 'hosted' && drawn} footer={footer} drawsFooter={where === 'hosted' && drawsFooter === true} covered={covered} finder={finder} onFound={findResult} onDrawn={ready} />
}

/**
 * One shell per space of a project (protocol 2.133.0), and the one the canvas is about on screen.
 *
 * Separate from `App` so that it can be rendered in a test with the canvas's
 * answers handed in as props, rather than faked through a `postMessage`
 * handshake. What the host says arrives as `where` and `projectPath`; what this
 * does with it is the thing worth testing, and `sessions.ts` decides it.
 *
 * ## Every session stays mounted
 *
 * The sessions not on screen are `hidden`, not unmounted. `TerminalView` owns
 * its socket on the lifetime of its component, so unmounting one would close
 * the socket and kill the shell — which is precisely what switching project
 * must not do to a running command. A hidden view keeps its emulator, its
 * socket and its scrollback, and its `ResizeObserver` sees a zero-sized box,
 * which the view already treats as "no measurement" rather than "two columns
 * wide". When it is shown again the observer fires with a real size and the
 * pty is resized to it.
 *
 * ## Why not a server-side registry that survives a reload
 *
 * It would be the bigger thing: a shell that outlives the page, found again by
 * its project on the next load. It is not built here because nobody asked for
 * reload survival, because a pty that nothing is attached to is a process with
 * no owner and no way to close it from the page, and because the report was
 * about switching project, which this answers in full. If it is wanted, it is
 * a change in `shell.ts` and the trace, and the keying in `sessions.ts` would
 * be the client half of it, unchanged.
 */
export function Shells({
  theme,
  where,
  projectPath,
  projectId = null,
  space = NO_SPACE,
  instance = null,
  folderOf = PROJECT_FOLDER,
  cover = null,
  header,
  presses,
  drawn = false,
  footer,
  drawsFooter = false,
  covered,
  finder,
  onFound,
  onDrawn,
}: {
  /**
   * The page is drawn (protocol 2.70.0, the host's `ready()`): the first of a shell's output on screen,
   * or a cover of words with no shell to wait for. Never gated on being visible: the host keeps the
   * page hidden while its cover is up.
   */
  onDrawn?: () => void
  /** Where the shell on screen puts its search, for the host's find bar (protocol 2.69.0). */
  finder?: FindSlot
  /** A count that changed by itself under an open search, to the host. */
  onFound?: (count: FindCount) => void
  theme: 'light' | 'dark'
  where: 'listening' | 'unhosted' | 'hosted'
  projectPath: string | null
  /**
   * The project's permanent id (protocol 2.1.0), or null from an older host. A session is known by
   * it, so the same id at a new `projectPath` is the same project whose folder was renamed or moved.
   */
  projectId?: string | null
  /** The space the canvas stands in, by ids (`[]`, the default, for the whole project). */
  space?: readonly string[]
  /** The instance the host said this context is for (protocol 2.133.0), or null from an older host. */
  instance?: { key: string } | null
  /**
   * A space's work folder (`useSpaceFolders`): `undefined` while it is asked for, null for the project's
   * folder. Default: every space in the project's folder, as a test that asks nothing has it.
   */
  folderOf?: FolderOf
  /** The shared not-ready state — waiting, server down, page stale — or none. */
  cover?: CoverState | null
  /** Declare the header items, whole (`kehikot.header`). Absent in a test that draws no header. */
  header?: (items: HeaderItemInput[]) => void
  /** Where the page puts what takes a press on one of them. */
  presses?: MutableRefObject<Press | null>
  /** Whether a host has pressed one: such a host draws the header. */
  drawn?: boolean
  /** Declare the footer items, whole (`kehikot.footer`, protocol 2.38.0). Called only when `drawsFooter`. */
  footer?: (items: FooterItemInput[]) => void
  /**
   * Whether the host said in its greeting that it draws the module's footer. Only then is the footer
   * declared and the page's own strip under the shell not drawn; otherwise the strip is drawn as it
   * always was, and nothing is declared.
   */
  drawsFooter?: boolean
  /** What the host's revealed header and footer cover of the page (protocol 2.42.0); handed to the view on screen. See `view/keep-last.ts`. */
  covered?: Covered
}) {
  const [held, setHeld] = useState<Held>(NOTHING_HELD)
  /*
   * The spaces in which the person chose the project's shell (the header's Project shell), by instance
   * key. Only the page's: a choice of what is on screen, which a reload forgets with the shells.
   */
  const [toProject, setToProject] = useState<ReadonlySet<string>>(() => new Set())
  const spaceKey = space.join('/')
  const here = instance?.key ?? spaceKey
  const projectShell = toProject.has(here)
  /* What is on screen: this space's instance, or with Project shell the root space's — the same rule for both. */
  const shownSpace = projectShell ? NO_SPACE : space
  const shownKey = shownSpace.join('/')
  const folder = folderOf(shownSpace)

  /**
   * Each session's standing, by label, so the dead bar can be drawn for the
   * one on screen and a dead one can be forgotten when the canvas moves on.
   *
   * A ref beside the state, because the effect below reads it at the moment
   * the canvas moves and must not be re-run for every standing change: an
   * effect keyed on standings would re-decide the shown session every time a
   * shell connected, which is a decision only the canvas gets to make.
   */
  const [standings, setStandings] = useState<Record<string, Standing>>({})
  const known = useRef(standings)
  known.current = standings
  /* What the server last read about each shell, by label (`status.ts`): what the footer says. */
  const [statuses, setStatuses] = useState<Record<string, ShellStatus>>({})

  /* What is held, readable from inside the effect below without being one of
     its dependencies. The effect must run when the CANVAS moves and not when a
     shell connects or dies, and it needs the current sessions when it does. */
  const holding = useRef(held)
  holding.current = held

  /* The last place the canvas named, so that the same answer twice — which
     `StrictMode` produces on every mount by running effects twice — decides
     nothing twice and writes nothing twice onto the trace. */
  const decided = useRef<{ key: string | null; at: string | null } | null>(null)

  /*
   * The canvas moved, or spoke for the first time.
   *
   * `where` and `projectPath` are the only dependencies, and the epic is not
   * among them on purpose: `wanted` does not read it, so an epic switch inside
   * one project re-runs nothing and the shell stays exactly where it was.
   *
   * The decision is made here, in the effect, and handed to `setHeld` as a
   * value rather than as an updater. An updater is run twice under
   * `StrictMode`, and the notes and the `holding` count beside it are side
   * effects that would then happen twice — which put every switch on the
   * trace as two identical lines, and a trace that repeats itself is a trace
   * somebody reads as "it happened twice".
   */
  useEffect(() => {
    const want = wanted(
      where,
      {
        projectPath,
        projectId,
        /* The host's instance is the space's; Project shell's is the root space's, made from its (empty) path. */
        instance: projectShell ? null : instance,
        space: shownKey ? { path: shownKey.split('/').map((id) => ({ id })) } : null,
      },
      folder,
    )
    if (!want) return
    if (decided.current && decided.current.key === want.key && decided.current.at === want.at) return
    decided.current = want

    const before = holding.current
    const fresh = !before.sessions.some((s) => s.key === want.key)
    const shown = show(before, want, Date.now())

    /* A dead session the person is leaving holds nothing: no socket, no
       shell. Forgotten here — after the switch, since `forget` refuses to
       drop whatever is on screen — so it cannot sit in the report as a view
       that is live for no reason. */
    const leaving = before.sessions.find((s) => s.key === before.shown?.key)
    if (leaving && known.current[label(leaving)]?.at === 'closed') {
      shown.held = forget(shown.held, leaving.key)
    }

    /* The same project at another folder: renamed or moved while its shell ran. The shell is kept,
       attached and on screen — macOS keeps a running process's working directory through a rename —
       and only the next shell opens in the new folder. */
    if (shown.relinked) {
      note(`the project's folder moved from ${shown.relinked.from} to ${shown.relinked.to}; keeping its shell, the next one opens there`)
    } else note(
      `the canvas is about the space ${shownKey || '(the whole project)'} in ${want.at ?? 'no project'}; ${fresh ? 'opening a shell there' : 'showing its shell'} (${
        shown.held.sessions.length
      } held)`,
    )
    for (const gone of shown.evicted) {
      note(
        `closed the shell in ${gone.at ?? 'the home directory'}: it was the least recently shown of more sessions than this page keeps (MOST_KEPT in src/view/sessions.ts)`,
      )
    }
    seen.holding(shown.held.sessions.length)
    setHeld(shown.held)
  }, [where, projectPath, projectId, instance?.key, shownKey, folder, projectShell])

  const current = held.sessions.find((s) => s.key === held.shown?.key) ?? null
  /* Drawn without a shell (protocol 2.70.0): the words of a cover, and nothing to wait for. */
  const wordsOnly = Boolean(cover && cover !== 'waiting' && !current)
  useEffect(() => {
    if (wordsOnly) onDrawn?.()
  }, [wordsOnly, onDrawn])
  const standing = current ? standings[label(current)] : undefined

  /*
   * New shell is not a control on the page: it is the header's Run item, and it is the only thing a
   * header has to say about a terminal. A terminal with a toolbar is a terminal with less terminal
   * in it, and while the shell runs there is nothing to press, because everything you could want
   * to do is a thing you type. When it EXITS the container would otherwise be a dead rectangle with
   * no way out; the host's Run menu then says why it ended, and takes the press.
   */
  const dead = standing?.at === 'closed'

  /* The shell on screen was opened in a folder its project has since left (renamed or moved). It
     still works there, under the old name; New shell is offered so the person can start fresh in the
     new folder — by their press, never on its own. */
  const relocated = current !== null && current.now !== current.at
  const renamedTo = moved(current)

  /* What a press on New shell does. Recorded, because pressing it is the single most informative
     thing somebody does while the container is stuck: "Clicking New shell doesn't fix it either"
     rules out the shell, the pty and the socket all at once — but only if the trace can show that
     the press HAPPENED. */
  const restartHere = (): string | true => {
    if (!current) return 'There is no shell here yet.'
    if (!dead && !relocated) return 'The shell here is still running.'
    note(
      dead
        ? `somebody pressed New shell in ${current.now ?? 'the home directory'}`
        : `somebody pressed New shell to leave ${current.at} for its new folder ${current.now}`,
    )
    setHeld((before) => restart(before, current.key))
    return true
  }
  const restartRef = useRef(restartHere)
  restartRef.current = restartHere
  /* Dismiss, beside the renamed folder in the footer. */
  const dismissRenamed = (): string | true => {
    if (!current || renamedTo === null) return 'There is no renamed folder to dismiss.'
    setHeld((before) => dismiss(before, current.key))
    return true
  }
  const dismissRef = useRef(dismissRenamed)
  dismissRef.current = dismissRenamed
  /* Project shell, in a space: the project's shell on screen instead of the space's, or back. Neither is closed. */
  const toggleProject = (value: unknown): string | true => {
    if (!spaceKey) return 'This is the project’s shell already.'
    const on = typeof value === 'boolean' ? value : !projectShell
    note(on ? `somebody showed the project's shell in the space ${spaceKey}` : `somebody showed the space ${spaceKey}'s own shell again`)
    setToProject((before) => {
      const next = new Set(before)
      if (on) next.add(here)
      else next.delete(here)
      return next
    })
    return true
  }
  const toggleRef = useRef(toggleProject)
  toggleRef.current = toggleProject

  /*
   * The header: one Run item, declared again only when it is a different item — the shell ending,
   * or another shell coming on screen. Nothing a person types changes it. With no shell yet, or a
   * cover over the page, there is nothing to offer and none is declared.
   */
  const items = useMemo<HeaderItemInput[]>(
    () => headerItems({ shell: Boolean(current), dead, relocated, why: standing?.at === 'closed' ? standing.why : null, drawsFooter, project: spaceKey ? projectShell : null }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [current?.key, Boolean(current), cover === null, dead, relocated, standing?.at === 'closed' ? standing.why : null, drawsFooter, spaceKey, projectShell],
  )
  const itemsKey = JSON.stringify(items)
  useEffect(() => {
    header?.(JSON.parse(itemsKey) as HeaderItemInput[])
  }, [header, itemsKey])
  useEffect(() => () => header?.([]), [header])
  useEffect(() => {
    if (!presses) return
    presses.current = ({ item, place, value }) =>
      place === 'footer'
        ? item === FOOTER_TRY_AGAIN
          ? knock()
          : item === FOOTER_DISMISS_RENAMED
            ? dismissRef.current()
            : 'That is not in this footer.'
        : item === 'new-shell'
          ? restartRef.current()
          : item === PROJECT_SHELL
            ? toggleRef.current(value)
            : 'That is not something a terminal has.'
    return () => {
      presses.current = null
    }
  }, [presses])

  /*
   * The footer the host draws, when it says it draws one: the strip below as items (`view/footer.ts`),
   * declared again only when it says something different, and `[]` when there is nothing to say.
   */
  const footerKey = JSON.stringify(
    footerItems({
      cover,
      shell: current !== null,
      name: NAME,
      status: current ? (statuses[label(current)] ?? null) : null,
      ended: standing?.at === 'closed' ? standing.why : null,
      renamed: renamedTo,
    }),
  )
  useEffect(() => {
    if (drawsFooter) footer?.(JSON.parse(footerKey) as FooterItemInput[])
  }, [drawsFooter, footer, footerKey])

  return (
    <div data-kehikot-page className="text-foreground relative flex h-dvh min-h-0 flex-col">
      {/* The page's own way to New shell, only for a page no host draws for, and only while the shell is gone. */}
      {dead && current && !cover && !drawn ? (
        <HeaderFallback items={items} onPress={(press) => presses?.current?.(press) ?? restartRef.current()} className="absolute top-1 right-3" />
      ) : null}
      {/* The shared cover, whole, only while there is no shell to look at —
          which is the moment before the canvas has been heard from. Once a
          shell has been on screen its last screen stays there: when this
          module's server stops, what the command printed before it died is
          the thing somebody wants to read, and the words go in the strip
          below instead of over it. */}
      {cover && cover !== 'waiting' && !current && <Cover state={cover} name={NAME} onRetry={knock} />}
      {current && renamedTo !== null && !drawsFooter && (
        /* One line, said once per rename, until the person dismisses it. Text only: the folder is a string. */
        <div className="flex items-center justify-between gap-2 border-b px-2 py-1" role="status" data-renamed={renamedTo}>
          <span className="text-muted-foreground min-w-0 text-[11px]">
            This folder was renamed to {renamedTo}. The shell still works in it but shows the old name; open a new shell to start fresh.
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 shrink-0 px-2 text-xs"
            aria-label="Dismiss"
            onClick={() => setHeld((before) => dismiss(before, current.key))}
          >
            Dismiss
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1" hidden={cover !== null && !current}>
        {held.sessions.map((session) => {
          const id = label(session)
          const shown = session.key === held.shown?.key
          return (
            /* `hidden` rather than unmounted: see the essay above. The wrapper
               carries the attribute so that the view's own holder keeps its
               `h-full w-full` and measures correctly the moment it is shown. */
            <div key={id} hidden={!shown} className="h-full w-full" data-session={id}>
              <TerminalView
                theme={theme}
                at={session.at}
                shown={shown}
                covered={shown ? covered : undefined}
                {...(shown ? { finder, onFound } : {})}
                onDrawn={onDrawn}
                onStanding={(next) => setStandings((all) => ({ ...all, [id]: next }))}
                onStatus={(next) => setStatuses((all) => ({ ...all, [id]: next }))}
              />
            </div>
          )
        })}
      </div>

      {cover && current && !drawsFooter && (
        <div className="flex items-center justify-between gap-2 border-t px-2 py-1" role="status" data-cover={cover}>
          <span className="text-muted-foreground truncate text-[11px]">{COVER_WORDS[cover](NAME)}</span>
          {cover === 'down' && (
            <Button size="sm" variant="outline" className="h-6 shrink-0 px-2 text-xs" onClick={knock}>
              {TRY_AGAIN}
            </Button>
          )}
        </div>
      )}

    </div>
  )
}
