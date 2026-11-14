// pdf.js — a PDF of JPEG pages (the client proof): each page is one image, its JPEG bytes
// embedded as they are (DCTDecode), so the PDF is barely larger than the JPEGs and nothing is
// re-compressed. Pages are sized from the image's pixels and resolution. Written as a stream, so
// a 200 MB album never sits in memory at once.

'use strict'

const fs = require('fs')
const crypto = require('crypto')
const { jpegSizeFromBuffer } = require('./jpeg_size')
const { validateProfile, assertProfileUsable } = require('./color')

// Per-image policies, independent of album length. The native decoder traverses the
// full image into aggregate statistics instead of allocating a second full raster.
const MAX_JPEG_SOURCE_BYTES = 512 * 1024 * 1024
const MAX_JPEG_PIXELS = MAX_JPEG_SOURCE_BYTES / 4

/**
 * What the marker walk has seen of one JPEG so far.
 * @typedef {{
 *   at: number,
 *   frame: number | null,
 *   frameIds: Set<number> | null,
 *   scans: number,
 *   ended: boolean,
 *   chunks: Map<number, Buffer> | null,
 *   chunkCount: number,
 * }} JpegState
 */

/**
 * @param {string} detail
 */
function jpegError(detail) {
  return new Error(
    `The JPEG page cannot be included safely (${detail}). ` +
      `Export this page's JPEG again, or restore a valid smaller image before making the PDF.`,
  )
}

/**
 * @param {string} file
 */
async function readJpeg(file) {
  /**
   * @param {fs.BigIntStats} a
   * @param {fs.BigIntStats} b
   */
  const same = (a, b) =>
    /** @type {const} */ (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']).every((key) => a[key] === b[key])
  const changed = () => jpegError('the source changed while it was read')
  const before = await fs.promises.lstat(file, { bigint: true })
  if (!before.isFile()) throw jpegError('the source must be a regular file; resolve its symlink')
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || !same(before, opened)) throw changed()
    if (opened.size > BigInt(MAX_JPEG_SOURCE_BYTES))
      throw jpegError('the encoded source exceeds the 512 MiB source policy')
    const buf = Buffer.allocUnsafe(Number(opened.size))
    let at = 0
    while (at < buf.length) {
      const { bytesRead } = await handle.read(buf, at, Math.min(1024 * 1024, buf.length - at), at)
      if (!bytesRead) throw changed()
      at += bytesRead
    }
    const after = await handle.stat({ bigint: true }),
      named = await fs.promises.lstat(file, { bigint: true })
    if (!same(opened, after) || !same(after, named)) throw changed()
    return buf
  } finally {
    await handle.close()
  }
}

/**
 * @param {Buffer} buf
 * @param {JpegState} state
 */
function nextJpegMarker(buf, state) {
  if (buf[state.at++] !== 0xff) throw new Error('Invalid JPEG marker.')
  while (buf[state.at] === 0xff) state.at++
  return buf[state.at++]
}

/**
 * @param {Buffer} buf
 * @param {number} at
 */
function jpegSegmentLength(buf, at) {
  if (at + 2 > buf.length) throw new Error('Truncated JPEG marker length.')
  const length = buf.readUInt16BE(at)
  if (length < 2 || at + length > buf.length) throw new Error('Truncated JPEG segment.')
  return length
}

/**
 * @param {number} marker
 */
function isDctFrameMarker(marker) {
  return marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
}

/**
 * @param {number} marker
 * @param {Buffer} payload
 * @param {JpegState} state
 */
function checkDctFrame(marker, payload, state) {
  // Eight-bit single-frame DCT, including sequential/progressive arithmetic
  // coding. Lossless and hierarchical frames cannot be embedded as DCTDecode.
  if (
    ![0xc0, 0xc1, 0xc2, 0xc9, 0xca].includes(marker) ||
    state.frame ||
    payload.length < 6 ||
    payload[0] !== 8 ||
    ![1, 3, 4].includes(payload[5]) ||
    payload.length !== 6 + payload[5] * 3
  )
    throw new Error('Unsupported or malformed JPEG DCT frame.')
  state.frame = payload[5]
  state.frameIds = new Set(Array.from({ length: state.frame }, (_, i) => payload[6 + i * 3]))
  if (state.frameIds.size !== state.frame) throw new Error('Duplicate JPEG frame components.')
}

/**
 * @param {Buffer} payload
 * @param {JpegState} state
 */
function checkScanHeader(payload, state) {
  const { frame, frameIds } = state
  const count = payload[0]
  if (!frame || !frameIds || !count || count > frame || payload.length !== 4 + count * 2)
    throw new Error('Malformed JPEG SOS scan header.')
  const ids = new Set()
  for (let i = 0; i < count; i++) {
    const id = payload[1 + i * 2]
    if (!frameIds.has(id) || ids.has(id)) throw new Error('Invalid JPEG scan component.')
    ids.add(id)
  }
  state.scans++
}

