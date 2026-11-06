import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Deliver drawn by the real interface code. The hooks keep their state by call order, as Preact's do, and run no
// effects (so the page asks for no plans of its own); the helper's side of the bridge is in the test's hands.
const HOOKS = `
let slots = [], at = 0
export function useState(init) {
  const k = at++
  if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init
  return [slots[k], (v) => { slots[k] = typeof v === 'function' ? v(slots[k]) : v }]
}
export function useRef(current) { const k = at++; if (!(k in slots)) slots[k] = { current }; return slots[k] }
export function useMemo(make) { const k = at++; if (!(k in slots)) slots[k] = make(); return slots[k] }
export function useId() { return 'id' + at++ }
export function useContext(context) { at++; return context.__ }
export function useEffect() { at++ }
export function useLayoutEffect() { at++ }
export function render(draw) { at = 0; return draw() }
`

interface Node {
  type: unknown
  props: Record<string, unknown> & { children?: unknown }
}
const isNode = (x: unknown): x is Node => !!x && typeof x === 'object' && 'type' in x && 'props' in x
const draw = (node: Node): unknown => (node.type as (props: unknown) => unknown)(node.props)

/** Every element and component the tree holds, each component drawn in place. */
function* walk(x: unknown): Generator<Node> {
  if (Array.isArray(x)) for (const item of x) yield* walk(item)
  else if (isNode(x)) {
    yield x
    yield* walk(typeof x.type === 'function' ? draw(x) : x.props.children)
  }
}

/** The text a part of the page shows. */
function text(x: unknown): string {
  if (typeof x === 'string' || typeof x === 'number') return String(x)
  if (Array.isArray(x)) return x.map(text).join('')
  if (!isNode(x)) return ''
  return text(typeof x.type === 'function' ? draw(x) : x.props.children)
}

async function deliverPage() {
  const bundle = await build({
    stdin: {
      contents: [
        "export { Deliver } from './src/places/Deliver'",
        "export { album } from './src/state'",
        "export { plan, planError } from './src/render'",
        "export { render } from 'preact/hooks'",
      ].join('\n'),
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
  const sent: { id: number; method: string; params: Record<string, unknown> }[] = []
  const later = () => 0
  const context = vm.createContext({
    module: { exports: {} },
    exports: {},
    console,
    TextEncoder,
    window: {
      ipc: { postMessage: (message: string) => sent.push(JSON.parse(message)) },
      setTimeout: later,
      clearTimeout() {},
    },
    setTimeout: later,
    clearTimeout() {},
  })
  vm.runInContext(source, context)
  const page = context.module.exports
  return {
    open(outputFolder: string | null) {
      page.album.value = {
        file: '/albums/Wedding/project.json',
        name: 'Wedding',
        outputFolder,
        path: '/albums/Wedding',
        photoFolders: [],
        photos: {},
        pool: [],
        spreads: [],
        templates: 0,
      }
    },
    /** The render plan as it stands: still being checked (both null), failed (an error), or made. */
    plan(made: { outputFolder: string; spreads: unknown[] } | null, error: string | null = null) {
      page.plan.value = made
      page.planError.value = error
    },
    /** The element showing `label`, as drawn now. */
    find(label: string): Node {
      const nodes: Node[] = page.render(() => [...walk(page.Deliver())])
      const found = nodes.find((node) => typeof node.type === 'string' && text(node.props.children) === label)
      assert.ok(found, `nothing on the page shows ${label}`)
      return found
    },
    asked: (method: string) => sent.filter((m) => m.method === method).map((m) => m.params),
  }
}

const SHEETS = '/Volumes/Prints/Wedding sheets'

test('Change… stays open when the render plan failed, and the picker opens at the album’s folder', async () => {
  const page = await deliverPage()
  page.open(SHEETS)
  for (const error of [
    `ENOENT: no such file or directory, mkdir '${SHEETS}'`,
    'This print-sheet folder belongs to another album — choose a separate print-sheet folder for this project.',
  ]) {
    page.plan(null, error)
    const change = page.find('Change…')
    assert.equal(change.props.disabled, false, error)
    ;(change.props.onClick as () => void)()
  }
  assert.deepEqual(page.asked('dialog.pickFolder'), [
    { title: 'Where print sheets are saved', directory: SHEETS },
    { title: 'Where print sheets are saved', directory: SHEETS },
  ])
})

test('Change… waits while the render plan is checked, so the note on sheets left behind is never skipped', async () => {
  const page = await deliverPage()
  page.open(SHEETS)
  page.plan(null)
  assert.equal(page.find('Change…').props.disabled, true)
  page.plan({ outputFolder: '/Volumes/Prints/Planned', spreads: [] })
  const change = page.find('Change…')
  assert.equal(change.props.disabled, false)
  ;(change.props.onClick as () => void)()
  assert.deepEqual(page.asked('dialog.pickFolder'), [
    { title: 'Where print sheets are saved', directory: '/Volumes/Prints/Planned' },
  ])
})
