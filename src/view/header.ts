import type { HeaderItemInput } from 'kehikot-module-protocol'

/** What the header is drawn from. */
export interface HeaderState {
  /** A shell is on screen (and no cover is over the page). */
  shell: boolean
  /** The shell on screen has ended. */
  dead: boolean
  /** Its project's folder was renamed while it ran. */
  relocated: boolean
  /** Why it ended, when it has. */
  why: string | null
  /** The host draws a footer, which then carries `why`. */
  drawsFooter: boolean
  /**
   * In a space (protocol 2.133.0: a shell per space): whether the project's shell is on screen instead of
   * the space's. Null or absent at the root, whose shell is the project's: no Project shell is offered.
   */
  project?: boolean | null
}

/** The header's Project shell: the project's shell on screen in a space, instead of the space's own. */
export const PROJECT_SHELL = 'project-shell'

/**
 * The header: one Run item, and in a space the Project shell switch. With no shell yet, or a cover over
 * the page, there is nothing to offer and none is declared. A function of its own so `dev/rows.ts` states the same rows `kehikot-check-rows` reads.
 */
export function headerItems({ shell, dead, relocated, why, drawsFooter, project = null }: HeaderState): HeaderItemInput[] {
  if (!shell) return []
  const items: HeaderItemInput[] = [
    {
      kind: 'run',
      id: 'new-shell',
      label: 'New shell',
      icon: 'terminal',
      /* Failed is what the Run trigger shows without the menu being opened: this shell has ended. */
      state: dead ? 'failed' : 'idle',
      /* Why it ended is a readout: the footer's, where a host draws one; else said on the item. */
      result: why && !drawsFooter ? (why.length > 32 ? `${why.slice(0, 31)}…` : why) : null,
      disabled: dead || relocated ? null : 'The shell here is still running.',
      /* Pressed on a shell that is still running (its folder was renamed), it ends that shell: asked first. */
      confirm: !dead && relocated,
    },
  ]
  /* Existing project-wide shells stay reachable from a space: one switch, which closes nothing. */
  if (project !== null) items.push({ kind: 'toggle', id: PROJECT_SHELL, label: 'Project shell', icon: 'folder', checked: project })
  return items
}
