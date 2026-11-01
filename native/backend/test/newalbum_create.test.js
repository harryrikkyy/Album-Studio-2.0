'use strict'
// Creating an album: which check refuses first, what happens in what order, and what is left on disk
// when a step fails. Thumbnails, planning and the recent list are fakes; the project file is real.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { tmpdir } = require('./fixtures')
const { loadPrivate } = require('./load_private')

const turn = () => new Promise(setImmediate)
const NAME = 'An album name can’t contain / : or \\.'
const BUSY = 'An album is already being created.'

function harness(t, change = {}) {
  const root = tmpdir(),
    parent = path.join(root, 'albums'),
    shoot = path.join(root, 'shoot'),
    calls = [],
    events = []
  fs.mkdirSync(parent)
  fs.mkdirSync(shoot)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const stubs = {
    './thumbs': {
      async ensureThumbnails(folder, progress, job) {
        calls.push(['thumbs', folder, job])
        await turn()
        return change.thumbs ? change.thumbs(folder, progress, job) : { failed: [] }
      },
    },
    './project': {
      async updateAlbum(request) {
        calls.push(['update', request])
        change.update?.()
        await turn()
        return { report: { planned: true } }
      },
      async migrateAlbum(request) {
        calls.push(['migrate', request])
        await turn()
        return { path: request.album, opened: true }
      },
    },
    './recent': {
      async rememberAlbum(album) {
        calls.push(['remember', album])
        await turn()
      },
    },
    './exclusive_rename': {
      // Like the bundled helper, this refuses a target that already exists.
      async renameExclusive(source, target) {
        calls.push(['publish', path.basename(target)])
        await turn()
        await fs.promises.link(source, target)
        await fs.promises.unlink(source)
      },
    },
  }
  const { createAlbum } = loadPrivate('../lib/newalbum', { stubs })
  const request = (fields = {}) => ({ name: 'Wedding', parent, photoFolders: [shoot], ...fields })
  const create = (fields) => createAlbum(request(fields), { emit: (name, data) => events.push([name, data]) })
  return { root, parent, shoot, calls, events, create, folder: path.join(parent, 'Wedding') }
}

const listing = (h) => fs.readdirSync(h.parent, { recursive: true }).sort()

