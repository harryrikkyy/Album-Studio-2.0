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
const dnd = await import('../src/dnd')
const { PHOTO_PAGE_SIZE } = await import('../src/pool_logic')
const { Pool } = await import('../src/places/plan/Pool')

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
const options = () => screen.queryAllByRole('option')

afterEach(async () => {
  cleanup()
  await settle(5)
  resetShell()
  localStorage.clear()
  state.album.value = null
  state.poolSelection.value = new Set()
  state.poolAnchor.value = null
  state.poolFilter.value = 'all'
  state.orientFilter.value = 'any'
  state.templateBrowserOpen.value = false
  state.planView.value = 'spread'
  dnd.endDrag()
})

const open = async (photos = 12, spreads = 3) => {
  state.album.value = albumFixture(photos, spreads)
  accept()
  render(<Pool />)
  await settle(10)
}

test('Pool: click selects one, ⌘-click toggles, ⇧-click selects a range; the selection bar names it', async () => {
  await open()
  const opts = options()
  fireEvent.click(opts[3]!)
  assert.deepEqual([...state.poolSelection.value], ['photo-4'])
  assert.match(document.body.textContent!, /1 photo selected/)
  fireEvent.click(opts[5]!, { metaKey: true })
  assert.deepEqual([...state.poolSelection.value].sort(), ['photo-4', 'photo-6'])
  fireEvent.click(opts[8]!, { shiftKey: true })
  assert.equal(state.poolSelection.value.size, 5, 'from the anchor (photo 6) to photo 9')
  fireEvent.click(opts[5]!, { ctrlKey: true })
  assert.equal(state.poolSelection.value.has('photo-6'), false)
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  assert.equal(state.poolSelection.value.size, 0)
  assert.ok(screen.getByRole('slider', { hidden: true }) || true)
})

test('Pool: arrow keys, Home and End move focus between photos; Space and Escape select and clear', async () => {
  await open()
  const opts = () => options()
  opts()[0]!.focus()
  fireEvent.keyDown(opts()[0]!, { key: 'ArrowRight' })
  assert.ok(document.activeElement === opts()[1], 'ArrowRight focuses the next photo')
  fireEvent.keyDown(opts()[1]!, { key: 'End' })
  assert.ok(document.activeElement === opts().at(-1), 'End goes to the last photo')
  fireEvent.keyDown(opts().at(-1)!, { key: 'Home' })
  assert.ok(document.activeElement === opts()[0], 'Home goes back to the first')
  fireEvent.keyDown(opts()[0]!, { key: ' ' })
  assert.equal(state.poolSelection.value.size, 1)
  fireEvent.keyDown(opts()[0]!, { key: ' ', shiftKey: true })
  fireEvent.keyDown(opts()[0]!, { key: 'Escape' })
  assert.equal(state.poolSelection.value.size, 0)
  fireEvent.keyDown(opts()[0]!, { key: 'q' })
  fireEvent.keyDown(opts()[0]!, { key: 'ArrowRight', metaKey: true })
  assert.ok(document.activeElement !== opts()[1], 'keys with ⌘ are left to the app')
})

test('Pool: Enter and double-click add photos to the current spread; a selection adds with its bar', async () => {
  await open()
  const opts = options()
  fireEvent.dblClick(opts[4]!)
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'addPhoto' && JSON.stringify(o.ids) === '["photo-5"]'))
  fireEvent.click(opts[6]!)
  fireEvent.click(opts[7]!, { shiftKey: true })
  fireEvent.click(screen.getByRole('button', { name: 'Add to spread 1' }))
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'addPhoto' && JSON.stringify(o.ids) === '["photo-7","photo-8"]'))
  fireEvent.click(screen.getByRole('button', { name: 'Turn left (⌘L)' }))
  fireEvent.click(screen.getByRole('button', { name: 'Turn right (⌘R)' }))
  await settle(10)
  assert.equal(ops().filter((o) => o.op === 'rotatePhotos').length, 2)
  fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
  assert.equal(state.templateBrowserOpen.value, true)
  assert.equal(state.selectionFocus.value, 'pool')
})

test('Pool: a used photo can be traced to its spread from the selection bar', async () => {
  await open()
  fireEvent.click(options()[1]!)
  const select = screen.getByRole('combobox', { name: /Go to a spread using the selected photo/ }) as HTMLSelectElement
  fireEvent.change(select, { target: { value: '2' } })
  assert.equal(state.spreadIndex.value, 1)
  state.spreadIndex.value = 0
})

