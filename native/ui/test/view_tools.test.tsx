import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'
import {
  albumFixture,
  answer,
  cleanup,
  emit,
  eventExample,
  fireEvent,
  render,
  requests,
  resetShell,
  screen,
  seriousViolations,
  settle,
} from './helpers/dom'

const state = await import('../src/state')
const editing = await import('../src/edit')
const { BestPicks } = await import('../src/places/tools/BestPicks')
const { LabNaming } = await import('../src/places/tools/LabNaming')
const { TemplateBrowser } = await import('../src/places/plan/TemplateBrowser')

afterEach(async () => {
  cleanup()
  await settle(5)
  resetShell()
  localStorage.clear()
  state.album.value = null
  state.place.value = 'albums'
  state.toasts.value = []
  state.poolSelection.value = new Set()
  state.templateBrowserOpen.value = false
  editing.forgetTemplateCatalogue()
})

const radio = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('radio', { name }))
  await settle(10)
}
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name })[0]!)
  await settle(10)
}

// ── Best picks ──────────────────────────────────────────────────────────────

const photo = (base: string, over: Record<string, unknown> = {}) => ({
  thumb: `/shoot/_Thumbnails/${base}.jpg`,
  base,
  folder: '/shoot',
  orient: 'h',
  sharpness: 200,
  exposure: 0.5,
  blackPct: 0,
  whitePct: 0,
  hash: base.padEnd(16, '0'),
  ...over,
})
const shoot = () => [
  photo('sharp1', { hash: 'aaaaaaaaaaaaaaaa' }),
  photo('sharp2', { hash: '5555555555555555', orient: 'v' }),
  photo('blurry', { sharpness: 3, hash: '0f0f0f0f0f0f0f0f' }),
  photo('dark', { exposure: 0.02, hash: 'f0f0f0f0f0f0f0f0' }),
]

test('Best picks: choose a folder, see the scoring, and read the picks and why photos were dropped', async () => {
  answer('dialog.pickFolder', '/shoot')
  answer('picks.analyze', () => {
    emit('picks.progress', eventExample('picks.progress', { done: 2, total: 4 }))
    return { photos: shoot() }
  })
  render(<BestPicks />)
  assert.ok(screen.getByRole('heading', { name: /Choose the photos to sort/ }))
  assert.equal(screen.queryByRole('button', { name: 'This album’s photos' }), null, 'no album, no album button')
  await click('Choose folder…')
  await settle(30)
  assert.match(document.body.textContent!, /shoot · 4 photos/)
  assert.ok(screen.getByRole('radiogroup', { name: 'Show' }))
  assert.match(document.body.textContent!, /2 of 4 · 1 H · 1 V/)
  assert.ok(screen.getByRole('list', { name: 'Picks' }))
  assert.ok(screen.getByTitle(/^sharp1 · /) || true)
  assert.deepEqual(await seriousViolations(), [])
  await radio(/^Blurry 1$/)
  assert.ok(screen.getByRole('list', { name: 'Blurry' }))
  assert.ok(screen.getByTitle(/^blurry · /))
  await radio(/^Exposure 1$/)
  assert.ok(screen.getByTitle(/^dark · /))
})

test('Best picks: clicking a photo drops or keeps it by hand, and a limit moves the picks', async () => {
  answer('dialog.pickFolder', '/shoot')
  answer('picks.analyze', { photos: shoot() })
  render(<BestPicks />)
  await click('Choose folder…')
  await settle(20)
  fireEvent.click(screen.getByTitle(/^sharp1 · /))
  assert.match(document.body.textContent!, /1 of 4/)
  await radio(/^Dropped by you 1$/)
  fireEvent.click(screen.getByTitle(/^sharp1 · /))
  assert.match(document.body.textContent!, /2 of 4/)
  const slider = document.querySelector('input[type="range"]') as HTMLInputElement
  fireEvent.input(slider, { target: { value: '400' } })
  assert.match(document.body.textContent!, /1 of 4/, 'only the photo kept by hand still passes')
  fireEvent.input(screen.getByRole('spinbutton', { name: 'Most landscape photos' }), { target: { value: '1' } })
  assert.equal(JSON.parse(localStorage.getItem('as.picks')!).targetH, 1)
  fireEvent.input(screen.getByRole('spinbutton', { name: 'Most landscape photos' }), { target: { value: '-3' } })
  assert.equal(JSON.parse(localStorage.getItem('as.picks')!).targetH, 0, 'a limit is never negative')
  fireEvent.input(screen.getByRole('spinbutton', { name: 'Most portrait photos' }), { target: { value: '' } })
  assert.equal(JSON.parse(localStorage.getItem('as.picks')!).targetV, null)
})