/**
 * @param {Buffer} payload
 * @param {JpegState} state
 */
function collectIccChunk(payload, state) {
  if (payload.length < 14) throw new Error('Truncated JPEG ICC header.')
  const sequence = payload[12],
    total = payload[13]
  if (!sequence || !total || sequence > total || (state.chunkCount && state.chunkCount !== total))
    throw new Error('Invalid JPEG ICC chunk sequence.')
  if (!state.chunks) {
    state.chunks = new Map()
    state.chunkCount = total
  }
  if (state.chunks.has(sequence)) throw new Error('Duplicate JPEG ICC chunk.')
  state.chunks.set(sequence, payload.subarray(14))
}

/**
 * Skip entropy bytes, escaped FFs and restart markers; next marker may start another scan.
 * @param {Buffer} buf
 * @param {number} start
 */
function skipEntropy(buf, start) {
  let at = start,
    entropy = false
  while (at < buf.length) {
    if (buf[at] !== 0xff) {
      entropy = true
      at++
      continue
    }
    const next = buf[at + 1]
    if (next === 0) {
      entropy = true
      at += 2
      continue
    }
    if (next >= 0xd0 && next <= 0xd7) {
      at += 2
      continue
    }
    break
  }
  if (!entropy) throw new Error('The JPEG scan has no entropy data.')
  return at
}

/**
 * One marker and its segment, leaving `state.at` on the next marker.
 * @param {Buffer} buf
 * @param {JpegState} state
 */
function readJpegSegment(buf, state) {
  const marker = nextJpegMarker(buf, state)
  if (marker === 0xd9) {
    state.ended = true
    return
  }
  if (marker === 0xd8 || marker === 0 || marker === undefined) throw new Error('Invalid JPEG marker.')
  if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) return
  const length = jpegSegmentLength(buf, state.at)
  const payload = buf.subarray(state.at + 2, state.at + length)
  if (isDctFrameMarker(marker)) checkDctFrame(marker, payload, state)
  if (marker === 0xda) checkScanHeader(payload, state)
  if (marker === 0xe2 && payload.subarray(0, 12).equals(Buffer.from('ICC_PROFILE\0'))) collectIccChunk(payload, state)
  state.at += length
  if (marker === 0xda) state.at = skipEntropy(buf, state.at)
}

/**
 * @param {JpegState} param0
 */
function jpegProfile({ chunks, chunkCount, frame }) {
  if (!chunks) return null
  if (chunks.size !== chunkCount) throw new Error('Missing JPEG ICC chunk.')
  const profile = validateProfile(
    Buffer.concat(Array.from({ length: chunkCount }, (_, i) => /** @type {Buffer} */ (chunks.get(i + 1)))),
  )
  const expected = /** @type {Record<number, string>} */ ({ 1: 'GRAY', 3: 'RGB ', 4: 'CMYK' })[
    /** @type {number} */ (frame)
  ]
  if (profile.toString('ascii', 16, 20) !== expected) throw new Error('JPEG ICC profile channel mismatch.')
  return profile
}

/**
 * Validate JPEG markers before handing binary bytes to PDF's decoder; gather ICC APP2 chunks.
 * @param {Buffer} buf
 */
function jpegInfo(buf) {
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0xffd8) throw new Error('Invalid JPEG signature.')
  /** @type {JpegState} */
  const state = { at: 2, frame: null, frameIds: null, scans: 0, ended: false, chunks: null, chunkCount: 0 }
  while (state.at < buf.length && !state.ended) readJpegSegment(buf, state)
  if (!state.ended || !state.frame || !state.scans)
    throw new Error('Truncated JPEG data, missing frame or missing SOS scan.')
  const size = jpegSizeFromBuffer(buf, { stored: true })
  if (!size || !size.width || !size.height) throw new Error('Invalid JPEG dimensions.')
  return { ...size, components: state.frame, profile: jpegProfile(state) }
}

/**
 * Number of colour channels in a JPEG's frame header (1 grey, 3 RGB/YCbCr, 4 CMYK).
 * @param {Buffer} buf
 */
function jpegComponents(buf) {
  return jpegInfo(buf).components
}

/**
 * Write `file` with one page per JPEG.
 * @param {string} file
 * @param {{ path: string, ppi?: number }[]} pages   in order; ppi sets the page size (default 300)
 * @param {{ title?: string, onPage?: (i: number) => void }} [opts]
 */
