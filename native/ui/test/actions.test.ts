import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import { albumFixture, answer, emit, requests, resetShell, settle } from './helpers/dom'

const state = await import('../src/state')
const actions = await import('../src/plan_actions')
const editing = await import('../src/edit')
const renderer = await import('../src/render')

const reply = (album = albumFixture(), report: Record<string, unknown> = {}) => ({
  album,
  canUndo: true,
  canRedo: false,
  report,
})
const lastOps = () => {
  const call = requests.filter((r) => r.method === 'album.update').at(-1)
  return (call?.params.ops ?? []) as { op: string; [k: string]: unknown }[]
}
const opNames = () => lastOps().map((o) => o.op)

afterEach(async () => {
  await settle(5)
  resetShell()
  state.album.value = null
  state.spreadIndex.value = 0
  state.toasts.value = []
  state.poolSelection.value = new Set()
  editing.spreadSelection.value = null
})

test('each plan action sends its own operation, and fits the template when templates follow photos', async () => {
  state.album.value = albumFixture()
  answer('album.update', () => reply())
  editing.setAutoTemplate(true)
  await actions.addPhotos(2, ['photo-5'])
  assert.deepEqual(opNames(), ['addPhoto', 'fitTemplate'])
  await actions.addPhotos(2, ['photo-1'], { copy: true, index: 0 })
  assert.deepEqual(opNames(), ['addPhoto', 'fitTemplate'], 'a copy leaves nothing to refit on the old spread')
  await actions.removePhotos(1, ['photo-1'])
  assert.deepEqual(opNames(), ['removePhoto', 'fitTemplate'])
  await actions.replacePhoto(1, 'photo-1', 'photo-2')
  assert.equal(opNames()[0], 'replacePhoto')
  await actions.swapPhotos(1, 'photo-1', 'photo-2')
  assert.equal(opNames()[0], 'swapPhotos')
  await actions.movePhoto(1, 'photo-1', 0)
  assert.deepEqual(opNames(), ['movePhoto'])
  editing.setAutoTemplate(false)
  await actions.addPhotos(2, ['photo-5'])
  assert.deepEqual(opNames(), ['addPhoto'], 'with templates off, no fitTemplate follows')
  editing.setAutoTemplate(true)
  assert.equal(await actions.addPhotos(2, []), null, 'nothing to add sends nothing')
})

test('rotating, adjusting, placing, templates and spread operations', async () => {
  state.album.value = albumFixture()
  answer('album.update', () => reply())
  assert.equal(await actions.rotatePhotos([], 90), null)
  assert.match(state.toasts.value.at(-1)!.text, /Select photos to turn first/)
  await actions.rotatePhotos(['photo-1'], 90)
  assert.deepEqual(opNames().slice(0, 1), ['rotatePhotos'])
  await actions.rotatePhotos(['photo-1'], 180)
  assert.deepEqual(opNames(), ['rotatePhotos'], 'a half turn keeps orientation, so no refit')
  await actions.adjustPhoto('photo-1', { exposure: 0.5 } as never)
  assert.deepEqual(opNames(), ['adjustPhoto'])
  await actions.placePhoto('photo-1', { scale: 1.2, ox: 0.1, oy: 0 })
  assert.deepEqual(lastOps()[0], { op: 'placePhoto', id: 'photo-1', scale: 1.2, ox: 0.1, oy: 0 })
  await actions.placePhoto('photo-1', null)
  assert.deepEqual(lastOps()[0], { op: 'placePhoto', id: 'photo-1' })
  await actions.setTemplate(1, 'tpl-two')
  assert.deepEqual(lastOps()[0], { op: 'setTemplate', n: 1, templateId: 'tpl-two' })
  await actions.shuffleTemplate(1)
  assert.deepEqual(lastOps()[0], { op: 'fitTemplate', n: 1, another: true })
  await actions.clearSpread(1)
  assert.deepEqual(opNames(), ['clearSpread'])
})

test('inserting, deleting and moving spreads follow the user to where the spread went', async () => {
  state.album.value = albumFixture(12, 3)
  answer('album.update', () => reply())
  await actions.insertSpread(3)
  assert.equal(state.spreadIndex.value, 2)
  await actions.deleteSpread(2)
  assert.match(state.toasts.value.at(-1)!.text, /Spread 2 deleted/)
  state.spreadIndex.value = 0
  await actions.moveSpread(1, 1)
  await actions.moveSpread(1, 0)
  await actions.moveSpread(1, 9)
  assert.equal(requests.filter((r) => r.method === 'album.update').length, 2, 'out-of-range moves send nothing')
  await actions.moveSpread(1, 2)
  assert.deepEqual(lastOps()[0], { op: 'moveSpread', from: 1, to: 2 })
  assert.equal(state.spreadIndex.value, 1, 'the view follows the moved spread')
})

