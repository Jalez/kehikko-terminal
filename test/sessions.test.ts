import { journeys } from '../behaviour/steps.ts'
import { describe, expect, test } from 'bun:test'

import {
  MOST_KEPT,
  NOTHING_HELD,
  dismiss,
  forget,
  label,
  moved,
  restart,
  show,
  wanted,
  type Held,
} from '../src/view/sessions.ts'

const { journey, runJourneys } = journeys('sessions.test.ts.feature')

/**
 * Which shell is shown, decided without a browser.
 *
 * `sessions.ts` is pure on purpose, so that the report — "the same terminal
 * session no matter what project or epic" — can be answered as four facts
 * that each get a test: two projects are two sessions; switching does not
 * close anything; a session opens in its project's folder; and an epic is not
 * a key. `shells.test.tsx` proves the same things against the rendered
 * component, and the socket-and-pty half is the thing the README says to
 * verify by typing into two shells.
 */

const A = '/Users/someone/Projects/a'
const B = '/Users/someone/Projects/b'

describe('what the canvas says, reduced to what a shell is about', () => {
  test('nothing is decided while the page has not heard whether it is framed', () => {
    expect(wanted('listening', null)).toBeNull()
    expect(wanted('listening', { projectPath: A })).toBeNull()
  })

  test('unframed means the home directory, once', () => {
    expect(wanted('unhosted', null)).toEqual({ key: null, at: null })
  })

  test('framed with a project means that project', () => {
    /* Its root space's shell (protocol 2.133.0), once the space's folder is known: none, so the project's. */
    expect(wanted('hosted', { projectPath: A }, null)).toEqual({ key: `${A}|:kehikot.terminal`, at: A })
  })

  test('framed with no project open means home, and that is a decision rather than a wait', () => {
    expect(wanted('hosted', { projectPath: null })).toEqual({ key: null, at: null })
  })

  test('the epic is not read: the same project with any epic is the same answer', () => {
    /* The negative the essay promises. A context object carrying an epic is
       handed in and the answer does not mention it, because `wanted` takes
       only `projectPath` — the type itself refuses to look. */
    const withEpic = { projectPath: A, epic: 'ship-it' }
    const withAnother = { projectPath: A, epic: 'something-else' }
    expect(wanted('hosted', withEpic, null)).toEqual(wanted('hosted', withAnother, null))
  })
})

describe('two projects, two sessions', () => {
  test('the first project opens a session and shows it', () => {
    const { held, evicted } = show(NOTHING_HELD, A, 1)
    expect(held.sessions.map((s) => s.at)).toEqual([A])
    expect(held.shown).toEqual({ key: A })
    expect(evicted).toEqual([])
  })

  test('the second project opens a second session and the first is still there', () => {
    const one = show(NOTHING_HELD, A, 1).held
    const two = show(one, B, 2).held
    expect(two.sessions.map((s) => s.at)).toEqual([A, B])
    expect(two.shown).toEqual({ key: B })
  })

  test('coming back shows the session that was already there rather than a new one', () => {
    const one = show(NOTHING_HELD, A, 1).held
    const two = show(one, B, 2).held
    const back = show(two, A, 3).held
    expect(back.sessions).toHaveLength(2)
    expect(back.shown).toEqual({ key: A })
    /* Same generation: the same component, the same socket, the same shell. */
    expect(back.sessions.find((s) => s.at === A)?.generation).toBe(1)
  })

  test('switching never removes a session, which is what keeps a running command alive', () => {
    let held: Held = NOTHING_HELD
    for (let n = 0; n < 20; n += 1) held = show(held, n % 2 ? B : A, n).held
    expect(held.sessions).toHaveLength(2)
  })

  test('home is a session like any other, keyed by null', () => {
    const home = show(NOTHING_HELD, null, 1).held
    const then = show(home, A, 2).held
    expect(then.sessions.map((s) => s.at)).toEqual([null, A])
  })
})

describe('a session label', () => {
  test('names the folder and the generation, so a restarted shell is a new key', () => {
    expect(label({ key: A, generation: 1 })).toBe(`${A}#1`)
    expect(label({ key: null, generation: 2 })).toBe('home#2')
  })

  test('cannot collide between home and a project, because a project path is absolute', () => {
    expect(label({ key: '/home', generation: 1 })).not.toBe(label({ key: null, generation: 1 }))
  })
})

describe('New shell', () => {
  test('bumps the generation of that session only', () => {
    const two = show(show(NOTHING_HELD, A, 1).held, B, 2).held
    const again = restart(two, A)
    expect(again.sessions.find((s) => s.at === A)?.generation).toBe(2)
    expect(again.sessions.find((s) => s.at === B)?.generation).toBe(1)
    expect(again.shown).toEqual(two.shown)
  })
})

