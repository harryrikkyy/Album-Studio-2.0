// colormatch.js — proof-vs-export color/layout match harness
//
// Validates the gating assumption for the Live Design Engine (see
// docs/ideas/live-design-engine.md): does the libvips proof composite match
// the Photoshop final export closely enough that an on-screen preview can be
// trusted as ground truth?
//
// Compares two rendered images of the SAME spread and reports objective
// metrics + a diff heatmap, so the decision isn't eyeballed:
//   • per-channel mean ABSOLUTE error  (overall difference magnitude)
//   • per-channel mean SIGNED error     (systematic shift == colour-profile/
//                                         gamma mismatch signature)
//   • RMSE, max delta, % pixels over a visible threshold
//   • ICC profile / colourspace of each input (the prime suspect)
//
// Usage (plain Node; sharp comes from src/sharp_config):
//   node scripts/colormatch.js <reference> <candidate> [--out <dir>] [--threshold N]
//
//   <reference>  the Photoshop export (the ground truth)
//   <candidate>  the libvips proof composite
//
// Exit code 0 = strong match, 1 = differences worth investigating, 2 = error.

const fs = require('fs')
const path = require('path')

let sharp
try {
  // Reuse the project's tuned sharp (concurrency/cache); falls back to bare.
  sharp = require('../src/sharp_config').getSharp()
} catch (_) {
  try {
    sharp = require('sharp')
  } catch {
    console.error(
      'Could not load sharp. Install dependencies with npm ci, then run:\n  node scripts/colormatch.js <ref> <cand>',
    )
    process.exit(2)
  }
}

/** A whole number of levels, 0 included; 10 when the value isn't a number or is missing. */
function thresholdOf(value) {
  const n = parseInt(value, 10)
  return Number.isFinite(n) ? n : 10
}

function parseArgs(argv) {
  const args = { _: [], out: null, threshold: 10 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out') args.out = argv[++i]
    else if (a === '--threshold') args.threshold = thresholdOf(argv[++i])
    else args._.push(a)
  }
  return args
}

async function loadInfo(file) {
  const meta = await sharp(file).metadata()
  return {
    file,
    width: meta.width,
    height: meta.height,
    space: meta.space,
    channels: meta.channels,
    hasProfile: !!meta.icc,
    density: meta.density,
  }
}

