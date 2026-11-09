'use strict'
// Which rule refuses a project or an operation list, in what words, and what a legacy project queues
// for writing. Rows that break two rules pin which one speaks first: the interface shows that field.

const test = require('node:test')
const assert = require('node:assert/strict')
const { loadPrivate } = require('./load_private')
const { validateOperations } = require('../lib/project_domain')

const { inspectProject } = loadPrivate('../lib/project_domain', { names: ['inspectProject'] }).__private

const FOLDERS = [
  'imageTokens',
  'templateTokens',
  'wallpaperTokens',
  'pngTokens',
  'maskTokens',
  'highResTokens',
  'wpHighResTokens',
]
const MAPS = [
  'imageRotations',
  'imagePlacements',
  'imageAdjustments',
  'pageOverlays',
  'pageBackgrounds',
  'pageLayerEdits',
  'sheetOwnership',
]
const OBJECT = 'expected an object'
const ARRAY = 'expected an array'
const ABSOLUTE = 'expected an absolute source/output path'
const FINITE = 'expected a finite number'
const RESERVED = 'reserved object member is not an asset identity'
const SPREAD_ID = 'invalid or duplicate spread identity'
const KEY = 'expected a positive page-number key'
const LIMIT = 'PROJECT_LIMIT'
const UNSUPPORTED = 'PROJECT_VERSION_UNSUPPORTED'
const text = (limit) => `expected a nonempty string within the ${limit}-character limit`
const whole = (from, to) => `expected a finite integer from ${from} to ${to}`
const items = (limit) => `exceeds the supported ${limit}-item limit`
const COUNT = 'totalActivePages spread count'
const SHEETS = 'Choose a folder for the print sheets; expected an absolute path'
const NEWER = (version) => `version ${version} requires a newer Album Studio; this reader supports version 1`

function refused(run, field, detail, code = 'PROJECT_INVALID') {
  assert.throws(run, (error) => {
    assert.equal(
      error.message,
      `Invalid project ${field}: ${detail}. Preserve the original project and correct this field or restore its ` +
        'backup before retrying.',
    )
    assert.equal(error.code, code)
    assert.equal(error.field, field)
    return true
  })
}

function album(change = () => {}) {
  const data = {
    version: 1,
    workspace: { imageTokens: [], templateTokens: [] },
    albumPages: {
      1: {
        id: 'spread_a',
        photos: [{ id: 'img_a', orient: 'h', url: 'thumb.jpg' }],
        template: { id: 'tpl_a', h: 1, v: 0 },
      },
    },
    totalActivePages: 1,
  }
  change(data)
  return data
}

const first = (data) => data.albumPages[1]
const sheets = (count, page) => Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, page]))
const shots = (count) => Array.from({ length: count }, () => ({ id: 'img_a' }))
const bad = '/a\0'

for (const [name, value] of [
  ['nothing', null],
  ['a list', []],
  ['a class instance', new (class Album {})()],
  ['a number', 5],
])
  test(`inspectProject refuses ${name} as a project`, () => {
    refused(() => inspectProject(value), 'root', OBJECT)
  })

