import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import { albumFixture, answer, emit, eventExample, requests, resetShell, settle } from './helpers/dom'

const state = await import('../src/state')
const exp = await import('../src/exporting')
const acct = await import('../src/account')
const kb = await import('../src/ui/keyboard')
const dnd = await import('../src/dnd')

afterEach(async () => {
  await settle(150)
  resetShell()
  state.album.value = null
  state.toasts.value = []
  exp.exportJob.value = null
  acct.account.value = null
  acct.accountError.value = null
  acct.signingIn.value = false
})

test('export settings and kinds are kept, and changing a setting asks for a fresh plan', async () => {
  state.album.value = albumFixture()
  exp.setExportSettings({ heightInches: 10 })
  exp.setExportKinds({ pdf: false })
  assert.equal(exp.exportSettings.value.heightInches, 10)
  assert.equal(exp.exportKinds.value.pdf, false)
  assert.equal(JSON.parse(localStorage.getItem('as.export')!).heightInches, 10)
  await settle(150)
  assert.ok(requests.some((r) => r.method === 'export.plan' && r.params.heightInches === 10))
  assert.ok(exp.exportPlanSig.value)
})

test('only the last of several quick plan requests is applied; a failure is shown once', async () => {
  state.album.value = albumFixture()
  exp.loadExportPlan()
  exp.loadExportPlan()
  await settle(150)
  assert.equal(requests.filter((r) => r.method === 'export.plan').length, 1)
  answer('export.plan', () => {
    throw new Error('The output folder is missing.')
  })
  exp.loadExportPlan()
  await settle(150)
  assert.equal(exp.exportPlanError.value, 'The output folder is missing.')
  assert.match(state.toasts.value.at(-1)!.text, /output folder is missing/)
  state.album.value = { ...albumFixture(), path: '/another' }
  assert.equal(exp.exportPlanError.value, null, 'a different album starts with a clean slate')
})

test('an export runs from its events to a summary; start and cancel go through the shell', async () => {
  const a = albumFixture()
  state.album.value = a
  await exp.startExport(true)
  assert.ok(requests.some((r) => r.method === 'export.start' && r.params.force === true))
  const paths = { sheets: '/out', high: '/out/H', low: '/out/L', pdf: '/out/A.pdf', cache: '/out/c.json' }
  emit('export.started', { jobId: 'e1', total: 2, paths, missingSheets: [] })
  assert.equal(exp.exporting.value, true)
  await exp.startExport()
  assert.equal(requests.filter((r) => r.method === 'export.start').length, 1, 'no second export while one runs')
  emit('export.progress', { jobId: 'e1', total: 2, state: 'exporting', n: 1 })
  assert.equal(exp.exportJob.value!.phase, 'exporting')
  emit('export.progress', { jobId: 'e1', total: 2, state: 'prepared', index: 1 })
  assert.equal(exp.exportJob.value!.index, 1)
  emit('export.progress', { jobId: 'e1', total: 2, state: 'done', n: 1, index: 1, ms: 10 })
  assert.equal(exp.exportJob.value!.results.length, 1)
  emit('export.progress', { jobId: 'e1', total: 2, state: 'pdf', pages: 2 })
  assert.equal(exp.exportJob.value!.phase, 'pdf')
  emit('export.progress', { jobId: 'e1', total: 2, state: 'warning', error: 'Disk is nearly full.' })
  emit('export.progress', { jobId: 'e1', total: 2, state: 'warning', error: 'Disk is nearly full.' })
  assert.deepEqual(exp.exportJob.value!.issues, ['Disk is nearly full.'], 'the same warning isn’t listed twice')
  emit('export.progress', { jobId: 'zzz', total: 2, state: 'done', n: 2 })
  assert.equal(exp.exportJob.value!.results.length, 1)
  await exp.cancelExport()
  assert.ok(requests.some((r) => r.method === 'export.cancel' && r.params.jobId === 'e1'))
  emit(
    'export.finished',
    eventExample('export.finished', {
      jobId: 'e1',
      total: 2,
      done: 1,
      skipped: 1,
      failed: 0,
      ms: 5,
      paths,
      finishingError: undefined,
      warnings: undefined,
      results: [{ n: 1, state: 'done' }],
      pdf: { pages: 2, path: '/out/A.pdf' },
    }),
  )
  assert.equal(exp.exporting.value, false)
  const t = state.toasts.value.at(-1)!
  assert.equal(t.kind, 'error', 'a warning makes the summary an error')
  assert.match(t.text, /Export finished: 1 sheet exported, 1 unchanged, PDF of 2 pages · Disk is nearly full\./)
})

test('reveal and megabytes', async () => {
  exp.reveal('/out/A.pdf')
  await settle(5)
  assert.ok(requests.some((r) => r.method === 'shell.reveal' && r.params.path === '/out/A.pdf'))
  answer('shell.reveal', () => {
    throw new Error('Not found.')
  })
  exp.reveal('/gone')
  await settle(5)
  assert.match(state.toasts.value.at(-1)!.text, /Not found/)
  assert.equal(exp.megabytes(1_500_000_000), '1.5 GB')
  assert.equal(exp.megabytes(2_000_000), '2.0 MB')
  assert.equal(exp.megabytes(25_000_000), '25 MB')
  assert.equal(exp.megabytes(10), '0.1 MB')
})

