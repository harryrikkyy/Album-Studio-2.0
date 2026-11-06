'use strict'

// The engine's layered sheets are large: a 12 × 36 in spread of eight photos is 626 MB. Each reader a sheet
// meets on its way to the lab has to take one that size. A sparse file of that size reads back as zeros, so
// it fails as a document, the check that comes after every size check.

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { tmpdir } = require('./fixtures')
const { fileDigest, readVerifiedBuffer } = require('../lib/cache')
const { MAX_PSD_SOURCE_BYTES } = require('../lib/color')
const { exportSheet } = require('../lib/deliver')
const { loadPrivate } = require('./load_private')

const REAL_SHEET = 626338716
const NOT_A_DOCUMENT = /not a PSD\/PSB document/
const dir = tmpdir(),
  sheet = path.join(dir, 'Page_001.psd')
let digest

test.before(async () => {
  fs.closeSync(fs.openSync(sheet, 'wx'))
  fs.truncateSync(sheet, REAL_SHEET)
  digest = await fileDigest(sheet)
})
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))

test('a sheet as large as the engine writes them gets past the export’s size checks', async () => {
  const target = { file: path.join(dir, 'high.jpg'), quality: 97 }
  const s = { size: 'print', heightInches: 12, ppi: 300 }
  await assert.rejects(exportSheet(sheet, [target], s, { expectedDigest: digest, spec: null, n: 1 }), NOT_A_DOCUMENT)
})

test('and past the review proof’s', async () => {
  const { bufferedSheetProof } = loadPrivate('../lib/proofs.js', { names: ['bufferedSheetProof'] }).__private
  await assert.rejects(bufferedSheetProof(sheet, digest), NOT_A_DOCUMENT)
})

test('the sheet limit is exactly what one verified read can hold', async (t) => {
  const small = path.join(dir, 'small.bin')
  fs.writeFileSync(small, 'bytes')
  t.after(() => fs.rmSync(small, { force: true }))
  const sha = crypto.createHash('sha256').update('bytes').digest('hex')
  assert.deepEqual(await readVerifiedBuffer(small, sha, MAX_PSD_SOURCE_BYTES), Buffer.from('bytes'))
  await assert.rejects(readVerifiedBuffer(small, sha, MAX_PSD_SOURCE_BYTES + 1), /budget/)
})