const refusals = [
  ['a fractional version', (d) => (d.version = 1.5), 'version', whole(0, Number.MAX_SAFE_INTEGER)],
  ['a negative version', (d) => (d.version = -1), 'version', whole(0, Number.MAX_SAFE_INTEGER)],
  ['a version in words', (d) => (d.version = 'two'), 'version', whole(0, Number.MAX_SAFE_INTEGER)],
  ['a future version', (d) => (d.version = 2), 'version', NEWER(2), UNSUPPORTED],
  ['a future version as digits', (d) => (d.version = '99'), 'version', NEWER(99), UNSUPPORTED],
  ['a workspace that is a list', (d) => (d.workspace = []), 'workspace', OBJECT],
  ['a null workspace', (d) => (d.workspace = null), 'workspace', OBJECT],
  ['pages that are a list', (d) => (d.albumPages = []), 'albumPages', OBJECT],
  [
    '10,001 spreads',
    (d) => (d.albumPages = sheets(10001, {})),
    'albumPages',
    'exceeds the supported 10000-spread limit',
    LIMIT,
  ],
  ['a page key of 0', (d) => (d.albumPages = { 0: {} }), 'albumPages.0', KEY],
  ['a page key of 01', (d) => (d.albumPages = { '01': {} }), 'albumPages.01', KEY],
  ['a page key in words', (d) => (d.albumPages = { a: {} }), 'albumPages.a', KEY],
  ['a negative page key', (d) => (d.albumPages = { '-1': {} }), 'albumPages.-1', KEY],
  ['a page past the limit', (d) => (d.albumPages = { 10001: {} }), 'albumPages.10001', whole(1, 10000), LIMIT],
  ['a page that is not an object', (d) => (d.albumPages[1] = null), 'albumPages.1', OBJECT],
  ['a spread id that is a number', (d) => (first(d).id = 5), 'albumPages.1.id', SPREAD_ID],
  ['a 201-character spread id', (d) => (first(d).id = `spread_${'a'.repeat(194)}`), 'albumPages.1.id', SPREAD_ID],
  ['a spread id with a space', (d) => (first(d).id = 'spread_a b'), 'albumPages.1.id', SPREAD_ID],
  ['an id that is not a spread id', (d) => (first(d).id = 'page_1'), 'albumPages.1.id', SPREAD_ID],
  [
    'a spread id used twice',
    (d) => (d.albumPages = { 1: { id: 'spread_a' }, 2: { id: 'spread_a' } }),
    'albumPages.2.id',
    SPREAD_ID,
  ],
  ['photos that are text', (d) => (first(d).photos = 'x'), 'albumPages.1.photos', ARRAY],
  ['1,001 photos on a spread', (d) => (first(d).photos = shots(1001)), 'albumPages.1.photos', items(1000), LIMIT],
  [
    'over a million photos in all',
    (d) => (d.albumPages = sheets(1001, { photos: shots(1000) })),
    'albumPages photos',
    'exceeds the supported 1000000-reference limit',
    LIMIT,
  ],
  ['a photo that is not an object', (d) => (first(d).photos = ['x']), 'albumPages.1.photos[0]', OBJECT],
  ['a photo with no id', (d) => (first(d).photos = [{ id: 'img_a' }, {}]), 'albumPages.1.photos[1].id', text(1024)],
  [
    'a photo named constructor',
    (d) => (first(d).photos = [{ id: 'constructor' }]),
    'albumPages.1.photos[0].id',
    RESERVED,
  ],
  ['a photo named prototype', (d) => (first(d).photos = [{ id: 'prototype' }]), 'albumPages.1.photos[0].id', RESERVED],
  [
    'an orientation of x',
    (d) => (first(d).photos = [{ id: 'img_a', orient: 'x' }]),
    'albumPages.1.photos[0].orient',
    'expected h or v',
  ],
  [
    'a number as a thumbnail',
    (d) => (first(d).photos = [{ id: 'img_a', url: 5 }]),
    'albumPages.1.photos[0].url',
    text(32768),
  ],
  ['a template that is a number', (d) => (first(d).template = 5), 'albumPages.1.template', OBJECT],
  [
    'a template with a reserved id',
    (d) => (first(d).template = { id: 'prototype' }),
    'albumPages.1.template.id',
    RESERVED,
  ],
  [
    'a horizontal count past the limit',
    (d) => (first(d).template.h = 1001),
    'albumPages.1.template.h',
    whole(0, 1000),
    LIMIT,
  ],
  [
    'a vertical count past the limit',
    (d) => (first(d).template.v = 1001),
    'albumPages.1.template.v',
    whole(0, 1000),
    LIMIT,
  ],
  ['a negative horizontal count', (d) => (first(d).template.h = -1), 'albumPages.1.template.h', whole(0, 1000)],
  ['a count past the limit', (d) => (d.totalActivePages = 10001), COUNT, whole(0, 10000), LIMIT],
  ['a count in words', (d) => (d.totalActivePages = 'x'), COUNT, whole(0, 10000)],
  [
    'a page past the declared count',
    (d) => (d.albumPages[2] = {}),
    COUNT,
    'page 2 lies outside the declared active count 1; no page data was discarded',
  ],
  ['a relative output folder', (d) => (d.workspace.outputToken = 'out'), 'outputToken', ABSOLUTE],
  ['a rotation in words', (d) => (d.workspace.imageRotations = { a: 'x' }), 'imageRotations.a', FINITE],
  ['a placement that is a number', (d) => (d.workspace.imagePlacements = { a: 5 }), 'imagePlacements.a', OBJECT],
  ['a null identity', (d) => (d.workspace.identity = null), 'identity', OBJECT],
  [
    'an identity from a later version',
    (d) => (d.workspace.identity = { version: 2, roots: {}, assets: {} }),
    'identity.version',
    'requires a newer identity registry reader',
    UNSUPPORTED,
  ],
  ...FOLDERS.flatMap((key) => [
    [`${key} as text`, (d) => (d.workspace[key] = 'x'), key, ARRAY],
    [`a relative folder in ${key}`, (d) => (d.workspace[key] = ['x']), `${key}[0]`, ABSOLUTE],
  ]),
  ...MAPS.map((key) => [`${key} as a list`, (d) => (d.workspace[key] = []), key, OBJECT]),
  [
    'folders checked on a project with no workspace',
    (d) => ((d.workspace = undefined), (d.imageTokens = 'x')),
    'imageTokens',
    ARRAY,
  ],
]

