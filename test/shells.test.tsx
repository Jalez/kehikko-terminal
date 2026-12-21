import { journeys } from '../behaviour/steps.ts'
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'
import { useEffect } from 'react'

import type { HeaderItemInput } from 'kehikot-module-protocol'

import type { ShellStatus } from '../src/view/status-frame.ts'
import type { Standing } from '../src/view/terminal-view.tsx'

const { journey, runJourneys } = journeys('shells.test.tsx.feature')

/**
 * The component that keeps a shell per project, rendered with a stand-in for
 * the terminal.
 *
 * The real `TerminalView` builds an xterm emulator and opens a socket; neither
 * exists in `happy-dom` and neither is the thing under test. What matters here
 * is what the parent DOES to its children when the canvas speaks: which one
 * it mounts, which one it shows, and — the whole point — which ones it leaves
 * alone. So the stand-in records every mount and unmount by folder and draws
 * a div the tests can find, and the socket-and-pty half is verified by hand,
 * as the README says it must be.
 *
 * `mock.module` has to run before `app.tsx` is imported, which is why the
 * import of `Shells` is dynamic and below it.
 */

const mounted: string[] = []
const unmounted: string[] = []
const tell = new Map<string, (standing: Standing) => void>()
const report = new Map<string, (status: ShellStatus) => void>()

mock.module('../src/view/terminal-view.tsx', () => ({
  TerminalView: ({
    at,
    shown,
    onStanding,
    onStatus,
  }: {
    at: string | null
    shown: boolean
    onStanding?: (standing: Standing) => void
    onStatus?: (status: ShellStatus) => void
  }) => {
    const name = at ?? 'home'
    useEffect(() => {
      mounted.push(name)
      return () => {
        unmounted.push(name)
      }
    }, [name])
    if (onStanding) tell.set(name, onStanding)
    if (onStatus) report.set(name, onStatus)
    return <div data-terminal={name} data-shown={shown ? 'yes' : 'no'} />
  },
}))

const { Shells } = await import('../src/app.tsx')

/* What the page declared to the host's header, whole each time, and where a press on it is taken. */
let declared: HeaderItemInput[][] = []
const presses: { current: ((press: { item: string; value?: string | boolean; place?: 'header' | 'footer' }) => string | boolean | void) | null } = { current: null }
const header = (items: HeaderItemInput[]) => {
  declared.push(items)
}
const press = (item: string) => {
  const out: { answer: unknown } = { answer: undefined }
  act(() => {
    out.answer = presses.current?.({ item })
  })
  return out.answer
}
const latest = () => declared.at(-1)?.find((one) => one.id === 'new-shell')
/** Shells as a host that draws the header frames it. */
const Hosted = (props: Partial<Parameters<typeof Shells>[0]> & { projectPath: string | null }) => (
  <Shells theme="light" where="hosted" header={header} presses={presses} drawn {...props} />
)

const A = '/Users/someone/Projects/a'
const B = '/Users/someone/Projects/b'

afterEach(() => {
  cleanup()
  mounted.length = 0
  unmounted.length = 0
  tell.clear()
  report.clear()
  declared = []
  presses.current = null
})

/** What is on screen, by folder, and which of them is the shown one. */
function onScreen(container: HTMLElement) {
  const all = [...container.querySelectorAll<HTMLElement>('[data-terminal]')]
  return {
    terminals: all.map((el) => el.dataset.terminal),
    shown: all.filter((el) => el.dataset.shown === 'yes').map((el) => el.dataset.terminal),
    /* The wrapper's `hidden`, which is what actually keeps a session off the
       screen; the data attribute above is the stand-in's view of the same. */
    hidden: all.map((el) => (el.parentElement as HTMLElement).hidden),
  }
}

