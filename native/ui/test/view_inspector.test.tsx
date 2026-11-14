import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import {
  albumFixture,
  answer,
  cleanup,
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
const editing = await import('../src/edit')
const renderer = await import('../src/render')
const dnd = await import('../src/dnd')
const { Inspector } = await import('../src/places/plan/Inspector')

const accept = () =>
  answer('album.update', () => ({ album: albumFixture(), canUndo: true, canRedo: false, report: {} }))
const ops = () =>
  requests.filter((r) => r.method === 'album.update').flatMap((r) => r.params.ops as Record<string, unknown>[])
const dt = () => {
  const m = new Map<string, string>()
  return {
    setData: (k: string, v: string) => m.set(k, v),
    getData: (k: string) => m.get(k) ?? '',
    setDragImage() {},
    dropEffect: '',
    effectAllowed: '',
  }
}

afterEach(async () => {
  cleanup()
  await settle(5)
  resetShell()
  state.album.value = null
  state.inspectorOpen.value = true
  state.templateBrowserOpen.value = false
  state.frameAdjusting.value = null
  editing.spreadSelection.value = null
  renderer.plan.value = null
  dnd.endDrag()
})

const open = async (selected: string | null = null) => {
  state.album.value = albumFixture(12, 3)
  editing.spreadSelection.value = selected
  accept()
  render(<Inspector />)
  await settle(10)
}

test('Inspector: shows the template, the spread’s photos and the sheet state; no serious violations', async () => {
  await open()
  assert.ok(screen.getByRole('complementary', { name: 'Inspector' }))
  assert.match(document.body.textContent!, /1h0v/)
  assert.match(document.body.textContent!, /A frame for every photo/)
  assert.match(document.body.textContent!, /Not drawn yet|Ready/)
  await until(() => assert.match(document.body.textContent!, /Print sheet(Not rendered|Up to date)/))
  assert.deepEqual(await seriousViolations(), [])
  assert.equal(screen.getAllByRole('listitem').length >= 1, true)
})

test('Inspector: the sheet line follows the render plan', async () => {
  const lines = [
    [{ n: 1, id: 's', state: 'stale' }, /Changed since render/],
    [{ n: 1, id: 's', state: 'current' }, /Up to date/],
    [{ n: 1, id: 's', state: 'current', edited: true }, /Edited in the editor/],
    [{ n: 1, id: 's', state: 'blocked', reason: 'The template is missing.' }, /The template is missing\./],
  ] as const
  for (const [entry, expected] of lines) {
    await open()
    renderer.plan.value = { spreads: [entry as never] } as never
    await settle(5)
    assert.match(document.body.textContent!, expected)
    cleanup()
  }
})

test('Inspector: a picked photo’s colour sliders, reset, turn, move and zoom, take off', async () => {
  await open('photo-1')
  assert.ok(screen.getByRole('heading', { name: /Photo/ }))
  const sliders = Array.from(document.querySelectorAll<HTMLInputElement>('.insp-slider input'))
  assert.ok(sliders.length >= 3)
  fireEvent.input(sliders[0]!, { target: { value: '40' } })
  assert.match(sliders[0]!.closest('label')!.textContent!, /\+40/)
  assert.equal(ops().filter((o) => o.op === 'adjustPhoto').length, 0, 'dragging doesn’t save until released')
  fireEvent.change(sliders[0]!, { target: { value: '40' } })
  await settle(10)
  assert.equal(ops().filter((o) => o.op === 'adjustPhoto').length, 1)
  fireEvent.dblClick(sliders[0]!)
  fireEvent.click(screen.getByRole('checkbox', { name: /Black & white/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Reset colour' }))
  await settle(10)
  fireEvent.click(screen.getByRole('button', { name: 'Turn left' }))
  fireEvent.click(screen.getByRole('button', { name: 'Turn right' }))
  fireEvent.click(screen.getByRole('button', { name: /Move & zoom/ }))
  assert.equal(state.frameAdjusting.value, 'photo-1')
  fireEvent.click(screen.getByRole('button', { name: 'Take off this spread' }))
  await settle(10)
  const names = ops().map((o) => o.op)
  for (const op of ['rotatePhotos', 'removePhoto']) assert.ok(names.includes(op), op)
  assert.deepEqual(await seriousViolations(), [])
})

test('Inspector: template buttons, the photo list (select, hover, turn, remove) and the close button', async () => {
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  assert.equal(state.templateBrowserOpen.value, true)
  fireEvent.click(screen.getByTitle('Choose another template (T)'))
  fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'fitTemplate' && o.another === true))
  const row = document.querySelector('.insp-photos li')!
  fireEvent.mouseEnter(row)
  assert.equal(state.hoveredPhoto.value, 'photo-1')
  fireEvent.mouseLeave(row)
  const select = screen.getByRole('button', { name: 'Select Wedding_0001.jpg' })
  assert.equal(select.getAttribute('aria-pressed'), 'false')
  fireEvent.click(select)
  assert.equal(editing.spreadSelection.value, 'photo-1')
  assert.equal(select.getAttribute('aria-pressed'), 'true')
  fireEvent.click(select)
  assert.equal(editing.spreadSelection.value, null)
  fireEvent.click(screen.getByRole('button', { name: 'Turn Wedding_0001.jpg right' }))
  fireEvent.click(screen.getByRole('button', { name: 'Take Wedding_0001.jpg off this spread' }))
  await settle(10)
  assert.equal(editing.spreadSelection.value, null, 'the row buttons don’t also select the row')
  fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }))
  assert.equal(state.inspectorOpen.value, false)
  await settle(5)
  assert.equal(screen.queryByRole('complementary'), null)
})