const firstFailures = [
  ['the version before the workspace', (d) => ((d.version = 2), (d.workspace = [])), 'version', NEWER(2), UNSUPPORTED],
  ['the workspace before the pages', (d) => ((d.workspace = []), (d.albumPages = [])), 'workspace', OBJECT],
  ['the pages before their number', (d) => (d.albumPages = Array(10001).fill({})), 'albumPages', OBJECT],
  [
    'the spread limit before a page key',
    (d) => (d.albumPages = { ...sheets(10000, {}), a: {} }),
    'albumPages',
    'exceeds the supported 10000-spread limit',
    LIMIT,
  ],
  ['a page key before its page', (d) => (d.albumPages = { a: null }), 'albumPages.a', KEY],
  [
    'the page limit before its page',
    (d) => (d.albumPages = { 10001: null }),
    'albumPages.10001',
    whole(1, 10000),
    LIMIT,
  ],
  ['a page before its id', (d) => (d.albumPages = { 1: 5 }), 'albumPages.1', OBJECT],
  ['a spread id before its photos', (d) => ((first(d).id = 5), (first(d).photos = 'x')), 'albumPages.1.id', SPREAD_ID],
  [
    'a spread limit before the album limit',
    (d) => (d.albumPages = { ...sheets(1000, { photos: shots(1000) }), 1001: { photos: shots(1001) } }),
    'albumPages.1001.photos',
    items(1000),
    LIMIT,
  ],
  [
    'the album limit before a photo',
    (d) => (d.albumPages = { ...sheets(1000, { photos: shots(1000) }), 1001: { photos: ['x'] } }),
    'albumPages photos',
    'exceeds the supported 1000000-reference limit',
    LIMIT,
  ],
  [
    'a photo id before its orientation',
    (d) => (first(d).photos = [{ id: 'prototype', orient: 'x' }]),
    'albumPages.1.photos[0].id',
    RESERVED,
  ],
  [
    'an orientation before a thumbnail',
    (d) => (first(d).photos = [{ id: 'img_a', orient: 'x', url: 5 }]),
    'albumPages.1.photos[0].orient',
    'expected h or v',
  ],
  ['one photo before the next', (d) => (first(d).photos = [5, 6]), 'albumPages.1.photos[0]', OBJECT],
  [
    'a photo before the template',
    (d) => ((first(d).photos = [5]), (first(d).template = 5)),
    'albumPages.1.photos[0]',
    OBJECT,
  ],
  [
    'a template id before its counts',
    (d) => (first(d).template = { id: 'prototype', h: -1 }),
    'albumPages.1.template.id',
    RESERVED,
  ],
  [
    'the horizontal count before the vertical',
    (d) => (first(d).template = { id: 'tpl_a', h: -1, v: -1 }),
    'albumPages.1.template.h',
    whole(0, 1000),
  ],
  ['one page before the next', (d) => (d.albumPages = { 1: 5, 2: 6 }), 'albumPages.1', OBJECT],
  ['a page before the count', (d) => ((d.albumPages = { 1: 5 }), (d.totalActivePages = 'x')), 'albumPages.1', OBJECT],
  [
    'the count before folders',
    (d) => ((d.totalActivePages = 'x'), (d.workspace.imageTokens = 'x')),
    COUNT,
    whole(0, 10000),
  ],
  [
    'a page past the count before folders',
    (d) => ((d.albumPages[2] = {}), (d.workspace.imageTokens = 'x')),
    COUNT,
    'page 2 lies outside the declared active count 1; no page data was discarded',
  ],
  ...FOLDERS.slice(0, -1).map((key, i) => [
    `${key} before ${FOLDERS[i + 1]}`,
    (d) => ((d.workspace[key] = 'x'), (d.workspace[FOLDERS[i + 1]] = 'x')),
    key,
    ARRAY,
  ]),
  [
    'folders before the output folder',
    (d) => ((d.workspace.wpHighResTokens = 'x'), (d.workspace.outputToken = 'out')),
    'wpHighResTokens',
    ARRAY,
  ],
  [
    'the output folder before the maps',
    (d) => ((d.workspace.outputToken = 'out'), (d.workspace.imageRotations = [])),
    'outputToken',
    ABSOLUTE,
  ],
  ...MAPS.slice(0, -1).map((key, i) => [
    `${key} before ${MAPS[i + 1]}`,
    (d) => ((d.workspace[key] = []), (d.workspace[MAPS[i + 1]] = [])),
    key,
    OBJECT,
  ]),
  [
    'every map before any edit',
    (d) => ((d.workspace.imageRotations = { a: 'x' }), (d.workspace.sheetOwnership = [])),
    'sheetOwnership',
    OBJECT,
  ],
  [
    'an edit before the identity',
    (d) => ((d.workspace.imageRotations = { a: 'x' }), (d.workspace.identity = 5)),
    'imageRotations.a',
    FINITE,
  ],
]

