'use strict'
// Pins scripts/audit_templates.js as a person runs it: real PSDs written by ag-psd, the script run as a child
// process, and its report, output and exit code compared exactly.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const agpsd = require('ag-psd')

const SCRIPT = path.resolve(__dirname, '../scripts/audit_templates.js')
const GUID = '20953ddb-9391-11ec-b4f1-c15674f50bc4'
const RULE = '═'.repeat(64)

// The script's own allocation-only canvas, so ag-psd can write layers that have no pixels.
agpsd.initializeCanvas(
  /** @type {any} */ (
    (width, height) => ({
      width,
      height,
      getContext: () => ({
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      }),
    })
  ),
)

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-audit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function psd(file, children = [], extra = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const bytes = agpsd.writePsd({ width: 4, height: 4, children, ...extra }, { invalidateTextLayers: false })
  fs.writeFileSync(file, Buffer.from(bytes))
  return file
}

/** An ag-psd file with its colour mode and depth changed in the header (offsets 24 and 22). */
function patched(file, { mode = 3, depth = 8, children = [{ name: 'l' }], extra = {} }) {
  const bytes = Buffer.from(agpsd.writePsd({ width: 4, height: 4, children, ...extra }))
  bytes.writeUInt16BE(depth, 22)
  bytes.writeUInt16BE(mode, 24)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return file
}

/** A layerless PSD by the published format: no layer section at all, so ag-psd reads no children. */
function layerless(file) {
  const header = Buffer.alloc(26)
  header.write('8BPS')
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(3, 12)
  header.writeUInt32BE(4, 14)
  header.writeUInt32BE(4, 18)
  header.writeUInt16BE(8, 22)
  header.writeUInt16BE(3, 24)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.concat([header, Buffer.alloc(4 + 4 + 4 + 2), Buffer.alloc(4 * 4 * 3, 128)]))
  return file
}