test('Best picks: copying the picks reports how many files and where', async () => {
  answer('dialog.pickFolder', '/shoot')
  answer('picks.analyze', { photos: shoot() })
  answer('picks.copy', {
    copied: 2,
    skipped: 1,
    folders: [{ folder: '/shoot', dest: '/shoot/_Selected', copied: 2, skipped: 1 }],
  })
  render(<BestPicks />)
  await click('Choose folder…')
  await settle(20)
  await click('Copy to _Selected')
  const sent = requests.find((r) => r.method === 'picks.copy')!
  assert.deepEqual(
    (sent.params.picks as { base: string }[]).map((p) => p.base),
    ['sharp1', 'sharp2'],
  )
  assert.match(state.toasts.value.at(-1)!.text, /2 files copied to .*_Selected \(1 already there\)/)
  answer('picks.copy', () => {
    throw new Error('The disk is read-only.')
  })
  await click('Copy to _Selected')
  assert.match(state.toasts.value.at(-1)!.text, /read-only/)
})

test('Best picks: from the open album, picks can plan the album', async () => {
  const a = albumFixture()
  state.album.value = a
  const thumb = Object.values(a.photos)[0]!.thumb
  answer('picks.analyze', {
    photos: [photo('x', { thumb }), photo('y', { thumb: '/nowhere.jpg', hash: '3333333333333333' })],
  })
  render(<BestPicks />)
  fireEvent.click(screen.getAllByRole('button', { name: 'This album’s photos' })[0]!)
  await settle(30)
  assert.ok(requests.some((r) => r.method === 'picks.analyze'))
  await click(/Plan the album from 2 picks/)
  assert.equal(state.place.value, 'plan')
})

test('Best picks: an analysis that fails says why and returns to the scoring state', async () => {
  answer('dialog.pickFolder', '/shoot')
  answer('picks.analyze', () => {
    throw new Error('The folder has no photos.')
  })
  render(<BestPicks />)
  await click('Choose folder…')
  await settle(20)
  assert.match(state.toasts.value.at(-1)!.text, /no photos/)
})

// ── Lab naming ──────────────────────────────────────────────────────────────

const sheet = (n: number, ext = '.jpg') => ({
  path: `/out/${String(n).padStart(3, '0')}${ext}`,
  fileName: `${String(n).padStart(3, '0')}${ext}`,
  baseName: String(n).padStart(3, '0'),
  ext,
  thumb: null,
  width: 3000,
  height: 1500,
})

test('Lab naming: choose an order folder, give sheets roles, and see each new name before renaming', async () => {
  answer('dialog.pickFolder', '/out')
  answer('lab.list', { folder: '/out', name: 'out', sheets: [sheet(1), sheet(2), sheet(3), sheet(4)] })
  render(<LabNaming />)
  await settle(10)
  assert.ok(screen.getByRole('heading', { name: /Choose an order folder/ }))
  await click(/Choose folder…/)
  await settle(20)
  assert.ok(screen.getByRole('list', { name: 'Sheets' }))
  assert.equal(screen.getAllByRole('button', { pressed: false }).length >= 4, true)
  assert.match(document.body.textContent!, /No first half sheet \(00\) chosen yet\./)
  assert.deepEqual(await seriousViolations(), [])

  const tiles = () => screen.getByRole('list', { name: 'Sheets' }).querySelectorAll<HTMLButtonElement>('button')
  fireEvent.click(tiles()[0]!)
  assert.equal(tiles()[0]!.getAttribute('aria-pressed'), 'true')
  const role = screen.getByRole('radiogroup', { name: 'Role' })
  fireEvent.click(within(role, 'First'))
  assert.match(tiles()[0]!.textContent!, /00/)
  fireEvent.click(tiles()[3]!)
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Role' }), 'Last'))
  assert.match(tiles()[3]!.textContent!, /zz/)
  fireEvent.input(screen.getByRole('textbox', { name: 'Order name or number' }), { target: { value: '256' } })
  assert.match(tiles()[1]!.textContent!, /256/)
  fireEvent.click(tiles()[3]!) // a second click deselects
  assert.match(document.body.textContent!, /Click a sheet to give it a role/)
})

