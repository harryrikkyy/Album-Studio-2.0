'use strict'
// Pins the readability limits as the gate applies them (phase 4c): `npm run lint` runs ESLint over every linted
// folder with no warnings allowed, and ESLint makes a line over 120 characters and a function above complexity 20
// errors in every file it lints, except the generated contract types. The only findings, with every directive set
// aside, are the interface functions on record for phase 5.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { ESLint } = require('eslint')

const ROOT = path.resolve(__dirname, '..')
const eslint = new ESLint({ cwd: ROOT })
const FOLDERS = ['src', 'test', 'server', 'scripts', 'bench', 'native']
// One file, real or not, of each kind in each place ESLint lints: its configuration is what a new file there gets.
const AREAS = [
  'eslint.config.mjs',
  'src/x.js',
  'src/x.cjs',
  'src/x.ts',
  'src/shared/x.d.ts',
  'test/x.test.js',
  'server/x.js',
  'scripts/x.js',
  'bench/x.js',
  'native/backend/lib/x.js',
  'native/backend/test/x.test.js',
  'native/backend/test/fixtures/x.cjs',
  'native/contracts/runtime.js',
  'native/contracts/x.ts',
  'native/scripts/x.mjs',
  'native/ui/build.mjs',
  'native/ui/dev/x.mjs',
  'native/ui/src/x.ts',
  'native/ui/src/x.tsx',
  'native/ui/test/x.test.ts',
]
// The rules exactly as ESLint resolves them: any other option (an ignore, a separate comment length, a complexity
// variant) would let a long line or a complex function through.
const MAX_LEN = [2, { code: 120, tabWidth: 2 }]
const COMPLEXITY = [2, 20]
const GENERATED = 'native/contracts/types.ts'
// The interface functions above complexity 20 on record, for phase 5, when the limits became errors (8c86380):
// a file's count may only fall, and no file may join.
const RECORDED = {
  'native/ui/src/main.tsx': 2,
  'native/ui/src/places/Deliver.tsx': 3,
  'native/ui/src/places/albums/NewAlbum.tsx': 1,
  'native/ui/src/places/plan/Pool.tsx': 1,
  'native/ui/src/places/plan/SpreadView.tsx': 2,
  'native/ui/src/places/plan/TemplateBrowser.tsx': 1,
  'native/ui/src/places/tools/BestPicks.tsx': 1,
  'native/ui/src/places/tools/LabNaming.tsx': 1,
  'native/ui/src/plan_logic.ts': 1,
  'native/ui/src/render.ts': 1,
}
// Paths the configuration ignores outright: none holds a tracked JavaScript or TypeScript file.
const IGNORED = /(^|\/)dist\/|^bench\/fixture\/|^native\/photocraft\//

const rulesFor = async (file) => (await eslint.calculateConfigForFile(path.join(ROOT, file)))?.rules
const tracked = () =>
  execFileSync('git', ['ls-files', '-z', 'eslint.config.mjs', ...FOLDERS], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((file) => /\.(c|m)?(j|t)sx?$/.test(file))

/** The findings of one rule for `text` linted as if it were `file`. */
async function findings(file, text, rule) {
  const [result] = await eslint.lintText(text, { filePath: path.join(ROOT, file) })
  assert.deepEqual(
    result.messages.filter((message) => message.fatal),
    [],
    file,
  )
  return result.messages.filter((message) => message.ruleId === rule).map((message) => message.severity)
}

test('every linted area makes a line over 120 characters and a function above complexity 20 errors', async () => {
  for (const file of AREAS) {
    const rules = await rulesFor(file)
    assert.ok(rules, `${file} matches no configuration`)
    assert.deepEqual([rules['max-len'], rules.complexity], [MAX_LEN, COMPLEXITY], file)
  }
})

test('every tracked JavaScript and TypeScript file is linted with both limits, the generated types aside', async () => {
  const files = tracked()
  assert.ok(files.length > 200)
  for (const file of files) {
    assert.ok(!IGNORED.test(file), `${file} sits under an ignored path`)
    assert.equal(await eslint.isPathIgnored(path.join(ROOT, file)), false, `${file} is not linted`)
    const rules = await rulesFor(file)
    const expected =
      file === GENERATED
        ? [
            [0, MAX_LEN[1]],
            [0, COMPLEXITY[1]],
          ]
        : [MAX_LEN, COMPLEXITY]
    assert.deepEqual([rules['max-len'], rules.complexity], expected, file)
  }
})

test('a line of 121 characters fails and one of 120 passes, in JavaScript and TypeScript', async () => {
  for (const file of ['src/lint_probe.js', 'native/ui/src/lint_probe.ts', 'native/ui/src/lint_probe.tsx']) {
    const line = (length) => `globalThis.s = '${'x'.repeat(length - 17)}'\n`
    assert.equal(line(120).length, 121)
    assert.deepEqual(await findings(file, line(120), 'max-len'), [], file)
    assert.deepEqual(await findings(file, line(121), 'max-len'), [2], file)
  }
})

test('a function of complexity 21 fails and one of 20 passes, in JavaScript and TypeScript', async () => {
  // Each `if` adds one to the function's own one.
  const branches = (count) => Array.from({ length: count }, (_, i) => `  if (a === ${i}) return ${i}\n`).join('')
  const fn = (complexity) => `globalThis.f = function (a) {\n${branches(complexity - 1)}  return -1\n}\n`
  for (const file of ['native/backend/lib/lint_probe.js', 'native/ui/src/lint_probe.ts']) {
    assert.deepEqual(await findings(file, fn(20), 'complexity'), [], file)
    assert.deepEqual(await findings(file, fn(21), 'complexity'), [2], file)
  }
})

test('every finding of either limit, directives aside, is on record, and the record only shrinks', async () => {
  // Inline configuration is off, so no directive of any form (a blanket disable, a bare -next-line or -line, a rule
  // list wrapped onto another line) can hide a finding.
  const limits = ({ ruleId }) => ruleId === 'max-len' || ruleId === 'complexity'
  const strict = new ESLint({ cwd: ROOT, allowInlineConfig: false, ruleFilter: limits })
  const found = {}
  for (const result of await strict.lintFiles(['eslint.config.mjs', ...FOLDERS])) {
    const file = path.relative(ROOT, result.filePath).split(path.sep).join('/')
    assert.deepEqual(
      result.messages.filter((message) => message.fatal),
      [],
      file,
    )
    for (const { ruleId } of result.messages) {
      found[file] ??= {}
      found[file][ruleId] = (found[file][ruleId] ?? 0) + 1
    }
  }
  const suppressions = JSON.parse(fs.readFileSync(path.join(ROOT, 'eslint-suppressions.json'), 'utf8'))
  const recorded = {}
  for (const [file, rules] of Object.entries(suppressions))
    for (const rule of ['max-len', 'complexity']) if (rules[rule]) (recorded[file] ??= {})[rule] = rules[rule].count
  assert.deepEqual(found, recorded)
  for (const [file, rules] of Object.entries(recorded)) {
    assert.deepEqual(Object.keys(rules), ['complexity'], file)
    assert.ok(rules.complexity <= (RECORDED[file] ?? 0), `${file}: ${rules.complexity} recorded`)
  }
})

test('npm run lint is ESLint over every linted folder, with no warnings allowed', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(scripts.lint, 'npm run lint:eslint')
  assert.equal(scripts['lint:eslint'], `eslint --max-warnings 0 eslint.config.mjs ${FOLDERS.join(' ')}`)
})
