/** Whole-album delivery requires every spread; PDF-only also requires fresh review JPEGs. */
export function canDeliver(
  states: readonly string[] | null,
  kinds: { jpegs: boolean; pdf: boolean },
  busy = false,
  rendering = false,
): boolean {
  if (busy || rendering || !states?.length || (!kinds.jpegs && !kinds.pdf)) return false
  if (states.some((state) => !['ready', 'todo', 'stale'].includes(state))) return false
  return kinds.jpegs || states.every((state) => state === 'ready')
}

/**
 * Why Export can't start, as a sentence for the panel, or null when it can or is already running. `failed`: why the
 * last check of the sheets and photos stopped, when it did.
 */
export function exportHold(
  states: readonly string[] | null,
  kinds: { jpegs: boolean; pdf: boolean },
  busy = false,
  rendering = false,
  failed: string | null = null,
): string | null {
  if (busy || canDeliver(states, kinds, busy, rendering)) return null
  if (rendering) return 'Export unlocks when the render finishes.'
  if (!states) return failed ? `Couldn’t check the sheets and photos: ${failed}` : 'Checking every sheet and photo…'
  if (!states.length) return 'This album has no spreads yet.'
  if (!kinds.jpegs && !kinds.pdf) return 'Choose the JPEGs, the PDF or both.'
  if (states.includes('nosheet'))
    return 'Export unlocks when every spread has a sheet in this folder. Use Render at the top of this page.'
  if (states.includes('blocked')) return 'Export unlocks when the spreads listed here are fixed.'
  if (!kinds.jpegs && states.some((state) => state === 'todo' || state === 'stale'))
    return 'The PDF is made from the JPEGs, so include them.'
  return 'Export unlocks when every spread is ready.'
}

/** What choosing another output folder leaves behind, or null when nothing is: sheets stay where they were rendered. */
export function folderChangeNote(spreads: readonly { state: string; edited?: boolean }[]): string | null {
  const rendered = spreads.filter((sp) => sp.state === 'current' || sp.state === 'stale')
  if (!rendered.length) return null
  const edited = rendered.filter((sp) => sp.edited).length
  const one = rendered.length === 1
  const stay = one
    ? 'The sheet rendered here stays in this folder. Export locks until it’s rendered again in the new one.'
    : `The ${rendered.length} sheets rendered here stay in this folder. ` +
      'Export locks until they’re rendered again in the new one.'
  if (!edited) return stay
  return `${stay} Rendering again won’t bring back ${one ? 'its hand edits' : `the hand edits in ${edited} of them`}.`
}
