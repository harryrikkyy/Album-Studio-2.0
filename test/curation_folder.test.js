'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { analyzeFolder, curate, exportKeepers } = require('../src/curation')
const { getSharp } = require('../src/sharp_config')

/** A folder of small real pictures: a detailed one, a flat one, a portrait, two alike, a broken file and a note. */
async function shoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curation-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sharp = getSharp()
  let seed = 7
  const noise = (n) => {
    const b = Buffer.alloc(n)
    for (let i = 0; i < n; i++) b[i] = (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24
    return b
  }
  const detailed = (w, h) => sharp(noise(w * h * 3), { raw: { width: w, height: h, channels: 3 } })
  await detailed(96, 64).jpeg().toFile(path.join(dir, 'a_sharp.jpg'))
  await detailed(96, 64).jpeg().toFile(path.join(dir, 'b_sharp_twin.jpg'))
  await sharp({ create: { width: 96, height: 64, channels: 3, background: { r: 128, g: 128, b: 128 } } })
    .jpeg()
    .toFile(path.join(dir, 'c_flat.jpg'))
  await detailed(48, 96).png().toFile(path.join(dir, 'd_portrait.png'))
  fs.writeFileSync(path.join(dir, 'e_broken.jpg'), 'this is not a picture')
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored')
  fs.mkdirSync(path.join(dir, 'sub.jpg'))
  return dir
}

test('analyzeFolder reads each picture once, in name order, and records a broken file, not a failure', async (t) => {
  const dir = await shoot(t)
  const progress = []
  const found = await analyzeFolder(dir, (p) => progress.push(p))
  assert.deepEqual(
    found.map((f) => f.baseName),
    ['a_sharp', 'b_sharp_twin', 'c_flat', 'd_portrait', 'e_broken'],
    'only readable picture files, sorted, no notes and no folder named like a picture',
  )
  const byName = Object.fromEntries(found.map((f) => [f.baseName, f]))
  assert.ok(byName.a_sharp.sharpness > 100, 'noise has plenty of fine detail')
  assert.equal(byName.c_flat.sharpness, 0, 'a flat picture has none')
  assert.equal(byName.a_sharp.orient, 'h')
  assert.equal(byName.d_portrait.orient, 'v')
  assert.equal(byName.a_sharp.ext, 'jpg')
  assert.equal(byName.d_portrait.ext, 'png')
  assert.equal(byName.a_sharp.width, 96)
  assert.equal(byName.a_sharp.height, 64)
  assert.match(byName.a_sharp.pHash, /^[0-9a-f]{16}$/)
  assert.ok(byName.c_flat.exposureScore > 0.9, 'mid grey is perfectly exposed')
  assert.ok(byName.e_broken.error, 'the broken file carries its error')
  assert.equal(byName.e_broken.sharpness, 0)
  assert.equal(byName.e_broken.pHash, '0000000000000000')
  assert.deepEqual(
    progress.map((p) => [p.done, p.total]),
    [
      [1, 5],
      [5, 5],
    ],
    'progress is reported for the first picture and every fifth, and for the last',
  )
})

test('a progress callback that throws does not stop the analysis', async (t) => {
  const dir = await shoot(t)
  const found = await analyzeFolder(dir, () => {
    throw new Error('the interface went away')
  })
  assert.equal(found.length, 5)
})

test('a folder analysed and curated: blur, errors and bursts are dropped with their reasons', async (t) => {
  const dir = await shoot(t)
  const found = await analyzeFolder(dir)
  const result = curate(found, { minSharpness: 80 })
  assert.deepEqual(result.stats.total, 5)
  assert.equal(result.drops.error.length, 1)
  assert.equal(result.drops.blur.length, 1)
  assert.ok(result.keepers.every((k) => !k.error && k.sharpness >= 80))
  assert.ok(result.keepers.length >= 1)
  assert.equal(
    result.stats.kept +
      result.stats.droppedBlur +
      result.stats.droppedExposure +
      result.stats.droppedDuplicates +
      result.stats.droppedError,
    result.stats.total,
    'every picture is accounted for exactly once',
  )
})

test('exportKeepers copies the keepers into _Selected next to the shoot and skips what cannot be copied', async (t) => {
  const dir = await shoot(t)
  const found = await analyzeFolder(dir)
  const good = found.filter((f) => f.baseName === 'a_sharp' || f.baseName === 'd_portrait')
  const out = exportKeepers([...good, { filePath: path.join(dir, 'missing.jpg') }], dir)
  assert.equal(out.dest, path.join(dir, '_Selected'))
  assert.equal(out.copied, 2)
  assert.deepEqual(fs.readdirSync(out.dest).sort(), ['a_sharp.jpg', 'd_portrait.png'])
  assert.equal(exportKeepers([], dir).copied, 0)
})

test('a perceptual hash follows the picture (ramps up and down), and a square counts as landscape', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curation-ramp-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sharp = getSharp()
  const ramp = (size, up) => {
    const b = Buffer.alloc(size * size)
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) b[y * size + x] = up ? x * 2 : 255 - x * 2
    return sharp(b, { raw: { width: size, height: size, channels: 1 } })
  }
  await ramp(64, true).png().toFile(path.join(dir, 'brighter.png'))
  await ramp(64, false).png().toFile(path.join(dir, 'darker.png'))
  const found = await analyzeFolder(dir)
  const byName = Object.fromEntries(found.map((f) => [f.baseName, f]))
  assert.equal(byName.brighter.pHash, '0000000000000000', 'each pixel is darker than its right neighbour: no bits')
  assert.equal(byName.darker.pHash, 'ffffffffffffffff', 'each pixel is brighter than its right neighbour: every bit')
  assert.equal(byName.brighter.orient, 'h', 'a square counts as landscape')
})