const refusals = [
  ['no name', () => ({ name: undefined }), 'Give the album a name.'],
  ['a blank name', () => ({ name: '   ' }), 'Give the album a name.'],
  ['a name of 0', () => ({ name: 0 }), 'Give the album a name.'],
  ['a dot', () => ({ name: '.' }), NAME],
  ['two dots', () => ({ name: '..' }), NAME],
  ['a dot with spaces round it', () => ({ name: ' . ' }), NAME],
  ['a slash', () => ({ name: 'a/b' }), NAME],
  ['a colon', () => ({ name: 'a:b' }), NAME],
  ['a backslash', () => ({ name: 'a\\b' }), NAME],
  ['a control character', () => ({ name: 'a\u0001b' }), NAME],
  ['no parent', () => ({ parent: undefined }), 'Choose where to save the album.'],
  ['an empty parent', () => ({ parent: '' }), 'Choose where to save the album.'],
  ['a parent that isn’t a path', () => ({ parent: 5 }), 'The folder 5 isn’t there. The drive may be disconnected.'],
  [
    'a parent that has gone',
    (h) => ({ parent: path.join(h.root, 'gone') }),
    (h) => `The folder ${path.join(h.root, 'gone')} isn’t there. The drive may be disconnected.`,
  ],
  [
    'a parent that is a file',
    (h) => {
      fs.writeFileSync(path.join(h.root, 'file'), 'x')
      return { parent: path.join(h.root, 'file') }
    },
    (h) => `The folder ${path.join(h.root, 'file')} isn’t there. The drive may be disconnected.`,
  ],
  [
    'an album already there',
    (h) => {
      fs.mkdirSync(h.folder)
      fs.writeFileSync(path.join(h.folder, 'project.json'), '{}')
      return {}
    },
    'There is already an album called “Wedding” there. Open it from Albums, or choose another name.',
  ],
  ['an empty list of photo folders', () => ({ photoFolders: [] }), 'Add at least one photo folder.'],
  ['no list of photo folders', () => ({ photoFolders: undefined }), 'Add at least one photo folder.'],
  [
    'a photo folder that has gone',
    (h) => ({ photoFolders: [h.shoot, path.join(h.root, 'gone')] }),
    (h) => `The photo folder ${path.join(h.root, 'gone')} isn’t there.`,
  ],
  [
    'a photo folder that is a file',
    (h) => {
      fs.writeFileSync(path.join(h.root, 'file'), 'x')
      return { photoFolders: [path.join(h.root, 'file')] }
    },
    (h) => `The photo folder ${path.join(h.root, 'file')} isn’t there.`,
  ],
  [
    'an album folder that is also a photo folder',
    (h) => {
      fs.mkdirSync(h.folder)
      return { photoFolders: [h.folder] }
    },
    'The album can’t be saved inside its own photo folder with the same name.',
  ],
  [
    'auto-fill with no collections listed',
    () => ({ autoFill: { desiredSheets: 3 } }),
    'Auto-fill needs at least one template collection.',
  ],
  [
    'auto-fill with an empty list of collections',
    () => ({ autoFill: { desiredSheets: 3 }, templateCollections: [] }),
    'Auto-fill needs at least one template collection.',
  ],
  ['the name before the parent', () => ({ name: '', parent: undefined }), 'Give the album a name.'],
  ['a bad name before the parent', () => ({ name: 'a/b', parent: undefined }), NAME],
  [
    'the parent before an existing album',
    (h) => ({ parent: path.join(h.root, 'gone'), photoFolders: [] }),
    (h) => `The folder ${path.join(h.root, 'gone')} isn’t there. The drive may be disconnected.`,
  ],
  [
    'an existing album before the photo folders',
    (h) => {
      fs.mkdirSync(h.folder)
      fs.writeFileSync(path.join(h.folder, 'project.json'), '{}')
      return { photoFolders: [] }
    },
    'There is already an album called “Wedding” there. Open it from Albums, or choose another name.',
  ],
  [
    'one photo folder before the next',
    (h) => ({ photoFolders: [path.join(h.root, 'first'), path.join(h.root, 'second')] }),
    (h) => `The photo folder ${path.join(h.root, 'first')} isn’t there.`,
  ],
  [
    'the album’s own folder before a later photo folder',
    (h) => {
      fs.mkdirSync(h.folder)
      return { photoFolders: [h.folder, path.join(h.root, 'gone')] }
    },
    'The album can’t be saved inside its own photo folder with the same name.',
  ],
  [
    'a gone photo folder before the album’s own folder',
    (h) => ({ photoFolders: [h.folder] }),
    (h) => `The photo folder ${h.folder} isn’t there.`,
  ],
  [
    'a photo folder before auto-fill',
    (h) => ({ photoFolders: [path.join(h.root, 'gone')], autoFill: { desiredSheets: 3 } }),
    (h) => `The photo folder ${path.join(h.root, 'gone')} isn’t there.`,
  ],
]

for (const [name, fields, message] of refusals)
  test(`a create is refused for ${name}, with nothing started`, async (t) => {
    const h = harness(t),
      changed = fields(h),
      expected = typeof message === 'function' ? message(h) : message,
      before = listing(h)
    await assert.rejects(h.create(changed), { message: expected })
    assert.deepEqual(h.calls, [])
    assert.deepEqual(h.events, [])
    assert.deepEqual(listing(h), before)
    await h.create({ name: 'Another' })
    assert.ok(fs.existsSync(path.join(h.parent, 'Another', 'project.json')))
  })

test('a request with no parent looks at no folder', async (t) => {
  const h = harness(t),
    stat = t.mock.method(fs.promises, 'stat')
  await assert.rejects(h.create({ parent: '' }), { message: 'Choose where to save the album.' })
  assert.equal(stat.mock.callCount(), 0)
})

test('the request’s shape is checked before anything else', async (t) => {
  const h = harness(t)
  await assert.rejects(h.create({ name: '', photoFolders: ['relative'] }), {
    code: 'PROJECT_INVALID',
    field: 'photoFolders[0]',
  })
})