test('turn targets come from where photos were last picked', () => {
  state.album.value = albumFixture()
  state.poolSelection.value = new Set(['photo-4', 'gone'])
  editing.spreadSelection.value = 'photo-1'
  state.selectionFocus.value = 'pool'
  assert.deepEqual(actions.turnTargets(), ['photo-4'])
  state.selectionFocus.value = 'spread'
  assert.deepEqual(actions.turnTargets(), ['photo-1'])
  editing.spreadSelection.value = null
  assert.deepEqual(actions.turnTargets(), ['photo-4'], 'with nothing picked on the spread, the pool counts')
  state.album.value = null
  assert.deepEqual(actions.turnTargets(), [])
})

test('placing photos with a template: on an empty spread, or on a new one after it', async () => {
  const a = albumFixture(12, 3)
  state.album.value = a
  answer('album.update', () => reply(a))
  state.spreadIndex.value = 0
  await actions.placeWithTemplate(['photo-5'], 'tpl-two', '2h0v.psd')
  assert.ok(opNames().includes('insertSpread'), 'the current spread has photos, so a new one is added')
  assert.match(state.toasts.value.at(-1)!.text, /on a new spread 2/)
  await actions.placeWithTemplate([], 'tpl-two', 'x')
})

test('auto-fill reports what it planned and what it could not', async () => {
  state.album.value = albumFixture()
  answer('album.update', () => reply(albumFixture(), { autoFill: { spreads: 4, cappedTo: 4, withoutTemplate: 1 } }))
  const ok = await actions.autoFill({ mode: 'desired', desiredSheets: 6, min: 3, max: 6, chronological: true })
  assert.equal(ok, true)
  const text = state.toasts.value.at(-1)!
  assert.equal(text.kind, 'error')
  assert.match(text.text, /only 4 spreads.*1 spread without a fitting template/)
  answer('album.update', () => reply())
  assert.equal(await actions.autoFill({ mode: 'range', desiredSheets: 0, min: 3, max: 6, chronological: false }), false)
})

test('a failed edit is reported with the album it belonged to, and nothing is applied', async () => {
  state.album.value = albumFixture()
  answer('album.update', () => {
    throw new Error('The album is locked by another helper.')
  })
  assert.equal(await actions.clearSpread(1), null)
  assert.match(state.toasts.value.at(-1)!.text, /locked by another helper/)
  assert.equal(editing.editing.value, 0)
})

test('the helper’s template notes are shown: an automatic fit, and a spread nothing fits', async () => {
  state.album.value = albumFixture()
  answer('album.update', () =>
    reply(albumFixture(), {
      templates: [{ n: 1, name: '3h1v.psd', auto: true }],
      noTemplate: [{ n: 2, h: 5, v: 0 }],
    }),
  )
  await actions.clearSpread(1)
  const texts = state.toasts.value.map((t) => t.text).join('\n')
  assert.match(texts, /Spread 1 now uses/)
  assert.match(texts, /No template in this album’s collections takes/)
})

test('undo and redo go through the helper and say when there is nothing to do', async () => {
  state.album.value = albumFixture()
  answer('album.undo', () => ({ ...reply(), changed: false }))
  await editing.undo()
  assert.match(state.toasts.value.at(-1)!.text, /Nothing to undo/)
  answer('album.redo', () => ({ ...reply(), changed: true, canRedo: false }))
  await editing.redo()
  assert.equal(editing.canUndo.value, true)
  answer('album.redo', () => {
    throw new Error('Not now.')
  })
  await editing.redo()
  assert.match(state.toasts.value.at(-1)!.text, /Not now/)
})

test('previews: an updated proof bumps its version; a failure is shown and clears the pending mark', async () => {
  const a = albumFixture()
  state.album.value = a
  emit('proofs.updated', { album: a.path, n: 1, proof: '/album/proofs/new.jpg', source: 'sheet' })
  assert.equal(state.album.value!.spreads[0]!.proof, '/album/proofs/new.jpg')
  assert.equal(editing.proofVersion.value[1], 1)
  assert.match(editing.proofUrl(state.album.value!.spreads[0]!)!, /new\.jpg\?v=\d+\.1$/)
  emit('proofs.updated', { album: '/other', n: 1, proof: '/x.jpg', source: 'sheet' })
  assert.equal(editing.proofVersion.value[1], 1, 'another album’s preview is ignored')
  emit('proofs.failed', { album: a.path, n: 2, error: 'Source unavailable' })
  assert.match(state.toasts.value.at(-1)!.text, /preview of spread 2 couldn’t be drawn: Source unavailable/)
  emit('proofs.failed', { album: a.path, n: 2, error: 'over the retention budget' })
  assert.match(state.toasts.value.at(-1)!.text, /recovery storage is full/)
  editing.proofPending.value = new Set([1])
  emit('proofs.idle', { album: a.path, rendered: 1, failed: 0 })
  assert.equal(editing.proofPending.value.size, 0)
})

