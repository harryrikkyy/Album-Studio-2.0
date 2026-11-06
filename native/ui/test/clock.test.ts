import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Hooks that keep their state between renders by call order, as Preact's do. Effects never run,
// so no second passes: what a render returns is what the first frame of a new job shows.
const HOOKS = `
let slots = [], at = 0
export function useState(init) {
  const k = at++
  if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init
  return [slots[k], (v) => { slots[k] = typeof v === 'function' ? v(slots[k]) : v }]
}
export function useEffect() { at++ }
export function render(draw) { at = 0; return draw() }
`

async function clock() {
  const bundle = await build({
    stdin: {
      contents: "export { useClock } from './src/clock'; export { render } from 'preact/hooks'",
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    plugins: [
      {
        name: 'hooks',
        setup(b) {
          b.onResolve({ filter: /^preact\/hooks$/ }, () => ({ path: 'hooks', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: HOOKS, loader: 'js' }))
        },
      },
    ],
  })
  const source = bundle.outputFiles[0]?.text
  assert.ok(source)
  const context = vm.createContext({ module: { exports: {} }, exports: {}, window: {} })
  vm.runInContext(source, context)
  return {
    at: (ms: number) => vm.runInContext(`Date.now = () => ${ms}`, context),
    draw: (on: boolean): number =>
      vm.runInContext(`module.exports.render(() => module.exports.useClock(${on}))`, context),
  }
}

test('a job that starts long after the page was drawn reads its own time, not a time before it began', async () => {
  const page = await clock()
  page.at(1_000)
  assert.equal(page.draw(false), 1_000)
  page.at(40_000) // Export pressed 39 s later: its elapsed line is drawn at once
  assert.equal(page.draw(true), 40_000, 'an older time shows the job as −39 s old')
})

test('a clock reads the time on every draw, between its ticks too', async () => {
  const page = await clock()
  page.at(5_000)
  page.draw(true)
  page.at(5_400)
  assert.equal(page.draw(true), 5_400)
})
