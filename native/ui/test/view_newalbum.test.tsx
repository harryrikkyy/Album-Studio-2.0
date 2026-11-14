import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import {
  albumFixture,
  answer,
  cleanup,
  emit,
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
const { NewAlbumDialog, openNewAlbum } = await import('../src/places/albums/NewAlbum')

const folder = (over: Record<string, unknown> = {}) => ({
  path: '/shoot/day1',
  name: 'Day 1',
  exists: true,
  photos: 240,
  raws: 40,
  thumbs: 200,
  missing: 40,
  samples: ['a.jpg', 'b.jpg'],
  ...over,
})
const collection = (over: Record<string, unknown> = {}) => ({
  path: '/templates',
  name: 'Studio',
  exists: true,
  templates: 12,
  albums: ['A', 'B', 'C', 'D', 'E'],
  isDefault: true,
  ...over,
})

afterEach(async () => {
  cleanup()
  await settle(5)
  resetShell()
  localStorage.clear()
  state.album.value = null
  state.toasts.value = []
})

const open = async (collections: unknown[] = [collection()]) => {
  answer('library.collections', { collections, defaultsChosen: true })
  render(<NewAlbumDialog />)
  openNewAlbum()
  await until(() => assert.ok(document.querySelector('dialog[open]')))
  await settle(20)
}
const click = async (name: string | RegExp, index = 0) => {
  fireEvent.click(screen.getAllByRole('button', { name })[index]!)
  await settle(20)
}
const text = () => document.body.textContent!
const problems = () => document.querySelector('.dialog__summary')?.textContent ?? ''
const createDisabled = () => (screen.getByRole('button', { name: 'Create album' }) as HTMLButtonElement).disabled

test('New album: until it is complete, one problem at a time says what is missing', async () => {
  await open()
  assert.equal(createDisabled(), true, 'with no folder yet, Create waits')
  assert.equal(problems(), '')
  assert.match(text(), /Studio.*12 templates.*Used by A, B, C and 2 more/)
  assert.deepEqual(await seriousViolations(), [])
})

test('New album: adding a folder reads it and suggests a name, a place and a spread count', async () => {
  await open()
  answer('dialog.pickFolder', ['/shoot/day1'])
  answer('folders.inspect', [folder()])
  answer('album.suggest', { name: 'Day 1 Album', parent: '/albums' })
  await click('Add folders…')
  assert.match(text(), /240 photos · 40 RAW · 40 need thumbnails/)
  assert.equal((screen.getByRole('textbox') as HTMLInputElement).value, 'Day 1 Album')
  assert.match(text(), /albums/)
  assert.match(text(), /≈ \d+ photos? each/)
  assert.match(problems(), /240 photos \(40 RAW\) · 12 templates · 40 thumbnails to make/)
  assert.equal(createDisabled(), false)
  fireEvent.click(screen.getByRole('button', { name: 'Remove Day 1' }))
  assert.equal(createDisabled(), true)
  assert.deepEqual(await seriousViolations(), [])
})

test('New album: a missing drive, no photos, a bad name, no place and no collection each block creating', async () => {
  await open([collection({ isDefault: false })])
  answer('dialog.pickFolder', ['/shoot/gone'])
  answer('folders.inspect', [
    folder({ path: '/shoot/gone', name: 'Gone', exists: false, photos: 0, raws: 0, missing: 0 }),
  ])
  answer('album.suggest', () => {
    throw new Error('no suggestion')
  })
  await click('Add folders…')
  assert.match(text(), /Not there — drive disconnected\?/)
  assert.match(problems(), /A photo folder isn’t there/)
  fireEvent.click(screen.getByRole('button', { name: 'Remove Gone' }))
  answer('folders.inspect', [folder({ photos: 0, raws: 0, missing: 0, samples: [] })])
  answer('dialog.pickFolder', ['/shoot/empty'])
  await click('Add folders…')
  assert.match(problems(), /These folders have no photos\./)
  fireEvent.click(screen.getByRole('button', { name: 'Remove Day 1' }))
  answer('folders.inspect', [folder({ path: '/shoot/x', name: 'X' })])
  answer('dialog.pickFolder', ['/shoot/x'])
  await click('Add folders…')
  const name = screen.getByRole('textbox')
  fireEvent.input(name, { target: { value: 'a/b' } })
  assert.match(problems(), /A name can’t contain/)
  fireEvent.input(name, { target: { value: '' } })
  assert.match(problems(), /Give the album a name\./)
  fireEvent.input(name, { target: { value: 'Fine' } })
  assert.match(problems(), /Choose where to save the album\./)
  answer('dialog.pickFolder', '/albums')
  await click('Change…', 0)
  assert.match(problems(), /Choose a template collection to plan with, or start empty\./)
  fireEvent.click(screen.getByRole('checkbox', { name: /Studio/ }))
  assert.match(problems(), /12 templates/)
  fireEvent.input(screen.getByRole('spinbutton', { name: 'Spreads' }), { target: { value: '0' } })
  assert.match(problems(), /Plan at least 1 spread\./)
  fireEvent.click(screen.getAllByRole('radio').find((r) => !(r as HTMLInputElement).checked)!)
  assert.match(problems(), /240 photos/, 'starting empty needs no collection or spread count')
  assert.equal(createDisabled(), false)
})

test('New album: collections can be added from disk; the print-sheet folder can be set and reset', async () => {
  await open([collection({ path: '/lib/gone', name: 'Old', exists: false, templates: 0, albums: [] })])
  assert.match(text(), /Old.*not connected/)
  assert.equal((screen.getByRole('checkbox', { name: /Old/ }) as HTMLInputElement).disabled, true)
  answer('dialog.pickFolder', ['/lib/more'])
  answer('templates.inspect', [collection({ path: '/lib/more', name: 'More', albums: [] })])
  await click('Add collection…')
  assert.ok((screen.getByRole('checkbox', { name: /More/ }) as HTMLInputElement).checked)
  answer('dialog.pickFolder', '/prints')
  await click('Change…', 1)
  assert.match(text(), /prints/)
  await click('Default')
  assert.match(text(), /In the album, “exports”/)
  answer('dialog.pickFolder', () => {
    throw new Error('The picker failed.')
  })
  await click('Add collection…')
  assert.match(state.toasts.value.at(-1)!.text, /picker failed/)
})

test('New album: creating shows progress through each stage and opens the new album', async () => {
  await open()
  answer('dialog.pickFolder', ['/shoot/day1'])
  answer('folders.inspect', [folder()])
  answer('album.suggest', { name: 'Day 1 Album', parent: '/albums' })
  await click('Add folders…')
  const created = albumFixture(12, 3)
  answer('album.create', (p: Record<string, unknown>) => {
    assert.equal(p.name, 'Day 1 Album')
    assert.deepEqual(p.photoFolders, ['/shoot/day1'])
    assert.deepEqual(p.templateCollections, ['/templates'])
    assert.equal((p.autoFill as { mode: string }).mode, 'desired')
    return { album: created, report: null, thumbFailures: ['x.jpg: unreadable'], thumbFailed: 2 }
  })
  answer('album.open', () => created)
  fireEvent.submit(document.querySelector('form')!)
  emit('album.creating', { stage: 'thumbs', folder: '/shoot/day1', done: 5, total: 10, index: 1, folders: 2 })
  await settle(5)
  await until(() => assert.ok(requests.some((r) => r.method === 'album.create')))
  await until(() => assert.equal(state.album.value?.path, created.path))
  const texts = state.toasts.value.map((t) => t.text).join('\n')
  assert.match(texts, /is ready: 3 spreads planned\./)
  assert.match(texts, /2 photos couldn’t be read for a thumbnail/)
})

test('New album: progress follows the stage; a failed creation returns to the form with the reason', async () => {
  await open()
  answer('dialog.pickFolder', ['/shoot/day1'])
  answer('folders.inspect', [folder()])
  answer('album.suggest', { name: 'Day 1 Album', parent: '/albums' })
  await click('Add folders…')
  let release: (v: unknown) => void = () => {}
  answer('album.open', () => albumFixture(12, 3))
  answer('album.create', () => new Promise((r) => (release = r)) as never)
  fireEvent.submit(document.querySelector('form')!)
  await until(() => assert.ok(screen.getByRole('progressbar', { name: 'Album creation' })))
  assert.match(text(), /Creating Day 1 Album/)
  assert.match(text(), /Starting…/)
  for (const [event, expected] of [
    [
      { stage: 'thumbs', folder: '/shoot/day1', done: 5, total: 10, index: 2, folders: 2 },
      /Making thumbnails · \/shoot\/day1 · 5 of 10 \(folder 2 of 2\)/,
    ],
    [{ stage: 'thumbs', folder: '/shoot/day1', done: 0, total: 0 }, /Checking \/shoot\/day1…/],
    [{ stage: 'project', spreads: 3 }, /Writing the album…/],
    [{ stage: 'plan', spreads: 3 }, /Planning 3 spreads…/],
  ] as const) {
    emit('album.creating', event)
    await settle(5)
    assert.match(text(), expected)
  }
  release({ album: albumFixture(12, 3), report: null, thumbFailures: [], thumbFailed: 0 })
  await settle(30)
  cleanup()
  resetShell()
  await open()
  answer('dialog.pickFolder', ['/shoot/day1'])
  answer('folders.inspect', [folder()])
  answer('album.suggest', { name: 'Again', parent: '/albums' })
  await click('Add folders…')
  answer('album.create', () => {
    throw new Error('The album folder already exists.')
  })
  fireEvent.submit(document.querySelector('form')!)
  await until(() => assert.match(screen.getByRole('alert').textContent!, /already exists/))
  assert.ok(screen.getByRole('button', { name: 'Create album' }))
})

test('New album: Cancel and the close button close it, and a reopened dialog starts clean', async () => {
  await open()
  answer('dialog.pickFolder', ['/shoot/day1'])
  answer('folders.inspect', [folder()])
  answer('album.suggest', { name: 'Keep?', parent: '/albums' })
  await click('Add folders…')
  await click('Cancel')
  assert.ok(!document.querySelector('dialog')!.hasAttribute('open'))
  openNewAlbum()
  await settle(20)
  assert.ok(document.querySelector('dialog')!.hasAttribute('open'))
  assert.equal((screen.getByRole('textbox') as HTMLInputElement).value, '', 'the name is cleared')
  assert.equal(createDisabled(), true)
  await click('Close')
  assert.ok(!document.querySelector('dialog')!.hasAttribute('open'))
})