test('Inspector: dragging photos onto rows replaces or reorders; an empty spread accepts a drop', async () => {
  const a = albumFixture(12, 3)
  const two = { ...a.spreads[0]!, photoIds: ['photo-1', 'photo-2'] }
  state.album.value = { ...a, spreads: [two, ...a.spreads.slice(1)] }
  accept()
  render(<Inspector />)
  await settle(10)
  const rows = document.querySelectorAll('.insp-photos li')
  assert.equal(rows.length, 2)
  fireEvent.dragStart(rows[0]!, { dataTransfer: dt() })
  await settle(5)
  fireEvent.dragOver(rows[1]!, { dataTransfer: dt() })
  assert.ok(rows[1]!.classList.contains('is-over'))
  fireEvent.dragLeave(rows[1]!)
  fireEvent.dragOver(rows[1]!, { dataTransfer: dt() })
  fireEvent.drop(rows[1]!, { dataTransfer: dt() })
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'movePhoto' && o.index === 1))
  dnd.dragging.value = { kind: 'photos', ids: ['photo-9'] }
  fireEvent.drop(rows[0]!, { dataTransfer: dt() })
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'replacePhoto' && o.newId === 'photo-9'))
  fireEvent.dragEnd(rows[0]!)
  cleanup()
  const empty = { ...a.spreads[0]!, photoIds: [], template: null }
  state.album.value = { ...a, spreads: [empty, ...a.spreads.slice(1)] }
  render(<Inspector />)
  await settle(10)
  assert.match(document.body.textContent!, /No template on this spread/)
  dnd.dragging.value = { kind: 'photos', ids: ['photo-3'] }
  fireEvent.dragOver(screen.getByText('Drag photos here or onto the spread.'), { dataTransfer: dt() })
  fireEvent.drop(screen.getByText('Drag photos here or onto the spread.'), { dataTransfer: dt() })
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'addPhoto' && JSON.stringify(o.ids) === '["photo-3"]'))
})

test('Inspector: a template that does not fit its photos says so', async () => {
  const a = albumFixture(12, 3)
  const s = { ...a.spreads[0]!, photoIds: ['photo-1', 'photo-2', 'photo-3'] }
  state.album.value = { ...a, spreads: [s, ...a.spreads.slice(1)] }
  render(<Inspector />)
  await settle(10)
  assert.ok(document.querySelector('.fit'), 'a note about fit is shown')
  assert.equal(document.querySelector('.fit--ok'), null, 'and it is not the all-clear')
  assert.doesNotMatch(document.body.textContent!, /A frame for every photo/)
})

test('Inspector: ⌫ on a photo’s Select button takes the photo off the spread', async () => {
  await open()
  const select = screen.getByRole('button', { name: 'Select Wedding_0001.jpg' })
  fireEvent.keyDown(select, { key: 'Delete' })
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'removePhoto' && o.id === 'photo-1'))
})
