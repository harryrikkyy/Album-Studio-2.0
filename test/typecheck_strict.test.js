'use strict'
// Pins strict type-checking of the backend (phase 4d): `npm run typecheck`, which CI runs, checks every backend
// runtime file and every shared module it imports with TypeScript's full strict mode (noImplicitAny and
// useUnknownInCatchVariables on, as `strict` makes them), so a new untyped parameter or caught error fails the build.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const ts = require('typescript')

const ROOT = path.resolve(__dirname, '..')
const BACKEND = path.join(ROOT, 'native/backend')
const CONFIG = 'tsconfig.checked.json'
const COMMAND = 'tsc --noEmit -p native/backend/tsconfig.checked.json'

/** The checked configuration as TypeScript resolves it, with `options` and `exclude` layered on top (the mutants). */
function resolve({ options, exclude } = {}) {
  const real = path.join(BACKEND, CONFIG)
  let parsed
  if (!options && !exclude) {
    parsed = ts.getParsedCommandLineOfConfigFile(
      real,
      {},
      { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => assert.fail(d.messageText) },
    )
  } else {
    const json = {
      extends: `./${CONFIG}`,
      compilerOptions: options || {},
      exclude: ['node_modules', ...(exclude || [])],
    }
    parsed = ts.parseJsonConfigFileContent(json, ts.sys, BACKEND)
  }
  return { options: parsed.options, files: parsed.fileNames.map((file) => path.relative(ROOT, file)) }
}

/** What is wrong with a resolved configuration and the scripts that run it, as a list. */
function problems({ options, files }, scripts, runtime) {
  const wrong = []
  const on = (name) => (options[name] === undefined ? options.strict : options[name])
  if (!options.checkJs) wrong.push('checkJs is off')
  if (!options.strict) wrong.push('strict is off')
  if (!on('noImplicitAny')) wrong.push('noImplicitAny is off')
  if (!on('useUnknownInCatchVariables')) wrong.push('useUnknownInCatchVariables is off')
  for (const file of runtime) if (!files.includes(file)) wrong.push(`${file} is not checked`)
  if (!scripts.typecheck?.split(' && ').includes(COMMAND)) wrong.push('npm run typecheck does not run the check')
  return wrong
}

/** Every tracked backend runtime file: the server, its methods and the library, not the tests. */
const runtime = () =>
  execFileSync('git', ['ls-files', '-z', 'native/backend'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((file) => /^native\/backend\/(lib\/.*|[^/]*)\.js$/.test(file))
const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts

test('the backend checked configuration is strict and covers every runtime file', () => {
  const files = runtime()
  assert.ok(files.length > 50, `expected the backend runtime files, found ${files.length}`)
  assert.deepEqual(problems(resolve(), scripts, files), [])
})

test('no relaxed option or strict-file list is left behind', () => {
  const text = fs.readFileSync(path.join(BACKEND, CONFIG), 'utf8')
  assert.doesNotMatch(text, /noImplicitAny|useUnknownInCatchVariables/)
  assert.equal(fs.existsSync(path.join(BACKEND, 'strict-files.json')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'native/scripts/check-strict.mjs')), false)
})

test('the check notices each way strictness could be given up', () => {
  const files = runtime()
  const victim = files.find((file) => file.endsWith('lib/project.js'))
  assert.ok(victim)
  const mutants = {
    'noImplicitAny relaxed': problems(resolve({ options: { noImplicitAny: false } }), scripts, files),
    'useUnknownInCatchVariables relaxed': problems(
      resolve({ options: { useUnknownInCatchVariables: false } }),
      scripts,
      files,
    ),
    'strict off': problems(resolve({ options: { strict: false } }), scripts, files),
    'checkJs off': problems(resolve({ options: { checkJs: false } }), scripts, files),
    'a file excluded': problems(resolve({ exclude: [victim.replace('native/backend/', '')] }), scripts, files),
    'the command dropped': problems(resolve(), { ...scripts, typecheck: 'tsc --noEmit' }, files),
  }
  for (const [name, wrong] of Object.entries(mutants)) assert.notDeepEqual(wrong, [], `${name} went unnoticed`)
})