function within(group: HTMLElement, label: string) {
  const found = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((b) =>
    b.textContent!.includes(label),
  )
  assert.ok(found, `a "${label}" option in ${group.getAttribute('aria-label')}`)
  return found
}

test('Lab naming: pages can take a custom name, a cover needs its pad, and a rename can be undone', async () => {
  answer('dialog.pickFolder', '/out')
  answer('lab.list', { folder: '/out', name: 'out', sheets: [sheet(1), sheet(2), sheet(3)] })
  answer('lab.rename', (p: Record<string, unknown>) => ({
    renamed: (p.ops as unknown[]).length,
    undo: [{ fromPath: '/out/a', toBaseName: 'b' }],
  }))
  render(<LabNaming />)
  await click(/Choose folder…/)
  await settle(20)
  const pages = screen.getByRole('radiogroup', { name: 'Page names' })
  fireEvent.click(within(pages, 'Custom_001'))
  fireEvent.input(screen.getByRole('textbox', { name: 'Custom page name' }), { target: { value: 'Mehndi' } })
  assert.match(document.body.textContent!, /Mehndi/)
  fireEvent.click(within(pages, '(01)'))
  const tile = screen.getByRole('list', { name: 'Sheets' }).querySelector('button')!
  fireEvent.click(tile)
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Role' }), 'Cover'))
  assert.ok(!(screen.getByRole('combobox', { name: 'Lamination' }) as HTMLSelectElement).disabled)
  fireEvent.change(screen.getByRole('combobox', { name: 'Size' }), {
    target: { value: (screen.getByRole('combobox', { name: 'Size' }) as HTMLSelectElement).options[1]!.value },
  })
  fireEvent.click(tile)
  const rename = screen.getByRole('button', { name: /^Rename \d+ sheets?$/ })
  fireEvent.click(rename)
  await settle(20)
  assert.ok(requests.some((r) => r.method === 'lab.rename'))
  assert.match(state.toasts.value.at(-1)!.text, /renamed for the lab/)
  await click('Undo rename')
  assert.match(state.toasts.value.at(-1)!.text, /have their names back/)
})

test('Lab naming: a folder that cannot be read is reported', async () => {
  answer('dialog.pickFolder', '/gone')
  answer('lab.list', () => {
    throw new Error('Folder not found.')
  })
  render(<LabNaming />)
  await click(/Choose folder…/)
  await settle(20)
  assert.match(state.toasts.value.at(-1)!.text, /Folder not found/)
})

// ── Template browser ────────────────────────────────────────────────────────

const tpl = (id: string, h: number, v: number, collection = 'Templates') => ({
  id,
  name: `${id}.psd`,
  file: `/templates/${id}.psd`,
  preview: '/p.svg',
  collection,
  sourceRoot: '/templates',
  h,
  v,
  width: 200,
  height: 100,
})