test('a second create waits for nothing: it is refused while the first is running', async (t) => {
  let release, reached
  const started = new Promise((resolve) => (reached = resolve)),
    held = new Promise((resolve) => (release = resolve))
  const h = harness(t, {
    async thumbs() {
      reached()
      await held
      return { failed: [] }
    },
  })
  const first = h.create()
  await started
  await assert.rejects(h.create({ name: 'Another' }), { message: BUSY })
  await assert.rejects(h.create({ name: '' }), { message: BUSY })
  await assert.rejects(h.create({ name: '', photoFolders: ['relative'] }), { code: 'PROJECT_INVALID' })
  release()
  await first
  await h.create({ name: 'Another' })
  assert.ok(fs.existsSync(path.join(h.parent, 'Another', 'project.json')))
})

test('a create can run again after thumbnails fail, and leaves no project', async (t) => {
  let fail = true
  const h = harness(t, {
    thumbs() {
      if (fail) throw new Error('engine stopped')
      return { failed: [] }
    },
  })
  await assert.rejects(h.create(), { message: 'engine stopped' })
  assert.equal(fs.existsSync(path.join(h.folder, 'project.json')), false)
  fail = false
  await h.create()
  assert.ok(fs.existsSync(path.join(h.folder, 'project.json')))
})

test('events say what is happening, folder by folder, then the project and the plan', async (t) => {
  const collection = path.join('/', 'collections', 'one')
  const h = harness(t, {
    thumbs: (folder, progress) => {
      progress({ done: 1, total: 2 })
      return { failed: [] }
    },
  })
  const second = path.join(h.root, 'second')
  fs.mkdirSync(second)
  await h.create({
    photoFolders: [h.shoot, second, h.shoot],
    templateCollections: [collection, collection],
    autoFill: { desiredSheets: 3 },
  })
  const thumbs = (folder, index, progress) => [
    'album.creating',
    { stage: 'thumbs', folder, index, folders: 2, ...progress },
  ]
  assert.deepEqual(h.events, [
    thumbs('shoot', 1, { done: 0, total: 0 }),
    thumbs('shoot', 1, { done: 1, total: 2 }),
    thumbs('second', 2, { done: 0, total: 0 }),
    thumbs('second', 2, { done: 1, total: 2 }),
    ['album.creating', { stage: 'project' }],
    ['album.creating', { stage: 'plan', spreads: 3 }],
  ])
  const project = JSON.parse(fs.readFileSync(path.join(h.folder, 'project.json'), 'utf8'))
  assert.deepEqual(project.workspace.imageTokens, [h.shoot, second])
  assert.deepEqual(project.workspace.templateTokens, [collection])
})

test('every folder shares one job, not yet cancelled, and the steps run in order', async (t) => {
  const h = harness(t),
    second = path.join(h.root, 'second')
  fs.mkdirSync(second)
  await h.create({ photoFolders: [h.shoot, second], templateCollections: ['/c'], autoFill: { desiredSheets: 3 } })
  assert.deepEqual(
    h.calls.map(([name]) => name),
    ['thumbs', 'thumbs', 'publish', 'update', 'migrate', 'remember'],
  )
  assert.equal(h.calls[0][2], h.calls[1][2])
  assert.deepEqual(h.calls[0][2], { cancelled: false })
})

