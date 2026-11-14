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
const dnd = await import('../src/dnd')
const { Plan } = await import('../src/places/Plan')
const { FrameAdjust } = await import('../src/places/plan/FrameAdjust')

const layoutFor = (n = 1, photoId: string | null = 'photo-1') => ({
  n,
  template: 'tpl-one',
  width: 200,
  height: 100,
  backdrop: null,
  frames: [
    { name: 'A', orient: 'h', x: 0, y: 0, w: 0.5, h: 1, z: 0, photoId },
    { name: 'B', orient: 'v', x: 0.5, y: 0, w: 0.5, h: 1, z: 1, photoId: null },
  ],
  unplaced: [],
})
const accept = () =>
  answer('album.update', () => ({ album: albumFixture(), canUndo: true, canRedo: false, report: {} }))
const ops = () => requests.filter((r) => r.method === 'album.update').flatMap((r) => r.params.ops as { op: string }[])

afterEach(async () => {
  cleanup()
  await settle(5)
  resetShell()
  state.album.value = null
  state.frameAdjusting.value = null
  editing.spreadSelection.value = null
  state.poolSelection.value = new Set()
  state.toasts.value = []
  dnd.endDrag()
})

const open = async () => {
  state.album.value = albumFixture()
  answer('spread.layout', (p: Record<string, unknown>) => layoutFor(p.n as number))
  accept()
  render(<Plan />)
  await settle(20)
}
const frames = () => Array.from(document.querySelectorAll<HTMLElement>('.frame-hit'))

test('Spread: frames from the template are hit areas; one click selects, and its tools turn or remove', async () => {
  await open()
  assert.equal(frames().length, 2)
  assert.match(frames()[1]!.title, /Empty portrait frame/)
  fireEvent.click(frames()[0]!)
  assert.equal(editing.spreadSelection.value, 'photo-1')
  const tool = (name: string) => document.querySelector<HTMLButtonElement>(`.frame-tools [aria-label="${name}"]`)!
  fireEvent.click(tool('Turn Wedding_0001.jpg right'))
  fireEvent.click(tool('Turn Wedding_0001.jpg left'))
  fireEvent.click(tool('Take Wedding_0001.jpg off this spread'))
  await settle(10)
  assert.deepEqual(
    ops()
      .map((o) => o.op)
      .filter((o) => o !== 'fitTemplate'),
    ['rotatePhotos', 'rotatePhotos', 'removePhoto'],
  )
  fireEvent.click(frames()[0]!)
  assert.equal(editing.spreadSelection.value, null, 'clicking the selected photo deselects it')
  fireEvent.click(frames()[0]!)
  assert.equal(editing.spreadSelection.value, 'photo-1')
  fireEvent.mouseEnter(frames()[0]!)
  assert.equal(state.hoveredPhoto.value, 'photo-1')
  fireEvent.mouseLeave(frames()[0]!)
  assert.deepEqual(await seriousViolations(), [])
})

