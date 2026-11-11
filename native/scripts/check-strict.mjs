#!/usr/bin/env node
// Strict type-checking, file by file (phase 4d). Runs the backend's checked configuration with implicit `any` and
// untyped catch variables refused, and fails if a file listed in native/backend/strict-files.json has an error.
// The list only grows; when every file is on it, the checked configuration itself turns strict and this goes.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const strict = JSON.parse(fs.readFileSync(path.join(ROOT, 'native/backend/strict-files.json'), 'utf8'))
const run = spawnSync(
  process.execPath,
  [
    path.join(ROOT, 'node_modules/typescript/bin/tsc'),
    '--noEmit',
    '-p',
    'native/backend/tsconfig.checked.json',
    '--noImplicitAny',
    'true',
    '--useUnknownInCatchVariables',
    'true',
  ],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
)
if (run.error) throw run.error
const errors = run.stdout.split('\n').filter((line) => /\): error TS\d+:/.test(line))
const missing = strict.filter((file) => !fs.existsSync(path.join(ROOT, file)))
const broken = errors.filter((line) => strict.includes(line.slice(0, line.indexOf('('))))
if (missing.length || broken.length) {
  for (const file of missing) console.error(`strict: ${file} is listed but isn't there.`)
  console.error(broken.join('\n'))
  console.error(`strict: ${broken.length} errors in files that must pass the strict check.`)
  process.exitCode = 1
} else {
  const left = new Set(errors.map((line) => line.slice(0, line.indexOf('(')))).size
  console.log(`strict: ok, ${strict.length} files pass; ${errors.length} errors in ${left} files still to do.`)
}