describe('a shell per project', () => {
  test('nothing is mounted while the page has not heard from the canvas', () => {
    const { container } = render(<Shells theme="light" where="listening" projectPath={null} />)
    expect(onScreen(container).terminals).toEqual([])
    expect(mounted).toEqual([])
  })

  journey('I open Terminal on its own', 'a shell starts at home', function* () {
    const { container } = render(<Shells theme="light" where="unhosted" projectPath={null} />)
    yield
    expect(onScreen(container)).toEqual({ terminals: ['home'], shown: ['home'], hidden: [false] })
  })

  test('two projects are two sessions, and switching shows one without unmounting the other', () => {
    const { container, rerender } = render(<Shells theme="light" where="hosted" projectPath={A} />)
    expect(onScreen(container)).toEqual({ terminals: [A], shown: [A], hidden: [false] })

    rerender(<Shells theme="light" where="hosted" projectPath={B} />)
    expect(onScreen(container)).toEqual({ terminals: [A, B], shown: [B], hidden: [true, false] })

    /* The thing the report is about, stated as a mount count: the first shell
       was mounted once and has not been unmounted, so its socket — and the
       command running behind it — was never touched by the switch. */
    expect(mounted).toEqual([A, B])
    expect(unmounted).toEqual([])
  })

  test('a server that stopped is said under the shell, and the shell’s last screen stays', () => {
    const { container, rerender } = render(<Shells theme="light" where="hosted" projectPath={A} />)
    rerender(<Shells theme="light" where="hosted" projectPath={A} cover="down" />)

    /* The module's own server stopped answering. The session is still mounted
       and still on screen — what a command printed before it died is the thing
       somebody wants to read — and the words are in the strip below it. */
    expect(container.querySelector('[data-cover]')?.getAttribute('data-cover')).toBe('down')
    expect(container.textContent).toContain('Terminal’s own server is not answering.')
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Try again'])
    expect(onScreen(container)).toEqual({ terminals: [A], shown: [A], hidden: [false] })
    expect(unmounted).toEqual([])

    /* A dead shell under a dead server offers the one thing that could work: not a new shell. */
    act(() => tell.get(A)?.({ at: 'closed', why: 'the connection ended' }))
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Try again'])

    rerender(<Shells theme="light" where="hosted" projectPath={A} />)
    expect(container.querySelector('[data-cover]')).toBeNull()
    /* The page has no button of its own for it: New shell is the header's. This host has pressed nothing, so the
       one control a page keeps for a host that draws no header is all there is. */
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['⋯'])
    expect(mounted).toEqual([A])
  })

  test('while nothing has been heard yet, the page draws no waiting words of its own: the host\u2019s cover is up (protocol 2.70.0)', () => {
    const { container } = render(<Shells theme="light" where="listening" projectPath={null} cover="waiting" />)
    expect(container.textContent).not.toContain('Waiting for Kehikot')
    expect(mounted).toEqual([])
  })

  journey('I return to a project', 'my existing session reappears', function* () {
    const { container, rerender } = render(<Shells theme="light" where="hosted" projectPath={A} />)
    rerender(<Shells theme="light" where="hosted" projectPath={B} />)
    rerender(<Shells theme="light" where="hosted" projectPath={A} />)
    yield
    expect(onScreen(container)).toEqual({ terminals: [A, B], shown: [A], hidden: [false, true] })
    expect(mounted).toEqual([A, B])
    expect(unmounted).toEqual([])
  })

  journey('I open a project shell', 'it starts in the project folder', function* () {
    const { container, rerender } = render(<Shells theme="light" where="hosted" projectPath={A} />)
    rerender(<Shells theme="light" where="hosted" projectPath={B} />)
    /* Each stand-in was rendered with `at` equal to its folder — the attribute
       is that prop, verbatim — and `TerminalView` sends `at` as `cwd` in the
       opening frame, which `openable` in shell.ts spawns into. */
    yield
    expect(onScreen(container).terminals).toEqual([A, B])
  })
})

describe('an epic is not a key', () => {
  test('the same project under another epic is the same shell, untouched', () => {
    /* `Shells` takes no epic at all: the prop does not exist, so a parent
       cannot pass one and a switch of epic inside one project reaches this
       component as no change. The test renders the same project twice, which
       is exactly what an epic switch looks like from here. */
    const { container, rerender } = render(<Shells theme="light" where="hosted" projectPath={A} />)
    rerender(<Shells theme="light" where="hosted" projectPath={A} />)
    rerender(<Shells theme="dark" where="hosted" projectPath={A} />)
    expect(onScreen(container)).toEqual({ terminals: [A], shown: [A], hidden: [false] })
    expect(mounted).toEqual([A])
    expect(unmounted).toEqual([])
  })
})

