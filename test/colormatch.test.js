'use strict'
// Pins scripts/colormatch.js as a person runs it: images made with sharp, the script run as a child process,
// and every report line, standard error and the exit code compared. Uniform blocks keep the numbers exact.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const sharp = require('sharp')

const SCRIPT = path.resolve(__dirname, '../scripts/colormatch.js')
const RULE = '─'.repeat(52)
const TIP = '(tip: add --out <dir> to write a diff heatmap + side-by-side)'
const USAGE = 'Usage: node scripts/colormatch.js <reference> <candidate> [--out dir] [--threshold N]\n'
const STRONG = 'verdict: ✅ STRONG MATCH — preview is faithful to the final.'
const CLOSE = 'verdict: 🟡 CLOSE — minor structural residual; usable, worth a glance at the heatmap.'
const DIVERGENT =
  'verdict: 🔴 DIVERGENT — preview ≠ final today. Resolve colour management / layout before building on it.'
const ICC = '⚠ one image has an embedded ICC profile and the other does not — a prime cause of the colour shift above.'
const shifted = (n) =>
  `⚠ systematic colour shift detected (≈${n} on one channel). This is a profile/gamma mismatch, not noise — fixable ` +
  'by aligning colour management.'

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-colormatch-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A PNG whose pixel (x, y) is the grey level, or the channel values, that `pixel` returns. */
async function image(file, width, height, pixel, { grey = false, icc = false, density, channels = 3 } = {}) {
  const data = Buffer.alloc(width * height * channels)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = pixel(x, y)
      data.set(Array.isArray(value) ? value : [value, value, value], (y * width + x) * channels)
    }
  let out = sharp(data, { raw: { width, height, channels } })
  if (grey) out = out.toColourspace('b-w')
  if (icc) out = out.withIccProfile('srgb')
  if (density) out = out.withMetadata({ density })
  await out.png().toFile(file)
  return file
}

