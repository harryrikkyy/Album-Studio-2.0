import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import {
  albumFixture,
  cleanup,
  fireEvent,
  render,
  requests,
  resetShell,
  screen,
  seriousViolations,
  settle,
} from './helpers/dom'

const state = await import('../src/state')
const { Plan } = await import('../src/places/Plan')
const { Review } = await import('../src/places/Review')

afterEach(() => {
  cleanup()
  resetShell()
  state.album.value = null
  state.spreadIndex.value = 0
  state.planView.value = 'spread'
  state.poolSelection.value = new Set()
})

test('Plan: every control is named and nothing serious is reported', async () => {
  state.album.value = albumFixture()
  render(<Plan />)
  await settle(10)
  for (const name of ['Auto-fill…', 'Previous spread (←)', 'Next spread (→)', 'Shuffle template (S)', 'Edit spread'])
    assert.ok(screen.getByRole('button', { name }), name)
  assert.ok(screen.getByRole('listbox', { name: 'Photos' }))
  assert.equal(screen.getAllByRole('option').length, 12)
  assert.deepEqual(await seriousViolations(), [])
})

test('Plan: Next and Previous move between spreads; the first has no Previous', async () => {
  state.album.value = albumFixture()
  render(<Plan />)
  await settle(10)
  assert.ok(screen.getByRole('heading', { name: 'Spread 1 of 3' }))
  assert.ok((screen.getByRole('button', { name: 'Previous spread (←)' }) as HTMLButtonElement).disabled)
  fireEvent.click(screen.getByRole('button', { name: 'Next spread (→)' }))
  assert.ok(screen.getByRole('heading', { name: 'Spread 2 of 3' }))
  fireEvent.click(screen.getByRole('button', { name: 'Previous spread (←)' }))
  assert.ok(screen.getByRole('heading', { name: 'Spread 1 of 3' }))
})

test('Plan: the view switch is a radio group that arrow keys move through', async () => {
  state.album.value = albumFixture()
  render(<Plan />)
  await settle(10)
  const group = screen.getByRole('radiogroup', { name: 'Plan view' })
  const [spread, photos] = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
  assert.equal(spread!.getAttribute('aria-checked'), 'true')
  assert.equal(photos!.tabIndex, -1, 'only the checked radio is in the tab order')
  fireEvent.keyDown(spread!, { key: 'ArrowRight' })
  assert.equal(state.planView.value, 'photos')
  fireEvent.keyDown(photos!, { key: 'ArrowLeft' })
  assert.equal(state.planView.value, 'spread')
})

test('Plan: photos in the pool are options that select from the keyboard', async () => {
  state.album.value = albumFixture()
  render(<Plan />)
  await settle(10)
  const first = screen.getByRole('option', { name: /Wedding_0004.jpg · unused/ })
  first.focus()
  fireEvent.keyDown(first, { key: ' ' })
  assert.equal(first.getAttribute('aria-selected'), 'true')
  fireEvent.keyDown(first, { key: 'Escape' })
  assert.equal(first.getAttribute('aria-selected'), 'false')
})

test('Plan: Enter on a pool photo adds it to the spread through album.update', async () => {
  state.album.value = albumFixture()
  render(<Plan />)
  await settle(10)
  const photo = screen.getByRole('option', { name: /Wedding_0004.jpg · unused/ })
  fireEvent.keyDown(photo, { key: 'Enter' })
  await settle(10)
  const update = requests.find((r) => r.method === 'album.update')
  assert.ok(update, 'the add went through album.update')
  assert.match(JSON.stringify(update!.params), /photo-4/)
})

test('Review: lists each spread as a labelled button and opens it in the plan', async () => {
  state.album.value = albumFixture()
  render(<Review />)
  await settle(10)
  const buttons = screen.getAllByRole('button', { name: /^Spread \d: 1 photo, 1h0v$/ })
  assert.equal(buttons.length, 3)
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(buttons[1]!)
  assert.equal(state.spreadIndex.value, 1)
  assert.equal(state.place.value, 'plan', 'opening a spread goes to the plan')
})