describe('when a shell dies', () => {
  journey('I use New shell from the header', 'it is available only after the shell ends', function* () {
    const { container, rerender } = render(<Hosted projectPath={A} />)
    yield
    expect(latest()).toMatchObject({ kind: 'run', label: 'New shell', state: 'idle', disabled: 'The shell here is still running.' })
    expect(String(press('new-shell'))).toContain('still running')
    expect(unmounted).toEqual([])

    rerender(<Hosted projectPath={B} />)
    /* A dies while B is on screen: it is not the shell the header speaks for. */
    act(() => tell.get(A)?.({ at: 'closed', why: 'the shell exited (0)' }))
    expect(latest()).toMatchObject({ state: 'idle' })

    /* Come back to A: the item says it ended, and why, and can be pressed. */
    rerender(<Hosted projectPath={A} />)
    expect(latest()).toMatchObject({ state: 'failed', result: 'the shell exited (0)', disabled: null })
    expect(container.textContent).not.toContain('the shell exited')
    expect(press('new-shell')).toBe(true)
    /* A was remounted — a fresh shell in the same folder — and B was not. */
    expect(unmounted).toEqual([A])
    expect(mounted).toEqual([A, B, A])
    expect(onScreen(container).shown).toEqual([A])
  })

  test('an item it has not got is not taken', () => {
    render(<Hosted projectPath={A} />)
    expect(String(press('nothing'))).toContain('not something a terminal has')
  })

  test('typing declares nothing: a shell that is running says the same thing for as long as it runs', () => {
    render(<Hosted projectPath={A} />)
    const count = declared.length
    expect(count).toBeGreaterThan(0)
    act(() => tell.get(A)?.({ at: 'live' }))
    act(() => tell.get(A)?.({ at: 'live' }))
    expect(declared.length).toBe(count)
  })

  test('no header is declared before there is a shell, and it is taken away with the page', () => {
    const { unmount } = render(<Hosted projectPath={null} where="listening" />)
    expect(declared.at(-1) ?? []).toEqual([])
    unmount()
  })

  test('on a page no host draws for, a dead shell has the page’s own control, and a live one has none', () => {
    const { container } = render(<Shells theme="light" where="unhosted" projectPath={A} header={header} presses={presses} />)
    expect(container.querySelector('[data-header-fallback]')).toBeNull()
    act(() => tell.get(A)?.({ at: 'closed', why: 'the shell exited (0)' }))
    expect(container.querySelector('[data-header-fallback]')).not.toBeNull()
  })

  test('a dead session the canvas moves away from is forgotten, so it holds nothing', () => {
    const { container, rerender } = render(<Shells theme="light" where="hosted" projectPath={A} />)
    act(() => tell.get(A)?.({ at: 'closed', why: 'the shell exited (0)' }))
    rerender(<Shells theme="light" where="hosted" projectPath={B} />)
    expect(onScreen(container).terminals).toEqual([B])
    expect(unmounted).toEqual([A])
  })
})

describe('a project folder renamed while its shell runs', () => {
  const ID = '6f1c2a9e-0b4d-4c55-9a51-2f7e1d3c8b10'
  const OTHER = 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d'
  const RENAMED = '/Users/someone/Projects/a-renamed'
  const line = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-renamed]')

  test('the same id at a new folder keeps the running shell on screen and says so in one dismissable line', () => {
    const { container, rerender } = render(<Hosted projectPath={A} projectId={ID} />)
    act(() => tell.get(A)?.({ at: 'live' }))
    expect(line(container)).toBeNull()

    rerender(<Hosted projectPath={RENAMED} projectId={ID} />)
    /* Nothing unmounted, nothing new mounted: the same shell, opened in A, still on screen. */
    expect(unmounted).toEqual([])
    expect(mounted).toEqual([A])
    expect(onScreen(container)).toEqual({ terminals: [A], shown: [A], hidden: [false] })
    expect(line(container)?.textContent).toContain(
      `This folder was renamed to ${RENAMED}. The shell still works in it but shows the old name; open a new shell to start fresh.`,
    )

    /* New shell is offered while it runs, asked first, and never pressed for the person. */
    expect(latest()).toMatchObject({ state: 'idle', disabled: null, confirm: true })

    const dismiss = [...line(container)!.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss')!
    act(() => dismiss.click())
    expect(line(container)).toBeNull()
    expect(unmounted).toEqual([])
  })

  journey('I start a new shell after a rename', 'it opens in the renamed folder', function* () {
    const { container, rerender } = render(<Hosted projectPath={A} projectId={ID} />)
    rerender(<Hosted projectPath={RENAMED} projectId={ID} />)
    yield
    expect(press('new-shell')).toBe(true)
    expect(unmounted).toEqual([A])
    expect(mounted).toEqual([A, RENAMED])
    expect(onScreen(container).shown).toEqual([RENAMED])
    expect(line(container)).toBeNull()
    expect(latest()).toMatchObject({ disabled: 'The shell here is still running.', confirm: false })
  })

  test('a different id is a project switch: a separate shell, and no line', () => {
    const { container, rerender } = render(<Hosted projectPath={A} projectId={ID} />)
    rerender(<Hosted projectPath={B} projectId={OTHER} />)
    expect(onScreen(container)).toEqual({ terminals: [A, B], shown: [B], hidden: [true, false] })
    expect(line(container)).toBeNull()
    rerender(<Hosted projectPath={A} projectId={ID} />)
    expect(onScreen(container).shown).toEqual([A])
    expect(unmounted).toEqual([])
  })
})