test('Spread: double-clicking a photo opens the frame adjuster; Escape cancels, Done places it', async () => {
  await open()
  fireEvent.dblClick(frames()[0]!)
  await settle(10)
  const group = screen.getByRole('application', { name: 'Move and zoom Wedding_0001.jpg in its frame' })
  assert.ok(group)
  assert.equal(state.frameAdjusting.value, 'photo-1')
  fireEvent.keyDown(group, { key: 'Escape' })
  assert.equal(state.frameAdjusting.value, null)
  fireEvent.dblClick(frames()[0]!)
  await settle(10)
  fireEvent.input(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await settle(10)
  assert.ok(
    requests.some(
      (r) => JSON.stringify(r.params).includes('"op":"placePhoto"') && JSON.stringify(r.params).includes('"scale":2'),
    ),
  )
})

test('Frame adjuster: slider and wheel zoom, drag moves, Fit resets, Enter keeps, a plain fit is null', async () => {
  const photo = albumFixture().photos['photo-1']!
  const done: unknown[] = []
  let cancelled = 0
  render(
    <FrameAdjust
      frame={{ x: 0, y: 0, w: 0.5, h: 1 }}
      photo={{ ...photo, width: 3000, height: 2000, rotation: 90 } as never}
      spreadPx={{ w: 1000, h: 400 }}
      onDone={(p) => done.push(p)}
      onCancel={() => cancelled++}
    />,
  )
  const group = screen.getByRole('application')
  const zoom = screen.getByRole('slider', { name: 'Zoom' }) as HTMLInputElement
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.wheel(group, { deltaY: -400 })
  assert.ok(Number(zoom.value) > 1, 'scrolling up zooms in')
  fireEvent.wheel(group, { deltaY: 4000, ctrlKey: true })
  assert.equal(Number(zoom.value), 1, 'zoom never goes below the plain fit')
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  assert.equal(done.at(-1), null, 'zooming out past the fit stays at the fit, which places nothing')
  fireEvent.input(zoom, { target: { value: '9' } })
  assert.equal(Number(zoom.value), 5, 'and never above the maximum')
  fireEvent.pointerDown(group, { clientX: 100, clientY: 100, pointerId: 1 })
  fireEvent.pointerMove(group, { clientX: 140, clientY: 120 })
  fireEvent.pointerUp(group)
  fireEvent.pointerMove(group, { clientX: 300, clientY: 300 })
  fireEvent.keyDown(group, { key: 'Enter' })
  const placed = done.at(-1) as { scale: number; ox: number; oy: number }
  assert.equal(placed.scale, 5)
  assert.ok(placed.ox !== 0 || placed.oy !== 0, 'dragging moved the photo')
  fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  assert.equal(done.at(-1), null, 'back at the plain fit means no placement')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  assert.equal(cancelled, 1)
  fireEvent.dblClick(group)
  assert.equal(done.length, 4)
  fireEvent(group, new Event('gesturestart', { cancelable: true }))
  const change = new Event('gesturechange', { cancelable: true }) as Event & { scale: number }
  change.scale = 2
  fireEvent(group, change)
  assert.equal(Number(zoom.value), 2)
})

test('Spread: dropping on the spread adds photos; on an empty frame adds; on a photo replaces', async () => {
  await open()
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
  const wrap = document.querySelector('.spread-wrap')!
  dnd.dragging.value = { kind: 'photos', ids: ['photo-5'] }
  await settle(5)
  fireEvent.dragOver(frames()[1]!, { dataTransfer: dt() })
  assert.match(document.body.textContent!, /Add/)
  fireEvent.drop(frames()[1]!, { dataTransfer: dt() })
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'addPhoto'))
  dnd.dragging.value = { kind: 'photos', ids: ['photo-6'] }
  await settle(5)
  fireEvent.dragOver(frames()[0]!, { dataTransfer: dt() })
  fireEvent.drop(frames()[0]!, { dataTransfer: dt() })
  await settle(10)
  assert.ok(ops().some((o) => o.op === 'replacePhoto'))
  dnd.dragging.value = { kind: 'photos', ids: ['photo-7', 'photo-8'] }
  await settle(5)
  fireEvent.dragOver(wrap, { dataTransfer: dt() })
  assert.match(document.body.textContent!, /Add 2 photos to spread 1/)
  fireEvent.dragLeave(wrap, { relatedTarget: document.body })
  assert.doesNotMatch(document.body.textContent!, /Add 2 photos to spread 1/)
  fireEvent.drop(wrap, { dataTransfer: dt() })
  await settle(10)
  assert.equal(ops().filter((o) => o.op === 'addPhoto').length, 2)
  dnd.dragging.value = { kind: 'photos', ids: ['photo-1'], from: { n: 1 } }
  await settle(5)
  fireEvent.dragStart(frames()[0]!, { dataTransfer: dt() })
})

test('Spread: with no preview it says why — empty, no template, template missing, or drawing', async () => {
  const a = albumFixture()
  const spread = a.spreads[0]!
  const show = async (s: Record<string, unknown>) => {
    state.album.value = { ...a, spreads: [{ ...spread, proof: null, ...s }, ...a.spreads.slice(1)] }
    answer('spread.layout', () => {
      throw new Error('no layout')
    })
    render(<Plan />)
    await settle(20)
    const text = document.body.textContent!
    cleanup()
    return text
  }
  assert.match(await show({ photoIds: [], template: null }), /Spread 1 is empty/)
  assert.match(await show({ template: null }), /Spread 1 has no template/)
  assert.match(await show({ template: { ...spread.template!, file: '' } }), /The template isn’t on disk/)
  assert.match(await show({}), /Drawing the preview/)
})

test('Spread: every frame is a keyboard control — Space selects, Return moves and zooms', async () => {
  await open()
  const frame = frames()[0]!
  assert.equal(frame.getAttribute('role'), 'button')
  assert.equal(frame.tabIndex, 0)
  assert.equal(frame.getAttribute('aria-pressed'), 'false')
  assert.match(frame.getAttribute('aria-label')!, /Wedding_0001/)
  frame.focus()
  fireEvent.keyDown(frame, { key: ' ' })
  assert.equal(editing.spreadSelection.value, 'photo-1')
  assert.equal(frames()[0]!.getAttribute('aria-pressed'), 'true')
  fireEvent.keyDown(frame, { key: ' ', metaKey: true })
  assert.equal(editing.spreadSelection.value, 'photo-1', 'keys with ⌘ are left to the app')
  fireEvent.keyDown(frame, { key: 'Enter' })
  await settle(10)
  assert.equal(state.frameAdjusting.value, 'photo-1')
  fireEvent.keyDown(frames()[1]!, { key: 'Enter' })
  assert.equal(state.frameAdjusting.value, 'photo-1', 'an empty frame has nothing to adjust')
  assert.deepEqual(await seriousViolations(), [])
})

