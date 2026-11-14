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
const { Deliver } = await import('../src/places/Deliver')
const { Library } = await import('../src/places/Library')
const { Tools } = await import('../src/places/Tools')
const { Pending } = await import('../src/places/Pending')

afterEach(() => {
  cleanup()
  resetShell()
  state.album.value = null
})

test('Deliver: each spread is a named toggle and the export button is reachable', async () => {
  state.album.value = albumFixture()
  render(<Deliver />)
  await settle(10)
  assert.ok(screen.getByRole('list', { name: 'Spreads' }))
  assert.ok(screen.getByRole('spinbutton', { name: 'Print height in inches' }))
  assert.ok(screen.getByRole('spinbutton', { name: 'Resolution in pixels per inch' }))
  await until(() => screen.getByRole('button', { name: /^Export/ }))
  assert.deepEqual(await seriousViolations(), [])
})

test('Deliver: clicking a sheet’s button toggles whether it is selected', async () => {
  state.album.value = albumFixture()
  render(<Deliver />)
  await settle(10)
  const list = screen.getByRole('list', { name: 'Spreads' })
  const first = list.querySelector('button')!
  const before = first.getAttribute('aria-pressed') ?? first.getAttribute('aria-checked')
  fireEvent.click(first)
  const after = first.getAttribute('aria-pressed') ?? first.getAttribute('aria-checked')
  assert.notEqual(after, before, 'clicking the sheet changes its selected state')
})

test('Library: lists collections, names its icon buttons, and removes through library.remove', async () => {
  state.album.value = albumFixture()
  render(<Library />)
  await settle(20)
  assert.ok(screen.getByRole('navigation', { name: 'Template collections' }))
  assert.ok(screen.getByRole('button', { name: 'Add template collections' }))
  assert.ok(screen.getByRole('button', { name: 'Show in Finder' }))
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(screen.getByRole('button', { name: 'Take out of the library (the folder stays)' }))
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'library.remove'))
})

test('Library: Add template collections asks the shell for folders', async () => {
  render(<Library />)
  await settle(20)
  answer('dialog.pickFolder', () => null)
  fireEvent.click(screen.getByRole('button', { name: 'Add template collections' }))
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'dialog.pickFolder' && r.params.multiple === true))
})

test('Tools: a nav of two tools, the current one marked, no serious violations', async () => {
  render(<Tools />)
  await settle(10)
  const nav = screen.getByRole('navigation', { name: 'Tools' })
  const current = nav.querySelector('[aria-current="page"]')!
  assert.match(current.textContent!, /Lab naming/)
  fireEvent.click(screen.getByRole('button', { name: /Best picks/ }))
  assert.match(nav.querySelector('[aria-current="page"]')!.textContent!, /Best picks/)
  assert.deepEqual(await seriousViolations(), [])
})

test('Pending: names the place and lists what is still in the current app', async () => {
  render(<Pending which="deliver" />)
  assert.ok(screen.getByRole('heading', { level: 1, name: 'Deliver' }))
  assert.ok(screen.getAllByRole('listitem').length > 1)
  assert.deepEqual(await seriousViolations(), [])
})

test('Pending: a place with no copy renders nothing', () => {
  const { container } = render(<Pending which="albums" />)
  assert.equal(container.innerHTML, '')
})
