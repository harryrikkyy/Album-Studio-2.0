'use strict'
// Pins rawPsd, the colour tests' hand-made PSD writer: every file is read back with the small reader below, by
// the published format, and checked field by field and sample by sample, with exact PackBits bytes.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { rawPsd } = require('./color_edge_fixtures')

/** Writes a PSD with rawPsd and returns its bytes. */
function written(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-raw-psd-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'raw.psd')
  rawPsd(file, options)
  return fs.readFileSync(file)
}

function unpackBits(bytes) {
  const out = []
  for (let at = 0; at < bytes.length;) {
    const n = bytes[at++]
    if (n < 128) {
      out.push(...bytes.subarray(at, at + n + 1))
      at += n + 1
    } else if (n > 128) out.push(...Array(257 - n).fill(bytes[at++]))
  }
  return Buffer.from(out)
}

/** Reads a PSD's sections; `samples` are the planar channel values, decoded whatever the compression. */
function readPsd(bytes) {
  const psd = {
    signature: bytes.toString('ascii', 0, 4),
    version: bytes.readUInt16BE(4),
    reserved: [...bytes.subarray(6, 12)],
    channels: bytes.readUInt16BE(12),
    height: bytes.readUInt32BE(14),
    width: bytes.readUInt32BE(18),
    depth: bytes.readUInt16BE(22),
    mode: bytes.readUInt16BE(24),
    colorModeLength: bytes.readUInt32BE(26),
    resources: [],
  }
  let at = 30 + psd.colorModeLength
  const resourcesEnd = at + 4 + bytes.readUInt32BE(at)
  for (at += 4; at < resourcesEnd;) {
    const size = bytes.readUInt32BE(at + 8)
    psd.resources.push({
      signature: bytes.toString('ascii', at, at + 4),
      id: bytes.readUInt16BE(at + 4),
      name: [...bytes.subarray(at + 6, at + 8)],
      data: bytes.subarray(at + 12, at + 12 + size),
    })
    at += 12 + size + (size % 2)
  }
  const lengthBytes = psd.version === 2 ? 8 : 4,
    layerLength = psd.version === 2 ? Number(bytes.readBigUInt64BE(at)) : bytes.readUInt32BE(at)
  psd.layerSection = bytes.subarray(at, at + lengthBytes + layerLength)
  at += lengthBytes + layerLength
  psd.compression = bytes.readUInt16BE(at)
  psd.data = bytes.subarray(at + 2)
  const sampleBytes = psd.depth / 8,
    rows = psd.channels * psd.height
  let planar = psd.data
  if (psd.compression === 1) {
    const countBytes = psd.version === 2 ? 4 : 2
    psd.counts = Array.from({ length: rows }, (_, row) =>
      countBytes === 4 ? psd.data.readUInt32BE(row * 4) : psd.data.readUInt16BE(row * 2),
    )
    psd.packedRows = []
    let next = rows * countBytes
    for (const count of psd.counts) {
      psd.packedRows.push([...psd.data.subarray(next, next + count)])
      next += count
    }
    planar = Buffer.concat(psd.packedRows.map((row) => unpackBits(Buffer.from(row))))
  } else if (psd.compression === 2 || psd.compression === 3) planar = zlib.inflateSync(psd.data)
  psd.samples = Array.from({ length: planar.length / sampleBytes }, (_, i) =>
    sampleBytes === 2 ? planar.readUInt16BE(i * 2) : planar[i],
  )
  if (psd.compression === 3) {
    psd.predicted = [...psd.samples]
    const mask = sampleBytes === 2 ? 65535 : 255
    for (let row = 0; row < rows; row++)
      for (let x = 1; x < psd.width; x++) {
        const i = row * psd.width + x
        psd.samples[i] = (psd.samples[i] + psd.samples[i - 1]) & mask
      }
  }
  return psd
}

test('an 8-bit RGB file, byte for byte: header, no resources, no layers, raw planar samples', (t) => {
  const bytes = written(t, { depth: 8, values: [10, 20, 30, 40, 50, 60], width: 2, height: 1 })
  assert.deepEqual(
    [...bytes],
    [
      ...Buffer.from('8BPS'),
      0,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      3,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      2,
      0,
      8,
      0,
      3,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      10,
      40,
      20,
      50,
      30,
      60,
    ],
  )
})

test('depth 16 is the default, its samples big-endian', (t) => {
  const psd = readPsd(written(t, { values: [1000, 2000, 3000, 4000, 5000, 65535], width: 2, height: 1 }))
  assert.deepEqual([psd.depth, psd.mode, psd.channels], [16, 3, 3])
  assert.deepEqual(psd.samples, [1000, 4000, 2000, 5000, 3000, 65535])
  assert.deepEqual([...psd.data.subarray(0, 4)], [0x03, 0xe8, 0x0f, 0xa0])
})

test('the default size is the fixture’s W×H', (t) => {
  const { W, H } = require('./color_edge_fixtures')
  const psd = readPsd(written(t, { depth: 8, values: Array(W * H * 3).fill(9) }))
  assert.deepEqual([psd.width, psd.height, psd.samples.length], [W, H, W * H * 3])
})

