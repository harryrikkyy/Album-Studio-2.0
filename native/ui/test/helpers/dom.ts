// dom.ts — the browser stand-in for view tests: the happy-dom window, the fake shell, Testing
// Library, and an axe-core check that fails on serious or critical accessibility violations.
import { appendFileSync } from 'node:fs'
import { basename } from 'node:path'
import './window'
import { inflight } from './shell'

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

/**
 * Let work in flight finish: wait `ms`, then until the shell has answered every request and the page has stopped
 * changing, so a slow machine and a fast one reach the same state. A request that is held open on purpose (a test
 * that releases it later) is not waited for beyond two seconds.
 * When SNAP_OUT names a folder, the page is appended to a file there (one per test file) after each wait: a
 * refactor that must not change what the interface draws is checked by running the suite before and after
 * and comparing the folders.
 */
export const settle = async (ms = 0) => {
  await new Promise((r) => setTimeout(r, ms))
  // The interface debounces its plan refresh by 250 ms, so a recorded page has to stay quiet longer than that.
  const [step, quietNeeded] = process.env.SNAP_OUT ? [60, 6] : [15, 3]
  let html = ''
  for (let quiet = 0, tries = 0; quiet < quietNeeded && tries < 2000 / step; tries++) {
    await new Promise((r) => setTimeout(r, step))
    const now = document.body.innerHTML
    quiet = now === html && inflight.count === 0 ? quiet + 1 : 0
    html = now
  }
  if (process.env.SNAP_OUT)
    appendFileSync(`${process.env.SNAP_OUT}/${basename(process.argv[1] ?? 'run')}.html`, `<!--snapshot-->\n${html}\n`)
}

/** Wait until `check` stops throwing (and returns not false), up to `ms`; then run it once more to report. */
export async function until(check: () => unknown, ms = 3000) {
  const end = Date.now() + ms
  for (;;) {
    try {
      if (check() !== false) return
    } catch (error) {
      if (Date.now() > end) throw error
    }
    if (Date.now() > end) {
      if (check() === false) throw new Error('until(): the check kept returning false')
      return
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}