function audit(...args) {
  const run = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

/** The report entry for one PSD holding these layers. */
function entry(t, children, extra) {
  const dir = folder(t),
    json = path.join(dir, 'report.json')
  psd(path.join(dir, 'a.psd'), children, extra)
  const run = audit(dir, '--json', json)
  assert.equal(run.status, 0, run.stderr)
  const [only, ...rest] = JSON.parse(fs.readFileSync(json, 'utf8'))
  assert.equal(rest.length, 0)
  return only
}

const NOTHING = {
  layers: 0,
  groups: 0,
  frames: 0,
  textLayers: 0,
  clipped: 0,
  hiddenLayers: 0,
  effectsTractable: [],
  effectsHard: [],
  adjustmentLayers: [],
  unsupportedBlends: [],
  smartObjects: 0,
  fonts: [],
}
const counts = (t, children, extra) => {
  const { file: _file, ok, width, height, depth, mode, sizeMB, ...rest } = entry(t, children, extra)
  assert.deepEqual(
    { ok, width, height, depth, mode, sizeMB },
    { ok: true, width: 4, height: 4, depth: 8, mode: 'RGB', sizeMB: 0 },
  )
  return rest
}

test('a document with no layer section counts nothing', (t) => {
  const dir = folder(t),
    json = path.join(dir, 'report.json')
  layerless(path.join(dir, 'a.psd'))
  assert.equal(audit(dir, '--json', json).status, 0)
  const [{ file: _file, ok, width, height, depth, mode, sizeMB, ...rest }] = JSON.parse(fs.readFileSync(json, 'utf8'))
  assert.deepEqual([ok, width, height, depth, mode, sizeMB], [true, 4, 4, 8, 'RGB', 0])
  assert.deepEqual(rest, NOTHING)
})

test('ag-psd writes a document with no layers as one plain layer', (t) => {
  assert.deepEqual(counts(t, []), { ...NOTHING, layers: 1 })
})

test('a group counts as a group, not a layer, and its children are walked, nested twice', (t) => {
  assert.deepEqual(counts(t, [{ name: 'outer', children: [{ name: 'inner', children: [{ name: 'l' }] }] }]), {
    ...NOTHING,
    groups: 2,
    layers: 1,
  })
})

for (const mode of ['hue', 'saturation', 'color', 'luminosity'])
  test(`a group in ${mode} mode is listed as a blend libvips lacks`, (t) => {
    assert.deepEqual(counts(t, [{ name: 'g', blendMode: mode, children: [] }]).unsupportedBlends, [`g:${mode}`])
  })

for (const mode of ['pass through', 'normal', 'multiply'])
  test(`a group in ${mode} mode is not listed`, (t) => {
    assert.deepEqual(counts(t, [{ name: 'g', blendMode: mode, children: [] }]).unsupportedBlends, [])
  })

test('a group listed for its blend still has its own layers listed after it', (t) => {
  const children = [{ name: 'g', blendMode: 'hue', children: [{ name: 'l', blendMode: 'color' }] }]
  assert.deepEqual(counts(t, children).unsupportedBlends, ['g:hue', 'l:color'])
})

for (const mode of ['hue', 'saturation', 'color', 'luminosity'])
  test(`a layer in ${mode} mode is listed as a blend libvips lacks`, (t) => {
    assert.deepEqual(counts(t, [{ name: 'l', blendMode: mode }]).unsupportedBlends, [`l:${mode}`])
  })

test('a layer in multiply mode is not listed', (t) => {
  assert.deepEqual(counts(t, [{ name: 'l', blendMode: 'multiply' }]), { ...NOTHING, layers: 1 })
})

test('hidden and clipped layers are counted', (t) => {
  const children = [
    { name: 'a', hidden: true },
    { name: 'b', clipping: true },
    { name: 'c', hidden: true, clipping: true },
  ]
  assert.deepEqual(counts(t, children), { ...NOTHING, layers: 3, hiddenLayers: 2, clipped: 2 })
})

test('frame layers are found by name, in any case, with or without a number', (t) => {
  const names = [
    'ToolkitHFrame',
    'toolkitvframe 2',
    'TOOLKITHFRAME',
    'a toolkitVframe b',
    'Toolkit frame',
    'ToolkitXFrame',
    '',
  ]
  assert.deepEqual(
    counts(
      t,
      names.map((name) => ({ name })),
    ),
    { ...NOTHING, layers: 7, frames: 4 },
  )
})

test('a font is listed once however many layers use it, and fonts in the order first met', (t) => {
  const text = (name, font) => ({ name, text: { text: 'x', style: { font: { name: font } } } })
  const result = counts(t, [text('a', 'Zapfino'), text('b', 'ArialMT'), text('c', 'Zapfino')])
  assert.deepEqual(result, { ...NOTHING, layers: 3, textLayers: 3, fonts: ['Zapfino', 'ArialMT'] })
})

test('an adjustment layer is listed with its type', (t) => {
  const children = [
    { name: 'bc', adjustment: { type: 'brightness/contrast', brightness: 10, contrast: 0 } },
    { name: 'inv', adjustment: { type: 'invert' } },
  ]
  assert.deepEqual(counts(t, children).adjustmentLayers, ['bc:brightness/contrast', 'inv:invert'])
})

test('a placed layer counts as a smart object', (t) => {
  const placedLayer = {
    id: GUID,
    placed: GUID,
    type: 'raster',
    transform: [0, 0, 4, 0, 4, 4, 0, 4],
    width: 4,
    height: 4,
  }
  const linkedFiles = [{ id: GUID, name: 'x.png', data: new Uint8Array([1, 2, 3]) }]
  assert.deepEqual(counts(t, [{ name: 'so', placedLayer }], { linkedFiles }), {
    ...NOTHING,
    layers: 1,
    smartObjects: 1,
  })
})

const EFFECTS = {
  dropShadow: [{ enabled: true }],
  innerShadow: [{ enabled: true }],
  stroke: [{ enabled: true }],
  solidFill: [{ enabled: true }],
  gradientOverlay: [{ enabled: true }],
  outerGlow: { enabled: true },
  innerGlow: { enabled: true },
  patternOverlay: { enabled: true },
  satin: { enabled: true },
}
test('each enabled effect is listed as hard or tractable, in the order ag-psd reads them', (t) => {
  const result = counts(t, [{ name: 'fx', effects: EFFECTS }])
  assert.deepEqual(result.effectsTractable, ['fx:dropShadow', 'fx:innerShadow', 'fx:solidFill', 'fx:stroke'])
  assert.deepEqual(result.effectsHard, [
    'fx:outerGlow',
    'fx:innerGlow',
    'fx:patternOverlay',
    'fx:gradientOverlay',
    'fx:satin',
  ])
})

test('disabled effects are not listed, and one enabled entry among disabled ones counts once', (t) => {
  const effects = {
    dropShadow: [{ enabled: false }, { enabled: true }, { enabled: false }],
    stroke: [{ enabled: false }],
    outerGlow: { enabled: false },
    satin: { enabled: true },
  }
  const result = counts(t, [{ name: 'fx', effects }])
  assert.deepEqual([result.effectsTractable, result.effectsHard], [['fx:dropShadow'], ['fx:satin']])
})

test('an enabled bevel is a hard effect: listed, flagged on its line and counted in the blockers', (t) => {
  const dir = folder(t),
    json = path.join(dir, 'report.json')
  psd(path.join(dir, 'fx.psd'), [{ name: 'fx', effects: { bevel: { enabled: true } } }])
  const run = audit(dir, '--json', json)
  assert.equal(run.status, 0, run.stderr)
  const [only] = JSON.parse(fs.readFileSync(json, 'utf8'))
  assert.deepEqual([only.effectsTractable, only.effectsHard], [[], ['fx:bevel']])
  const lines = run.stdout.split('\n')
  assert.ok(lines.includes(`  ! ${'fx.psd'.padEnd(34)}   1L  0F  0T   ⚠ 1 hard-effect`), run.stdout)
  assert.ok(lines.includes(`  ⚠ ${'Layer effects — hard (bevel, gradient, glow)'.padEnd(46)}   1/1 (100%)`), run.stdout)
})

test("a layer's switched-off effects are not counted, and its line shows no effect flags", (t) => {
  const dir = folder(t),
    json = path.join(dir, 'report.json')
  const effects = { disabled: true, dropShadow: [{ enabled: true }], outerGlow: { enabled: true } }
  psd(path.join(dir, 'fx.psd'), [{ name: 'fx', effects }])
  const run = audit(dir, '--json', json)
  assert.equal(run.status, 0, run.stderr)
  const [only] = JSON.parse(fs.readFileSync(json, 'utf8'))
  assert.deepEqual([only.effectsTractable, only.effectsHard], [[], []])
  assert.ok(run.stdout.split('\n').includes(`  ✓ ${'fx.psd'.padEnd(34)}   1L  0F  0T`), run.stdout)
})

test('a file that is not a PSD, and a truncated one, are failed entries', (t) => {
  const dir = folder(t),
    json = path.join(dir, 'report.json')
  fs.writeFileSync(path.join(dir, 'a.psd'), 'hello')
  fs.writeFileSync(path.join(dir, 'b.psd'), '8BPS')
  assert.equal(audit(dir, '--json', json).status, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')), [
    { file: path.join(dir, 'a.psd'), ok: false, error: 'not a PSD (bad signature)' },
    {
      file: path.join(dir, 'b.psd'),
      ok: false,
      error: 'Offset is outside the bounds of the DataView',
      width: 0,
      height: 0,
      depth: 0,
      mode: 'Bitmap',
    },
  ])
})

