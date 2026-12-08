import { statSync } from 'node:fs'

import { askHost } from 'kehikot-module-protocol/serve'
import type { MadeCheckout } from 'kehikot-module-protocol'

import { ID } from './manifest.ts'

/**
 * Where a space's shell opens: the space's own work folder.
 *
 * Since protocol 2.133.0 a module's instance belongs to the SPACE, and a terminal's instance is a
 * shell (`src/view/sessions.ts`). A space is its worktree: the host makes at most one per repository for
 * a space (`taskFolder`, protocol 2.117.0) and says which it made (`checkouts.list`, 2.127.0). The shell
 * of a space opens in the worktree of the project's own repository (`.`) made for that space — or, for a
 * space with none of its own, the nearest space above it that has one — and in the project's folder
 * when no space on the way has one. A finished space's folder is on its way out and is not offered.
 *
 * Pure: the answer is decided from what the host listed. `spaceFolder` below asks and checks the folder
 * is there.
 */
export function pickFolder(checkouts: readonly Pick<MadeCheckout, 'space' | 'repository' | 'folder' | 'finished'>[], space: readonly string[]): string | null {
  let best: { folder: string; depth: number } | null = null
  for (const one of checkouts) {
    if (one.repository !== '.' || one.finished) continue
    const depth = one.space.length
    if (depth > space.length || !one.space.every((id, at) => space[at] === id)) continue
    if (!best || depth > best.depth) best = { folder: one.folder, depth }
  }
  return best?.folder ?? null
}

/** A folder that is there, or null. */
function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * The work folder of a space of the project at `project`, as the host lists it, or null for the project's
 * own folder: a space no worktree was made for (the root space never has one), a host that does not
 * answer, or a folder that is no longer there. Every space is asked the same way. Never throws.
 */
export async function spaceFolder(
  project: string,
  space: readonly string[],
  ask: (project: string) => Promise<readonly MadeCheckout[] | null> = defaultAsk,
): Promise<string | null> {
  const listed = await ask(project).catch(() => null)
  if (!listed) return null
  const folder = pickFolder(listed, space)
  return folder && isFolder(folder) ? folder : null
}

const defaultAsk = async (project: string): Promise<readonly MadeCheckout[] | null> => {
  const said = await askHost('checkouts.list', {}, { module: ID, project })
  return said.ok ? said.data.checkouts : null
}