for (const [name, change, field, detail, code] of refusals)
  test(`inspectProject refuses ${name}, leaving the project as it was`, () => {
    const data = album(change),
      before = JSON.stringify(data)
    refused(() => inspectProject(data), field, detail, code)
    assert.equal(JSON.stringify(data), before)
  })

for (const [name, change, field, detail, code] of firstFailures)
  test(`first failure wins: ${name}`, () => {
    refused(() => inspectProject(album(change)), field, detail, code)
  })

const accepted = [
  ['no version', (d) => delete d.version],
  ['version 0', (d) => (d.version = 0)],
  ['the version as digits', (d) => (d.version = '1')],
  ['a null spread id', (d) => (first(d).id = null)],
  ['an empty spread id', (d) => (first(d).id = '')],
  ['no spread id', (d) => delete first(d).id],
  ['a 200-character spread id', (d) => (first(d).id = `spread_${'a'.repeat(193)}`)],
  ['1,000 photos on a spread', (d) => (first(d).photos = shots(1000))],
  [
    'a million photos in all',
    (d) => ((d.albumPages = sheets(1000, { photos: shots(1000) })), (d.totalActivePages = 1000)),
  ],
  ['an empty thumbnail', (d) => (first(d).photos = [{ id: 'img_a', url: '' }])],
  ['a vertical photo', (d) => (first(d).photos = [{ id: 'img_a', orient: 'v' }])],
  ['a null template', (d) => (first(d).template = null)],
  ['no template', (d) => delete first(d).template],
  ['null counts on a template', (d) => (first(d).template = { id: 'tpl_a', h: null, v: null })],
  ['no counts on a template', (d) => (first(d).template = { id: 'tpl_a' })],
  ['the greatest template counts', (d) => (first(d).template = { id: 'tpl_a', h: 1000, v: 1000 })],
  ['10,000 spreads', (d) => ((d.albumPages = sheets(10000, {})), (d.totalActivePages = 10000))],
  ['a null output folder', (d) => (d.workspace.outputToken = null)],
  ['null folders', (d) => FOLDERS.forEach((key) => (d.workspace[key] = null))],
  ['an empty map', (d) => (d.workspace.imageRotations = {})],
]

for (const [name, change] of accepted)
  test(`inspectProject accepts ${name}`, () => {
    const data = album(change)
    assert.equal(inspectProject(data).data, data)
  })

function assertQueued(pending, expected) {
  assert.equal(pending.length, expected.length)
  for (const [i, [target, key, value]] of expected.entries()) {
    assert.equal(pending[i][0], target)
    assert.equal(pending[i][1], key)
    assert.deepEqual(pending[i][2], value)
  }
}

test('a project with nothing to normalize queues nothing and reads its own workspace', () => {
  const data = album(),
    { workspace, total, pending } = inspectProject(data)
  assert.equal(workspace, data.workspace)
  assert.equal(total, 1)
  assert.deepEqual(pending, [])
})