test('usage: no arguments, or --json with no folder, prints the usage line and exits 1', () => {
  const usage = 'usage: node scripts/audit_templates.js <folder|file> [...] [--json out.json]\n'
  assert.deepEqual(audit(), { status: 1, stdout: '', stderr: usage })
  assert.deepEqual(audit('--json', 'out.json'), { status: 1, stdout: '', stderr: usage })
})

test('a folder with no PSDs exits 1, and a missing folder fails with ENOENT', (t) => {
  const dir = folder(t)
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x')
  assert.deepEqual(audit(dir), { status: 1, stdout: '', stderr: 'no .psd files found\n' })
  const missing = audit(path.join(dir, 'gone'))
  assert.equal(missing.status, 1)
  assert.equal(missing.stdout, '')
  assert.match(missing.stderr, /ENOENT: no such file or directory, stat '.*gone'/)
})

test('discovery: any-case .psd names, no dot-files or dot-folders, six folders deep but not seven, and named files', (t) => {
  const dir = folder(t)
  psd(path.join(dir, 'A.PSD'))
  psd(path.join(dir, '.hidden.psd'))
  psd(path.join(dir, '.cache', 'c.psd'))
  psd(path.join(dir, '1', '2', '3', '4', '5', '6', 'six.psd'))
  psd(path.join(dir, '1', '2', '3', '4', '5', '6', '7', 'seven.psd'))
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x')
  const named = path.join(dir, 'notes.txt')
  const run = audit(dir, named)
  assert.equal(run.status, 0)
  const lines = run.stdout.split('\n').filter((line) => /^ {2}[✓!✗] /.test(line))
  assert.deepEqual(lines, [
    `  ✓ ${'six.psd'.padEnd(34)}   1L  0F  0T`,
    `  ✓ ${'A.PSD'.padEnd(34)}   1L  0F  0T`,
    '  ✗ notes.txt  — not a PSD (bad signature)',
  ])
})

