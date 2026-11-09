import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// The real interface code in a window of its own, with the clock and the helper in the test's hands.
async function workflow() {
  const bundle = await build({
    stdin: {
      contents:
        "export { loadExportPlan, exportPlanSig, exportSettings } from './src/exporting'; export { album " +
        "} from './src/state'",
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const source = bundle.outputFiles[0]?.text
  assert.ok(source)
  const sent: { method: string; params: { album: string; ppi: number } }[] = []
  const timers = new Map<number, () => void>()
  let nextTimer = 1
  const later = (fn: () => void) => {
    timers.set(nextTimer, fn)
    return nextTimer++
  }
  const context = vm.createContext({
    module: { exports: {} },
    exports: {},
    console,
    TextEncoder,
    window: {
      ipc: { postMessage: (text: string) => sent.push(JSON.parse(text)) },
      setTimeout: later,
      clearTimeout: (id: number) => timers.delete(id),
    },
    setTimeout: later,
    clearTimeout: (id: number) => timers.delete(id),
  })
  vm.runInContext(source, context)
  const run = (code: string) => vm.runInContext(code, context)
  return {
    open: (path: string) => run(`module.exports.album.value = ${JSON.stringify({ path, spreads: [] })}`),
    close: () => run('module.exports.album.value = null'),
    ask: () => run('module.exports.loadExportPlan()'),
    settings: (ppi: number) =>
      run(`module.exports.exportSettings.value = { size: 'print', heightInches: 12, ppi: ${ppi} }`),
    planned: () => run('module.exports.exportPlanSig.value = {}'),
    checking: () => run('module.exports.exportPlanSig.value === null') as boolean,
    time() {
      const due = [...timers.values()]
      timers.clear()
      for (const fn of due) fn()
    },
    plans: () => sent.filter((m) => m.method === 'export.plan').map((m) => m.params),
  }
}

test('asks that come together share one check', async () => {
  const w = await workflow()
  w.open('/albums/One')
  w.time()
  const before = w.plans().length
  w.ask()
  w.ask()
  w.ask()
  assert.equal(w.plans().length, before, 'nothing goes out until the asking stops')
  w.time()
  assert.equal(w.plans().length, before + 1)
})

test('an ask after the check has gone out is a new check', async () => {
  const w = await workflow()
  w.open('/albums/One')
  w.ask()
  w.time()
  const before = w.plans().length
  w.ask()
  w.time()
  assert.equal(w.plans().length, before + 1)
})

test('the check uses the album and settings at the moment it goes out', async () => {
  const w = await workflow()
  w.open('/albums/One')
  w.ask()
  w.settings(600)
  w.open('/albums/Two')
  w.ask()
  w.time()
  const last = w.plans().at(-1)
  assert.equal(last?.album, '/albums/Two')
  assert.equal(last?.ppi, 600)
})

test('an album closed before the check goes out needs no check', async () => {
  const w = await workflow()
  w.open('/albums/One')
  w.time()
  const before = w.plans().length
  w.ask()
  w.close()
  w.time()
  assert.equal(w.plans().length, before)
})

test('with no album open, an ask checks nothing and fails nothing', async (t) => {
  const failures: unknown[] = []
  const note = (reason: unknown) => failures.push(reason)
  process.on('unhandledRejection', note)
  t.after(() => process.off('unhandledRejection', note))
  const w = await workflow()
  w.ask()
  w.time()
  await new Promise(setImmediate)
  assert.equal(w.plans().length, 0)
  assert.deepEqual(failures, [])
})

test('the panel shows it is checking from the moment it is asked', async () => {
  const w = await workflow()
  w.open('/albums/One')
  w.planned()
  assert.equal(w.checking(), false)
  w.ask()
  assert.equal(w.checking(), true)
})