// Decode to a fixed WxH, flattened on white, 3-channel sRGB, raw bytes.
async function rawRGB(file, width, height) {
  const { data } = await sharp(file, { failOn: 'none' })
    .resize(width, height, { fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return data // Uint8, length = width*height*3
}

// Mean absolute error after a light blur on BOTH images — isolates structural
// difference from high-frequency edge/resolution noise.
async function blurredMAE(fileA, fileB, width, height) {
  const dec = (f) =>
    sharp(f, { failOn: 'none' })
      .resize(width, height, { fit: 'fill' })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .removeAlpha()
      .blur(1.2)
      .raw()
      .toBuffer()
  const [a, b] = await Promise.all([dec(fileA), dec(fileB)])
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / a.length
}

/** The reference and candidate paths, or the usage line or 'Not found' and exit 2, the reference checked first. */
function inputPaths(args) {
  if (args._.length < 2) {
    console.error('Usage: node scripts/colormatch.js <reference> <candidate> [--out dir] [--threshold N]')
    process.exit(2)
  }
  const [refPath, candPath] = args._
  for (const p of [refPath, candPath]) {
    if (!fs.existsSync(p)) {
      console.error('Not found:', p)
      process.exit(2)
    }
  }
  return [refPath, candPath]
}

// Canonical comparison size = the SMALLER image's dimensions (downscale the
// larger one to match). Comparing at the larger size would upscale a low-res
// proof and the resulting blur — not real divergence — would dominate the
// error. Downscaling the sharp one makes both equally soft, isolating true
// colour/layout differences.
function comparisonSize(refInfo, candInfo) {
  const small = refInfo.width * refInfo.height <= candInfo.width * candInfo.height ? refInfo : candInfo
  return { width: small.width, height: small.height }
}

/** Per-channel error sums over two raw RGB buffers, and a heatmap of each pixel's largest channel delta. */
function pixelStats(ref, cand, threshold) {
  const n = ref.length / 3
  const sumAbs = [0, 0, 0]
  const sumSigned = [0, 0, 0]
  const sumSq = [0, 0, 0]
  let maxDelta = 0
  let overThreshold = 0

  // Diff heatmap: per-pixel max-channel delta, written as grayscale.
  const heat = Buffer.alloc(n)

  for (let i = 0, p = 0; i < ref.length; i += 3, p++) {
    let pixMax = 0
    for (let c = 0; c < 3; c++) {
      const d = cand[i + c] - ref[i + c] // signed
      const ad = Math.abs(d)
      sumSigned[c] += d
      sumAbs[c] += ad
      sumSq[c] += d * d
      if (ad > pixMax) pixMax = ad
    }
    if (pixMax > maxDelta) maxDelta = pixMax
    if (pixMax > threshold) overThreshold++
    heat[p] = Math.min(255, pixMax)
  }

  return {
    mae: sumAbs.map((s) => s / n),
    signed: sumSigned.map((s) => s / n),
    rmse: sumSq.map((s) => Math.sqrt(s / n)),
    maxDelta,
    overThreshold,
    heat,
  }
}

const overallOf = (mae) => (mae[0] + mae[1] + mae[2]) / 3
const describe = (info) =>
  `${info.width}×${info.height}  space=${info.space}  icc=${info.hasProfile ? 'embedded' : 'none'}  ` +
  `${info.density || '?'}dpi`

function printReport(refInfo, candInfo, size, stats, threshold, blurMae) {
  const fmt = (a) => a.map((v) => v.toFixed(2)).join(' / ')
  const overPct = (stats.overThreshold / (size.width * size.height)) * 100
  console.log('\n── colormatch ─────────────────────────────────────')
  console.log('reference :', refInfo.file)
  console.log('            ', describe(refInfo))
  console.log('candidate :', candInfo.file)
  console.log('            ', describe(candInfo))
  console.log('compared at:', `${size.width}×${size.height}  (both resized to the smaller image)`)
  console.log('────────────────────────────────────────────────────')
  console.log('mean ABS error  R/G/B :', fmt(stats.mae), ' (0–255)')
  console.log('mean SIGNED err R/G/B :', fmt(stats.signed), ' (cand − ref; systematic shift = profile/gamma)')
  console.log('RMSE            R/G/B :', fmt(stats.rmse))
  console.log('overall MAE           :', overallOf(stats.mae).toFixed(2))
  console.log('max channel delta     :', stats.maxDelta)
  console.log(`pixels Δ>${threshold}            :`, overPct.toFixed(2) + '%')
  console.log('MAE after blur (both) :', blurMae.toFixed(2), ' (≪ MAE ⇒ residual is edges/resolution, not structure)')
  console.log('────────────────────────────────────────────────────')
}

// ── Diagnosis heuristics ─────────────────────────────────────
function printDiagnosis(refInfo, candInfo, maxSignedBias) {
  if (refInfo.space !== candInfo.space) {
    console.log('⚠ colourspace differs (' + refInfo.space + ' vs ' + candInfo.space + ') — likely a conversion gap.')
  }
  if (refInfo.hasProfile !== candInfo.hasProfile && maxSignedBias > 2) {
    console.log(
      '⚠ one image has an embedded ICC profile and the other does not — a prime cause of the colour shift above.',
    )
  }
  if (maxSignedBias > 4) {
    console.log(
      `⚠ systematic colour shift detected (≈${maxSignedBias.toFixed(1)} on one channel). ` +
        'This is a profile/gamma mismatch, not noise — fixable by aligning colour management.',
    )
  }
}

// Verdict. Judged on what actually matters for a faithful preview:
//   • colour alignment (signed bias near zero)
//   • overall magnitude (MAE)
//   • whether the residual is structural or just edge/resolution (blurMae)
// Raw "% pixels over threshold" is deliberately NOT a hard gate: comparing
// a soft proof against a sharp downscaled export always inflates it without
// meaning the layout/colour differ.
function verdictOf(overallMAE, maxSignedBias, blurMae) {
  const colorAligned = maxSignedBias < 3
  const structural = blurMae > 6 // error survives a blur ⇒ real structural diff
  if (overallMAE < 4 && colorAligned) return { verdict: '✅ STRONG MATCH — preview is faithful to the final.', code: 0 }
  if (colorAligned && !structural) {
    return {
      verdict:
        `🟢 MATCH — colour + layout align; residual (MAE ${overallMAE.toFixed(1)}, blur ${blurMae.toFixed(1)}) ` +
        'is resolution/edge detail, harmless for a preview.',
      code: 0,
    }
  }
  if (overallMAE < 12 && colorAligned) {
    return { verdict: '🟡 CLOSE — minor structural residual; usable, worth a glance at the heatmap.', code: 1 }
  }
  return {
    verdict: '🔴 DIVERGENT — preview ≠ final today. Resolve colour management / layout before building on it.',
    code: 1,
  }
}

// ── Write diff artifacts ─────────────────────────────────────
async function writeArtifacts(out, heat, refPath, candPath, size) {
  const { width: W, height: H } = size
  fs.mkdirSync(out, { recursive: true })
  const heatPath = path.join(out, 'diff-heatmap.png')
  await sharp(heat, { raw: { width: W, height: H, channels: 1 } })
    .png()
    .toFile(heatPath)
  // Side-by-side: reference | candidate, both at reference size.
  const sbsPath = path.join(out, 'side-by-side.png')
  const refPng = await sharp(refPath).resize(W, H, { fit: 'fill' }).png().toBuffer()
  const candPng = await sharp(candPath).resize(W, H, { fit: 'fill' }).png().toBuffer()
  await sharp({ create: { width: W * 2 + 8, height: H, channels: 3, background: '#000' } })
    .composite([
      { input: refPng, left: 0, top: 0 },
      { input: candPng, left: W + 8, top: 0 },
    ])
    .png()
    .toFile(sbsPath)
  console.log('\nwrote:', heatPath)
  console.log('wrote:', sbsPath)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const [refPath, candPath] = inputPaths(args)
  const refInfo = await loadInfo(refPath)
  const candInfo = await loadInfo(candPath)
  const size = comparisonSize(refInfo, candInfo)
  const ref = await rawRGB(refPath, size.width, size.height)
  const cand = await rawRGB(candPath, size.width, size.height)
  const stats = pixelStats(ref, cand, args.threshold)
  const maxSignedBias = Math.max(...stats.signed.map(Math.abs))

  // Edge-vs-structural check: re-compare with a light blur on BOTH. If the
  // error collapses, the residual is high-frequency (resolution / JPEG /
  // resampling at edges) — harmless for a preview. If it stays high, the
  // difference is structural (layout/crop/colour) — the kind that matters.
  const blurMae = await blurredMAE(refPath, candPath, size.width, size.height)

  printReport(refInfo, candInfo, size, stats, args.threshold, blurMae)
  printDiagnosis(refInfo, candInfo, maxSignedBias)
  const { verdict, code } = verdictOf(overallOf(stats.mae), maxSignedBias, blurMae)
  console.log('verdict:', verdict)
  if (args.out) await writeArtifacts(args.out, stats.heat, refPath, candPath, size)
  else console.log('\n(tip: add --out <dir> to write a diff heatmap + side-by-side)')
  console.log('')
  process.exit(code)
}

main().catch((e) => {
  console.error('colormatch failed:', e.message)
  process.exit(2)
})
