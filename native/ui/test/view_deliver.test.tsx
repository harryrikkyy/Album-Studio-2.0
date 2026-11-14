import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import {
  albumFixture,
  answer,
  cleanup,
  emit,
  eventExample,
  fireEvent,
  render,
  requests,
  resetShell,
  screen,
  seriousViolations,
  settle,
  until,
} from './helpers/dom'

const state = await import('../src/state')
const renderer = await import('../src/render')
const exp = await import('../src/exporting')
const { Deliver } = await import('../src/places/Deliver')

afterEach(async () => {
  cleanup()
  await settle(5)
  resetShell()
  localStorage.clear()
  state.album.value = null
  state.toasts.value = []
  renderer.job.value = null
  renderer.plan.value = null
  exp.exportJob.value = null
  exp.exportPlanSig.value = null
  exp.exportKinds.value = { jpegs: true, pdf: true }
  exp.exportSettings.value = { size: 'print', heightInches: 12, ppi: 300 }
})

type Entry = { n: number; id: string; state: string; edited?: boolean; reason?: string; unsupported?: string[] }
const renderPlan = (spreads: Entry[], over: Record<string, unknown> = {}) =>
  answer('render.plan', { outputFolder: '/out', running: { running: false }, spreads, ...over })
const exportPlan = (states: string[], over: Record<string, unknown> = {}) =>
  answer('export.plan', {
    paths: { sheets: '/out', high: '/out/H', low: '/out/L', pdf: '/out/Album.pdf', cache: '/out/c.json' },
    settings: { size: 'print', heightInches: 12, ppi: 300, highQuality: 95, lowQuality: 75 },
    spreads: states.map((s, i) => ({
      n: i + 1,
      id: `spread_fixture_${i}`,
      psd: `/out/00${i + 1}.psd`,
      stamp: '1',
      state: s,
      ...(s === 'blocked' ? { reason: 'Sheet 3 is unreadable.' } : {}),
    })),
    preflight: { errors: [], warnings: [], info: [] },
    pdf: null,
    running: { running: false },
    ...over,
  })
const open = async (spreads = 4) => {
  state.album.value = albumFixture(12, spreads)
  render(<Deliver />)
  await until(() => assert.ok(screen.getByRole('list', { name: 'Spreads' })))
  await settle(120)
}
const text = () => document.body.textContent!

test('Deliver: sheets show what needs rendering, and Render starts exactly those', async () => {
  renderPlan([
    { n: 1, id: 'a', state: 'current' },
    { n: 2, id: 'b', state: 'missing' },
    { n: 3, id: 'c', state: 'stale' },
    { n: 4, id: 'd', state: 'blocked', reason: 'Its template is missing.' },
  ])
  exportPlan(['ready', 'todo', 'stale', 'blocked'])
  await open(4)
  await until(() => assert.match(text(), /Render 2 sheets/))
  assert.match(text(), /Up to date/)
  assert.match(text(), /Not rendered/)
  assert.match(text(), /Changed since render/)
  assert.match(text(), /Its template is missing\./)
  const sheets = screen.getByRole('list', { name: 'Spreads' }).querySelectorAll('button')
  assert.equal(sheets[3]!.disabled, true, 'a blocked spread can’t be chosen')
  assert.equal(sheets[0]!.querySelector('.sheet__jpeg') !== null, true, 'a spread ready to export says so')
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(screen.getByRole('button', { name: 'Render 2 sheets' }))
  await settle(10)
  const start = requests.find((r) => r.method === 'render.start')!
  assert.deepEqual(start.params.spreads, [2, 3])
  assert.equal(start.params.force, false)
})