test('the project is complete, private, readable by a person, and nothing else is left', async (t) => {
  const h = harness(t)
  await h.create()
  const file = path.join(h.folder, 'project.json'),
    text = fs.readFileSync(file, 'utf8'),
    project = JSON.parse(text)
  assert.equal(text, JSON.stringify(project, null, 2))
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(fs.readdirSync(h.folder).sort(), ['exports', 'project.json', 'proofs'])
  assert.match(project.savedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.match(project.albumPages[1].id, /^spread_[0-9a-f-]{36}$/)
  project.savedAt = 'saved'
  project.albumPages[1].id = 'spread'
  assert.deepEqual(project, {
    version: 1,
    savedAt: 'saved',
    workspace: {
      imageTokens: [h.shoot],
      templateTokens: [],
      wallpaperTokens: [],
      pngTokens: [],
      maskTokens: [],
      highResTokens: [],
      wpHighResTokens: [],
      imageRotations: {},
      imageAdjustments: {},
      imagePlacements: {},
      pageOverlays: {},
      pageBackgrounds: {},
      pageLayerEdits: {},
      outputToken: path.join(h.folder, 'exports'),
    },
    albumPages: { 1: { id: 'spread', photos: [], template: null } },
    totalActivePages: 1,
    renderHashes: {},
  })
})

test('a chosen output folder is made and used instead of the default', async (t) => {
  const h = harness(t),
    outputFolder = path.join(h.root, 'deep', 'out')
  await h.create({ outputFolder })
  assert.ok(fs.statSync(outputFolder).isDirectory())
  assert.equal(fs.existsSync(path.join(h.folder, 'exports')), false)
  const project = JSON.parse(fs.readFileSync(path.join(h.folder, 'project.json'), 'utf8'))
  assert.equal(project.workspace.outputToken, outputFolder)
})

test('the proofs folder comes first, so an output folder that fails leaves it behind', async (t) => {
  const h = harness(t),
    file = path.join(h.root, 'file')
  fs.writeFileSync(file, 'x')
  await assert.rejects(h.create({ outputFolder: path.join(file, 'out') }), { code: 'ENOTDIR' })
  assert.deepEqual(fs.readdirSync(h.folder), ['proofs'])
})

test('a relative parent gets as far as the project’s own check, which refuses it', async (t) => {
  const h = harness(t)
  await assert.rejects(h.create({ parent: path.relative(process.cwd(), h.parent) }), {
    code: 'PROJECT_INVALID',
    field: 'outputToken',
  })
  assert.deepEqual(
    h.calls.map(([name]) => name),
    ['thumbs'],
  )
  assert.equal(fs.existsSync(path.join(h.folder, 'project.json')), false)
})

test('a name is trimmed before it becomes a folder, and a number is a name', async (t) => {
  const h = harness(t)
  await h.create({ name: '  Spaced  ' })
  assert.ok(fs.existsSync(path.join(h.parent, 'Spaced', 'project.json')))
  await h.create({ name: 5 })
  assert.ok(fs.existsSync(path.join(h.parent, '5', 'project.json')))
})

test('an album folder that exists without a project is used', async (t) => {
  const h = harness(t)
  fs.mkdirSync(h.folder)
  fs.writeFileSync(path.join(h.folder, 'keep.txt'), 'x')
  await h.create()
  assert.ok(fs.existsSync(path.join(h.folder, 'project.json')))
  assert.ok(fs.existsSync(path.join(h.folder, 'keep.txt')))
})

test('a photo folder beside the album with another name is fine', async (t) => {
  const h = harness(t),
    inside = path.join(h.parent, 'Wedding Photos')
  fs.mkdirSync(inside)
  await h.create({ photoFolders: [inside] })
  assert.ok(fs.existsSync(path.join(h.folder, 'project.json')))
})

const THEIRS = '{"theirs":true}'
function rivalPublishes(folder) {
  const album = path.join(folder, '..', 'albums', 'Wedding')
  fs.mkdirSync(album, { recursive: true })
  fs.writeFileSync(path.join(album, 'project.json'), THEIRS)
  return { failed: [] }
}

test('a project another creator published during thumbnails is kept, and this create fails', async (t) => {
  const h = harness(t, { thumbs: rivalPublishes })
  await assert.rejects(h.create(), { code: 'EEXIST' })
  assert.equal(fs.readFileSync(path.join(h.folder, 'project.json'), 'utf8'), THEIRS)
  assert.deepEqual(fs.readdirSync(h.folder).sort(), ['exports', 'project.json', 'proofs'])
  assert.deepEqual(
    h.calls.map(([name]) => name),
    ['thumbs', 'publish'],
  )
  await h.create({ name: 'Another' })
})

for (const step of ['writeFile', 'sync', 'close'])
  test(`a failed ${step} closes the file and removes it`, async (t) => {
    const h = harness(t),
      open = fs.promises.open,
      closes = []
    t.mock.method(fs.promises, 'open', async (...args) => {
      const handle = await open(...args),
        close = handle.close.bind(handle)
      handle.close = async () => {
        closes.push(step)
        if (step === 'close' && closes.length === 1) throw new Error('disk full')
        await close()
      }
      if (step !== 'close')
        handle[step] = async () => {
          throw new Error('disk full')
        }
      return handle
    })
    await assert.rejects(h.create(), { message: 'disk full' })
    assert.deepEqual(fs.readdirSync(h.folder).sort(), ['exports', 'proofs'])
    assert.equal(closes.length, step === 'close' ? 2 : 1)
  })

test('the project is written, flushed and closed before it is published', async (t) => {
  const h = harness(t),
    open = fs.promises.open
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args)
    for (const step of ['writeFile', 'sync', 'close']) {
      const real = handle[step].bind(handle)
      handle[step] = async (...values) => {
        await turn()
        await real(...values)
        h.calls.push([step])
      }
    }
    return handle
  })
  await h.create()
  assert.deepEqual(
    h.calls.map(([name]) => name),
    ['thumbs', 'writeFile', 'sync', 'close', 'publish', 'migrate', 'remember'],
  )
})