test('Frame adjuster: arrow keys move the photo and plus and minus zoom it, all from the keyboard', async () => {
  const photo = albumFixture().photos['photo-1']!
  const done: ({ scale: number; ox: number; oy: number } | null)[] = []
  render(
    <FrameAdjust
      frame={{ x: 0, y: 0, w: 0.5, h: 1 }}
      photo={{ ...photo, width: 3000, height: 2000 } as never}
      spreadPx={{ w: 1000, h: 400 }}
      onDone={(p) => done.push(p as never)}
      onCancel={() => {}}
    />,
  )
  const group = screen.getByRole('application')
  assert.match(document.getElementById(group.getAttribute('aria-describedby')!)!.textContent!, /Arrow keys move/)
  fireEvent.keyDown(group, { key: '+' })
  fireEvent.keyDown(group, { key: '=' })
  fireEvent.keyDown(group, { key: '-' })
  fireEvent.keyDown(group, { key: 'ArrowLeft' })
  fireEvent.keyDown(group, { key: 'ArrowDown', shiftKey: true })
  fireEvent.keyDown(group, { key: 'Enter' })
  const placed = done.at(-1)!
  assert.ok(placed.scale > 1 && placed.scale < 1.3, 'two ups and a down')
  assert.ok(placed.ox > 0, 'moving the photo left shows more of its right side')
  assert.ok(placed.oy < 0, 'moving it down shows more of its top')
  assert.deepEqual(await seriousViolations(), [])
})

test('Frame adjuster: the Zoom slider and ⌘ keys keep their own keys; leaving returns focus to the frame', async () => {
  await open()
  const frame = frames()[0]!
  fireEvent.keyDown(frame, { key: 'Enter' })
  await settle(10)
  assert.equal(frames()[0]!.tabIndex, -1, 'frames leave the tab order while a photo is adjusted')
  const group = screen.getByRole('application')
  const slider = screen.getByRole('slider', { name: 'Zoom' })
  const ev = fireEvent.keyDown(slider, { key: 'ArrowRight' })
  assert.equal(ev, true, 'the slider’s arrow key is not cancelled by the adjuster')
  assert.equal(fireEvent.keyDown(group, { key: '-', metaKey: true }), true, '⌘- is left to the app')
  assert.equal(fireEvent.keyDown(group, { key: 'ArrowLeft', altKey: true }), true)
  assert.equal(fireEvent.keyDown(group, { key: 'ArrowLeft' }), false, 'a plain arrow moves the photo')
  fireEvent.keyDown(group, { key: 'Escape' })
  await until(() =>
    assert.ok(
      document.activeElement?.matches('.frame-hit[data-photo="photo-1"]'),
      `focus is ${document.activeElement?.className}`,
    ),
  )
  assert.equal(frames()[0]!.tabIndex, 0)
})

test('Spread: Return on an empty frame is handled by the frame, not passed on to edit the spread', async () => {
  await open()
  assert.equal(fireEvent.keyDown(frames()[1]!, { key: 'Enter' }), false)
  assert.equal(fireEvent.keyDown(frames()[0]!, { key: ' ' }), false, 'Space is cancelled so the page doesn’t scroll')
})

test('Frame adjuster: Shift makes the arrow step four times larger', async () => {
  const photo = albumFixture().photos['photo-1']!
  const placed: ({ ox: number } | null)[] = []
  const mount = () =>
    render(
      <FrameAdjust
        frame={{ x: 0, y: 0, w: 0.5, h: 1 }}
        photo={{ ...photo, width: 3000, height: 2000 } as never}
        spreadPx={{ w: 1000, h: 400 }}
        onDone={(p) => placed.push(p as never)}
        onCancel={() => {}}
      />,
    )
  const { unmount } = mount()
  fireEvent.keyDown(screen.getByRole('application'), { key: '+' })
  fireEvent.keyDown(screen.getByRole('application'), { key: '+' })
  fireEvent.keyDown(screen.getByRole('application'), { key: 'ArrowLeft' })
  fireEvent.keyDown(screen.getByRole('application'), { key: 'Enter' })
  unmount()
  mount()
  fireEvent.keyDown(screen.getByRole('application'), { key: '+' })
  fireEvent.keyDown(screen.getByRole('application'), { key: '+' })
  fireEvent.keyDown(screen.getByRole('application'), { key: 'ArrowLeft', shiftKey: true })
  fireEvent.keyDown(screen.getByRole('application'), { key: 'Enter' })
  const [small, big] = placed.map((p) => p!.ox)
  assert.ok(Math.abs(big!) > Math.abs(small!) * 3.5, `${big} against ${small}`)
})