describe('the footer the host draws, and the strip the page draws otherwise', () => {
  let footers: unknown[][] = []
  const footer = (items: unknown[]) => void footers.push(items)
  afterEach(() => {
    footers = []
  })
  const pressFooter = (item: string) => {
    const out: { answer: unknown } = { answer: undefined }
    act(() => {
      out.answer = presses.current?.({ item, place: 'footer' })
    })
    return out.answer
  }

  test('a host that does not draw it: the strip under the shell, and nothing declared', () => {
    const { container, rerender } = render(<Hosted projectPath={A} footer={footer} />)
    rerender(<Hosted projectPath={A} cover="down" footer={footer} />)
    expect(container.querySelector('[data-cover]')?.getAttribute('data-cover')).toBe('down')
    expect(footers).toEqual([])
  })

  test('a host that draws it: no strip, the sentence and Try again declared, and [] once it is answering', () => {
    const { container, rerender } = render(<Hosted projectPath={A} footer={footer} drawsFooter />)
    expect(footers.at(-1)).toEqual([])
    rerender(<Hosted projectPath={A} cover="down" footer={footer} drawsFooter />)
    expect(container.querySelector('[data-cover]')).toBeNull()
    expect(footers.at(-1)).toMatchObject([
      { kind: 'text', id: 'cover', text: 'Terminal’s own server is not answering.', level: 'warn' },
      { kind: 'run', id: 'try-again', label: 'Try again', icon: 'refresh' },
    ])
    rerender(<Hosted projectPath={A} footer={footer} drawsFooter />)
    expect(footers.at(-1)).toEqual([])
  })

  journey('I retry from the footer', 'Terminal checks the server again', function* () {
    const asked: string[] = []
    const had = globalThis.fetch
    globalThis.fetch = ((url: string) => {
      asked.push(String(url))
      return Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }))
    }) as unknown as typeof fetch
    try {
      render(<Hosted projectPath={A} cover="down" footer={footer} drawsFooter />)
      const reply = pressFooter('try-again')
      yield
      expect(reply).toBeUndefined()
      expect(asked.length).toBeGreaterThan(0)
      expect(pressFooter('new-shell')).toBe('That is not in this footer.')
    } finally {
      globalThis.fetch = had
    }
  })

  journey('I check the running shell', 'the footer reports activity and location', function* () {
    render(<Hosted projectPath={A} footer={footer} drawsFooter />)
    act(() => tell.get(A)?.({ at: 'live' }))
    act(() => report.get(A)?.({ cwd: A, shown: A, shell: 'zsh', busy: null }))
    yield
    expect(footers.at(-1)).toMatchObject([{ id: 'state', text: 'Idle' }, { id: 'cwd', text: A }, { id: 'shell', text: 'zsh' }])
    act(() => report.get(A)?.({ cwd: `${A}/src`, shown: `${A}/src`, shell: 'zsh', busy: 'vim' }))
    expect(footers.at(-1)).toMatchObject([{ id: 'state', text: 'Running vim' }, { id: 'cwd', text: `${A}/src` }, { id: 'shell' }])
  })

  test('a host that draws it: why the shell ended is the footer’s, not said again on New shell', () => {
    render(<Hosted projectPath={A} footer={footer} drawsFooter />)
    act(() => tell.get(A)?.({ at: 'closed', why: 'the shell exited (0)' }))
    expect(latest()).toMatchObject({ state: 'failed', result: null, disabled: null })
    expect(footers.at(-1)).toMatchObject([{ id: 'ended', text: 'The shell ended: the shell exited (0)', level: 'warn' }])
  })

  test('a host that draws it: the renamed folder is a footer line with Dismiss, and the page draws none', () => {
    const ID = '6f1c2a9e-0b4d-4c55-9a51-2f7e1d3c8b10'
    const { container, rerender } = render(<Hosted projectPath={A} projectId={ID} footer={footer} drawsFooter />)
    rerender(<Hosted projectPath={`${A}-renamed`} projectId={ID} footer={footer} drawsFooter />)
    expect(container.querySelector('[data-renamed]')).toBeNull()
    expect(footers.at(-1)).toMatchObject([{ id: 'renamed', level: 'warn' }, { id: 'dismiss-renamed', kind: 'run' }])
    expect(pressFooter('dismiss-renamed')).toBe(true)
    expect(footers.at(-1)).toEqual([])
    expect(pressFooter('dismiss-renamed')).toBe('There is no renamed folder to dismiss.')
  })
})