test('Deliver: choosing sheets renders just those; hand edits are named and need the user’s choice', async () => {
  renderPlan([
    { n: 1, id: 'a', state: 'current', edited: true },
    { n: 2, id: 'b', state: 'stale', edited: true },
    { n: 3, id: 'c', state: 'current' },
  ])
  exportPlan(['ready', 'ready', 'ready'])
  await open(3)
  assert.match(text(), /Edited in the editor/)
  assert.match(text(), /Edited · plan changed/)
  const sheets = () => screen.getByRole('list', { name: 'Spreads' }).querySelectorAll('button')
  fireEvent.click(sheets()[0]!)
  fireEvent.click(sheets()[1]!)
  assert.match(text(), /Replaces the hand edits in spreads 1, 2/)
  assert.ok(screen.getByRole('button', { name: 'Render 2 spreads' }))
  fireEvent.click(sheets()[1]!)
  assert.match(text(), /Replaces the hand edits in spread 1/)
  fireEvent.click(screen.getByRole('button', { name: 'Render 1 spread' }))
  await settle(10)
  const start = requests.filter((r) => r.method === 'render.start').at(-1)!
  assert.deepEqual([start.params.spreads, start.params.force, start.params.overwriteEdited], [[1], true, true])
  fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
  assert.ok(screen.getByRole('button', { name: 'Render all again' }))
  assert.equal(
    screen.getByRole('button', { name: 'Render all again' }).getAttribute('title')!.includes('2 sheets edited'),
    true,
  )
})

test('Deliver: a render in progress shows its counts, the spread being built, and what failed', async () => {
  renderPlan([{ n: 1, id: 'a', state: 'missing' }])
  exportPlan(['nosheet'])
  await open(1)
  emit('render.started', eventExample('render.started', { jobId: 'r9', total: 3 }))
  emit('render.progress', { jobId: 'r9', total: 3, n: 1, state: 'preparing' })
  await settle(10)
  assert.match(text(), /Rendering sheets/)
  assert.match(text(), /Spread 1 · Preparing photos/)
  assert.ok(screen.getByRole('progressbar', { name: 'Sheets handled' }))
  emit('render.progress', {
    jobId: 'r9',
    total: 3,
    n: 1,
    state: 'done',
    index: 1,
    ms: 2000,
    warnings: ['Font substituted.'],
  })
  emit('render.progress', { jobId: 'r9', total: 3, n: 2, state: 'failed', index: 2, ms: 10, error: 'Out of memory.' })
  await settle(10)
  assert.match(text(), /about .* left/)
  assert.match(text(), /Spread 2 failed: Out of memory\./)
  assert.match(text(), /Spread 1: Font substituted\./)
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'render.cancel' && r.params.jobId === 'r9'))
  emit(
    'render.finished',
    eventExample('render.finished', {
      jobId: 'r9',
      total: 3,
      done: 1,
      skipped: 0,
      failed: 1,
      cancelled: true,
      ms: 4100,
      finishingError: undefined,
      warnings: undefined,
      results: [
        { n: 1, state: 'done', ms: 2000, committed: true, path: '/out/001.psd' },
        { n: 2, state: 'failed', error: 'Out of memory.' },
      ],
    }),
  )
  await settle(10)
  assert.match(text(), /Render stopped/)
  assert.doesNotMatch(text(), /Every sheet built cleanly/)
  assert.equal(screen.queryByRole('button', { name: 'Stop' }), null)
})

test('Deliver: a clean render says so, and a finished render asks for a fresh export plan', async () => {
  renderPlan([{ n: 1, id: 'a', state: 'missing' }])
  exportPlan(['nosheet'])
  await open(1)
  emit('render.started', eventExample('render.started', { jobId: 'r1', total: 1 }))
  emit(
    'render.finished',
    eventExample('render.finished', {
      jobId: 'r1',
      total: 1,
      done: 1,
      skipped: 0,
      failed: 0,
      cancelled: false,
      ms: 900,
      finishingError: undefined,
      warnings: undefined,
      results: [{ n: 1, state: 'done', ms: 900, committed: true, path: '/out/001.psd' }],
    }),
  )
  await until(() => assert.match(text(), /Every sheet built cleanly/))
  assert.match(text(), /Sheets rendered/)
  await until(() => assert.ok(requests.filter((r) => r.method === 'export.plan').length >= 2))
})

test('Deliver: the export panel follows the plan — what is ready, to make, missing or blocked', async () => {
  renderPlan([
    { n: 1, id: 'a', state: 'current' },
    { n: 2, id: 'b', state: 'current' },
    { n: 3, id: 'c', state: 'current' },
    { n: 4, id: 'd', state: 'current' },
    { n: 5, id: 'e', state: 'current' },
  ])
  exportPlan(['ready', 'todo', 'stale', 'nosheet', 'blocked'], {
    preflight: { errors: [], warnings: [{ code: 'DPI', message: 'Spread 2 is below 150 ppi.' }], info: [] },
  })
  await open(5)
  await until(() => assert.match(text(), /1 spread exported/))
  assert.match(text(), /2 spreads to export \(1 changed\)/)
  assert.match(text(), /1 spread not rendered in this folder/)
  assert.match(text(), /1 spread needs attention before delivery/)
  assert.match(text(), /Sheet 3 is unreadable\./)
  assert.match(text(), /Spread 2 is below 150 ppi\./)
  assert.match(text(), /“Album.pdf”/)
  assert.ok(screen.getByRole('button', { name: 'Export all again' }))
  assert.deepEqual(await seriousViolations(), [])
})