test('a project with no workspace reads its folders from the root', () => {
  const data = album((d) => delete d.workspace)
  assert.equal(inspectProject(data).workspace, data)
})

test('a legacy project queues every write in order and changes nothing yet', () => {
  const template = { id: 'tpl_a', h: '1', v: '0' },
    page = { photos: null, template },
    identity = { version: '1', roots: {}, assets: {} },
    data = { totalActivePages: '1', workspace: { identity }, albumPages: { 1: page } },
    before = JSON.stringify(data),
    { pending } = inspectProject(data)
  assertQueued(pending, [
    [template, 'h', 1],
    [template, 'v', 0],
    [page, 'photos', []],
    [identity, 'version', 1],
    [data, 'version', 1],
    [data, 'totalActivePages', 1],
  ])
  assert.equal(JSON.stringify(data), before)
})

test('a project with no pages queues its version, count and an empty page list', () => {
  const data = {},
    { pending, total, workspace } = inspectProject(data)
  assertQueued(pending, [
    [data, 'version', 1],
    [data, 'totalActivePages', 1],
    [data, 'albumPages', {}],
  ])
  assert.equal(total, 1)
  assert.equal(workspace, data)
})

for (const [name, change, total, queued] of [
  ['the count as digits', (d) => (d.totalActivePages = '2'), 2, 2],
  ['a count of 0 with pages', (d) => ((d.totalActivePages = 0), (d.albumPages = { 3: {} })), 3, 3],
  ['a count of 0 with no pages', (d) => ((d.totalActivePages = 0), (d.albumPages = {})), 1, 1],
  ['no count with sparse pages', (d) => (delete d.totalActivePages, (d.albumPages = { 2: {}, 5: {} })), 5, 5],
  ['a count past the last page', (d) => (d.totalActivePages = 4), 4, undefined],
])
  test(`inspectProject counts ${name}`, () => {
    const data = album(change),
      inspected = inspectProject(data)
    assert.equal(inspected.total, total)
    const write = inspected.pending.find(([, key]) => key === 'totalActivePages')
    assert.equal(write?.[2], queued)
  })

test('the same template object on two spreads is queued once per spread', () => {
  const template = { id: 'tpl_a', h: '2' },
    data = album((d) => (d.albumPages = { 1: { template }, 2: { template } }))
  data.totalActivePages = 2
  const writes = inspectProject(data).pending.filter(([target]) => target === template)
  assert.deepEqual(
    writes.map(([, key, value]) => [key, value]),
    [
      ['h', 2],
      ['h', 2],
    ],
  )
})

