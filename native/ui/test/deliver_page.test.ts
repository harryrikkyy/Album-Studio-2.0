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
        "export { loadExportPlan } from './src/exporting'",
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
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let nextTimer = 1
  const later = (fn: () => void, ms = 0) => {
    timers.set(nextTimer, { fn, ms })
    return nextTimer++
  }
  const forget = (id: number) => void timers.delete(id)
  const context = vm.createContext({
    module: { exports: {} },
    exports: {},
    console,
    TextEncoder,
    window: {
      ipc: { postMessage: (message: string) => sent.push(JSON.parse(message)) },
      setTimeout: later,
      clearTimeout: forget,
    },
    setTimeout: later,
    clearTimeout: forget,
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
    /** Everything inside the first element with this class, as drawn now. */
    part(className: string): Node[] {
      const nodes: Node[] | null = page.render(() => {
        for (const node of walk(page.Deliver()))
          if (node.props.class === className) return [...walk(node.props.children)]
        return null
      })
      assert.ok(nodes, `nothing on the page has the class ${className}`)
      return nodes
    },
    /** An event from the helper. */
    event(name: string, data: unknown) {
      vm.runInContext(`window.__asEvent(${JSON.stringify({ event: name, data })})`, context)
    },
    /** The text of the first element with this class, as drawn now. */
    shows(className: string): string {
      const nodes: Node[] = page.render(() => [...walk(page.Deliver())])
      const found = nodes.find((node) => node.props.class === className)
      assert.ok(found, `nothing on the page has the class ${className}`)
      return text(found.props.children)
    },
    asked: (method: string) => sent.filter((m) => m.method === method).map((m) => m.params),
    /** The helper's answer to the last request for `method`. */
    reply(method: string, answer: { ok: true; result: unknown } | { ok: false; error: string }) {
      const request = sent.filter((m) => m.method === method).at(-1)
      assert.ok(request, `nothing asked for ${method}`)
      vm.runInContext(`window.__asReply(${JSON.stringify({ id: request.id, ...answer })})`, context)
    },
    checkExport: () => page.loadExportPlan(),
    /** Runs the short waits that are due: the check's 100 ms pause, not the bridge's request time limits. */
    time() {
      for (const [id, timer] of [...timers])
        if (timer.ms < 1000) {
          timers.delete(id)
          timer.fn()
        }
    },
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

const settled = () => new Promise((done) => setImmediate(done))

test('a failed export check says why, and Check again asks again', async () => {
  const page = await deliverPage()
  const error = `ENOENT: no such file or directory, mkdir '${SHEETS}'`
  page.open(SHEETS)
  page.plan(null, error)
  page.checkExport()
  page.time()
  page.reply('export.plan', { ok: false, error })
  await settled()
  assert.equal(page.shows('export-state'), `Couldn’t check the sheets and photos: ${error} Check again`)
  ;(page.find('Check again').props.onClick as () => void)()
  assert.equal(page.shows('export-state'), 'Checking every sheet and photo…')
  page.time()
  assert.equal(page.asked('export.plan').length, 2)
})

const PATHS = {
  cache: `${SHEETS}/.album-studio/export-cache.json`,
  sheets: SHEETS,
  high: '/Volumes/Prints/JPEG-High-Res',
  low: '/Volumes/Prints/JPEG-Low-Res',
  pdf: '/Volumes/Prints/Wedding - Low Res.pdf',
}
const STARTED = { jobId: 'job-1', total: 3, missingSheets: [], paths: PATHS }
/** The export's bar and its line under it, as drawn now. */
function counter(page: Awaited<ReturnType<typeof deliverPage>>): [unknown, string] {
  const run = page.part('export-run')
  const bar = run.find((node) => node.props['aria-label'] === 'Sheets exported')
  const line = run.find((node) => node.props.class === 'job__line')
  assert.ok(bar && line)
  return [bar.props['aria-valuenow'], text(line.props.children)]
}

test('after a failed or stopped export the counter shows the sheets written, not the ones made', async () => {
  for (const ending of [
    { failed: 1, cancelled: false, results: [{ n: 3, state: 'failed', error: 'The disk is full.' }] },
    { failed: 0, cancelled: true, results: [] },
  ]) {
    const page = await deliverPage()
    page.open(SHEETS)
    page.event('export.started', STARTED)
    for (const n of [1, 2]) page.event('export.progress', { jobId: 'job-1', total: 3, state: 'prepared', n, index: n })
    assert.equal(counter(page)[0], 2, 'while it runs, a sheet counts when it is made')
    page.event('export.finished', { ...STARTED, done: 0, skipped: 0, ms: 9000, pdf: null, ...ending })
    assert.deepEqual(counter(page), [0, '0 of 3 · 9 s'], JSON.stringify(ending))
  }
})

test('a finished export counts the sheets it wrote and the ones already up to date', async () => {
  const page = await deliverPage()
  page.open(SHEETS)
  page.event('export.started', STARTED)
  page.event('export.progress', { jobId: 'job-1', total: 3, state: 'skipped', n: 1, index: 1 })
  for (const n of [2, 3]) page.event('export.progress', { jobId: 'job-1', total: 3, state: 'prepared', n, index: n })
  page.event('export.finished', {
    ...STARTED,
    done: 2,
    skipped: 1,
    failed: 0,
    cancelled: false,
    ms: 18000,
    pdf: null,
    results: [
      { n: 1, state: 'skipped' },
      { n: 2, state: 'done' },
      { n: 3, state: 'done' },
    ],
  })
  assert.deepEqual(counter(page), [3, '3 of 3 · 18 s'])
})
