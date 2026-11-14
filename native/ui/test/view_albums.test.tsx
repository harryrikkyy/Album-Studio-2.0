import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import {
  answer,
  cleanup,
  fireEvent,
  render,
  requests,
  resetShell,
  screen,
  seriousViolations,
  settle,
} from './helpers/dom'

const { Albums } = await import('../src/places/Albums')
const state = await import('../src/state')

const recentRow = (over: Record<string, unknown> = {}) => ({
  path: '/albums/maya',
  name: 'Maya & Arjun',
  openedAt: new Date(Date.now() - 3_600_000).toISOString(),
  available: true,
  cover: null,
  spreads: 12,
  photos: 300,
  ...over,
})

afterEach(() => {
  cleanup()
  resetShell()
  state.recent.value = null
  state.recentError.value = null
  state.albumLoading.value = null
})

test('Albums: lists recent albums as labelled buttons and has no serious violations', async () => {
  answer('album.recent', [recentRow(), recentRow({ path: '/albums/gone', name: 'Gone', available: false })])
  render(<Albums />)
  await settle()
  assert.ok(screen.getByRole('heading', { level: 1, name: 'Albums' }))
  assert.match(document.body.textContent!, /2 albums opened recently/)
  const maya = screen.getByText('Maya & Arjun').closest('button')!
  assert.equal(maya.disabled, false)
  assert.ok((screen.getByText('Gone').closest('button') as HTMLButtonElement).disabled, 'a missing drive can’t open')
  assert.match(document.body.textContent!, /Drive not connected/)
  for (const name of ['Refresh', 'Open album…', 'New album']) assert.ok(screen.getByRole('button', { name }))
  assert.deepEqual(await seriousViolations(), [])
})

test('Albums: a card opens its album from the keyboard-reachable button', async () => {
  answer('album.recent', [recentRow()])
  render(<Albums />)
  await settle()
  const hit = screen.getByText('Maya & Arjun').closest('button')!
  hit.focus()
  assert.ok(document.activeElement === hit, 'the card button takes focus')
  fireEvent.click(hit) // Enter and Space on a button are delivered as a click
  await settle()
  assert.ok(requests.some((r) => r.method === 'album.open' && r.params.path === '/albums/maya'))
})

test('Albums: an empty list invites the first album', async () => {
  answer('album.recent', [])
  render(<Albums />)
  await settle()
  assert.ok(screen.getByRole('heading', { level: 2, name: 'No albums yet' }))
  assert.deepEqual(await seriousViolations(), [])
})

test('Albums: a failed load says so and offers Try again', async () => {
  answer('album.recent', () => {
    throw new Error('The album drive is disconnected.')
  })
  render(<Albums />)
  await settle()
  assert.match(screen.getByRole('alert').textContent!, /drive is disconnected/)
  assert.ok(screen.getByRole('button', { name: 'Try again' }))
  assert.deepEqual(await seriousViolations(), [])
})