const reserved = ['id', 'oldId', 'newId', 'templateId', 'a', 'b']
const invalidOps = [
  ['a list that is not one', () => ({}), 'operations', ARRAY],
  ['an empty list', () => [], 'operations', 'choose at least one operation'],
  ['1,001 operations', () => Array(1001).fill({ op: 'clearSpread' }), 'operations', items(1000), LIMIT],
  ['an entry that is not an object', () => [5], 'operations[0]', OBJECT],
  ['an unknown operation', () => [{ op: 'nope' }], 'operations[0]', 'unknown album operation `nope`'],
  ['a missing operation name', () => [{}], 'operations[0]', 'unknown album operation `undefined`'],
  [
    'a later unknown operation',
    () => [{ op: 'clearSpread' }, { op: 'nope' }],
    'operations[1]',
    'unknown album operation `nope`',
  ],
  ['a spread of 0', () => [{ op: 'clearSpread', n: 0 }], 'operation clearSpread.n spread', whole(1, 10000)],
  [
    'a spread past the limit',
    () => [{ op: 'clearSpread', n: 10001 }],
    'operation clearSpread.n spread',
    whole(1, 10000),
    LIMIT,
  ],
  ['an insertion at 0', () => [{ op: 'insertSpread', at: 0 }], 'operation insertSpread.at spread', whole(1, 10001)],
  [
    'an insertion past the end',
    () => [{ op: 'insertSpread', at: 10002 }],
    'operation insertSpread.at spread',
    whole(1, 10001),
    LIMIT,
  ],
  ['a move with no source', () => [{ op: 'moveSpread', to: 1 }], 'operation moveSpread.from', whole(1, 10000)],
  ['a move with no target', () => [{ op: 'moveSpread', from: 1 }], 'operation moveSpread.to', whole(1, 10000)],
  [
    'a move from past the limit',
    () => [{ op: 'moveSpread', from: 10001, to: 1 }],
    'operation moveSpread.from',
    whole(1, 10000),
    LIMIT,
  ],
  [
    'a move to past the limit',
    () => [{ op: 'moveSpread', from: 1, to: 10001 }],
    'operation moveSpread.to',
    whole(1, 10000),
    LIMIT,
  ],
  ['a negative index', () => [{ op: 'movePhoto', index: -1 }], 'operation movePhoto.index', whole(0, 1000)],
  [
    'an index past the limit',
    () => [{ op: 'movePhoto', index: 1001 }],
    'operation movePhoto.index',
    whole(0, 1000),
    LIMIT,
  ],
  ['photo ids that are text', () => [{ op: 'setPhotos', photoIds: 'x' }], 'operation setPhotos.photoIds', ARRAY],
  ['photo ids of null', () => [{ op: 'setPhotos', photoIds: null }], 'operation setPhotos.photoIds', ARRAY],
  [
    '1,001 photo ids',
    () => [{ op: 'setPhotos', photoIds: Array(1001).fill('a') }],
    'operation setPhotos.photoIds',
    items(1000),
    LIMIT,
  ],
  [
    '250,001 ids to rotate',
    () => [{ op: 'rotatePhotos', ids: Array(250001).fill('a') }],
    'operation rotatePhotos.ids',
    items(250000),
    LIMIT,
  ],
  [
    '1,001 ids to add',
    () => [{ op: 'addPhoto', ids: Array(1001).fill('a') }],
    'operation addPhoto.ids',
    items(1000),
    LIMIT,
  ],
  [
    'a reserved photo id, by position',
    () => [{ op: 'setPhotos', photoIds: ['a', 'constructor'] }],
    'operation setPhotos.photoIds[1]',
    RESERVED,
  ],
  [
    'a reserved id, by position',
    () => [{ op: 'rotatePhotos', ids: ['a', 'b', 'prototype'] }],
    'operation rotatePhotos.ids[2]',
    RESERVED,
  ],
  ['no photo list on setPhotos', () => [{ op: 'setPhotos' }], 'operation setPhotos.photoIds', ARRAY],
  ...reserved.map((field) => [
    `a reserved ${field}`,
    () => [{ op: 'swapPhotos', [field]: 'constructor' }],
    `operation swapPhotos.${field}`,
    RESERVED,
  ]),
  [
    'photo folders that are text',
    () => [{ op: 'setPhotoFolders', folders: 'x' }],
    'operation setPhotoFolders.folders',
    ARRAY,
  ],
  ['no photo folders', () => [{ op: 'setPhotoFolders' }], 'operation setPhotoFolders.folders', ARRAY],
  [
    'a relative photo folder',
    () => [{ op: 'setPhotoFolders', folders: ['x'] }],
    'operation setPhotoFolders.folders[0]',
    ABSOLUTE,
  ],
  [
    'collections that are text',
    () => [{ op: 'setCollections', collections: 'x' }],
    'operation setCollections.collections',
    ARRAY,
  ],
  [
    'a relative collection',
    () => [{ op: 'setCollections', collections: ['x'] }],
    'operation setCollections.collections[0]',
    ABSOLUTE,
  ],
  [
    'an output folder that is a number',
    () => [{ op: 'setOutputFolder', folder: 5 }],
    'operation setOutputFolder.folder',
    SHEETS,
  ],
  [
    'a relative output folder',
    () => [{ op: 'setOutputFolder', folder: 'out' }],
    'operation setOutputFolder.folder',
    SHEETS,
  ],
  [
    'an output folder past the length limit',
    () => [{ op: 'setOutputFolder', folder: `/${'a'.repeat(32768)}` }],
    'operation setOutputFolder.folder',
    text(32768),
  ],
  [
    'an output folder with a NUL',
    () => [{ op: 'setOutputFolder', folder: bad }],
    'operation setOutputFolder.folder',
    text(32768),
  ],
  [
    'too many sheets',
    () => [{ op: 'autoFill', desiredSheets: 10001 }],
    'operation autoFill.desiredSheets spreads',
    whole(1, 10000),
    LIMIT,
  ],
  [
    'too high a minimum',
    () => [{ op: 'autoFill', min: 1001 }],
    'operation autoFill.min spreads',
    whole(1, 1000),
    LIMIT,
  ],
  [
    'too high a maximum',
    () => [{ op: 'autoFill', max: 1001 }],
    'operation autoFill.max spreads',
    whole(1, 1000),
    LIMIT,
  ],
  [
    'no sheets',
    () => [{ op: 'autoFill', desiredSheets: 0 }],
    'operation autoFill.desiredSheets spreads',
    whole(1, 10000),
  ],
  ...['by', 'scale', 'ox', 'oy'].map((field) => [
    `an endless ${field}`,
    () => [{ op: 'placePhoto', [field]: Infinity }],
    `operation placePhoto.${field}`,
    FINITE,
  ]),
  ['an adjustment that is a number', () => [{ op: 'adjustPhoto', adjust: 5 }], 'operation adjustPhoto.adjust', OBJECT],
  [
    'an adjustment in words',
    () => [{ op: 'adjustPhoto', adjust: { exposure: 'x' } }],
    'imageAdjustments.chosen.exposure',
    FINITE,
  ],
  [
    'a black-and-white flag of 1',
    () => [{ op: 'adjustPhoto', adjust: { bw: 1 } }],
    'imageAdjustments.chosen.bw',
    'expected a boolean',
  ],
  [
    'over a million ids in all',
    () => Array(5).fill({ op: 'rotatePhotos', ids: Array(250000).fill('a') }),
    'operations references',
    items(1000000),
    LIMIT,
  ],
]

