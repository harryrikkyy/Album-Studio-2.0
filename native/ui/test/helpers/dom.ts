// dom.ts — the browser stand-in for view tests: a happy-dom window installed as the globals,
// and an axe-core check that fails on serious or critical accessibility violations.
import { Window } from 'happy-dom'

const win = new Window({ url: 'http://localhost/', width: 1280, height: 800 })
const source = win as unknown as Record<string, unknown>
for (const key of [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLDialogElement',
  'Element',
  'Node',
  'Event',
  'KeyboardEvent',
  'MouseEvent',
  'MutationObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'SVGElement',
  'DocumentFragment',
  'CustomEvent',
  'FocusEvent',
  'ResizeObserver',
]) {
  const value = key === 'window' ? win : source[key]
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
// happy-dom's dialog may lack showModal/close: flip `open` and fire `close` as a browser does.
const dialogProto = win.HTMLDialogElement.prototype as unknown as Record<string, unknown>
if (!dialogProto.showModal) {
  dialogProto.showModal = function (this: HTMLElement) {
    this.setAttribute('open', '')
  }
  dialogProto.close = function (this: HTMLElement) {
    this.removeAttribute('open')
    this.dispatchEvent(new win.Event('close') as unknown as Event)
  }
}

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