function colormatch(...args) {
  const run = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

/**
 * Runs a 32×8 grey-128 reference against a 32×8 candidate whose pixels `pixel` gives.
 * `measured` is the report from its first figure to the verdict.
 */
async function against(t, pixel, { reference, candidate } = {}, ...args) {
  const dir = folder(t),
    ref = await image(path.join(dir, 'ref.png'), 32, 8, () => 128, reference),
    cand = await image(path.join(dir, 'cand.png'), 32, 8, pixel, candidate)
  const run = colormatch(ref, cand, ...args)
  assert.equal(run.stderr, '')
  const lines = run.stdout.split('\n'),
    first = lines.indexOf('compared at: 32×8  (both resized to the smaller image)') + 2,
    verdict = lines.findIndex((line) => line.startsWith('verdict: '))
  return { status: run.status, lines, measured: lines.slice(first, verdict + 1), dir }
}

const report = ({ mae, signed, rmse = mae, max, over = '0.00', threshold = 10, blur }) => [
  `mean ABS error  R/G/B : ${mae} / ${mae} / ${mae}  (0–255)`,
  `mean SIGNED err R/G/B : ${signed} / ${signed} / ${signed}  (cand − ref; systematic shift = profile/gamma)`,
  `RMSE            R/G/B : ${rmse} / ${rmse} / ${rmse}`,
  `overall MAE           : ${mae}`,
  `max channel delta     : ${max}`,
  `pixels Δ>${threshold}            : ${over}%`,
  `MAE after blur (both) : ${blur}  (≪ MAE ⇒ residual is edges/resolution, not structure)`,
  RULE,
]

test('fewer than two images: the usage line, exit 2', (t) => {
  const dir = folder(t)
  assert.deepEqual(colormatch(), { status: 2, stdout: '', stderr: USAGE })
  assert.deepEqual(colormatch(path.join(dir, 'a.png')), { status: 2, stdout: '', stderr: USAGE })
  assert.deepEqual(colormatch('--out', dir, '--threshold', '5', 'a.png'), { status: 2, stdout: '', stderr: USAGE })
})

test('a missing image is named, the reference checked first, exit 2', async (t) => {
  const dir = folder(t),
    real = await image(path.join(dir, 'real.png'), 4, 4, () => 0),
    gone = path.join(dir, 'gone.png'),
    also = path.join(dir, 'also.png')
  assert.deepEqual(colormatch(gone, also), { status: 2, stdout: '', stderr: `Not found: ${gone}\n` })
  assert.deepEqual(colormatch(real, also), { status: 2, stdout: '', stderr: `Not found: ${also}\n` })
})

test('a file that is not an image fails with sharp’s message, exit 2', async (t) => {
  const dir = folder(t),
    real = await image(path.join(dir, 'real.png'), 4, 4, () => 0),
    text = path.join(dir, 'text.png')
  fs.writeFileSync(text, 'not an image')
  const expected = {
    status: 2,
    stdout: '',
    stderr: 'colormatch failed: Input file contains unsupported image format\n',
  }
  assert.deepEqual(colormatch(text, real), expected)
  assert.deepEqual(colormatch(real, text), expected)
})

test('with two unreadable images, the reference’s error is the one reported', async (t) => {
  const dir = folder(t),
    text = path.join(dir, 'text.png'),
    header = path.join(dir, 'header.png')
  fs.writeFileSync(text, 'not an image')
  fs.writeFileSync(header, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  assert.deepEqual(colormatch(header, text), {
    status: 2,
    stdout: '',
    stderr: 'colormatch failed: Input file has corrupt header:\n',
  })
  assert.deepEqual(colormatch(text, header), {
    status: 2,
    stdout: '',
    stderr: 'colormatch failed: Input file contains unsupported image format\n',
  })
})

test('identical images: the whole report, word for word, exit 0', async (t) => {
  const dir = folder(t),
    a = await image(path.join(dir, 'a.png'), 32, 8, () => 128),
    b = await image(path.join(dir, 'b.png'), 32, 8, () => 128)
  assert.deepEqual(colormatch(a, b), {
    status: 0,
    stderr: '',
    stdout: [
      '',
      '── colormatch ─────────────────────────────────────',
      `reference : ${a}`,
      '             32×8  space=srgb  icc=none  ?dpi',
      `candidate : ${b}`,
      '             32×8  space=srgb  icc=none  ?dpi',
      'compared at: 32×8  (both resized to the smaller image)',
      RULE,
      ...report({ mae: '0.00', signed: '0.00', max: 0, blur: '0.00' }),
      STRONG,
      '',
      TIP,
      '',
      '',
    ].join('\n'),
  })
})

test('identical images that vary across and down match: each is read the right way round', async (t) => {
  const dir = folder(t),
    pattern = (x, y) => [x * 8, y * 32, 255 - x * 8],
    a = await image(path.join(dir, 'a.png'), 32, 8, pattern),
    b = await image(path.join(dir, 'b.png'), 32, 8, pattern)
  const run = colormatch(a, b)
  assert.equal(run.status, 0)
  assert.deepEqual(run.stdout.split('\n').slice(8, 17), [
    ...report({ mae: '0.00', signed: '0.00', max: 0, blur: '0.00' }),
    STRONG,
  ])
})

test('each channel is measured on its own, and reported red, green, blue', async (t) => {
  // Red differs most and blue least, so a pixel's largest difference is not simply its last channel's.
  const dir = folder(t),
    ref = await image(path.join(dir, 'ref.png'), 32, 8, () => [100, 150, 200]),
    cand = await image(path.join(dir, 'cand.png'), 32, 8, () => [88, 156, 202])
  const run = colormatch(ref, cand)
  assert.equal(run.status, 1)
  assert.deepEqual(run.stdout.split('\n').slice(8, 18), [
    'mean ABS error  R/G/B : 12.00 / 6.00 / 2.00  (0–255)',
    'mean SIGNED err R/G/B : -12.00 / 6.00 / 2.00  (cand − ref; systematic shift = profile/gamma)',
    'RMSE            R/G/B : 12.00 / 6.00 / 2.00',
    'overall MAE           : 6.67',
    'max channel delta     : 12',
    'pixels Δ>10            : 100.00%',
    'MAE after blur (both) : 6.67  (≪ MAE ⇒ residual is edges/resolution, not structure)',
    RULE,
    shifted('12.0'),
    DIVERGENT,
  ])
})

test('a shift of 2 is a strong match', async (t) => {
  const { status, measured } = await against(t, () => 130)
  assert.equal(status, 0)
  assert.deepEqual(measured, [...report({ mae: '2.00', signed: '2.00', max: 2, blur: '2.00' }), STRONG])
})

test('a ±3 checkerboard is a strong match: its mean is under 4', async (t) => {
  const { status, measured } = await against(t, (x, y) => ((x + y) % 2 ? 131 : 125))
  assert.equal(status, 0)
  assert.deepEqual(measured, [...report({ mae: '3.00', signed: '0.00', max: 3, blur: '0.02' }), STRONG])
})

test('a ±6 checkerboard, which a blur collapses, is a match', async (t) => {
  const { status, measured } = await against(t, (x, y) => ((x + y) % 2 ? 134 : 122))
  assert.equal(status, 0)
  assert.deepEqual(measured, [
    ...report({ mae: '6.00', signed: '0.00', max: 6, blur: '0.05' }),
    'verdict: 🟢 MATCH — colour + layout align; residual (MAE 6.0, blur 0.0) is resolution/edge detail, ' +
      'harmless for a preview.',
  ])
})

test('a ±4 checkerboard is a match, not a strong one: strong needs a mean under 4', async (t) => {
  const { status, measured } = await against(t, (x, y) => ((x + y) % 2 ? 132 : 124))
  assert.equal(status, 0)
  assert.match(measured.at(-1), /^verdict: 🟢 MATCH — colour \+ layout align; residual \(MAE 4\.0, /)
})

test('halves at +8 and −8, which survive a blur, are close, exit 1', async (t) => {
  const { status, measured } = await against(t, (x) => (x < 16 ? 136 : 120))
  assert.equal(status, 1)
  assert.deepEqual(measured, [...report({ mae: '8.00', signed: '0.00', max: 8, blur: '7.63' }), CLOSE])
})

test('halves at ±7, which a blur leaves just over 6, are close, exit 1', async (t) => {
  const { status, measured } = await against(t, (x) => (x < 16 ? 135 : 121))
  assert.equal(status, 1)
  assert.deepEqual(measured, [...report({ mae: '7.00', signed: '0.00', max: 7, blur: '6.63' }), CLOSE])
})

test('a blurred difference of exactly 6 is not yet structural: a match', async (t) => {
  // Found by search: 11 columns at +9 and 21 at −5 blur to a difference of exactly 6 per channel.
  const { status, measured } = await against(t, (x) => (x < 11 ? 137 : 123))
  assert.equal(status, 0)
  assert.deepEqual(measured, [
    ...report({ mae: '6.38', signed: '-0.19', rmse: '6.65', max: 9, blur: '6.00' }),
    'verdict: 🟢 MATCH — colour + layout align; residual (MAE 6.4, blur 6.0) is resolution/edge detail, ' +
      'harmless for a preview.',
  ])
})

test('halves at ±11 are still close: the mean is under 12', async (t) => {
  const { status, measured } = await against(t, (x) => (x < 16 ? 139 : 117))
  assert.equal(status, 1)
  assert.deepEqual(measured, [
    ...report({ mae: '11.00', signed: '0.00', max: 11, over: '100.00', blur: '10.44' }),
    CLOSE,
  ])
})

test('halves at ±12 are divergent: close needs a mean under 12', async (t) => {
  const { status, measured } = await against(t, (x) => (x < 16 ? 140 : 116))
  assert.equal(status, 1)
  assert.equal(measured.at(-1), DIVERGENT)
})

test('halves at ±20 are divergent, and every pixel is over the threshold', async (t) => {
  const { status, measured } = await against(t, (x) => (x < 16 ? 148 : 108))
  assert.equal(status, 1)
  assert.deepEqual(measured, [
    ...report({ mae: '20.00', signed: '0.00', max: 20, over: '100.00', blur: '19.00' }),
    DIVERGENT,
  ])
})

test('a uniform shift of 3 is divergent with no warning: aligned needs a bias under 3', async (t) => {
  const { status, measured } = await against(t, () => 131)
  assert.equal(status, 1)
  assert.deepEqual(measured.slice(-2), [RULE, DIVERGENT])
})

test('a shift of 4 gets no systematic warning, and of 5 does', async (t) => {
  assert.deepEqual((await against(t, () => 132)).measured.slice(-2), [RULE, DIVERGENT])
  assert.deepEqual((await against(t, () => 133)).measured.slice(-3), [RULE, shifted('5.0'), DIVERGENT])
})

test('a shift of 10 warns of a systematic shift and is divergent', async (t) => {
  const { status, measured } = await against(t, () => 138)
  assert.equal(status, 1)
  assert.deepEqual(measured, [
    ...report({ mae: '10.00', signed: '10.00', max: 10, blur: '10.00' }),
    shifted('10.0'),
    DIVERGENT,
  ])
})

test('one embedded profile: no warning at a bias of 2, a warning at 3, and both warnings at 5', async (t) => {
  const icc = { candidate: { icc: true } }
  assert.deepEqual((await against(t, () => 130, icc)).measured.slice(-2), [RULE, STRONG])
  assert.deepEqual((await against(t, () => 131, icc)).measured.slice(-3), [RULE, ICC, DIVERGENT])
  assert.deepEqual((await against(t, () => 133, icc)).measured.slice(-4), [RULE, ICC, shifted('5.0'), DIVERGENT])
})

test('the three warnings come in order: colourspace, profile, shift', async (t) => {
  const { measured } = await against(t, () => 133, { reference: { grey: true }, candidate: { icc: true } })
  assert.deepEqual(measured.slice(-5), [
    RULE,
    '⚠ colourspace differs (b-w vs srgb) — likely a conversion gap.',
    ICC,
    shifted('5.0'),
    DIVERGENT,
  ])
})

test('two embedded profiles get no profile warning', async (t) => {
  const both = { reference: { icc: true }, candidate: { icc: true } }
  assert.deepEqual((await against(t, () => 131, both)).measured.slice(-2), [RULE, DIVERGENT])
})

test('a greyscale image against a colour one warns that the colourspace differs', async (t) => {
  const { status, lines, measured } = await against(t, () => 128, { candidate: { grey: true } })
  assert.equal(status, 0)
  assert.equal(lines[5], '             32×8  space=b-w  icc=none  ?dpi')
  assert.deepEqual(measured.slice(-3), [RULE, '⚠ colourspace differs (srgb vs b-w) — likely a conversion gap.', STRONG])
})

test('a transparent candidate is compared as if laid on white', async (t) => {
  const dir = folder(t),
    white = await image(path.join(dir, 'white.png'), 32, 8, () => 255),
    clear = await image(path.join(dir, 'clear.png'), 32, 8, () => [0, 0, 0, 0], { channels: 4 })
  const run = colormatch(white, clear)
  assert.equal(run.status, 0)
  assert.ok(run.stdout.includes(`overall MAE           : 0.00\n`), run.stdout)
})

test('each image’s profile and density are shown', async (t) => {
  // sharp embeds an sRGB profile whenever it writes a density.
  const first = (await against(t, () => 128, { reference: { density: 300 } })).lines
  assert.deepEqual(
    [first[3], first[5]],
    ['             32×8  space=srgb  icc=embedded  300dpi', '             32×8  space=srgb  icc=none  ?dpi'],
  )
  const second = (await against(t, () => 128, { candidate: { density: 150 } })).lines
  assert.deepEqual(
    [second[3], second[5]],
    ['             32×8  space=srgb  icc=none  ?dpi', '             32×8  space=srgb  icc=embedded  150dpi'],
  )
})

test('images are compared at the smaller one’s size, the reference’s when their areas are equal', async (t) => {
  const dir = folder(t),
    big = await image(path.join(dir, 'big.png'), 64, 16, () => 128),
    wide = await image(path.join(dir, 'wide.png'), 32, 8, () => 128),
    square = await image(path.join(dir, 'square.png'), 16, 16, () => 128)
  const at = (...files) => colormatch(...files).stdout.split('\n')[6]
  assert.equal(at(big, wide), 'compared at: 32×8  (both resized to the smaller image)')
  assert.equal(at(wide, big), 'compared at: 32×8  (both resized to the smaller image)')
  assert.equal(at(square, wide), 'compared at: 16×16  (both resized to the smaller image)')
  assert.equal(at(wide, square), 'compared at: 32×8  (both resized to the smaller image)')
})

test('--threshold counts pixels over it, and falls back to 10 when it is not a number', async (t) => {
  const halves = (x) => (x < 16 ? 148 : 108)
  assert.ok((await against(t, halves, {}, '--threshold', '25')).lines.includes('pixels Δ>25            : 0.00%'))
  assert.ok((await against(t, halves, {}, '--threshold', '19')).lines.includes('pixels Δ>19            : 100.00%'))
  assert.ok((await against(t, halves, {}, '--threshold', '20')).lines.includes('pixels Δ>20            : 0.00%'))
  assert.ok((await against(t, halves, {}, '--threshold', 'abc')).lines.includes('pixels Δ>10            : 100.00%'))
})

test('--threshold 0 counts every pixel that differs at all, and a missing value still gives 10', async (t) => {
  const { lines } = await against(t, () => 129, {}, '--threshold', '0')
  assert.ok(lines.includes('pixels Δ>0            : 100.00%'))
  assert.ok((await against(t, () => 129, {}, '--threshold')).lines.includes('pixels Δ>10            : 0.00%'))
})

test('--out writes a grey heatmap of each pixel’s largest difference and a side-by-side, and says where', async (t) => {
  const out = path.join(folder(t), 'out', 'deep')
  const { status, lines } = await against(t, (x) => (x < 16 ? 138 : 118), {}, '--out', out)
  assert.equal(status, 1)
  const heat = path.join(out, 'diff-heatmap.png'),
    pair = path.join(out, 'side-by-side.png')
  assert.deepEqual(lines.slice(-6), [CLOSE, '', `wrote: ${heat}`, `wrote: ${pair}`, '', ''])
  const heatInfo = await sharp(heat).metadata()
  // sharp stores the one-channel heatmap as RGB, each channel the same.
  assert.deepEqual([heatInfo.width, heatInfo.height, heatInfo.channels], [32, 8, 3])
  assert.ok((await sharp(heat).raw().toBuffer()).every((value) => value === 10))
  // The side-by-side gains an alpha channel from sharp's composite.
  const pairInfo = await sharp(pair).metadata()
  assert.deepEqual([pairInfo.width, pairInfo.height, pairInfo.channels], [72, 8, 4])
  const pairPixels = await sharp(pair).raw().toBuffer()
  const at = (x, y) => [...pairPixels.subarray((y * 72 + x) * 4, (y * 72 + x) * 4 + 4)]
  assert.deepEqual(
    [at(0, 0), at(31, 7), at(32, 0), at(39, 7), at(40, 0), at(55, 4), at(56, 4), at(71, 7)],
    [
      [128, 128, 128, 255],
      [128, 128, 128, 255],
      [0, 0, 0, 255],
      [0, 0, 0, 255],
      [138, 138, 138, 255],
      [138, 138, 138, 255],
      [118, 118, 118, 255],
      [118, 118, 118, 255],
    ],
  )
})

test('a heatmap that cannot be written fails after the verdict, exit 2', async (t) => {
  const out = folder(t)
  fs.mkdirSync(path.join(out, 'diff-heatmap.png'))
  const dir = folder(t),
    ref = await image(path.join(dir, 'ref.png'), 32, 8, () => 128),
    cand = await image(path.join(dir, 'cand.png'), 32, 8, () => 128)
  const run = colormatch(ref, cand, '--out', out)
  assert.equal(run.status, 2)
  assert.ok(run.stdout.endsWith(`${STRONG}\n`), run.stdout)
  assert.ok(run.stderr.startsWith(`colormatch failed: ${path.join(out, 'diff-heatmap.png')}: `), run.stderr)
  assert.deepEqual(fs.readdirSync(out), ['diff-heatmap.png'])
})

test('a side-by-side that cannot be written fails after the heatmap, without saying either was written', async (t) => {
  const out = folder(t)
  fs.mkdirSync(path.join(out, 'side-by-side.png'))
  const dir = folder(t),
    ref = await image(path.join(dir, 'ref.png'), 32, 8, () => 128),
    cand = await image(path.join(dir, 'cand.png'), 32, 8, () => 128)
  const run = colormatch(ref, cand, '--out', out)
  assert.equal(run.status, 2)
  assert.ok(run.stdout.endsWith(`${STRONG}\n`), run.stdout)
  assert.ok(run.stderr.startsWith(`colormatch failed: ${path.join(out, 'side-by-side.png')}: `), run.stderr)
  assert.ok(fs.statSync(path.join(out, 'diff-heatmap.png')).isFile())
})

test('--out as the last argument writes nothing and gives the tip', async (t) => {
  const { lines, dir } = await against(t, () => 128, {}, '--out')
  assert.equal(lines.at(-3), TIP)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['cand.png', 'ref.png'])
})