test('greyscale, RGB and Lab keep their values; mode 1 with no channel count gets three', (t) => {
  const grey = readPsd(written(t, { depth: 8, mode: 1, channels: 1, values: [7, 8], width: 2, height: 1 }))
  assert.deepEqual([grey.mode, grey.channels, grey.samples], [1, 1, [7, 8]])
  const lab = readPsd(written(t, { depth: 8, mode: 9, values: [50, 128, 130], width: 1, height: 1 }))
  assert.deepEqual([lab.mode, lab.channels, lab.samples], [9, 3, [50, 128, 130]])
  const greyDefault = readPsd(written(t, { depth: 8, mode: 1, values: [1, 2, 3], width: 1, height: 1 }))
  assert.equal(greyDefault.channels, 3)
})

test('CMYK is written inverted, at 8 and 16 bits', (t) => {
  const eight = readPsd(written(t, { depth: 8, mode: 4, values: [10, 20, 30, 40], width: 1, height: 1 }))
  assert.deepEqual([eight.mode, eight.channels, eight.samples], [4, 4, [245, 235, 225, 215]])
  const sixteen = readPsd(written(t, { mode: 4, values: [1000, 0, 65535, 2], width: 1, height: 1 }))
  assert.deepEqual(sixteen.samples, [64535, 65535, 0, 65533])
})

test('a fifth CMYK channel is premultiplied into the four inks and kept as it is', (t) => {
  const eight = readPsd(
    written(t, { depth: 8, mode: 4, channels: 5, values: [100, 50, 0, 255, 128], width: 1, height: 1 }),
  )
  assert.deepEqual(eight.samples, [205, 230, 255, 127, 128])
  const sixteen = readPsd(
    written(t, { mode: 4, channels: 5, values: [65535, 1000, 0, 30000, 32768], width: 1, height: 1 }),
  )
  assert.deepEqual(sixteen.samples, [65535 - 32768, 65535 - 500, 65535, 65535 - 15000, 32768])
})

test('a fifth RGB channel is not premultiplied', (t) => {
  const psd = readPsd(written(t, { depth: 8, channels: 4, values: [10, 20, 30, 40], width: 1, height: 1 }))
  assert.deepEqual(psd.samples, [10, 20, 30, 40])
})