test('account: a check settles into allowed or blocked, with a reason when the shell fails', async () => {
  answer('account.status', { state: 'allowed', configured: true, bypass: true, daysLeft: 999 })
  await acct.checkAccount()
  assert.equal(acct.account.value!.state, 'allowed')
  answer('account.status', () => {
    throw new Error('Offline.')
  })
  await acct.checkAccount(true)
  assert.deepEqual(
    { state: acct.account.value!.state, message: (acct.account.value as { message?: string }).message },
    { state: 'blocked', message: 'Offline.' },
  )
  assert.equal(acct.checking.value, false)
})

test('account: signing in, cancelling, retrying and signing out', async () => {
  answer('account.signIn', () => {
    throw new Error('Sign-in cancelled.')
  })
  await acct.signIn()
  assert.equal(acct.accountError.value, null, 'a cancel is not an error')
  answer('account.signIn', () => {
    throw new Error('Google refused.')
  })
  await acct.signIn()
  assert.equal(acct.accountError.value, 'Google refused.')
  assert.equal(acct.signingIn.value, false)
  acct.cancelSignIn()
  answer('account.retry', () => {
    throw new Error('Still offline.')
  })
  await acct.retryAccount()
  assert.equal(acct.accountError.value, 'Still offline.')
  answer('account.retry', { state: 'allowed', configured: true, bypass: true, daysLeft: 999 })
  await acct.retryAccount()
  assert.equal(acct.account.value!.state, 'allowed')
  answer('account.signOut', () => {
    throw new Error('Could not sign out.')
  })
  await acct.signOut()
  assert.match(state.toasts.value.at(-1)!.text, /Could not sign out/)
  let opened = false
  const waiting = acct.whenAllowed().then(() => (opened = true))
  await settle(5)
  assert.equal(opened, true, 'already allowed, so it resolves at once')
  await waiting
})

test('account: an expiring subscription is mentioned once, when access is first allowed', async () => {
  answer('account.status', { state: 'allowed', configured: true, bypass: false, daysLeft: 3 })
  await acct.checkAccount()
  assert.equal(state.toasts.value.length, 1)
  await acct.checkAccount()
  assert.equal(state.toasts.value.length, 1)
})

test('keyboard helpers: typing targets, navigation keys, suspension and dialog tab containment', () => {
  const input = document.createElement('input')
  const div = document.createElement('div')
  const option = document.createElement('li')
  option.setAttribute('role', 'option')
  document.body.append(input, div, option)
  assert.equal(kb.isTypingTarget(input), true)
  assert.equal(kb.isTypingTarget(div), false)
  assert.equal(kb.isTypingTarget(null), false)
  assert.equal(kb.ownsNavigationKeys(option), true)
  assert.equal(kb.ownsNavigationKeys(div), false)
  assert.equal(kb.shortcutsSuspended({ defaultPrevented: false, isComposing: false }, false, true), false)
  assert.equal(kb.shortcutsSuspended({ defaultPrevented: true, isComposing: false }, false, true), true)
  assert.equal(kb.shortcutsSuspended({ defaultPrevented: false, isComposing: true }, false, true), true)
  assert.equal(kb.shortcutsSuspended({ defaultPrevented: false, isComposing: false }, true, true), true)
  assert.equal(kb.shortcutsSuspended({ defaultPrevented: false, isComposing: false }, false, false), true)
  input.remove()
  div.remove()
  option.remove()
  // No open dialog: Tab is left alone.
  const free = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true })
  kb.containDialogTab(free)
  assert.equal(free.defaultPrevented, false)
})

test('drag and drop: the payload travels in the drag data and is cleared at the end', async () => {
  const store = new Map<string, string>()
  const dataTransfer = {
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
    setDragImage() {},
    effectAllowed: '',
    dropEffect: '',
  }
  const event = { dataTransfer } as unknown as DragEvent
  dnd.startDrag(event, { kind: 'photos', ids: ['a', 'b'] }, ['/t/a.jpg', '/t/b.jpg'])
  assert.equal(dataTransfer.effectAllowed, 'copyMove')
  assert.equal(store.get('text/plain'), '2 photo(s)')
  assert.equal(dnd.payloadOf(event)!.kind, 'photos', 'readable from the drag data before the signal is set')
  await settle(5)
  assert.deepEqual(dnd.dragging.value, { kind: 'photos', ids: ['a', 'b'] })
  const prevented = {
    dataTransfer,
    preventDefault() {
      ;(this as { p?: boolean }).p = true
    },
  } as never
  dnd.allowDrop(prevented, true)
  assert.equal(dataTransfer.dropEffect, 'copy')
  dnd.allowDrop(prevented)
  assert.equal(dataTransfer.dropEffect, 'move')
  dnd.endDrag()
  assert.deepEqual(dnd.payloadOf(event), { kind: 'photos', ids: ['a', 'b'] }, 'still in the drag data')
  store.set('application/x-album-studio', 'not json')
  assert.equal(dnd.payloadOf(event), null)
  dnd.startDrag({ dataTransfer: null } as unknown as DragEvent, { kind: 'spread', n: 1 })
  assert.equal(dnd.dragging.value, null)
})
