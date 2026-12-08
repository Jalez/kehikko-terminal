import { useState } from 'react'

import { ask } from 'kehikot-module-protocol/client'

/**
 * The work folder of a space, asked of this module's server (`/api/folder`, `folder.ts`), which asks the
 * host which worktree it made for the space (protocol 2.127.0 `checkouts.list`). Every space the same way,
 * the root space included (the host makes no worktree for it, so its answer is the project's folder).
 *
 * `useSpaceFolders` gives a reader, `folderOf(space)`, which asks the first time a space is read:
 *
 * - `undefined`: still asking. A shell waits (`wanted`).
 * - `null`: the project's own folder — a space with no worktree, or no answer.
 * - a folder: the space's worktree (or the nearest space above it that has one).
 *
 * An answer is kept per project and space for the life of the page, as the shells are: a worktree made
 * after a space's shell opened is where that space's shells open after the next load.
 */
export function useSpaceFolders(projectPath: string | null, asker: Asker = askServer): FolderOf {
  const [, redraw] = useState(0)
  return (space) => {
    if (!projectPath) return null
    const where = `${projectPath}\n${space.join('/')}`
    if (!asking.has(where)) {
      asking.add(where)
      void asker(projectPath, space)
        .catch(() => null)
        .then((folder) => {
          known.set(where, folder)
          redraw((n) => n + 1)
        })
    }
    return known.has(where) ? known.get(where)! : undefined
  }
}

/** A space's work folder as far as it is known: see `useSpaceFolders`. */
export type FolderOf = (space: readonly string[]) => string | null | undefined

export type Asker = (projectPath: string, space: readonly string[]) => Promise<string | null>

/** What has been answered, and what is being asked, per project folder and space path. */
const known = new Map<string, string | null>()
const asking = new Set<string>()

const askServer: Asker = async (projectPath, space) => {
  const said = await ask<{ ok: boolean; folder?: unknown }>('/api/folder', { query: { project: projectPath, space: space.join('/') }, ticket: true })
  return said.ok && typeof said.body.folder === 'string' ? said.body.folder : null
}
