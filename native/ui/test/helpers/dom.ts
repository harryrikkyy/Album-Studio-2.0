// dom.ts — the browser stand-in for view tests: the happy-dom window, the fake shell, Testing
// Library, and an axe-core check that fails on serious or critical accessibility violations.
import './window'
import './shell'

export const { render, screen, fireEvent, cleanup, within } = await import('@testing-library/preact')

/** Serious and critical axe-core violations under `container`, one readable line each. */
export async function seriousViolations(container: HTMLElement = document.body): Promise<string[]> {
  const axe = (await import('axe-core')).default
  const result = await axe.run(container, {
    // happy-dom computes no layout, so the colour rule would only report noise; contrast is
    // covered by test/contrast.test.ts, which reads the style sheets directly.
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  })
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)
}

export { answer, emit, eventExample, albumFixture, requests, resetShell } from './shell'

/** Let queued promise work and timers settle: one macrotask is enough for the fake shell's replies. */
export const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms))