describe('forgetting a dead session', () => {
  test('drops one that is not on screen', () => {
    const two = show(show(NOTHING_HELD, A, 1).held, B, 2).held
    expect(forget(two, A).sessions.map((s) => s.at)).toEqual([B])
  })

  test('refuses to drop the one on screen, because that is not bookkeeping', () => {
    const two = show(show(NOTHING_HELD, A, 1).held, B, 2).held
    expect(forget(two, B)).toBe(two)
  })
})

describe('the bound, which is what stops this being a leak', () => {
  const project = (n: number) => `/Users/someone/Projects/p${n}`

  test('up to MOST_KEPT sessions are simply held', () => {
    let held: Held = NOTHING_HELD
    for (let n = 0; n < MOST_KEPT; n += 1) held = show(held, project(n), n).held
    expect(held.sessions).toHaveLength(MOST_KEPT)
  })

  journey('I exceed the session limit', 'the least recently shown session is evicted', function* () {
    let held: Held = NOTHING_HELD
    for (let n = 0; n < MOST_KEPT; n += 1) held = show(held, project(n), n).held
    /* Look at the oldest again so it is no longer the oldest. */
    held = show(held, project(0), 100).held
    const { held: after, evicted } = show(held, project(MOST_KEPT), 101)
    yield
    expect(after.sessions).toHaveLength(MOST_KEPT)
    expect(evicted.map((s) => s.at)).toEqual([project(1)])
    expect(after.sessions.some((s) => s.at === project(0))).toBe(true)
    expect(after.shown).toEqual({ key: project(MOST_KEPT) })
  })

  test('what was evicted is returned, so it can be said out loud', () => {
    let held: Held = NOTHING_HELD
    for (let n = 0; n <= MOST_KEPT; n += 1) {
      const step = show(held, project(n), n)
      held = step.held
      if (n < MOST_KEPT) expect(step.evicted).toEqual([])
      else expect(step.evicted).toHaveLength(1)
    }
  })
})

describe('a project known by its id, whose folder is renamed while its shell runs', () => {
  const ID = '6f1c2a9e-0b4d-4c55-9a51-2f7e1d3c8b10'
  const OTHER = 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d'
  const RENAMED = '/Users/someone/Projects/a-renamed'

  test('the id is the key when the host sends one, and the folder is still where it opens', () => {
    /* Since protocol 2.133.0 the key is the project's and its space's instance key beside it (`spaces.test.ts`). */
    expect(wanted('hosted', { projectPath: A, projectId: ID }, null)).toEqual({ key: `${ID}|:kehikot.terminal`, at: A })
    expect(wanted('hosted', { projectPath: A, projectId: null }, null)).toEqual({ key: `${A}|:kehikot.terminal`, at: A })
  })

  test('the same id at a new folder is a relink: the same session, still opened where it was, told where it is now', () => {
    const one = show(NOTHING_HELD, { key: ID, at: A }, 1).held
    const step = show(one, { key: ID, at: RENAMED }, 2)
    expect(step.relinked).toEqual({ from: A, to: RENAMED })
    expect(step.held.sessions).toHaveLength(1)
    const [session] = step.held.sessions
    /* Same generation: the same component, socket and shell. Never restarted on its own. */
    expect(session).toMatchObject({ key: ID, at: A, now: RENAMED, generation: 1 })
    expect(label(session!)).toBe(label(one.sessions[0]!))
    expect(moved(session)).toBe(RENAMED)
  })

  test('the line goes when dismissed, and New shell opens in the new folder', () => {
    const relinked = show(show(NOTHING_HELD, { key: ID, at: A }, 1).held, { key: ID, at: RENAMED }, 2).held
    expect(moved(dismiss(relinked, ID).sessions[0])).toBeNull()
    const fresh = restart(relinked, ID).sessions[0]!
    expect(fresh).toMatchObject({ at: RENAMED, now: RENAMED, generation: 2 })
    expect(moved(fresh)).toBeNull()
  })

  test('a different id is a different project, even at the same folder', () => {
    const one = show(NOTHING_HELD, { key: ID, at: A }, 1).held
    const step = show(one, { key: OTHER, at: B }, 2)
    expect(step.relinked).toBeNull()
    expect(step.held.sessions.map((s) => s.key)).toEqual([ID, OTHER])
    expect(step.held.sessions.map((s) => moved(s))).toEqual([null, null])
  })

  test('without an id a new folder is a new project, as before', () => {
    const one = show(NOTHING_HELD, A, 1).held
    const step = show(one, RENAMED, 2)
    expect(step.relinked).toBeNull()
    expect(step.held.sessions.map((s) => s.at)).toEqual([A, RENAMED])
  })
})

runJourneys()
