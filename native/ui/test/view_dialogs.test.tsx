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
} from './helpers/dom'

const state = await import('../src/state')
const accountState = await import('../src/account')
const { AutoFillDialog, openAutoFill } = await import('../src/places/plan/AutoFill')
const { SignIn } = await import('../src/app/SignIn')
const { Notifications } = await import('../src/ui/Notifications')
const { Menu } = await import('../src/ui/Menu')
const { Frame } = await import('../src/app/Frame')
const { SettingsDialog, openSettings } = await import('../src/app/Settings')
const { AlbumSettingsDialog, openAlbumSettings } = await import('../src/app/AlbumSettings')
const { NewAlbumDialog, openNewAlbum } = await import('../src/places/albums/NewAlbum')

afterEach(() => {
  cleanup()
  resetShell()
  state.album.value = null
  state.toasts.value = []
  accountState.account.value = null
  accountState.signingIn.value = false
  accountState.accountError.value = null
  state.place.value = 'albums'
  localStorage.clear()
})

test('Auto-fill: opens as a labelled modal, validates, and plans through album.update', async () => {
  state.album.value = albumFixture()
  render(<AutoFillDialog />)
  openAutoFill()
  await settle(10)
  const dialog = document.querySelector('dialog')!
  assert.ok(dialog.hasAttribute('open'))
  assert.equal(dialog.getAttribute('aria-labelledby'), 'autofill-title')
  assert.ok(screen.getByRole('spinbutton', { name: 'Number of spreads' }))
  assert.deepEqual(await seriousViolations(), [])

  const count = screen.getByRole('spinbutton', { name: 'Number of spreads' }) as HTMLInputElement
  fireEvent.input(count, { target: { value: '0' } })
  assert.match(screen.getByRole('alert').textContent!, /Enter 1 or more spreads/)
  assert.ok((screen.getByRole('button', { name: 'Auto-fill' }) as HTMLButtonElement).disabled)

  fireEvent.input(count, { target: { value: '5' } })
  assert.ok(screen.queryByRole('alert') === null)
  fireEvent.submit(dialog.querySelector('form')!)
  await settle(20)
  assert.ok(requests.some((r) => r.method === 'album.update' && JSON.stringify(r.params).includes('autoFill')))
})

test('Auto-fill: Cancel closes it', async () => {
  state.album.value = albumFixture()
  render(<AutoFillDialog />)
  openAutoFill()
  await settle(10)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await settle(10)
  assert.ok(!document.querySelector('dialog')!.hasAttribute('open'))
})

test('SignIn: each account state says what to do and names its controls', async () => {
  render(<SignIn />)
  assert.ok(screen.getByRole('status'))
  assert.ok(screen.getByRole('heading', { level: 1, name: 'Album Studio' }))

  accountState.account.value = { state: 'signedOut', configured: true } as never
  await settle(5)
  assert.ok(screen.getByRole('button', { name: 'Sign in with Google' }))
  assert.deepEqual(await seriousViolations(), [])

  accountState.account.value = { state: 'signedOut', configured: false } as never
  await settle(5)
  assert.match(screen.getByRole('alert').textContent!, /Sign-in isn’t set up/)

  accountState.account.value = {
    state: 'blocked',
    reason: 'noSubscription',
    email: 'a@example.com',
    configured: true,
  } as never
  await settle(5)
  assert.ok(screen.getByRole('alert'))
  assert.ok(screen.getByRole('button', { name: /Sign out of a@example.com/ }))
  assert.deepEqual(await seriousViolations(), [])

  accountState.signingIn.value = true
  await settle(5)
  assert.ok(screen.getByRole('button', { name: 'Cancel' }))
  assert.ok(screen.getByRole('button', { name: 'Open the page again' }))
})

test('SignIn: the Google button starts a sign-in through account.signIn', async () => {
  accountState.account.value = { state: 'signedOut', configured: true } as never
  render(<SignIn />)
  answer('account.signIn', { state: 'allowed', configured: true, bypass: true, daysLeft: 999 })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }))
  await settle(20)
  assert.ok(requests.some((r) => r.method === 'account.signIn'))
})

test('Notifications: errors are alerts, others are statuses, and each can be dismissed', async () => {
  render(<Notifications />)
  await settle(5)
  state.toast('error', 'Disk is full', 1500)
  state.toast('ok', 'Saved', 1500)
  await settle(5)
  assert.match(screen.getByRole('alert').textContent!, /Disk is full/)
  assert.match(screen.getByRole('status').textContent!, /Saved/)
  assert.ok(screen.getByRole('region', { name: 'Notifications' }))
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Saved' }))
  assert.ok(screen.queryByRole('status') === null, 'dismissing removes the toast')
})