test('a library of one: the whole report, word for word', (t) => {
  const dir = folder(t)
  psd(path.join(dir, 'clean.psd'), [{ name: 'l' }])
  assert.deepEqual(audit(dir), {
    status: 0,
    stderr: '',
    stdout: [
      'Auditing 1 template…',
      '',
      `  ✓ ${'clean.psd'.padEnd(34)}   1L  0F  0T`,
      '',
      RULE,
      'BLOCKERS TO RUNNING WITHOUT PHOTOSHOP',
      '',
      `  · ${'Layer effects — hard (bevel, gradient, glow)'.padEnd(46)}   0/1`,
      `  · ${'Layer effects — tractable (shadow, stroke)'.padEnd(46)}   0/1`,
      `  · ${'Adjustment layers (curves, levels, hue/sat)'.padEnd(46)}   0/1`,
      `  · ${'Blend modes libvips lacks'.padEnd(46)}   0/1`,
      `  · ${'Smart objects'.padEnd(46)}   0/1`,
      `  · ${'Not RGB (CMYK/Lab — colour management)'.padEnd(46)}   0/1`,
      `  · ${'Not 8-bit'.padEnd(46)}   0/1`,
      '',
      '  1/1 (100%) templates need NOTHING beyond what already works.',
      '',
    ].join('\n'),
  })
})

test('every flag, alone and together, and the blockers table counts each file once', (t) => {
  const dir = folder(t),
    placedLayer = { id: GUID, placed: GUID, type: 'raster', transform: [0, 0, 4, 0, 4, 4, 0, 4], width: 4, height: 4 },
    linkedFiles = [{ id: GUID, name: 'x.png', data: new Uint8Array([1, 2, 3]) }]
  patched(path.join(dir, 'a-grey.psd'), { mode: 1 })
  patched(path.join(dir, 'b-deep.psd'), { depth: 16 })
  psd(path.join(dir, 'c-hard.psd'), [
    { name: 'h', effects: { satin: { enabled: true }, outerGlow: { enabled: true } } },
  ])
  psd(path.join(dir, 'd-fx.psd'), [{ name: 'f', effects: { stroke: [{ enabled: true }] } }])
  psd(path.join(dir, 'e-adj.psd'), [{ name: 'a', adjustment: { type: 'invert' } }])
  psd(path.join(dir, 'f-blend.psd'), [
    { name: 'b', blendMode: 'hue' },
    { name: 'c', blendMode: 'color' },
  ])
  psd(path.join(dir, 'g-smart.psd'), [{ name: 's', placedLayer }], { linkedFiles })
  psd(
    path.join(dir, 'h-all.psd'),
    [
      { name: 'h', effects: { satin: { enabled: true }, stroke: [{ enabled: true }] } },
      { name: 'a', adjustment: { type: 'invert' } },
      { name: 'b', blendMode: 'luminosity' },
      { name: 's', placedLayer },
    ],
    { linkedFiles },
  )
  psd(path.join(dir, 'i-clean.psd'), [{ name: 'l' }])
  const run = audit(dir)
  assert.equal(run.status, 0, run.stderr)
  const at = (name) => `${name.padEnd(34)}`
  assert.equal(
    run.stdout,
    [
      'Auditing 9 templates…',
      '',
      `  ! ${at('a-grey.psd')}   1L  0F  0T   ⚠ Greyscale`,
      `  ! ${at('b-deep.psd')}   1L  0F  0T   ⚠ 16-bit`,
      `  ! ${at('c-hard.psd')}   1L  0F  0T   ⚠ 2 hard-effect`,
      `  ! ${at('d-fx.psd')}   1L  0F  0T   ⚠ 1 effect`,
      `  ! ${at('e-adj.psd')}   1L  0F  0T   ⚠ 1 adj-layer`,
      `  ! ${at('f-blend.psd')}   2L  0F  0T   ⚠ 2 blend`,
      `  ! ${at('g-smart.psd')}   1L  0F  0T   ⚠ 1 smart-obj`,
      `  ! ${at('h-all.psd')}   4L  0F  0T   ⚠ 1 hard-effect, 1 effect, 1 adj-layer, 1 blend, 1 smart-obj`,
      `  ✓ ${at('i-clean.psd')}   1L  0F  0T`,
      '',
      RULE,
      'BLOCKERS TO RUNNING WITHOUT PHOTOSHOP',
      '',
      `  ⚠ ${'Layer effects — hard (bevel, gradient, glow)'.padEnd(46)}   2/9 (22%)`,
      `  ⚠ ${'Layer effects — tractable (shadow, stroke)'.padEnd(46)}   2/9 (22%)`,
      `  ⚠ ${'Adjustment layers (curves, levels, hue/sat)'.padEnd(46)}   2/9 (22%)`,
      `  ⚠ ${'Blend modes libvips lacks'.padEnd(46)}   2/9 (22%)`,
      `  ⚠ ${'Smart objects'.padEnd(46)}   2/9 (22%)`,
      `  ⚠ ${'Not RGB (CMYK/Lab — colour management)'.padEnd(46)}   1/9 (11%)`,
      `  ⚠ ${'Not 8-bit'.padEnd(46)}   1/9 (11%)`,
      '',
      '  1/9 (11%) templates need NOTHING beyond what already works.',
      '',
    ].join('\n'),
  )
})

