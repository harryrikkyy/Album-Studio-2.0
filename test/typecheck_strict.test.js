'use strict'
// Pins strict type-checking of the backend (phase 4d): `npm run typecheck`, which CI runs, checks every backend
// runtime file and every shared module it imports with TypeScript's full strict mode (every option `strict` turns on,
// noImplicitAny and useUnknownInCatchVariables among them), and no file switches the check off with a directive.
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
// The options `strict` turns on: each must be on, by `strict` itself or by being set.
const STRICT_FAMILY = [
  'noImplicitAny',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'strictBuiltinIteratorReturn',
  'noImplicitThis',
  'useUnknownInCatchVariables',
  'alwaysStrict',
]
// The only directives that stay: ag-psd's types want a full 2D context and each of four files calls only
// createImageData; and project.js's setPages, where TypeScript forgets an assignment inside a callback and a cast
// there would begin a statement, which Prettier answers with a `;` that changes the syntax tree.
const EXPECTED_ERRORS = {
  'native/backend/lib/parity.js': 1,
  'native/backend/lib/preflight.js': 1,
  'native/backend/lib/project.js': 1,
  'native/backend/lib/psd_template.js': 1,
  'native/backend/lib/template_check.js': 1,
}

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
  for (const name of STRICT_FAMILY) if (!on(name)) wrong.push(`${name} is off`)
  for (const file of runtime) if (!files.includes(file)) wrong.push(`${file} is not checked`)
  if (!scripts.typecheck?.split(' && ').includes(COMMAND)) wrong.push('npm run typecheck does not run the check')
  return wrong
}

/** Files that switch the check off or add a suppression beyond the expected ones; `read` gives a file's text. */
function directives(files, read) {
  const wrong = []
  for (const file of files) {
    const text = read(file)
    if (/@ts-(nocheck|ignore)\b/.test(text)) wrong.push(`${file} switches the check off`)
    const count = (text.match(/@ts-expect-error\b/g) || []).length
    if (count !== (EXPECTED_ERRORS[file] || 0)) wrong.push(`${file} has ${count} @ts-expect-error`)
  }
  return wrong
}
const readFile = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** Every tracked backend runtime file: the server, its methods and the library, not the tests. */
const runtime = () =>
  execFileSync('git', ['ls-files', '-z', 'native/backend'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((file) => /^native\/backend\/(lib\/.*|[^/]*)\.js$/.test(file))
const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts

test('the backend checked configuration is strict and covers every runtime file', () => {
  const files = runtime()
  assert.ok(files.length > 50, `expected the backend runtime files, found ${files.length}`)
  const resolved = resolve()
  assert.deepEqual(problems(resolved, scripts, files), [])
  assert.deepEqual(
    directives(
      resolved.files.filter((file) => !file.startsWith('node_modules')),
      readFile,
    ),
    [],
  )
})

test('no relaxed option or strict-file list is left behind', () => {
  const text = fs.readFileSync(path.join(BACKEND, CONFIG), 'utf8')
  assert.doesNotMatch(text, new RegExp(STRICT_FAMILY.join('|')))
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
    ...Object.fromEntries(
      STRICT_FAMILY.filter((name) => !['noImplicitAny', 'useUnknownInCatchVariables'].includes(name)).map((name) => [
        `${name} relaxed`,
        problems(resolve({ options: { [name]: false } }), scripts, files),
      ]),
    ),
    'strict off': problems(resolve({ options: { strict: false } }), scripts, files),
    'checkJs off': problems(resolve({ options: { checkJs: false } }), scripts, files),
    'a file excluded': problems(resolve({ exclude: [victim.replace('native/backend/', '')] }), scripts, files),
    'the command dropped': problems(resolve(), { ...scripts, typecheck: 'tsc --noEmit' }, files),
  }
  for (const [name, wrong] of Object.entries(mutants)) assert.notDeepEqual(wrong, [], `${name} went unnoticed`)
})

test('a file cannot switch the check off or add a suppression', () => {
  const all = resolve().files.filter((file) => !file.startsWith('node_modules'))
  const victim = all.find((file) => file.endsWith('lib/project.js'))
  const real = readFile(victim)
  const mutated = (extra) => directives([victim], () => `${extra}\n${real}`)
  assert.deepEqual(mutated(''), [])
  assert.notDeepEqual(mutated('// @ts-nocheck'), [], 'a @ts-nocheck went unnoticed')
  assert.notDeepEqual(mutated('// @ts-ignore'), [], 'a @ts-ignore went unnoticed')
  assert.notDeepEqual(mutated('// @ts-expect-error'), [], 'a new @ts-expect-error went unnoticed')
  const psd = 'native/backend/lib/psd_template.js'
  assert.notDeepEqual(
    directives([psd], () => 'no suppression'),
    [],
    'a dropped expected suppression went unnoticed',
  )
})
