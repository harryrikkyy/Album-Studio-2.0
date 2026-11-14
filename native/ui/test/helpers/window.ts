// window.ts — installs a happy-dom window as the globals. Imported first by dom.ts and shell.ts.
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
  'localStorage',
  'location',
  'history',
  'ErrorEvent',
  'DragEvent',
  'PointerEvent',
  'sessionStorage',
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

// Browser APIs happy-dom doesn't provide, stubbed as an idle browser would answer.
const g = globalThis as unknown as Record<string, unknown>
g.matchMedia ??= (query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  onchange: null,
  dispatchEvent: () => false,
})
;(win as unknown as Record<string, unknown>).matchMedia = g.matchMedia
// happy-dom lays nothing out: give every element a screen-like size, and let a ResizeObserver report it once.
for (const prop of ['clientWidth', 'offsetWidth'])
  Object.defineProperty(win.HTMLElement.prototype, prop, { get: () => 1000, configurable: true })
for (const prop of ['clientHeight', 'offsetHeight'])
  Object.defineProperty(win.HTMLElement.prototype, prop, { get: () => 400, configurable: true })
class SizedObserver {
  constructor(private readonly callback: (entries: unknown[]) => void) {}
  observe() {
    queueMicrotask(() => this.callback([]))
  }
  unobserve() {}
  disconnect() {}
}
class IdleObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
}
g.IntersectionObserver ??= IdleObserver
g.ResizeObserver = SizedObserver