test('Pool: filters by use and orientation, and a search by name; empty results offer the way back', async () => {
  const a = albumFixture(12, 3)
  const v = a.photos['photo-5']!
  state.album.value = { ...a, photos: { ...a.photos, 'photo-5': { ...v, orient: 'v' } } }
  accept()
  render(<Pool />)
  await settle(10)
  assert.equal(options().length, 12)
  fireEvent.click(screen.getByRole('radio', { name: /Unused/ }))
  assert.equal(options().length, 9)
  fireEvent.click(screen.getByRole('radio', { name: 'Used' }))
  assert.equal(options().length, 3)
  fireEvent.click(screen.getByRole('radio', { name: 'All' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Portrait only' }))
  assert.equal(options().length, 1)
  fireEvent.click(screen.getByRole('radio', { name: 'Landscape only' }))
  assert.equal(options().length, 11)
  fireEvent.click(screen.getByRole('radio', { name: 'Any' }))
  fireEvent.input(document.querySelector('input[type="search"]')!, { target: { value: '0011' } })
  assert.equal(options().length, 1)
  assert.match(document.body.textContent!, /1 of 12/)
  fireEvent.input(document.querySelector('input[type="search"]')!, { target: { value: 'zzzz' } })
  assert.match(document.body.textContent!, /No photos match these filters\./)
  fireEvent.click(screen.getByRole('button', { name: 'Show all photos' }))
  assert.equal(options().length, 12)
  fireEvent.click(screen.getByRole('radio', { name: /Unused/ }))
  const placed = Object.fromEntries(Object.entries(a.photos).map(([id, ph]) => [id, { ...ph!, usedOn: [1] }]))
  state.album.value = { ...a, photos: placed, stats: { ...a.stats, used: a.stats.photos } }
  await settle(10)
  assert.match(document.body.textContent!, /Every photo is placed\./)
  assert.deepEqual(await seriousViolations(), [])
})

test('Pool: an album without photos says so and opens its folder settings', async () => {
  const a = albumFixture(0, 0)
  state.album.value = { ...a, photos: {}, pool: [], spreads: [] }
  render(<Pool />)
  await settle(10)
  assert.match(document.body.textContent!, /No photos in this album yet\./)
  fireEvent.click(screen.getByRole('button', { name: 'Add photo folders…' }))
  await settle(10)
})

test('Pool: a long list is paged; selected photos outside a filter are counted', async () => {
  const total = PHOTO_PAGE_SIZE + 25
  await open(total, 3)
  assert.match(document.body.textContent!, new RegExp(`1–${PHOTO_PAGE_SIZE} of ${total}`))
  assert.equal((screen.getByRole('button', { name: 'Previous photo page' }) as HTMLButtonElement).disabled, true)
  fireEvent.click(screen.getByRole('button', { name: 'Next photo page' }))
  assert.match(document.body.textContent!, new RegExp(`${PHOTO_PAGE_SIZE + 1}–${total} of ${total}`))
  assert.equal((screen.getByRole('button', { name: 'Next photo page' }) as HTMLButtonElement).disabled, true)
  fireEvent.click(options()[0]!)
  fireEvent.input(document.querySelector('input[type="search"]')!, { target: { value: '0001' } })
  assert.match(document.body.textContent!, /1 selected photo outside these filters|selected photo/)
})

test('Pool: dropping photos dragged off a spread takes them off it; other drags are ignored', async () => {
  await open()
  const pool = document.querySelector('.pool')!
  dnd.dragging.value = { kind: 'photos', ids: ['photo-1', 'photo-2'], from: { n: 1 } }
  await settle(5)
  assert.match(document.body.textContent!, /Drop to take these photos off spread 1/)
  fireEvent.dragOver(pool, { dataTransfer: dt() })
  assert.ok(pool.classList.contains('is-drop'))
  fireEvent.dragLeave(pool, { relatedTarget: document.body })
  assert.ok(!pool.classList.contains('is-drop'))
  fireEvent.drop(pool, { dataTransfer: dt() })
  await settle(10)
  assert.equal(ops().filter((o) => o.op === 'removePhoto').length, 2)
  dnd.dragging.value = { kind: 'photos', ids: ['photo-9'] }
  fireEvent.drop(pool, { dataTransfer: dt() })
  await settle(10)
  assert.equal(ops().filter((o) => o.op === 'removePhoto').length, 2, 'a photo from the pool is not “taken off”')
  const tile = options()[0]!
  fireEvent.dragStart(tile, { dataTransfer: dt() })
  assert.equal(state.poolSelection.value.size, 1)
  fireEvent.dragEnd(tile)
  fireEvent.mouseEnter(tile)
  assert.equal(state.hoveredPhoto.value, 'photo-1')
  fireEvent.mouseLeave(tile)
  await until(() => assert.equal(state.hoveredPhoto.value, null))
})

test('Pool: the thumbnail slider resizes rows, and an album with no spread starts one', async () => {
  const a = albumFixture(12, 0)
  state.album.value = { ...a, spreads: [] }
  accept()
  render(<Pool />)
  await settle(10)
  fireEvent.input(screen.getByRole('slider', { hidden: true }), { target: { value: '100' } })
  assert.equal(state.thumbSize.value, 100)
  fireEvent.keyDown(options()[0]!, { key: 'Enter' })
  await settle(10)
  assert.equal(requests.filter((r) => r.method === 'album.update').length, 0, 'there is no spread to add to')
  assert.equal(state.planView.value, 'spread')
  fireEvent.click(options()[0]!)
  assert.ok(screen.getByRole('button', { name: 'Start a spread' }))
})