const firstOps = [
  ['the name before anything else', () => [{ op: 'nope', n: 0 }], 'operations[0]', 'unknown album operation `nope`'],
  [
    'the spread before the insertion',
    () => [{ op: 'insertSpread', n: 0, at: 0 }],
    'operation insertSpread.n spread',
    whole(1, 10000),
  ],
  ['the spread before the move', () => [{ op: 'moveSpread', n: 0 }], 'operation moveSpread.n spread', whole(1, 10000)],
  [
    'the source before the target',
    () => [{ op: 'moveSpread', from: 0, to: 0 }],
    'operation moveSpread.from',
    whole(1, 10000),
  ],
  [
    'the move before the index',
    () => [{ op: 'moveSpread', from: 1, index: -1 }],
    'operation moveSpread.to',
    whole(1, 10000),
  ],
  [
    'the index before the photo list',
    () => [{ op: 'movePhoto', index: -1, photoIds: 'x' }],
    'operation movePhoto.index',
    whole(0, 1000),
  ],
  [
    'photo ids before other ids',
    () => [{ op: 'movePhoto', photoIds: 'x', ids: 'x' }],
    'operation movePhoto.photoIds',
    ARRAY,
  ],
  ['ids before the missing photo list', () => [{ op: 'setPhotos', ids: 'x' }], 'operation setPhotos.ids', ARRAY],
  [
    'the missing photo list before names',
    () => [{ op: 'setPhotos', id: 'constructor' }],
    'operation setPhotos.photoIds',
    ARRAY,
  ],
  ...reserved
    .slice(0, -1)
    .map((field, i) => [
      `${field} before ${reserved[i + 1]}`,
      () => [{ op: 'swapPhotos', [field]: 'constructor', [reserved[i + 1]]: 'constructor' }],
      `operation swapPhotos.${field}`,
      RESERVED,
    ]),
  [
    'names before folders',
    () => [{ op: 'setPhotoFolders', b: 'constructor', folders: 'x' }],
    'operation setPhotoFolders.b',
    RESERVED,
  ],
  [
    'names before collections',
    () => [{ op: 'setCollections', b: 'constructor', collections: 'x' }],
    'operation setCollections.b',
    RESERVED,
  ],
  [
    'names before the output folder',
    () => [{ op: 'setOutputFolder', b: 'constructor', folder: 5 }],
    'operation setOutputFolder.b',
    RESERVED,
  ],
  ['names before autoFill', () => [{ op: 'autoFill', b: 'constructor', min: 0 }], 'operation autoFill.b', RESERVED],
  [
    'folders before numbers',
    () => [{ op: 'setPhotoFolders', folders: 'x', by: 'x' }],
    'operation setPhotoFolders.folders',
    ARRAY,
  ],
  [
    'collections before numbers',
    () => [{ op: 'setCollections', collections: 'x', by: 'x' }],
    'operation setCollections.collections',
    ARRAY,
  ],
  [
    'the output folder before numbers',
    () => [{ op: 'setOutputFolder', folder: 5, by: 'x' }],
    'operation setOutputFolder.folder',
    SHEETS,
  ],
  [
    'sheets before the minimum',
    () => [{ op: 'autoFill', desiredSheets: 0, min: 0 }],
    'operation autoFill.desiredSheets spreads',
    whole(1, 10000),
  ],
  [
    'the minimum before the maximum',
    () => [{ op: 'autoFill', min: 0, max: 0 }],
    'operation autoFill.min spreads',
    whole(1, 1000),
  ],
  [
    'autoFill before numbers',
    () => [{ op: 'autoFill', max: 0, by: 'x' }],
    'operation autoFill.max spreads',
    whole(1, 1000),
  ],
  ['by before scale', () => [{ op: 'placePhoto', by: 'x', scale: 'x' }], 'operation placePhoto.by', FINITE],
  ['scale before ox', () => [{ op: 'placePhoto', scale: 'x', ox: 'x' }], 'operation placePhoto.scale', FINITE],
  ['ox before oy', () => [{ op: 'placePhoto', ox: 'x', oy: 'x' }], 'operation placePhoto.ox', FINITE],
  [
    'numbers before the adjustment',
    () => [{ op: 'adjustPhoto', oy: 'x', adjust: 5 }],
    'operation adjustPhoto.oy',
    FINITE,
  ],
  [
    'one operation before the next',
    () => [{ op: 'clearSpread', n: 0 }, { op: 'nope' }],
    'operation clearSpread.n spread',
    whole(1, 10000),
  ],
  [
    'a later operation before the total',
    () => [...Array(5).fill({ op: 'rotatePhotos', ids: Array(250000).fill('a') }), { op: 'nope' }],
    'operations[5]',
    'unknown album operation `nope`',
  ],
]