test('flags come in a fixed order: mode, depth, hard effects, effects, adjustments, blends, smart objects', (t) => {
  const dir = folder(t),
    placedLayer = { id: GUID, placed: GUID, type: 'raster', transform: [0, 0, 4, 0, 4, 4, 0, 4], width: 4, height: 4 },
    linkedFiles = [{ id: GUID, name: 'x.png', data: new Uint8Array([1, 2, 3]) }]
  const children = [
    { name: 'h', effects: { satin: { enabled: true }, stroke: [{ enabled: true }] } },
    { name: 'a', adjustment: { type: 'invert' } },
    { name: 'b', blendMode: 'luminosity' },
    { name: 's', placedLayer },
  ]
  patched(path.join(dir, 'all.psd'), { mode: 1, depth: 16, children, extra: { linkedFiles } })
  const flags = 'Greyscale, 16-bit, 1 hard-effect, 1 effect, 1 adj-layer, 1 blend, 1 smart-obj'
  assert.equal(audit(dir).stdout.split('\n')[2], `  ! ${'all.psd'.padEnd(34)}   4L  0F  0T   ⚠ ${flags}`)
})

test('CMYK, Lab and unknown modes fail to read and are left out of the table', (t) => {
  const dir = folder(t),
    json = path.join(dir, 'report.json')
  patched(path.join(dir, 'a.psd'), { mode: 4 })
  patched(path.join(dir, 'b.psd'), { mode: 9 })
  patched(path.join(dir, 'c.psd'), { mode: 5 })
  patched(path.join(dir, 'd.psd'), { mode: 12 })
  const run = audit(dir, '--json', json)
  assert.equal(run.status, 0)
  assert.deepEqual(run.stdout.split('\n').slice(2, 6), [
    '  ✗ a.psd  — Color mode not supported: CMYK',
    '  ✗ b.psd  — Color mode not supported: lab',
    '  ✗ c.psd  — Color mode not supported: ',
    '  ✗ d.psd  — Color mode not supported: 12',
  ])
  const lines = run.stdout.split('\n')
  assert.equal(lines[14], `  · ${'Smart objects'.padEnd(46)}   0/0`)
  assert.equal(lines[18], '  0/0 templates need NOTHING beyond what already works.')
  assert.deepEqual(
    JSON.parse(fs.readFileSync(json, 'utf8')).map(({ mode, ok }) => [mode, ok]),
    [
      ['CMYK', false],
      ['Lab', false],
      ['?', false],
      ['12', false],
    ],
  )
})