test('a failed write finishes closing the file before removing it', async (t) => {
  const h = harness(t),
    open = fs.promises.open,
    unlink = fs.promises.unlink,
    log = []
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args),
      close = handle.close.bind(handle)
    handle.writeFile = async () => {
      throw new Error('disk full')
    }
    handle.close = async () => {
      await turn()
      await close()
      log.push('closed')
    }
    return handle
  })
  t.mock.method(fs.promises, 'unlink', async (file) => {
    log.push('removed')
    await unlink(file)
  })
  await assert.rejects(h.create(), { message: 'disk full' })
  assert.deepEqual(log, ['closed', 'removed'])
})

test('the file is closed once when publication is refused', async (t) => {
  const h = harness(t, { thumbs: rivalPublishes }),
    open = fs.promises.open
  let closes = 0
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args),
      close = handle.close.bind(handle)
    handle.close = async () => {
      closes++
      await close()
    }
    return handle
  })
  await assert.rejects(h.create(), { code: 'EEXIST' })
  assert.equal(closes, 1)
})

test('auto-fill plans the album: chronological unless told otherwise', async (t) => {
  for (const [autoFill, chronological] of [
    [{ desiredSheets: 4 }, true],
    [{ desiredSheets: 4, chronological: true }, true],
    [{ desiredSheets: 4, chronological: false }, false],
  ]) {
    const h = harness(t),
      result = await h.create({ autoFill, templateCollections: ['/c'] })
    assert.deepEqual(
      h.calls.filter(([name]) => name === 'update'),
      [['update', { album: h.folder, ops: [{ op: 'autoFill', mode: 'desired', desiredSheets: 4, chronological }] }]],
    )
    assert.deepEqual(result.report, { planned: true })
  }
})

test('the plan is announced before it starts', async (t) => {
  let seen
  const h = harness(t, { update: () => (seen = h.events.at(-1)) })
  await h.create({ templateCollections: ['/c'], autoFill: { desiredSheets: 3 } })
  assert.deepEqual(seen, ['album.creating', { stage: 'plan', spreads: 3 }])
})

for (const [name, autoFill] of [
  ['no auto-fill', undefined],
  ['auto-fill of null', null],
  ['auto-fill of false', false],
])
  test(`${name} plans nothing and reports nothing`, async (t) => {
    const h = harness(t),
      result = await h.create({ autoFill })
    assert.equal(result.report, null)
    assert.equal(
      h.calls.some(([step]) => step === 'update'),
      false,
    )
    assert.equal(
      h.events.some(([, data]) => data.stage === 'plan'),
      false,
    )
  })

test('the result is the opened album, remembered, with the first 20 thumbnail failures and their count', async (t) => {
  let n = 0
  const h = harness(t, { thumbs: () => ({ failed: Array.from({ length: 15 }, () => `photo ${++n}`) }) }),
    second = path.join(h.root, 'second')
  fs.mkdirSync(second)
  const result = await h.create({ photoFolders: [h.shoot, second] })
  assert.deepEqual(result, {
    album: { path: h.folder, opened: true },
    report: null,
    thumbFailures: Array.from({ length: 20 }, (_, i) => `photo ${i + 1}`),
    thumbFailed: 30,
  })
  assert.deepEqual(h.calls.at(-1), ['remember', { path: h.folder, opened: true }])
})