test('Templates: lists those that fit, can show all, search, filter by collection, and set one', async () => {
  state.album.value = albumFixture()
  answer('templates.list', [
    tpl('tpl-one', 1, 0),
    tpl('0019', 2, 0),
    tpl('0020', 1, 1, 'Studio'),
    tpl('0021', 3, 0, 'Studio'),
  ])
  answer('album.update', () => ({ album: albumFixture(), canUndo: true, canRedo: false, report: {} }))
  state.templateBrowserOpen.value = true
  render(<TemplateBrowser />)
  await settle(20)
  assert.ok(screen.getByRole('region', { name: 'Templates' }))
  assert.ok(document.activeElement === document.querySelector('input[type="search"]'), 'the search takes focus')
  const grid = () => screen.getByRole('list', { name: /templates?$/ })
  assert.equal(grid().querySelectorAll('button').length, 1, 'only the one that fits 1h0v')
  assert.ok(grid().querySelector('[aria-pressed="true"]'), 'the current template is marked')
  assert.deepEqual(await seriousViolations(), [])

  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Which templates' }), 'All'))
  assert.equal(grid().querySelectorAll('button').length, 4)
  fireEvent.input(document.querySelector<HTMLInputElement>('input[type="search"]')!, { target: { value: '0019' } })
  assert.equal(grid().querySelectorAll('button').length, 1)
  fireEvent.click(grid().querySelector('button')!)
  await settle(10)
  assert.ok(requests.some((r) => r.method === 'album.update' && JSON.stringify(r.params).includes('0019')))

  fireEvent.input(document.querySelector<HTMLInputElement>('input[type="search"]')!, { target: { value: 'zzz' } })
  assert.match(document.body.textContent!, /No templates match/)
  fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Studio' } })
  assert.equal(grid().querySelectorAll('button').length, 2)
  assert.equal(localStorage.getItem('as.tplCollection'), '"Studio"')
})

test('Templates: Shuffle, Follow photos, Escape; photos picked in the pool get templates of their own', async () => {
  const a = albumFixture()
  state.album.value = a
  answer('templates.list', [tpl('tpl-one', 1, 0), tpl('0030', 2, 0)])
  state.templateBrowserOpen.value = true
  state.poolSelection.value = new Set(['photo-5', 'photo-6'])
  state.selectionFocus.value = 'pool'
  answer('album.update', () => ({ album: albumFixture(), canUndo: true, canRedo: false, report: {} }))
  render(<TemplateBrowser />)
  await settle(20)
  assert.match(
    document.body.textContent!,
    /Click a template to put the 2 selected photos on a new spread after spread 1/,
  )
  assert.equal(screen.queryByRole('button', { name: 'Shuffle' }), null, 'shuffle is for a spread, not a selection')
  fireEvent.click(screen.getByRole('list', { name: /template/ }).querySelector('button')!)
  await settle(20)
  assert.ok(requests.some((r) => r.method === 'album.update' && JSON.stringify(r.params).includes('insertSpread')))

  state.poolSelection.value = new Set(['photo-5', 'photo-6'])
  await settle(5)
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Templates for' }), 'Spread'))
  assert.ok(screen.getByRole('button', { name: 'Shuffle' }))
  fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }))
  await settle(10)
  assert.ok(requests.some((r) => JSON.stringify(r.params).includes('"another":true')))
  const follow = screen.getByRole('checkbox', { name: /Follow photos/ }) as HTMLInputElement
  fireEvent.click(follow)
  assert.equal(editing.autoTemplate.value, follow.checked)
  fireEvent.keyDown(document.querySelector<HTMLInputElement>('input[type="search"]')!, { key: 'Escape' })
  assert.equal(state.templateBrowserOpen.value, false)
})

test('Templates: nothing fits, or loading fails, and the browser says what to do', async () => {
  state.album.value = albumFixture()
  answer('templates.list', [tpl('0030', 4, 0)])
  state.templateBrowserOpen.value = true
  render(<TemplateBrowser />)
  await settle(20)
  assert.match(document.body.textContent!, /has exactly .* frames/)
  fireEvent.click(screen.getByRole('button', { name: 'Show all templates' }))
  assert.ok(screen.getByRole('list', { name: /template/ }))
  cleanup()
  editing.forgetTemplateCatalogue()
  answer('templates.list', () => {
    throw new Error('Collections are offline.')
  })
  render(<TemplateBrowser />)
  await settle(20)
  assert.match(screen.getByRole('alert').textContent!, /Collections are offline/)
  answer('templates.list', [tpl('tpl-one', 1, 0)])
  fireEvent.click(screen.getByRole('button', { name: 'Try loading templates again' }))
  await settle(20)
  assert.equal(screen.queryByRole('alert'), null)
})