test('the template catalogue loads once per album, can be forced, and reports a failure', async () => {
  state.album.value = albumFixture()
  await editing.loadTemplates()
  await editing.loadTemplates()
  assert.equal(requests.filter((r) => r.method === 'templates.list').length, 1)
  await editing.loadTemplates(true)
  assert.equal(requests.filter((r) => r.method === 'templates.list').length, 2)
  editing.forgetTemplateCatalogue()
  assert.equal(editing.templates.value, null)
  answer('templates.list', () => {
    throw new Error('Collections are offline.')
  })
  await editing.loadTemplates()
  assert.equal(editing.templatesError.value, 'Collections are offline.')
})

test('editing a spread: each reason it cannot open yet is explained', async () => {
  const a = albumFixture()
  state.album.value = a
  const say = () => state.toasts.value.at(-1)!.text
  a.spreads[0]!.photoIds = []
  state.album.value = { ...a }
  await renderer.editCurrentSpread()
  assert.match(say(), /Spread 1 is empty/)
  state.album.value = {
    ...a,
    spreads: [{ ...a.spreads[0]!, photoIds: ['photo-1'], template: null }, ...a.spreads.slice(1)],
  }
  await renderer.editCurrentSpread()
  assert.match(say(), /has no template yet/)
  const tpl = { ...albumFixture().spreads[0]!.template!, file: '' }
  state.album.value = {
    ...a,
    spreads: [{ ...a.spreads[0]!, photoIds: ['photo-1'], template: tpl }, ...a.spreads.slice(1)],
  }
  await renderer.editCurrentSpread()
  assert.match(say(), /template isn’t on disk/)
})

test('editing a spread with no sheet yet renders it first; one with a sheet opens it', async () => {
  const a = albumFixture()
  state.album.value = { ...a, spreads: [{ ...a.spreads[0]!, sheet: null }, ...a.spreads.slice(1)] }
  await renderer.editCurrentSpread()
  assert.ok(requests.some((r) => r.method === 'render.start' && JSON.stringify(r.params.spreads) === '[1]'))
  assert.match(state.toasts.value.at(-1)!.text, /Rendering spread 1 for the editor/)
  state.album.value = { ...a, spreads: [{ ...a.spreads[0]!, sheet: '/out/001.psd' }, ...a.spreads.slice(1)] }
  await renderer.editCurrentSpread()
  assert.ok(requests.some((r) => r.method === 'editor.open' && r.params.path === '/out/001.psd'))
})

test('a render is tracked from its events to a summary, and can be cancelled', async () => {
  const a = albumFixture()
  state.album.value = a
  emit('render.started', { jobId: 'r1', total: 2, outputFolder: '/out', album: a.path })
  assert.equal(renderer.running.value, true)
  emit('render.progress', { jobId: 'r1', total: 2, n: 1, state: 'building' })
  assert.equal(renderer.job.value!.phase, 'Building in PhotoCraft')
  emit('render.progress', { jobId: 'r1', total: 2, n: 1, state: 'done', index: 1, ms: 900 })
  assert.equal(renderer.job.value!.index, 1)
  emit('render.progress', { jobId: 'other', total: 2, n: 2, state: 'done', index: 2 })
  assert.equal(renderer.job.value!.index, 1, 'another job’s progress is ignored')
  await renderer.cancelRender()
  assert.ok(requests.some((r) => r.method === 'render.cancel' && r.params.jobId === 'r1'))
  emit('render.finished', {
    jobId: 'r1',
    total: 2,
    done: 1,
    skipped: 0,
    failed: 1,
    cancelled: false,
    ms: 65_000,
    outputFolder: '/out',
    results: [{ n: 1, state: 'done', committed: true, path: '/out/001.psd' }],
  })
  assert.equal(renderer.running.value, false)
  assert.match(state.toasts.value.at(-1)!.text, /Render finished: 1 sheet rendered, 1 failed · 1 min 5 s/)
  assert.equal(state.toasts.value.at(-1)!.kind, 'error')
  await renderer.startRender(null)
  assert.ok(requests.some((r) => r.method === 'render.start'))
  await settle(300)
})

test('the render plan follows the album and reports a failure', async () => {
  state.album.value = albumFixture()
  await renderer.loadPlan()
  assert.ok(renderer.plan.value)
  answer('render.plan', () => {
    throw new Error('No output folder.')
  })
  await renderer.loadPlan()
  assert.equal(renderer.planError.value, 'No output folder.')
  assert.equal(renderer.sheetStateOf(1), null)
})