test('version 2 writes the large-document header and an 8-byte empty layer section', (t) => {
  const psd = readPsd(written(t, { depth: 8, version: 2, values: [1, 2, 3], width: 1, height: 1 }))
  assert.deepEqual([psd.signature, psd.version, psd.reserved], ['8BPS', 2, [0, 0, 0, 0, 0, 0]])
  assert.deepEqual([...psd.layerSection], [0, 0, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(psd.samples, [1, 2, 3])
})

test('a profile goes in resource 1039, padded to an even length', (t) => {
  const odd = readPsd(written(t, { depth: 8, values: [1, 2, 3], width: 1, height: 1, profile: Buffer.from('abc') }))
  assert.deepEqual(
    odd.resources.map((item) => [item.signature, item.id, item.name, item.data.toString()]),
    [['8BIM', 1039, [0, 0], 'abc']],
  )
  const bytes = written(t, { depth: 8, values: [1, 2, 3], width: 1, height: 1, profile: Buffer.from('abc') })
  assert.equal(bytes.readUInt32BE(30), 16)
  assert.equal(readPsd(bytes).samples.length, 3)
})

test('realMerged writes resource 1057 after the profile, its flag byte true or false; null writes none', (t) => {
  const flag = (realMerged) =>
    readPsd(written(t, { depth: 8, values: [1, 2, 3], width: 1, height: 1, profile: Buffer.from('ab'), realMerged }))
      .resources
  const info = (merged) => [0, 0, 0, 1, merged, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]
  assert.deepEqual(
    flag(true).map((item) => [item.id, [...item.data]]),
    [
      [1039, [97, 98]],
      [1057, info(1)],
    ],
  )
  assert.deepEqual(
    flag(false).map((item) => [item.id, [...item.data]]),
    [
      [1039, [97, 98]],
      [1057, info(0)],
    ],
  )
  assert.deepEqual(
    flag(null).map((item) => item.id),
    [1039],
  )
})

test('declared transparency: a negative layer count and one empty layer record, in both versions', (t) => {
  const record = [
    0xff,
    0xff,
    ...Array(16).fill(0),
    0,
    0,
    ...Buffer.from('8BIMnorm'),
    255,
    0,
    0,
    0,
    0,
    0,
    0,
    12,
    ...Array(12).fill(0),
  ]
  const one = readPsd(written(t, { depth: 8, mode: 4, channels: 5, values: [0, 0, 0, 0, 255], width: 1, height: 1 }))
  assert.deepEqual([...one.layerSection], [0, 0, 0, 56, 0, 0, 0, 48, ...record, 0, 0, 0, 0])
  const two = readPsd(
    written(t, { depth: 8, mode: 4, channels: 5, version: 2, values: [0, 0, 0, 0, 255], width: 1, height: 1 }),
  )
  assert.deepEqual([...two.layerSection], [0, 0, 0, 0, 0, 0, 0, 60, 0, 0, 0, 0, 0, 0, 0, 48, ...record, 0, 0, 0, 0])
  assert.deepEqual(two.samples, [255, 255, 255, 255, 255])
})

test('declared transparency follows the fifth channel unless said otherwise', (t) => {
  const quiet = readPsd(
    written(t, { depth: 8, mode: 4, channels: 5, alphaDeclared: false, values: [0, 0, 0, 0, 9], width: 1, height: 1 }),
  )
  assert.deepEqual([...quiet.layerSection], [0, 0, 0, 0])
  const declared = readPsd(written(t, { depth: 8, alphaDeclared: true, values: [1, 2, 3], width: 1, height: 1 }))
  assert.equal(declared.layerSection.length, 60)
})

for (const depth of [8, 16])
  test(`every compression holds the same ${depth}-bit samples`, (t) => {
    const max = depth === 8 ? 255 : 65535,
      values = Array.from({ length: 5 * 2 * 3 }, (_, i) => (i * 37 + (i % 4 === 0 ? max - 40 : 3)) % (max + 1))
    const plain = readPsd(written(t, { depth, values, width: 5, height: 2 }))
    for (const compression of [0, 1, 2, 3]) {
      const psd = readPsd(written(t, { depth, values, width: 5, height: 2, compression }))
      assert.equal(psd.compression, compression)
      assert.deepEqual(psd.samples, plain.samples, `compression ${compression}`)
    }
  })

test('zip with prediction stores each row’s differences, wrapping below zero', (t) => {
  const eight = readPsd(
    written(t, { depth: 8, mode: 1, channels: 1, values: [200, 10, 15], width: 3, height: 1, compression: 3 }),
  )
  assert.deepEqual(eight.predicted, [200, 66, 5])
  const sixteen = readPsd(
    written(t, { mode: 1, channels: 1, values: [1000, 500, 500, 1], width: 2, height: 2, compression: 3 }),
  )
  assert.deepEqual(sixteen.predicted, [1000, 65036, 500, 65037])
  const zip = readPsd(
    written(t, { depth: 8, mode: 1, channels: 1, values: [200, 10], width: 2, height: 1, compression: 2 }),
  )
  assert.deepEqual([...zlib.inflateSync(zip.data)], [200, 10])
})

test('PackBits rows: exact bytes for runs and literals', (t) => {
  const packed = (values, extra = {}) =>
    readPsd(
      written(t, { depth: 8, mode: 1, channels: 1, values, width: values.length, height: 1, compression: 1, ...extra }),
    )
  const same = (n) => Array(n).fill(7)
  const cases = [
    [same(1), [0, 7]],
    [same(2), [1, 7, 7]],
    [same(3), [254, 7]],
    [same(127), [130, 7]],
    [same(128), [129, 7]],
    [same(129), [129, 7, 0, 7]],
    [same(300), [129, 7, 129, 7, 213, 7]],
    [
      [3, 3, 3, 1, 2],
      [254, 3, 1, 1, 2],
    ],
    [
      [1, 2, 3, 3, 3, 3],
      [5, 1, 2, 3, 3, 3, 3],
    ],
  ]
  for (const [values, row] of cases) {
    const psd = packed(values)
    assert.deepEqual([psd.counts, psd.packedRows], [[row.length], [row]], JSON.stringify(values.slice(0, 8)))
  }
  const long = Array.from({ length: 200 }, (_, i) => i)
  assert.deepEqual(packed(long).packedRows, [[127, ...long.slice(0, 128), 71, ...long.slice(128)]])
})

test('PackBits counts are 2 bytes in version 1 and 4 in version 2, one per channel row', (t) => {
  const values = [5, 5, 5, 6, 6, 6, 7, 8, 9, 1, 1, 1, 2, 2, 2, 3, 3, 3]
  const one = readPsd(written(t, { depth: 8, values, width: 3, height: 2, compression: 1 }))
  assert.deepEqual([...one.data.subarray(0, 12)], [0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4])
  assert.deepEqual(one.samples, [5, 6, 7, 1, 2, 3, 5, 6, 8, 1, 2, 3, 5, 6, 9, 1, 2, 3])
  const two = readPsd(written(t, { depth: 8, values, width: 3, height: 2, compression: 1, version: 2 }))
  assert.deepEqual(two.counts, one.counts)
  assert.deepEqual([...two.data.subarray(0, 8)], [0, 0, 0, 4, 0, 0, 0, 4])
  assert.deepEqual(two.samples, one.samples)
})

test('16-bit PackBits packs the big-endian bytes', (t) => {
  const psd = readPsd(
    written(t, { mode: 1, channels: 1, values: [0x0101, 0x0101], width: 2, height: 1, compression: 1 }),
  )
  assert.deepEqual(psd.packedRows, [[253, 1]])
  const mixed = readPsd(
    written(t, { mode: 1, channels: 1, values: [0x0102, 0x0304], width: 2, height: 1, compression: 1 }),
  )
  assert.deepEqual(mixed.packedRows, [[3, 1, 2, 3, 4]])
})