test('a long name is not padded, and a count of 100 layers fills its column', (t) => {
  const dir = folder(t),
    name = `${'n'.repeat(36)}.psd`
  psd(
    path.join(dir, name),
    Array.from({ length: 100 }, (_, i) => ({ name: `l${i}` })),
  )
  const run = audit(dir)
  assert.equal(run.stdout.split('\n')[2], `  ✓ ${name} 100L  0F  0T`)
})

test('frames and text layers fill their columns', (t) => {
  const dir = folder(t),
    text = (name) => ({ name, text: { text: 'x', style: { font: { name: 'ArialMT' } } } })
  psd(path.join(dir, 'a.psd'), [...Array.from({ length: 12 }, (_, i) => ({ name: `ToolkitHFrame ${i}` })), text('t')])
  assert.equal(audit(dir).stdout.split('\n')[2], `  ✓ ${'a.psd'.padEnd(34)}  13L 12F  1T`)
})

test('fonts across files are listed once, sorted, with their count', (t) => {
  const dir = folder(t),
    text = (name, font) => ({ name, text: { text: 'x', style: { font: { name: font } } } })
  psd(path.join(dir, 'a.psd'), [text('a', 'Zapfino'), text('b', 'ArialMT')])
  psd(path.join(dir, 'b.psd'), [text('c', 'Didot'), text('d', 'ArialMT')])
  const run = audit(dir)
  const ending =
    '  2/2 (100%) templates need NOTHING beyond what already works.\n\n' +
    '  3 fonts referenced — each must be installed for text to render correctly:\n' +
    '    ArialMT, Didot, Zapfino\n'
  assert.ok(run.stdout.endsWith(ending), run.stdout)
})

test('--json writes every entry, failed ones included, and says where', (t) => {
  const dir = folder(t),
    json = path.join(dir, 'report.json')
  psd(path.join(dir, 'a.psd'), [
    { name: 'l', hidden: true },
    { name: 't', text: { text: 'x', style: { font: { name: 'Didot' } } } },
  ])
  fs.writeFileSync(path.join(dir, 'b.psd'), 'nope')
  const run = audit(dir, '--json', json)
  const ending =
    '  1/1 (100%) templates need NOTHING beyond what already works.\n\n' +
    '  1 fonts referenced — each must be installed for text to render correctly:\n    Didot\n\n' +
    `  Full per-template detail written to ${json}\n`
  assert.ok(run.stdout.endsWith(ending), run.stdout)
  assert.equal(fs.readFileSync(json, 'utf8'), JSON.stringify(JSON.parse(fs.readFileSync(json, 'utf8')), null, 2))
  assert.deepEqual(
    JSON.parse(fs.readFileSync(json, 'utf8')).map((r) => [path.basename(r.file), r.ok, r.hiddenLayers]),
    [
      ['a.psd', true, 1],
      ['b.psd', false, undefined],
    ],
  )
})

test('a report that cannot be written fails after the summary, without saying it was written', (t) => {
  const dir = folder(t),
    json = path.join(dir, 'missing', 'report.json')
  psd(path.join(dir, 'a.psd'), [{ name: 'l' }])
  const run = audit(dir, '--json', json)
  assert.equal(run.status, 1)
  assert.match(run.stderr, /ENOENT: no such file or directory, open '.*report\.json'/)
  assert.ok(run.stdout.endsWith('  1/1 (100%) templates need NOTHING beyond what already works.\n'), run.stdout)
})

test('--json as the last argument writes no report', (t) => {
  const dir = folder(t)
  psd(path.join(dir, 'a.psd'))
  const run = audit(dir, '--json')
  assert.equal(run.status, 0)
  assert.doesNotMatch(run.stdout, /Full per-template detail/)
  assert.deepEqual(fs.readdirSync(dir), ['a.psd'])
})

test('only failed files: no percentages, and the clean count is 0/0', (t) => {
  const dir = folder(t)
  fs.writeFileSync(path.join(dir, 'a.psd'), 'nope')
  const lines = audit(dir).stdout.split('\n')
  assert.equal(lines[0], 'Auditing 1 template…')
  assert.equal(lines[2], '  ✗ a.psd  — not a PSD (bad signature)')
  assert.equal(lines.at(-2), '  0/0 templates need NOTHING beyond what already works.')
})
