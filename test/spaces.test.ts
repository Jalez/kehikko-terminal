import { describe, expect, test } from 'bun:test'

import type { MadeCheckout } from 'kehikot-module-protocol'

import { answerAll } from '../doors.ts'
import { pickFolder, spaceFolder } from '../folder.ts'
import { TICKET } from '../shell.ts'
import { headerItems } from '../src/view/header.ts'
import { spaceOf, wanted } from '../src/view/sessions.ts'

/**
 * A shell per space (protocol 2.133.0): a module's instance belongs to the space, not the kehikko, and a
 * terminal's instance is its shell, keyed by the protocol's instance key (`instanceKeyOf`) the same way
 * for every space, the root space included. It opens in the space's own work folder, a kehikko swap
 * shows the same one, and the project's shell — the root space's — stays reachable from any space. The
 * component half (a kehikko swap keeps the space's shell mounted) is in `shells.test.tsx`.
 */

const A = '/Users/someone/Projects/a'
const PID = '6f1c2a9e-0b4d-4c55-9a51-2f7e1d3c8b10'
const WT = '/Users/someone/Projects/a-worktrees/billing'
const space = (...ids: string[]) => ({ path: ids.map((id) => ({ id })) })

describe('which shell a context wants', () => {
  test('every space, the root included, is keyed by the project and its instance key, and waits for its folder', () => {
    expect(wanted('hosted', { projectPath: A, projectId: PID })).toBeNull()
    expect(wanted('hosted', { projectPath: A, projectId: PID }, null)).toEqual({ key: `${PID}|:kehikot.terminal`, at: A })
    const billing = { projectPath: A, projectId: PID, space: space('billing') }
    expect(wanted('hosted', billing)).toBeNull()
    expect(wanted('hosted', billing, WT)).toEqual({ key: `${PID}|billing:kehikot.terminal`, at: WT })
    /* No worktree of its own: the space's shell still, in the project's folder. */
    expect(wanted('hosted', billing, null)).toEqual({ key: `${PID}|billing:kehikot.terminal`, at: A })
    expect(wanted('hosted', { projectPath: A, projectId: PID, space: space('billing', 'sign-in') }, null)?.key).toBe(`${PID}|billing/sign-in:kehikot.terminal`)
  })

  test('the host’s instance key is the key, and the kehikko is never read', () => {
    const on = (kehikko: { id: number; key: string }) =>
      wanted('hosted', { projectPath: A, projectId: PID, space: space('billing'), instance: { key: 'billing:kehikot.terminal' }, kehikko } as Parameters<typeof wanted>[1], WT)
    expect(on({ id: 3, key: 'aaaa1111' })).toEqual(on({ id: 9, key: 'bbbb2222' }))
    expect(on({ id: 3, key: 'aaaa1111' })?.key).toBe(`${PID}|billing:kehikot.terminal`)
  })

  test('the space asked for is the host’s instance space, else the context’s', () => {
    expect(spaceOf({ space: space('billing', 'sign-in') })).toEqual(['billing', 'sign-in'])
    expect(spaceOf({ instance: { space: ['billing'] }, space: space('other') })).toEqual(['billing'])
    expect(spaceOf(null)).toEqual([])
  })
})

describe('a space’s work folder', () => {
  const made = (ids: string[], folder: string, more: Partial<MadeCheckout> = {}) => ({ space: ids, repository: '.', folder, finished: false, ...more }) as MadeCheckout

  test('its own worktree of the project’s repository, else the nearest above, else none (the root never has one)', () => {
    const listed = [made(['billing'], WT), made(['billing', 'sign-in'], `${WT}-sign-in`), made(['other'], '/x'), made(['billing'], '/sub', { repository: 'web' })]
    expect(pickFolder(listed, ['billing', 'sign-in'])).toBe(`${WT}-sign-in`)
    expect(pickFolder(listed, ['billing', 'pay'])).toBe(WT)
    expect(pickFolder(listed, ['third'])).toBeNull()
    expect(pickFolder(listed, [])).toBeNull()
    expect(pickFolder([made(['billing'], WT, { finished: true })], ['billing'])).toBeNull()
  })

  test('a folder that is gone, or a host that does not answer, is the project’s', async () => {
    expect(await spaceFolder(A, ['billing'], async () => [made(['billing'], '/no/such/folder')])).toBeNull()
    expect(await spaceFolder(A, ['billing'], async () => null)).toBeNull()
    expect(await spaceFolder(A, ['billing'], async () => { throw new Error('down') })).toBeNull()
    expect(await spaceFolder(A, ['billing'], async () => [made(['billing'], import.meta.dirname)])).toBe(import.meta.dirname)
    expect(await spaceFolder(A, [], async () => [made(['billing'], import.meta.dirname)])).toBeNull()
  })

  test('the door is ticketed, asks with an absolute project and space ids, and answers the folder', async () => {
    const lookup = async (project: string, ids: readonly string[]) => (project === A && ids.join('/') === 'billing/sign-in' ? WT : null)
    const query = (q: string) => new URLSearchParams(q)
    expect(await answerAll('GET', '/api/folder', query(`project=${A}&space=billing`), null, 'nope', lookup)).toMatchObject({ status: 403 })
    expect(await answerAll('GET', '/api/folder', query('project=relative&space=billing'), null, TICKET, lookup)).toMatchObject({ status: 400 })
    expect(await answerAll('GET', '/api/folder', query(`project=${A}&space=Not Ok`), null, TICKET, lookup)).toMatchObject({ status: 400 })
    expect(await answerAll('POST', '/api/folder', query(''), null, TICKET, lookup)).toMatchObject({ status: 405 })
    expect(await answerAll('GET', '/api/folder', query(`project=${A}&space=billing/sign-in`), null, TICKET, lookup)).toEqual({ status: 200, body: { ok: true, folder: WT } })
    expect(await answerAll('GET', '/api/folder', query(`project=${A}&space=`), null, TICKET, lookup)).toEqual({ status: 200, body: { ok: true, folder: null } })
    /* Every other path is the doors it always was. */
    expect(await answerAll('GET', '/healthz')).toMatchObject({ status: 200 })
  })
})

describe('the header of a space’s shell', () => {
  test('Project shell is offered in a space, where there is another shell to show', () => {
    const base = { shell: true, dead: false, relocated: false, why: null, drawsFooter: true }
    expect(headerItems(base).map((one) => one.id)).toEqual(['new-shell'])
    expect(headerItems({ ...base, project: false }).find((one) => one.id === 'project-shell')).toMatchObject({ kind: 'toggle', label: 'Project shell', checked: false })
  })
})