for (const [name, ops, field, detail, code] of invalidOps)
  test(`validateOperations refuses ${name}`, () => {
    refused(() => validateOperations(ops()), field, detail, code)
  })

for (const [name, ops, field, detail, code] of firstOps)
  test(`first failure wins: ${name}`, () => {
    refused(() => validateOperations(ops()), field, detail, code)
  })

for (const [name, ops] of [
  ['1,000 operations', () => Array(1000).fill({ op: 'clearSpread' })],
  ['the last spread', () => [{ op: 'clearSpread', n: 10000 }]],
  ['an insertion after the last spread', () => [{ op: 'insertSpread', at: 10001 }]],
  ['the last spreads moved', () => [{ op: 'moveSpread', from: 10000, to: 10000 }]],
  [
    'the first and last index',
    () => [
      { op: 'movePhoto', index: 0 },
      { op: 'movePhoto', index: 1000 },
    ],
  ],
  ['1,000 photo ids', () => [{ op: 'setPhotos', photoIds: Array(1000).fill('a') }]],
  ['250,000 ids', () => [{ op: 'rotatePhotos', ids: Array(250000).fill('a') }]],
  ['1,000 ids to add', () => [{ op: 'addPhoto', ids: Array(1000).fill('a') }]],
  ['exactly a million ids', () => Array(4).fill({ op: 'rotatePhotos', ids: Array(250000).fill('a') })],
  ['every name', () => [{ op: 'swapPhotos', id: 'a', oldId: 'b', newId: 'c', templateId: 'd', a: 'e', b: 'f' }]],
  ['an absolute output folder', () => [{ op: 'setOutputFolder', folder: '/out' }]],
  ['absolute folders', () => [{ op: 'setPhotoFolders', folders: ['/a'] }]],
  ['absolute collections', () => [{ op: 'setCollections', collections: ['/a'] }]],
  ['autoFill with nothing chosen', () => [{ op: 'autoFill' }]],
  ['the greatest autoFill', () => [{ op: 'autoFill', desiredSheets: 10000, min: 1000, max: 1000 }]],
  ['finite numbers', () => [{ op: 'placePhoto', by: 1, scale: 2, ox: 3, oy: 4 }]],
  ['a finished adjustment', () => [{ op: 'adjustPhoto', adjust: { exposure: 1, bw: true } }]],
])
  test(`validateOperations accepts ${name}`, () => {
    const list = ops()
    assert.equal(validateOperations(list), list)
  })
