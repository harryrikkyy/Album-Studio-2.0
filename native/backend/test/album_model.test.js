'use strict'
// What openAlbum makes of a project: the model the interface reads, the conflicts it reports and in
// what order, and what it changes in the caller's data, which an edit then saves.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { fakeJpeg, makeProject } = require('./fixtures')
const { openAlbum } = require('../lib/album')

const A1 = 'img_My_Shoot_A1_jpg'
const B2 = 'img_My_Shoot_B2_jpg'
const C3 = 'img_My_Shoot_C3_jpg'

function album(t, change = () => {}) {
  const f = makeProject()
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }))
  const file = path.join(f.proj, 'project.json'),
    data = JSON.parse(fs.readFileSync(file, 'utf8'))
  change(data, f)
  return { ...f, file, data, open: () => openAlbum({ path: f.proj }, { data }) }
}

const photo = (relativePath, legacyId, more = {}) => ({
  kind: 'photo',
  rootId: 'root_shoot',
  relativePath,
  legacyId,
  ...more,
})
const THUMB = (name) => `_Thumbnails/${name}.jpg`
function registry(d, f, assets, roots = {}) {
  d.workspace.identity = {
    version: 1,
    roots: { root_shoot: { kind: 'photo', path: f.shoot }, ...roots },
    assets: structuredClone(assets),
  }
}

test('a request with no path is refused before anything is read', async () => {
  await assert.rejects(openAlbum({}), { message: 'missing `path`' })
  await assert.rejects(openAlbum({ path: '' }), { message: 'missing `path`' })
})