test('Deliver: export choices — JPEG sizes, the PDF, and a plan that cannot be read', async () => {
  renderPlan([{ n: 1, id: 'a', state: 'current' }])
  exportPlan(['todo'])
  await open(1)
  await until(() => assert.match(text(), /3,600 px tall/))
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Print height in inches' }), { target: { value: '10' } })
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Resolution in pixels per inch' }), {
    target: { value: '200' },
  })
  await settle(150)
  assert.match(text(), /2,000 px tall/)
  fireEvent.click(
    screen
      .getAllByRole('radio')
      .find((r) => (r as HTMLInputElement).name === 'export-size' && !(r as HTMLInputElement).checked)!,
  )
  assert.equal(exp.exportSettings.value.size, 'original')
  fireEvent.click(screen.getByRole('checkbox', { name: /Print and review JPEGs/ }))
  assert.equal(exp.exportKinds.value.jpegs, false)
  fireEvent.click(screen.getByRole('checkbox', { name: /Client PDF/ }))
  assert.equal(exp.exportKinds.value.pdf, false)
  assert.equal(
    (screen.getByRole('button', { name: /^Export/ }) as HTMLButtonElement).disabled,
    true,
    'nothing chosen to export',
  )
  fireEvent.click(screen.getByRole('checkbox', { name: /Client PDF/ }))
  await until(() => assert.match(text(), /The PDF is made from the JPEGs, so include them\./), 3000)
  assert.equal((screen.getByRole('button', { name: /^Export/ }) as HTMLButtonElement).disabled, true)
  fireEvent.click(screen.getByRole('checkbox', { name: /Print and review JPEGs/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Export/ }))
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'export.start' && r.params.pdf === true && r.params.jpegs === true))
  cleanup()
  answer('export.plan', () => {
    throw new Error('The output folder is not available.')
  })
  state.album.value = albumFixture(12, 1)
  exp.exportPlanSig.value = null
  render(<Deliver />)
  await until(() => assert.match(text(), /Check again/))
  assert.match(text(), /Checking…|not available/)
  assert.ok(screen.getByRole('button', { name: 'Check again' }))
})

test('Deliver: an export run shows its progress, a PDF phase, failures and a finished summary', async () => {
  renderPlan([{ n: 1, id: 'a', state: 'current' }])
  exportPlan(['todo'])
  await open(1)
  const paths = { sheets: '/out', high: '/out/H', low: '/out/L', pdf: '/out/Album.pdf', cache: '/out/c.json' }
  emit('export.started', { jobId: 'e1', total: 2, paths, missingSheets: [] })
  emit('export.progress', { jobId: 'e1', total: 2, state: 'exporting', n: 1 })
  await settle(10)
  assert.match(text(), /of 2 · spread 1/)
  assert.ok(screen.getByRole('progressbar', { name: 'Sheets exported' }))
  assert.equal(screen.queryByRole('checkbox', { name: /Client PDF/ })!.hasAttribute('disabled'), true)
  emit('export.progress', { jobId: 'e1', total: 2, state: 'failed', n: 2, index: 1, error: 'Bad sheet.' })
  emit('export.progress', { jobId: 'e1', total: 2, state: 'pdf', pages: 2 })
  await settle(10)
  assert.match(text(), /Writing the PDF…/)
  assert.match(text(), /Spread 2: Bad sheet\./)
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'export.cancel'))
  emit(
    'export.finished',
    eventExample('export.finished', {
      jobId: 'e1',
      total: 2,
      done: 1,
      skipped: 0,
      failed: 1,
      cancelled: false,
      ms: 3000,
      paths,
      finishingError: undefined,
      warnings: undefined,
      results: [{ n: 1, state: 'done' }],
      pdf: { pages: 1, path: '/out/Album.pdf', error: 'The PDF is incomplete.' },
    }),
  )
  await settle(20)
  assert.match(text(), /The PDF is incomplete\./)
  assert.match(text(), /of 2/)
})

