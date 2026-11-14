import assert from 'node:assert/strict'
import test from 'node:test'
import { albumFixture, answer, emit, requests, settle } from './helpers/dom'

// The whole app, as the shell opens it: a deep link to an album's review, light theme, then render.
;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
  'http://localhost/?open=/albums/maya&place=review&spread=2&theme=studio-light&action=render',
)
document.body.innerHTML = '<div id="app"></div>'
answer('account.status', { state: 'allowed', configured: true, bypass: true, daysLeft: 999 })
answer('album.open', () => albumFixture(12, 3))
answer('render.plan', () => ({
  outputFolder: '/out',
  running: { running: false },
  spreads: [
    { n: 1, id: 'spread_fixture_0', state: 'current' },
    { n: 2, id: 'spread_fixture_1', state: 'missing' },
    { n: 3, id: 'spread_fixture_2', state: 'stale' },
  ],
}))
const state = await import('../src/state')
await import('../src/main')
await settle(400)

const key = (k: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  document.body.dispatchEvent(e)
  return e
}

test('main: a deep link opens the album on the requested place and spread, in the requested theme, and renders', () => {
  assert.equal(state.album.value!.path, albumFixture().path)
  assert.equal(state.place.value, 'review')
  assert.equal(state.spreadIndex.value, 1)
  assert.equal(document.documentElement.dataset.theme, 'studio-light')
  assert.ok(requests.some((r) => r.method === 'render.start' && JSON.stringify(r.params.spreads) === '[2,3]'))
  assert.ok(document.querySelector('.frame'), 'the app frame is drawn, not the sign-in screen')
})

test('main: ⌘2 and ⌘5 go to places; arrows change spread; T opens templates, Escape closes them', async () => {
  key('2', { metaKey: true })
  assert.equal(state.place.value, 'plan')
  key('ArrowLeft')
  assert.equal(state.spreadIndex.value, 0)
  key('ArrowRight')
  assert.equal(state.spreadIndex.value, 1)
  state.frameAdjusting.value = 'photo-1'
  key('ArrowRight')
  assert.equal(state.spreadIndex.value, 1, 'while a photo is being moved in its frame, arrows are not spread keys')
  state.frameAdjusting.value = null
  key('t')
  assert.equal(state.templateBrowserOpen.value, true)
  key('Escape')
  assert.equal(state.templateBrowserOpen.value, false)
  key('5', { metaKey: true })
  assert.equal(state.place.value, 'deliver')
  key('2', { metaKey: true })
})

test('main: ⌘, opens settings and the menu commands act as their buttons do', async () => {
  key(',', { metaKey: true })
  await settle(20)
  assert.ok(document.querySelector('dialog[open]'), 'Settings opened')
  assert.equal(key('5', { metaKey: true }).defaultPrevented, false, 'no shortcuts behind an open dialog')
  ;(document.querySelector('dialog[open]') as HTMLDialogElement).close()
  emit('menu', { command: 'place.review' })
  assert.equal(state.place.value, 'review')
  emit('menu', { command: 'templates' })
  assert.equal(state.place.value, 'plan')
  assert.equal(state.templateBrowserOpen.value, true)
  emit('menu', { command: 'templates' })
  emit('menu', { command: 'inspector' })
  assert.equal(state.inspectorOpen.value, false)
  emit('menu', { command: 'inspector' })
  const theme = state.theme.value
  emit('menu', { command: 'theme' })
  assert.notEqual(state.theme.value, theme)
  emit('menu', { command: 'newAlbum' })
  await settle(20)
  assert.equal(state.place.value, 'albums')
  assert.ok(document.querySelector('dialog[open]'))
  ;(document.querySelector('dialog[open]') as HTMLDialogElement).close()
  emit('menu', { command: 'about' })
  await settle(10)
  assert.match(document.querySelector('dialog[open]')!.textContent!, /Built with/)
  ;(document.querySelector('dialog[open]') as HTMLDialogElement).close()
})

test('main: rotate and undo from the menu reach the helper; ⌘Z undoes; typing keeps its own keys', async () => {
  state.place.value = 'plan'
  state.poolSelection.value = new Set(['photo-4'])
  answer('album.update', () => ({ album: albumFixture(12, 3), canUndo: true, canRedo: false, report: {} }))
  answer('album.undo', () => ({ album: albumFixture(12, 3), canUndo: false, canRedo: true, changed: true }))
  emit('menu', { command: 'rotateRight' })
  await settle(20)
  assert.ok(requests.some((r) => JSON.stringify(r.params).includes('rotatePhotos')))
  emit('menu', { command: 'undo' })
  await settle(20)
  assert.ok(requests.some((r) => r.method === 'album.undo'))
  const before = requests.filter((r) => r.method === 'album.undo').length
  key('z', { metaKey: true })
  await settle(20)
  assert.equal(requests.filter((r) => r.method === 'album.undo').length, before + 1)
  const input = document.createElement('input')
  document.body.append(input)
  input.focus()
  const e = new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })
  input.dispatchEvent(e)
  await settle(10)
  assert.equal(requests.filter((r) => r.method === 'album.undo').length, before + 1, 'a text field keeps ⌘Z')
  input.remove()
})

test('main: a script error is written to the app log through the shell', async () => {
  window.dispatchEvent(new ErrorEvent('error', { error: new Error('boom'), message: 'boom' }))
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'shell.log' && JSON.stringify(r.params).includes('boom')))
})