/* Protocol 2.133.0: a module's instance belongs to the space, not the kehikko, and a terminal's instance is its shell. */
describe('a shell per space', () => {
  const WT = '/Users/someone/Projects/a-worktrees/billing'
  const folderOf = (space: readonly string[]) => (space.join('/') === 'billing' ? WT : null)
  const seen = (container: HTMLElement) => {
    const { terminals, shown } = onScreen(container)
    return { terminals, shown }
  }

  test('a kehikko swap keeps the space’s shell: the same instance is the same shell, untouched', () => {
    const instance = { key: 'billing:kehikot.terminal' }
    const { container, rerender } = render(<Hosted projectPath={A} space={['billing']} instance={instance} folderOf={folderOf} />)
    expect(seen(container)).toEqual({ terminals: [WT], shown: [WT] })
    /* Another kehikko showing the same space: the host sends the same instance (a new object); nothing moves. */
    rerender(<Hosted projectPath={A} space={['billing']} instance={{ ...instance }} folderOf={folderOf} />)
    expect(seen(container)).toEqual({ terminals: [WT], shown: [WT] })
    expect(mounted).toEqual([WT])
    expect(unmounted).toEqual([])
  })

  journey('I switch between spaces', 'their shells stay separate and open', function* () {
    const { container, rerender } = render(<Hosted projectPath={A} folderOf={folderOf} />)
    yield
    expect(seen(container)).toEqual({ terminals: [A], shown: [A] })
    rerender(<Hosted projectPath={A} space={['billing']} folderOf={folderOf} />)
    expect(seen(container)).toEqual({ terminals: [A, WT], shown: [WT] })
    rerender(<Hosted projectPath={A} folderOf={folderOf} />)
    expect(seen(container)).toEqual({ terminals: [A, WT], shown: [A] })
    expect(unmounted).toEqual([])
  })

  test('a space whose folder is still asked for opens nothing yet', () => {
    const { container, rerender } = render(<Hosted projectPath={A} folderOf={folderOf} />)
    rerender(<Hosted projectPath={A} space={['billing']} folderOf={() => undefined} />)
    expect(seen(container)).toEqual({ terminals: [A], shown: [A] })
  })

  journey('I toggle Project shell in a space', 'I can return to the space shell', function* () {
    const { container } = render(<Hosted projectPath={A} space={['billing']} folderOf={folderOf} />)
    const toggle = () => declared.at(-1)?.find((one) => one.id === 'project-shell')
    yield
    expect(toggle()).toMatchObject({ kind: 'toggle', checked: false })
    act(() => void presses.current?.({ item: 'project-shell', value: true }))
    expect(seen(container)).toEqual({ terminals: [WT, A], shown: [A] })
    expect(toggle()).toMatchObject({ checked: true })
    act(() => void presses.current?.({ item: 'project-shell', value: false }))
    expect(seen(container)).toEqual({ terminals: [WT, A], shown: [WT] })
    expect(unmounted).toEqual([])
  })

  test('the root space offers no Project shell: it is the project’s shell', () => {
    render(<Hosted projectPath={A} />)
    expect(declared.at(-1)?.map((one) => one.id)).toEqual(['new-shell'])
  })
})

runJourneys()