test('Deliver: the output folder — show it, change it with a note about sheets left behind, or keep it', async () => {
  renderPlan([
    { n: 1, id: 'a', state: 'current' },
    { n: 2, id: 'b', state: 'current' },
  ])
  exportPlan(['ready', 'ready'])
  await open(2)
  fireEvent.click(screen.getByTitle(/show in Finder/))
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'shell.reveal' && r.params.path === '/out'))
  answer('dialog.pickFolder', '/out')
  fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
  await settle(20)
  assert.equal(screen.queryByText('Use this folder'), null, 'the same folder changes nothing')
  answer('dialog.pickFolder', '/elsewhere')
  fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
  await settle(20)
  assert.ok(screen.getByRole('button', { name: 'Use this folder' }))
  fireEvent.click(screen.getByRole('button', { name: 'Keep the current folder' }))
  assert.equal(screen.queryByRole('button', { name: 'Use this folder' }), null)
  fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
  await settle(20)
  fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }))
  await settle(30)
  assert.ok(requests.some((r) => JSON.stringify(r.params).includes('setOutputFolder')))
  answer('dialog.pickFolder', () => {
    throw new Error('The picker failed.')
  })
  fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
  await settle(20)
  assert.match(state.toasts.value.at(-1)!.text, /picker failed/)
})

test('Deliver: a plan that cannot be read is shown, and the folder can still be changed', async () => {
  answer('render.plan', () => {
    throw new Error('The album drive is disconnected.')
  })
  exportPlan(['todo'])
  await open(2)
  await until(() => assert.match(screen.getByRole('alert').textContent!, /disconnected/))
  assert.equal((screen.getByRole('button', { name: 'Change…' }) as HTMLButtonElement).disabled, false)
})

test('Deliver: plain Render leaves hand-edited sheets alone; a repeated warning is listed once', async () => {
  renderPlan([
    { n: 1, id: 'a', state: 'stale', edited: true },
    { n: 2, id: 'b', state: 'missing' },
  ])
  exportPlan(['todo', 'todo'])
  await open(2)
  fireEvent.click(screen.getByRole('button', { name: 'Render 1 sheet' }))
  await settle(10)
  assert.deepEqual(requests.find((r) => r.method === 'render.start')!.params.spreads, [2])
  const paths = { sheets: '/out', high: '/out/H', low: '/out/L', pdf: '/out/A.pdf', cache: '/out/c.json' }
  emit('export.started', { jobId: 'e1', total: 1, paths, missingSheets: [] })
  emit('export.progress', { jobId: 'e1', total: 1, state: 'warning', error: 'Disk is nearly full.' })
  emit(
    'export.finished',
    eventExample('export.finished', {
      jobId: 'e1',
      total: 1,
      done: 1,
      skipped: 0,
      failed: 0,
      ms: 5,
      paths,
      finishingError: 'Disk is nearly full.',
      warnings: ['Disk is nearly full.'],
      results: [{ n: 1, state: 'done' }],
    }),
  )
  await settle(20)
  assert.equal(document.body.textContent!.split('Disk is nearly full.').length - 1, 1)
})

test('Deliver: an unchanged sheet becomes up to date mid-render and stops being the one in progress', async () => {
  renderPlan([
    { n: 1, id: 'a', state: 'missing' },
    { n: 2, id: 'b', state: 'missing' },
  ])
  exportPlan(['nosheet', 'nosheet'])
  await open(2)
  emit('render.started', eventExample('render.started', { jobId: 'r2', total: 2 }))
  emit('render.progress', { jobId: 'r2', total: 2, n: 1, state: 'building' })
  await settle(10)
  assert.match(text(), /Spread 1 · Building in PhotoCraft/)
  emit('render.progress', { jobId: 'r2', total: 2, n: 1, state: 'skipped', index: 1 })
  await settle(10)
  assert.doesNotMatch(text(), /Spread 1 · /, 'a settled sheet is no longer the one being built')
  assert.equal(renderer.plan.value!.spreads.find((p) => p.n === 1)!.state, 'current')
})