async function writeJpegPdf(file, pages, opts = {}) {
  if (!pages.length) throw new Error('There are no pages for the PDF.')
  const tmp = `${file}.${crypto.randomUUID()}.part`
  const out = await fs.promises.open(tmp, 'wx', 0o600)
  let offset = 0
  const offsets = []
  /**
   * @param {string | Buffer} data
   */
  const write = async (data) => {
    const buf = typeof data === 'string' ? Buffer.from(data, 'latin1') : data
    offset += buf.length
    await out.writeFile(buf)
  }
  /**
   * @param {number} n
   * @param {string} body
   */
  const obj = async (n, body) => {
    offsets[n] = offset
    await write(`${n} 0 obj\n${body}\nendobj\n`)
  }

  // Objects: 1 catalog, 2 pages, 3 info; then per page: page, contents, image.
  /**
   * @param {number} i
   */
  const pageObj = (i) => 4 + i * 3
  const profiles = new Map()
  let count = pageObj(pages.length)
  /**
   * @param {string} s
   */
  const esc = (s) =>
    String(s)
      .replace(/[\\()]/g, (c) => '\\' + c)
      .replace(/[^\x20-\x7e]/g, '?')
  try {
    await write('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
    await obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
    await obj(
      2,
      `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] >>`,
    )
    await obj(
      3,
      `<< /Producer (Album Studio) /Title (${esc(opts.title || 'Album')}) ` +
        `/CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z) >>`,
    )
    for (let i = 0; i < pages.length; i++) {
      const jpeg = await readJpeg(pages[i].path)
      let size
      try {
        size = jpegInfo(jpeg)
        if (!Number.isSafeInteger(size.width * size.height) || size.width * size.height > MAX_JPEG_PIXELS)
          throw new Error('decoded pixels exceed the 134 megapixel PDF image policy')
        // Marker checks cannot validate Huffman entropy. stats() traverses every
        // decoded pixel and retains only aggregates, unlike a full raw output or
        // resize that might avoid a damaged image region. Never re-encode the JPEG.
        await require('../../../src/sharp_config')
          .getSharp()(jpeg, { failOn: 'warning', limitInputPixels: MAX_JPEG_PIXELS, limitInputChannels: 4 })
          .stats()
      } catch (error) {
        throw jpegError(/** @type {Error} */ (error).message)
      }
      const ppi = pages[i].ppi === undefined ? 300 : pages[i].ppi
      if (typeof ppi !== 'number' || !Number.isFinite(ppi) || ppi <= 0)
        throw new Error('The PDF page resolution must be a finite positive number.')
      const w = +((size.width / ppi) * 72).toFixed(2)
      const h = +((size.height / ppi) * 72).toFixed(2)
      const comps = size.components
      const alternate = comps === 1 ? '/DeviceGray' : comps === 4 ? '/DeviceCMYK' : '/DeviceRGB'
      let space = alternate
      if (size.profile) {
        await assertProfileUsable(size.profile)
        const hash = crypto.createHash('sha256').update(size.profile).digest('hex')
        if (!profiles.has(hash)) {
          const id = count++
          profiles.set(hash, id)
          offsets[id] = offset
          await write(`${id} 0 obj\n<< /N ${comps} /Alternate ${alternate} /Length ${size.profile.length} >>\nstream\n`)
          await write(size.profile)
          await write('\nendstream\nendobj\n')
        }
        space = `[/ICCBased ${profiles.get(hash)} 0 R]`
      }
      if (comps === 4) space += ' /Decode [1 0 1 0 1 0 1 0]'
      const n = pageObj(i)
      await obj(
        n,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im${i} ${n + 2} 0 R >> >> ` +
          `/Contents ${n + 1} 0 R >>`,
      )
      const content = `q ${w} 0 0 ${h} 0 0 cm /Im${i} Do Q`
      await obj(n + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
      offsets[n + 2] = offset
      // Match the source-to-sRGB proof policy. PDF's default relative colourimetric
      // intent changes LUT-profile CMYK colours compared with perceptual conversion.
      await write(
        `${n + 2} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${size.width} /Height ${size.height} ` +
          `/ColorSpace ${space} /Intent /Perceptual /BitsPerComponent 8 /Filter /DCTDecode ` +
          `/Length ${jpeg.length} >>\nstream\n`,
      )
      await write(jpeg)
      await write('\nendstream\nendobj\n')
      if (opts.onPage) opts.onPage(i + 1)
    }
    const xref = offset
    let table = `xref\n0 ${count}\n0000000000 65535 f \n`
    for (let n = 1; n < count; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`
    await write(table)
    await write(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
    await out.sync()
    await out.close()
    await fs.promises.rename(tmp, file)
  } catch (e) {
    await out.close().catch(() => {})
    await fs.promises.unlink(tmp).catch(() => {})
    throw e
  }
}

module.exports = { writeJpegPdf, jpegComponents }