test('a project that can’t be read says which file and why', async (t) => {
  const f = album(t)
  fs.writeFileSync(f.file, '{ not json')
  await assert.rejects(openAlbum({ path: f.proj }), /^Error: project\.json couldn't be read: .*JSON/)
})

test('a project handed in is used instead of the file, which isn’t read', async (t) => {
  const f = album(t, (d) => (d.savedAt = 'handed in'))
  fs.writeFileSync(f.file, '{ not json')
  assert.equal((await f.open()).savedAt, 'handed in')
})

test('a project on disk is read when nothing is handed in', async (t) => {
  const f = album(t)
  assert.equal((await openAlbum({ path: f.proj })).savedAt, f.data.savedAt)
})

test('a model names its album, and hides each folder’s photos behind a count', async (t) => {
  const f = album(t),
    model = await f.open()
  assert.equal(model.path, f.proj)
  assert.equal(model.file, f.file)
  assert.equal(model.name, 'Album')
  assert.equal(model.outputFolder, path.join(f.root, 'out'))
  assert.deepEqual(model.photoFolders, [{ path: f.shoot, name: 'My Shoot', exists: true, hasThumbs: true, count: 3 }])
  assert.deepEqual(model.templateCollections, [{ path: f.tpls, name: 'Templates 2026' }])
  assert.deepEqual(model.pool, [A1, B2, C3])
  assert.deepEqual(model.stats, { spreads: 2, photos: 3, used: 2, planned: 2 })
  assert.deepEqual(model.identityConflicts, [])
})

test('a project with nothing saved yet reads as empty, not broken', async (t) => {
  const f = album(t, (d) => {
    delete d.savedAt
    delete d.workspace.outputToken
    delete d.workspace.imageTokens
    delete d.workspace.templateTokens
    d.albumPages = {}
    d.totalActivePages = 0
  })
  const model = await f.open()
  assert.equal(model.savedAt, null)
  assert.equal(model.outputFolder, null)
  assert.deepEqual(model.photoFolders, [])
  assert.deepEqual(model.templateCollections, [])
  assert.deepEqual(model.stats, { spreads: 1, photos: 0, used: 0, planned: 0 })
})

test('an old project with no workspace keeps its folders at the top', async (t) => {
  const f = album(t, (d) => {
    Object.assign(d, d.workspace)
    delete d.workspace
  })
  const model = await f.open()
  assert.deepEqual(model.pool, [A1, B2, C3])
  assert.equal(model.spreads[0].template.file, path.join(f.tpls, '1h1v_0001.psd'))
  assert.equal(model.outputFolder, path.join(f.root, 'out'))
  assert.equal(model.spreads[1].edited, true)
})

test('a page with no id finds its sheet by position; a page with one doesn’t', async (t) => {
  const f = album(t, (d) => (d.albumPages[2].id = 'spread_saved'))
  fs.writeFileSync(path.join(f.root, 'out', 'Page_002.psd'), 'x')
  const [first, second] = (await f.open()).spreads
  assert.equal(first.sheet, path.join(f.root, 'out', 'Page_001.psd'))
  assert.equal(second.sheet, null)
  assert.match(first.id, /^spread_[0-9a-f]{64}$/)
  assert.equal(second.id, 'spread_saved')
  assert.equal(f.data.albumPages[1].id, first.id)
})

test('spreads past the saved pages are made, and saved in the caller’s data', async (t) => {
  const f = album(t, (d) => (d.totalActivePages = 3)),
    model = await f.open()
  const { id, ...rest } = model.spreads[2]
  assert.deepEqual(rest, {
    n: 3,
    photoIds: [],
    missingPhotos: 0,
    template: null,
    proof: null,
    sheet: null,
    edited: false,
  })
  assert.deepEqual(f.data.albumPages[3], { photos: [], template: null, id })
})

test('photos saved as null read as an empty spread', async (t) => {
  const f = album(t, (d) => (d.albumPages[1].photos = null)),
    model = await f.open()
  assert.deepEqual(model.spreads[0].photoIds, [])
  assert.deepEqual(f.data.albumPages[1].photos, [])
  assert.equal(model.stats.planned, 1)
})

for (const [name, value, other, read] of [
  ['imageRotations', 90, 180, (ph) => ph.rotation],
  ['imagePlacements', { scale: 2 }, { scale: 3 }, (ph) => ph.placement],
  ['imageAdjustments', { exposure: 1 }, { exposure: 2 }, (ph) => ph.adjust],
]) {
  const saved = (assets) => (d, f) => {
    registry(d, f, assets)
    d.workspace.imageRotations = {}
  }
  const owned = { img_new: photo(THUMB('A1'), 'img_old') }

  test(`edits under an old name in ${name} move to the photo that owns the name`, async (t) => {
    const f = album(t, (d, s) => {
        saved(owned)(d, s)
        d.workspace[name] = { img_old: value }
      }),
      model = await f.open()
    assert.deepEqual(f.data.workspace[name], { img_new: value })
    assert.deepEqual(read(model.photos.img_new), value)
    assert.deepEqual(model.identityConflicts, [])
  })

  test(`edits in ${name} under another old name move too`, async (t) => {
    const f = album(t, (d, s) => {
      saved({ img_new: photo(THUMB('A1'), 'img_first', { legacyAliases: ['img_old'] }) })(d, s)
      d.workspace[name] = { img_old: value }
    })
    await f.open()
    assert.deepEqual(f.data.workspace[name], { img_new: value })
  })

  test(`identical edits in ${name} under both names become one`, async (t) => {
    const f = album(t, (d, s) => {
        saved(owned)(d, s)
        d.workspace[name] = { img_old: value, img_new: structuredClone(value) }
      }),
      model = await f.open()
    assert.deepEqual(f.data.workspace[name], { img_new: value })
    assert.deepEqual(model.identityConflicts, [])
  })

  test(`different edits in ${name} under both names stay, and the old name is blocked`, async (t) => {
    const f = album(t, (d, s) => {
        saved(owned)(d, s)
        d.workspace[name] = { img_old: value, img_new: other }
        d.albumPages[1].photos = [{ id: 'img_old' }]
      }),
      model = await f.open()
    assert.deepEqual(f.data.workspace[name], { img_old: value, img_new: other })
    assert.deepEqual(model.identityConflicts, [
      { kind: 'photo', id: 'img_old', reason: 'conflicting-alias-adjustment', field: name, candidates: ['img_new'] },
    ])
    assert.equal(f.data.albumPages[1].photos[0].id, 'img_old')
    assert.deepEqual(model.spreads[0].photoIds, ['img_old'])
    assert.equal(model.spreads[0].missingPhotos, 1)
    assert.deepEqual(model.photos.img_new.usedOn, [])
  })

  test(`edits in ${name} under a name two photos claim stay put and are reported`, async (t) => {
    const f = album(t, (d, s) => {
        saved({ img_new: photo(THUMB('A1'), 'img_old'), img_two: photo(THUMB('B2'), 'img_old') })(d, s)
        d.workspace[name] = { img_old: value }
      }),
      model = await f.open()
    assert.deepEqual(f.data.workspace[name], { img_old: value })
    assert.deepEqual(model.identityConflicts, [
      { kind: 'photo', id: 'img_old', reason: 'ambiguous-adjustment', field: name, candidates: ['img_new', 'img_two'] },
    ])
  })

  test(`edits in ${name} under a name a template shares still move to the photo`, async (t) => {
    const f = album(t, (d, s) => {
      saved(owned)(d, s)
      d.workspace.identity.roots.root_t = { kind: 'template', path: s.tpls }
      d.workspace.identity.assets.tpl_x = {
        kind: 'template',
        rootId: 'root_t',
        relativePath: 'x.psd',
        legacyId: 'img_old',
      }
      d.workspace[name] = { img_old: value }
    })
    await f.open()
    assert.deepEqual(f.data.workspace[name], { img_new: value })
  })

  test(`edits in ${name} under a name nobody owns are left alone`, async (t) => {
    const f = album(t, (d) => (d.workspace[name] = { img_nobody: value })),
      model = await f.open()
    assert.deepEqual(f.data.workspace[name], { img_nobody: value })
    assert.deepEqual(model.identityConflicts, [])
  })

  test(`edits in ${name} under the photo’s own id are left alone`, async (t) => {
    const f = album(t, (d, s) => {
      saved(owned)(d, s)
      d.workspace[name] = { img_new: value }
    })
    await f.open()
    assert.deepEqual(f.data.workspace[name], { img_new: value })
  })
}

test('an old name blocked in one map is still moved in another, and stays blocked', async (t) => {
  const f = album(t, (d, s) => {
      registry(d, s, { img_new: photo(THUMB('A1'), 'img_old') })
      d.workspace.imageRotations = { img_old: 90, img_new: 180 }
      d.workspace.imagePlacements = { img_old: { scale: 2 } }
      d.albumPages[1].photos = [{ id: 'img_old' }]
    }),
    model = await f.open()
  assert.deepEqual(f.data.workspace.imagePlacements, { img_new: { scale: 2 } })
  assert.deepEqual(f.data.workspace.imageRotations, { img_old: 90, img_new: 180 })
  assert.equal(f.data.albumPages[1].photos[0].id, 'img_old')
  assert.deepEqual(model.photos.img_new.placement, { scale: 2 })
})

test('a spread under a blocked old name keeps that name, though the photo still answers to it', async (t) => {
  const f = album(t, (d, s) => {
      registry(d, s, { img_new: photo(THUMB('A1'), A1) })
      d.workspace.imageRotations = { [A1]: 90, img_new: 180 }
      d.albumPages[1].photos = [{ id: A1 }]
    }),
    model = await f.open()
  assert.equal(f.data.albumPages[1].photos[0].id, A1)
  assert.deepEqual(model.photos.img_new.usedOn, [])
})

test('a page of null is the project’s own refusal, not a crash reading it', async (t) => {
  const f = album(t, (d) => (d.albumPages[1] = null))
  await assert.rejects(f.open(), { code: 'PROJECT_INVALID' })
})

test('a project with no pages at all still gives every spread its id', async (t) => {
  const f = album(t, (d) => {
      delete d.albumPages
      d.totalActivePages = 2
    }),
    model = await f.open()
  assert.deepEqual(
    model.spreads.map((spread) => spread.id),
    [f.data.albumPages[1].id, f.data.albumPages[2].id],
  )
  assert.match(model.spreads[1].id, /^spread_/)
})

test('conflicts come in a fixed order: sources, catalogue, old names, then spread by spread', async (t) => {
  const f = album(t, (d, s) => {
    const alias = path.join(s.root, 'ShootAlias'),
      templates = path.join(s.root, 'TemplateAlias')
    fs.symlinkSync(s.shoot, alias)
    fs.symlinkSync(s.tpls, templates)
    d.workspace.imageTokens = [s.shoot, alias]
    d.workspace.templateTokens = [s.tpls, templates]
    const template = (relativePath, legacyId) => ({ kind: 'template', rootId: 'root_t', relativePath, legacyId })
    registry(
      d,
      s,
      {
        img_new: photo(THUMB('A1'), 'img_old'),
        img_c: photo(THUMB('C3'), 'img_c_old'),
        img_x: photo('gone/x.jpg', 'img_dup'),
        img_y: photo('gone/y.jpg', 'img_dup'),
        tpl_x: template('x.psd', 'tpl_dup'),
        tpl_y: template('y.psd', 'tpl_dup'),
      },
      {
        root_alias: { kind: 'photo', path: alias },
        root_t: { kind: 'template', path: s.tpls },
        root_ta: { kind: 'template', path: templates },
      },
    )
    d.workspace.imageRotations = { img_new: 90, img_old: 180 }
    d.workspace.imagePlacements = {
      img_new: { scale: 1 },
      img_old: { scale: 2 },
      img_c: { scale: 1 },
      img_c_old: { scale: 2 },
    }
    d.workspace.imageAdjustments = { img_new: { exposure: 1 }, img_old: { exposure: 2 } }
    d.albumPages = {
      1: { photos: [{ id: 'img_dup' }], template: { id: 'tpl_dup' } },
      2: { photos: [{ id: 'img_dup' }], template: { id: 'tpl_dup' } },
    }
  })
  const conflicts = (await f.open()).identityConflicts
  assert.deepEqual(
    conflicts.map((c) => [c.reason, c.field ?? null, c.id, c.n ?? null]),
    [
      ['physical-source-alias', 'sourceRoots', 'root_shoot', null],
      ['physical-source-alias', 'sourceRoots', 'root_t', null],
      ['conflicting-alias-adjustment', 'imageRotations', 'img_old', null],
      ['conflicting-alias-adjustment', 'imagePlacements', 'img_old', null],
      ['conflicting-alias-adjustment', 'imagePlacements', 'img_c_old', null],
      ['conflicting-alias-adjustment', 'imageAdjustments', 'img_old', null],
      ['ambiguous-reference', null, 'img_dup', 1],
      ['ambiguous-reference', null, 'tpl_dup', 1],
      ['ambiguous-reference', null, 'img_dup', 2],
      ['ambiguous-reference', null, 'tpl_dup', 2],
    ],
  )
  assert.deepEqual(conflicts[6], {
    kind: 'photo',
    id: 'img_dup',
    reason: 'ambiguous-reference',
    candidates: ['img_x', 'img_y'],
    n: 1,
  })
})

test('a spread reads its photos, and a photo records every place it is used', async (t) => {
  const f = album(t, (d) => {
      d.albumPages[1].photos = [{ id: A1 }, { id: A1, orient: 'h' }, { id: 'img_gone' }]
      d.albumPages[2].photos = [{ id: A1, orient: 'v' }, { id: B2 }]
    }),
    model = await f.open()
  assert.deepEqual(model.spreads[0].photoIds, [A1, A1, 'img_gone'])
  assert.equal(model.spreads[0].missingPhotos, 1)
  assert.deepEqual(model.photos[A1].usedOn, [1, 1, 2])
  assert.equal(model.photos[A1].orient, 'v')
  assert.deepEqual(model.stats, { spreads: 2, photos: 3, used: 2, planned: 2 })
})

test('a photo no spread oriented takes its orientation from its thumbnail', async (t) => {
  const f = album(t, (d) => (d.albumPages[1].photos = [{ id: A1 }, { id: B2 }])),
    model = await f.open()
  assert.equal(model.photos[A1].orient, 'h')
  assert.equal(model.photos[B2].orient, 'v')
})

test('a recorded orientation stands, whatever the thumbnail says', async (t) => {
  const f = album(t, (d) => (d.albumPages[1].photos = [{ id: A1, orient: 'v' }]))
  assert.equal((await f.open()).photos[A1].orient, 'v')
})

test('a reference to a photo no longer on disk takes the saved id, and is missing', async (t) => {
  const f = album(t, (d, s) => {
      registry(d, s, { img_gone: photo(THUMB('Z'), 'img_zed') })
      d.albumPages[1].photos = [{ id: 'img_zed', url: pathToFileURL(path.join(s.shoot, THUMB('Z'))).href }]
    }),
    model = await f.open()
  assert.equal(f.data.albumPages[1].photos[0].id, 'img_gone')
  assert.deepEqual(model.spreads[0].photoIds, ['img_gone'])
  assert.equal(model.spreads[0].missingPhotos, 1)
})

test('a reference under an old name takes the photo’s id in the caller’s data', async (t) => {
  const f = album(t, (d, s) => {
      registry(d, s, { img_new: photo(THUMB('A1'), A1) })
      d.albumPages[1].photos = [{ id: A1, orient: 'h' }]
    }),
    model = await f.open()
  assert.equal(f.data.albumPages[1].photos[0].id, 'img_new')
  assert.deepEqual(model.photos.img_new.usedOn, [1])
  assert.equal(model.photos.img_new.orient, 'h')
})

test('a template under an old name takes the catalogue’s id', async (t) => {
  const f = album(t, (d, s) => {
      const legacyId = 'tpl_Templates_2026_1h1v_0001_psd'
      registry(
        d,
        s,
        { tpl_new: { kind: 'template', rootId: 'root_t', relativePath: '1h1v_0001.psd', legacyId } },
        {
          root_t: { kind: 'template', path: s.tpls },
        },
      )
      d.albumPages[1].template = { id: legacyId, name: 'Saved' }
    }),
    model = await f.open()
  assert.equal(f.data.albumPages[1].template.id, 'tpl_new')
  assert.deepEqual(model.spreads[0].template, {
    id: 'tpl_new',
    name: 'Saved',
    h: null,
    v: null,
    file: path.join(f.tpls, '1h1v_0001.psd'),
    preview: path.join(f.tpls, 'Thumbnails', '1h1v_0001.jpg'),
  })
})

test('a template no longer on disk takes the saved id, with nothing to show', async (t) => {
  const f = album(t, (d, s) => {
      registry(
        d,
        s,
        { tpl_gone: { kind: 'template', rootId: 'root_t', relativePath: 'gone.psd', legacyId: 'tpl_old' } },
        {
          root_t: { kind: 'template', path: s.tpls },
        },
      )
      d.albumPages[1].template = { id: 'tpl_old', file: path.join(s.tpls, 'gone.psd'), h: 0, v: 0 }
    }),
    model = await f.open()
  assert.equal(f.data.albumPages[1].template.id, 'tpl_gone')
  assert.deepEqual(model.spreads[0].template, { id: 'tpl_gone', name: null, h: 0, v: 0, file: null, preview: null })
})

test('a template nobody knows keeps its saved preview', async (t) => {
  const f = album(t, (d, s) => {
      d.albumPages[1].template = {
        id: 'tpl_nobody',
        url: pathToFileURL(path.join(s.tpls, 'Thumbnails', '1h1v_0001.jpg')).href,
      }
    }),
    model = await f.open()
  assert.deepEqual(model.spreads[0].template, {
    id: 'tpl_nobody',
    name: null,
    h: null,
    v: null,
    file: null,
    preview: path.join(f.tpls, 'Thumbnails', '1h1v_0001.jpg'),
  })
})

test('a spread with no template says so', async (t) => {
  const f = album(t),
    model = await f.open()
  assert.equal(model.spreads[1].template, null)
})

for (const [key, n, edited] of [
  ['pageOverlays', 1, true],
  ['pageLayerEdits', 1, true],
  ['pageBackgrounds', 1, true],
  ['pageLayerEdits', 2, false],
])
  test(`${key} on spread ${n} marks spread 1 as edited: ${edited}`, async (t) => {
    const f = album(t, (d) => {
      delete d.workspace.pageOverlays
      d.workspace[key] = { [n]: [{ kind: 'text' }] }
    })
    assert.equal((await f.open()).spreads[0].edited, edited)
  })

for (const [saved, rotation] of [
  [undefined, 0],
  [0, 0],
  [90, 90],
  [450, 90],
  [-90, 270],
  [360, 0],
  [45.5, 45.5],
])
  test(`a saved turn of ${saved} reads as ${rotation}`, async (t) => {
    const f = album(t, (d) => (d.workspace.imageRotations = saved === undefined ? {} : { [A1]: saved }))
    assert.equal((await f.open()).photos[A1].rotation, rotation)
  })

test('a project saved with no turns at all reads every photo as unturned, and gains none', async (t) => {
  const f = album(t, (d) => delete d.workspace.imageRotations),
    { photos } = await f.open()
  assert.deepEqual(
    [A1, B2, C3].map((id) => photos[id].rotation),
    [0, 0, 0],
  )
  assert.equal('imageRotations' in f.data.workspace, false)
})

test('a photo with no placement or adjustment reads as null, one with them reads them', async (t) => {
  const f = album(t, (d) => {
      d.workspace.imagePlacements = { [A1]: { scale: 2 } }
      d.workspace.imageAdjustments = { [B2]: { exposure: 1 } }
    }),
    { photos } = await f.open()
  assert.deepEqual(photos[A1].placement, { scale: 2 })
  assert.equal(photos[A1].adjust, null)
  assert.equal(photos[B2].placement, null)
  assert.deepEqual(photos[B2].adjust, { exposure: 1 })
})

const size = [
  ['landscape', 400, 266, 0, 'h'],
  ['landscape, turned 90', 400, 266, 90, 'v'],
  ['landscape, turned 180', 400, 266, 180, 'h'],
  ['landscape, turned 270', 400, 266, 270, 'v'],
  ['portrait', 266, 400, 0, 'v'],
  ['portrait, turned 90', 266, 400, 90, 'h'],
  ['portrait, turned 180', 266, 400, 180, 'v'],
  ['portrait, turned 270', 266, 400, 270, 'h'],
  ['square', 300, 300, 0, 'h'],
  ['square, turned 90', 300, 300, 90, 'v'],
  ['no width', 0, 300, 0, null],
  ['no height', 300, 0, 0, null],
]
for (const [name, width, height, turn, orient] of size)
  test(`a thumbnail that is ${name} reads as ${orient}`, async (t) => {
    const f = album(t, (d, s) => {
      fs.writeFileSync(path.join(s.shoot, '_Thumbnails', 'A1.jpg'), fakeJpeg(width, height))
      d.albumPages[1].photos = []
      d.workspace.imageRotations = { [A1]: turn }
    })
    assert.equal((await f.open()).photos[A1].orient, orient)
  })

test('an unreadable thumbnail has no size and no orientation', async (t) => {
  const f = album(t, (d, s) => {
      fs.writeFileSync(path.join(s.shoot, '_Thumbnails', 'A1.jpg'), 'not a picture')
      d.albumPages[1].photos = []
    }),
    { photos } = await f.open()
  assert.equal(photos[A1].width, null)
  assert.equal(photos[A1].orient, null)
})

test('a spread’s files are looked up in order, one spread at a time', async (t) => {
  const f = album(t),
    { access, stat } = fs.promises,
    looked = []
  const note = (real) =>
    async function (file, ...rest) {
      looked.push(String(file))
      await new Promise(setImmediate)
      return real.call(this, file, ...rest)
    }
  t.mock.method(fs.promises, 'access', note(access))
  t.mock.method(fs.promises, 'stat', note(stat))
  await f.open()
  const steps = looked.filter((file) => /Thumbnails\/1h1v|[Pp]age_00/.test(file)).map((file) => path.basename(file))
  assert.deepEqual(steps, [
    '1h1v_0001.jpg',
    'live_page_001.jpg',
    'Page_001.psd',
    'live_page_002.jpg',
    'page_002.jpg',
    'Page_002.psd',
  ])
})