test('Menu: opens on click, arrow keys move, Escape closes and returns focus, a choice runs', async () => {
  const picked: string[] = []
  render(
    <Menu
      label="Spread actions"
      icon={<span>⋯</span>}
      items={[
        { label: 'Duplicate', onSelect: () => picked.push('dup') },
        { label: 'Delete', onSelect: () => picked.push('del'), danger: true, separatorBefore: true },
        { label: 'Off', onSelect: () => picked.push('off'), disabled: true },
      ]}
    />,
  )
  const trigger = screen.getByRole('button', { name: 'Spread actions' })
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  fireEvent.click(trigger)
  assert.equal(trigger.getAttribute('aria-expanded'), 'true')
  const items = screen.getAllByRole('menuitem')
  assert.equal(items.length, 3)
  assert.ok(document.activeElement === items[0], 'the first item has focus')
  fireEvent.keyDown(items[0]!, { key: 'ArrowDown' })
  assert.ok(document.activeElement === items[1], 'ArrowDown moves to the next item')
  fireEvent.keyDown(items[1]!, { key: 'Home' })
  assert.ok(document.activeElement === items[0], 'Home goes to the first item')
  fireEvent.keyDown(items[0]!, { key: 'End' })
  assert.ok(document.activeElement === items[1], 'End goes to the last enabled item')
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.keyDown(items[1]!, { key: 'Escape' })
  assert.ok(screen.queryByRole('menu') === null, 'Escape closes the menu')
  assert.ok(document.activeElement === trigger, 'and returns focus to its button')
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
  assert.deepEqual(picked, ['dup'])
  assert.ok(screen.queryByRole('menu') === null, 'a choice closes the menu')
})

test('Frame: a skip link, a places rail that needs an album, and a theme switch', async () => {
  render(
    <Frame>
      <p>content</p>
    </Frame>,
  )
  assert.ok(screen.getByRole('link', { name: 'Skip to workspace' }))
  const nav = screen.getByRole('navigation', { name: 'Places' })
  assert.ok((screen.getByRole('button', { name: 'Plan' }) as HTMLButtonElement).disabled, 'Plan needs an album')
  assert.equal(nav.querySelector('[aria-current="page"]')!.getAttribute('aria-label'), 'Albums')
  assert.deepEqual(await seriousViolations(), [])

  state.album.value = albumFixture()
  await settle(5)
  const plan = screen.getByRole('button', { name: 'Plan' }) as HTMLButtonElement
  assert.equal(plan.disabled, false)
  fireEvent.click(plan)
  assert.equal(state.place.value, 'plan')

  const before = state.theme.value
  fireEvent.click(screen.getByRole('button', { name: /Switch to (light|dark) theme/ }))
  assert.notEqual(state.theme.value, before)
})

test('Settings: theme radios, retention and storage controls are named', async () => {
  render(<SettingsDialog />)
  openSettings()
  await settle(20)
  assert.ok(screen.getByRole('radiogroup', { name: 'Appearance' }))
  for (const name of ['Close', 'Refresh storage', 'Clear', 'Show retained work'])
    assert.ok(screen.getByRole('button', { name }), name)
  assert.ok(screen.getByRole('spinbutton', { name: 'Print height in inches' }))
  assert.equal(screen.queryByRole('region', { name: /Album history/ }), null, 'no history without an album')
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(screen.getByRole('button', { name: 'Refresh storage' }))
  await settle(10)
  assert.ok(requests.filter((r) => r.method === 'storage.usage').length >= 2)
})

test('Settings: album history is listed with its size and can never be sent to storage.clear', async () => {
  state.album.value = albumFixture()
  const entry = (id: string, label: string, scope: string, bytes: number) => ({ id, label, scope, bytes, files: 1 })
  const usage = {
    root: '/cache',
    caches: [
      entry('raw-previews', 'RAW previews', 'app', 3_000_000),
      entry('raw', 'Developed RAW photos', 'album', 1_000_000),
      entry('delivery-history', 'Delivery history', 'album', 40_000_000),
      entry('project-history', 'Project save history', 'album', 0),
    ],
  }
  answer('storage.usage', usage)
  answer('storage.clear', usage)
  render(<SettingsDialog />)
  openSettings()
  await settle(20)
  const history = screen.getByRole('region', { name: /Album history/ })
  assert.match(history.textContent!, /Album history\s*40(\.0)? MB/)
  assert.match(history.textContent!, /Delivery history.*40(\.0)? MB/)
  assert.match(history.textContent!, /Project save history.*empty/)
  assert.equal(history.querySelectorAll('button').length, 0, 'no Clear button for a history')
  // The cache total leaves history out: 3 MB of RAW previews and 1 MB of developed photos.
  assert.equal(screen.getByRole('heading', { name: /^Caches/ }).textContent, 'Caches 4.0 MB')
  const clears = screen.getAllByRole('button', { name: 'Clear' })
  assert.equal(clears.length, 2)
  for (const button of clears) {
    fireEvent.click(button)
    await settle(10)
  }
  const cleared = requests.filter((r) => r.method === 'storage.clear').map((r) => r.params.ids)
  assert.deepEqual(cleared, [['raw-previews'], ['raw']])
  assert.deepEqual(await seriousViolations(), [])
})

test('Album settings: folders and collections can be added or taken out; Cancel closes', async () => {
  state.album.value = albumFixture()
  render(<AlbumSettingsDialog />)
  openAlbumSettings()
  await settle(20)
  for (const name of ['Add folders…', 'Add collections…', 'Cancel', 'Save'])
    assert.ok(screen.getByRole('button', { name }), name)
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await settle(10)
  assert.ok(!document.querySelector('dialog')!.hasAttribute('open'))
})

test('New album: a name field, folder and collection pickers, and a Create button', async () => {
  render(<NewAlbumDialog />)
  openNewAlbum()
  await settle(20)
  assert.ok(screen.getByRole('textbox'))
  for (const name of ['Add folders…', 'Add collection…', 'Cancel', 'Create album'])
    assert.ok(screen.getByRole('button', { name }), name)
  assert.ok(screen.getByRole('spinbutton', { name: 'Spreads' }))
  assert.deepEqual(await seriousViolations(), [])
})
