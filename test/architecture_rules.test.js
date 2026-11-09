'use strict'
// Pins the architecture check rule by rule on a miniature repository, one change per row: how it reads protocol
// names from the interface's bridge calls (staticStrings) and which validator calls count (usesValidator).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const CHECK = path.resolve(__dirname, '../native/scripts/check-architecture.mjs')
const checker = import(pathToFileURL(CHECK).href)

const MANIFEST = {
  methods: {
    alpha: { owner: 'backend', params: '#/$defs/Params', result: '#/$defs/Result' },
    'shell.fixture': { owner: 'shell', params: '#/$defs/Params', result: '#/$defs/Result' },
  },
  events: { 'alpha.done': { data: '#/$defs/Result' }, 'shell.fixtureEvent': { data: '#/$defs/Result' } },
  dto: { Result: '#/$defs/Result' },
  errors: { Error: '#/$defs/Error' },
  persistedProject: { v1: '#/$defs/Project' },
  schemaVersions: { project: [1] },
}
const SCHEMA = {
  $defs: {
    Params: { type: 'object' },
    Result: { type: 'object' },
    Error: { type: 'object' },
    Project: { type: 'object' },
  },
}
const BRIDGE_IMPORT = "import {call as rpc,onEvent} from './bridge'\n"
const FILES = {
  'native/backend/server.js':
    "const {methods}=require('./methods');const " +
    "{validateRequest}=require('../contracts/runtime');validateRequest({});module.exports=methods\n",
  'native/backend/methods.js': 'const methods={alpha:async()=>({})};module.exports={methods}\n',
  'native/backend/domain.js': "function send(emit){emit('alpha.done',{})};module.exports={send}\n",
  'native/contracts/runtime.js': 'exports.validateRequest=x=>x;exports.validateReply=x=>x\n',
  'native/contracts/types.ts': 'export type Result = Record<string, unknown>\n',
  'native/contracts/contract-manifest.json': JSON.stringify(MANIFEST),
  'native/contracts/album-studio.schema.json': JSON.stringify(SCHEMA),
  'native/ui/src/bridge.ts':
    "import {validateReply} from '../../contracts/runtime.js';" +
    'export function call(method:string){return validateReply({method})};' +
    'export function onEvent(name:string,fn:Function){}\n',
  'native/ui/src/main.ts': `${BRIDGE_IMPORT}rpc('alpha')\n`,
  'native/photocraft/apps/album-studio/src/shell.rs':
    'fn handle(method:&str){ match method {\n "shell.fixture" =>{},\n _=>{}\n}}\n' +
    'fn event(){json!({"event":"shell.fixtureEvent"});}\n',
  'native/photocraft/apps/album-studio/src/backend.rs': '// no backend exit event in this miniature repository\n',
  'src/license_public_key.pem': 'fixture public key, not a credential\n',
}
const PACKAGED = [
  'native/backend/server.js',
  'native/backend/methods.js',
  'native/contracts/runtime.js',
  'native/contracts/contract-manifest.json',
  'native/contracts/album-studio.schema.json',
  'src/license_public_key.pem',
]

/**
 * Writes the miniature repository into a folder of its own, `files` laid over it (null removes one; a path
 * starting ../ lands beside it), lets `edit` change the policy, the packaged closure or the options, and runs
 * the check without the collector. The types generator is left out of the policy unless a row puts it back.
 */
async function repo(t, files = {}, edit = () => {}) {
  const { checkArchitecture, defaultPolicy } = await checker
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'as-architecture-rules-'))
  t.after(() => fs.rmSync(top, { recursive: true, force: true }))
  const root = path.join(top, 'repo')
  for (const [file, text] of Object.entries({ ...FILES, ...files })) {
    if (text === null) continue
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  const policy = structuredClone(defaultPolicy)
  delete policy.reachability
  delete policy.contracts.typesGenerator
  const options = { policy, packagedClosure: { files: [...PACKAGED], packages: [] }, verifyCollector: false }
  edit({ policy, packagedClosure: options.packagedClosure, root, options })
  return checkArchitecture(root, options)
}

/** The interface's protocol names: static calls and events, and the lines of dynamic ones in main.ts. */
async function protocol(t, code) {
  const result = await repo(t, { 'native/ui/src/main.ts': BRIDGE_IMPORT + code })
  const lines = (kind) =>
    result.violations
      .filter((item) => item.code === kind && item.file === 'native/ui/src/main.ts')
      .map((item) => item.line)
  return {
    calls: result.contracts.uiCalls,
    events: result.contracts.events.filter((name) => !['alpha.done', 'shell.fixtureEvent'].includes(name)),
    dynamicCalls: lines('DYNAMIC_PROTOCOL_METHOD'),
    dynamicEvents: lines('DYNAMIC_PROTOCOL_EVENT'),
  }
}
const calls = (names, dynamic = []) => ({ calls: names, events: [], dynamicCalls: dynamic, dynamicEvents: [] })

/** Whether the check finds a validator call in `file` once it holds `text`. */
async function validated(t, file, text, edit) {
  const result = await repo(t, { [file]: text }, edit)
  return !result.violations.some((item) => item.code === 'RUNTIME_VALIDATION_MISSING' && item.file === file)
}

test('the miniature repository passes as it stands', async (t) => {
  const result = await repo(t)
  assert.deepEqual(result.violations, [])
  assert.deepEqual(result.contracts.uiCalls, ['alpha'])
})

test('protocol names: literals, bracketed, as, satisfies; no argument or a template with ${} is dynamic', async (t) => {
  assert.deepEqual(await protocol(t, "rpc('alpha')\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, 'rpc(`alpha`)\n'), calls(['alpha']))
  assert.deepEqual(await protocol(t, "rpc(('alpha'))\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "rpc('alpha' as const)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "rpc('alpha' satisfies string)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, 'rpc()\n'), calls([], [2]))
  assert.deepEqual(await protocol(t, 'const n=1\nrpc(`alpha${n}`)\n'), calls([], [3]))
})

test('protocol names: a conditional gives both sides once, and is dynamic if either side is', async (t) => {
  assert.deepEqual(await protocol(t, "declare const f:boolean\nrpc(f?'alpha':'beta')\n"), calls(['alpha', 'beta']))
  assert.deepEqual(await protocol(t, "declare const f:boolean\nrpc(f?'alpha':'alpha')\n"), calls(['alpha']))
  assert.deepEqual(
    await protocol(t, "declare const f:boolean,g:boolean\nrpc(f?'x':g?'y':'z')\n"),
    calls(['x', 'y', 'z']),
  )
  assert.deepEqual(await protocol(t, "declare const f:boolean,n:string\nrpc(f?'alpha':n)\n"), calls([], [3]))
  assert.deepEqual(await protocol(t, "declare const f:boolean,n:string\nrpc(f?n:'alpha')\n"), calls([], [3]))
})

test('protocol names: a parameter by its literal or union type, else by its default', async (t) => {
  assert.deepEqual(await protocol(t, "function go(m:'alpha'|'beta'){rpc(m)}\n"), calls(['alpha', 'beta']))
  assert.deepEqual(await protocol(t, "const go=(m:'alpha')=>rpc(m)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "function go(m='alpha'){rpc(m)}\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "function go(m:'alpha'|'beta'='alpha'){rpc(m)}\n"), calls(['alpha', 'beta']))
  assert.deepEqual(await protocol(t, "function go(m:string='alpha'){rpc(m)}\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "function go(m:'alpha'|string){rpc(m)}\n"), calls([], [2]))
  assert.deepEqual(await protocol(t, 'function go(m:string){rpc(m)}\n'), calls([], [2]))
})

test('protocol names: a destructured or differently named parameter is passed over, searching outward', async (t) => {
  assert.deepEqual(await protocol(t, "const m='alpha'\nfunction go({m}:{m:string}){rpc(m)}\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "const m='alpha'\nfunction go(other:'beta'){rpc(m)}\n"), calls(['alpha']))
})

test('protocol names: a constant at the top, in a block or an enclosing function, by type or value', async (t) => {
  assert.deepEqual(await protocol(t, "const m='alpha'\nrpc(m)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "rpc(m)\nconst m='alpha'\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "{const m='alpha';rpc(m)}\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "function go(){const m='alpha';return ()=>{rpc(m)}}\n"), calls(['alpha']))
  assert.deepEqual(
    await protocol(t, "declare function pick():any\nconst m:'alpha'|'beta'=pick()\nrpc(m)\n"),
    calls(['alpha', 'beta']),
  )
  assert.deepEqual(await protocol(t, "const a='alpha'\nconst m=a\nrpc(m)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "let m='alpha'\nrpc(m)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, 'let m\nrpc(m)\n'), calls([], [3]))
  assert.deepEqual(await protocol(t, "const {m}={m:'alpha'}\nrpc(m)\n"), calls([], [3]))
  assert.deepEqual(await protocol(t, "const {x}={x:1},m='alpha'\nrpc(m)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "const a='beta'\nconst m='alpha'\nrpc(m)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "const a='beta',m='alpha'\nrpc(m)\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "const m='alpha'\nfunction go(){const m='beta';rpc(m)}\n"), calls(['beta']))
  assert.deepEqual(await protocol(t, "const m='alpha'\nfunction go(m:'beta'){rpc(m)}\n"), calls(['beta']))
  assert.deepEqual(await protocol(t, "const m='alpha'\nfunction go(m:string){rpc(m)}\n"), calls([], [3]))
  assert.deepEqual(await protocol(t, "const m='alpha'\n{let m:string=String(1);rpc(m)}\n"), calls([], [3]))
})

test('protocol names: a constant naming itself, or two naming each other, is dynamic and ends', async (t) => {
  assert.deepEqual(await protocol(t, 'const m=m\nrpc(m)\n'), calls([], [3]))
  assert.deepEqual(await protocol(t, 'const a=b\nconst b=a\nrpc(a)\n'), calls([], [4]))
  assert.deepEqual(await protocol(t, 'rpc(nowhere)\n'), calls([], [2]))
})

test('protocol names: events through onEvent read the same way, and * is left out', async (t) => {
  const events = (names, dynamic = []) => ({ calls: [], events: names, dynamicCalls: [], dynamicEvents: dynamic })
  const quiet = "rpc('alpha')\n"
  const strip = (result) => ({ ...result, calls: [] })
  assert.deepEqual(strip(await protocol(t, `${quiet}onEvent('beta.done',()=>{})\n`)), events(['beta.done']))
  assert.deepEqual(
    strip(await protocol(t, `${quiet}declare const f:boolean\nonEvent(f?'b.one':'b.two',()=>{})\n`)),
    events(['b.one', 'b.two']),
  )
  assert.deepEqual(
    strip(await protocol(t, `${quiet}function on(e:'b.one'|'b.two'){onEvent(e,()=>{})}\n`)),
    events(['b.one', 'b.two']),
  )
  assert.deepEqual(strip(await protocol(t, `${quiet}onEvent('*',()=>{})\n`)), events([]))
  assert.deepEqual(strip(await protocol(t, `${quiet}declare const n:string\nonEvent(n,()=>{})\n`)), events([], [4]))
})

test('validator calls: through a default, named, renamed or namespace import, and down a chain', async (t) => {
  const site = 'native/backend/server.js'
  assert.equal(await validated(t, site, "import runtime from '../contracts/runtime.js'\nruntime({})\n"), true)
  assert.equal(
    await validated(t, site, "import {validateRequest} from '../contracts/runtime'\nvalidateRequest({})\n"),
    true,
  )
  assert.equal(await validated(t, site, "import {validateRequest as v} from '../contracts/runtime'\nv({})\n"), true)
  assert.equal(
    await validated(t, site, "import {validateRequest as v} from '../contracts/runtime'\nvalidateRequest({})\n"),
    false,
  )
  assert.equal(await validated(t, site, "import * as rt from '../contracts/runtime'\nrt.validateRequest({})\n"), true)
  assert.equal(await validated(t, site, "import * as rt from '../contracts/runtime'\nrt.a.b()\n"), true)
  assert.equal(await validated(t, site, "import def,{other} from '../contracts/runtime'\nother()\n"), true)
})

test('validator calls: through require, as a name, a destructured name, or a renamed one', async (t) => {
  const site = 'native/backend/server.js'
  assert.equal(await validated(t, site, "const rt=require('../contracts/runtime')\nrt.validateRequest({})\n"), true)
  assert.equal(
    await validated(t, site, "const {validateRequest}=require('../contracts/runtime')\nvalidateRequest({})\n"),
    true,
  )
  assert.equal(await validated(t, site, "const {validateRequest:v}=require('../contracts/runtime')\nv({})\n"), true)
  assert.equal(await validated(t, site, "const {a:{b}}=require('../contracts/runtime')\nb({})\n"), false)
  assert.equal(await validated(t, site, "const [first]=require('../contracts/runtime')\nfirst({})\n"), false)
})

test('validator calls: what does not count', async (t) => {
  const site = 'native/backend/server.js'
  for (const text of [
    "import {validateRequest} from './methods'\nvalidateRequest({})\n",
    "import '../contracts/runtime'\nvalidateRequest({})\n",
    'const rt=require()\nrt.validateRequest({})\n',
    "const p='../contracts/runtime'\nconst rt=require(p)\nrt.validateRequest({})\n",
    'let rt\nrt.validateRequest({})\n',
    'const rt=globalThis.runtime\nrt.validateRequest({})\n',
    "const rt=module.require('../contracts/runtime')\nrt.validateRequest({})\n",
    "const rt=load('../contracts/runtime')\nrt.validateRequest({})\n",
    "const {validateRequest}=require('../contracts/runtime')\n;(0,validateRequest)({})\n",
    "const rt=require('../contracts/runtime')\nrt['validateRequest']({})\n",
    "const {validateRequest}=require('../contracts/runtime')\nconst later=validateRequest\n",
  ])
    assert.equal(await validated(t, site, text), false, text)
  assert.equal(
    await validated(t, site, "const {validateRequest}=require('../contracts/runtime')\nvalidateRequest()()\n"),
    true,
  )
})

test('validator calls: an import from a bare name, which the parser lets through, is passed over', async (t) => {
  const result = await repo(t, { 'native/backend/server.js': 'import rt from runtime\nrt({})\n' })
  assert.ok(
    result.violations.some(
      (item) => item.code === 'RUNTIME_VALIDATION_MISSING' && item.file === 'native/backend/server.js',
    ),
  )
})

test('validator calls: a site the scan never read is reported; with no sites listed, none is checked', async (t) => {
  const result = await repo(t, {}, ({ policy }) => policy.contracts.validationSites.push('native/backend/missing.js'))
  assert.deepEqual(
    result.violations.filter((item) => item.code === 'RUNTIME_VALIDATION_MISSING').map((item) => item.file),
    ['native/backend/missing.js'],
  )
  const unlisted = await repo(
    t,
    { 'native/backend/server.js': "const {methods}=require('./methods');module.exports=methods\n" },
    ({ policy }) => delete policy.contracts.validationSites,
  )
  assert.equal(unlisted.contracts.status, 'inventoried')
  assert.deepEqual(
    unlisted.violations.filter((item) => item.code === 'RUNTIME_VALIDATION_MISSING'),
    [],
  )
})

const MESSAGE = {
  DYNAMIC_DEPENDENCY: 'A dependency cannot be statically resolved for the runtime/layer gate.',
  MISSING_DEPENDENCY: 'A local dependency cannot be resolved.',
  ABSOLUTE_DEPENDENCY: 'Runtime source dependencies must stay repository-relative.',
  FORBIDDEN_PACKAGE: 'This package/builtin crosses the configured runtime boundary.',
  REACHABILITY_ENTRY_MISSING: 'A configured entry point does not exist.',
  UNREACHABLE_MODULE: 'No application or tool entry point reaches this module; import it or delete it.',
  MISSING_RUNTIME_RESOURCE: 'Required runtime code/data is absent.',
  RUNTIME_NOT_PACKAGED: 'A statically reachable runtime file/resource is omitted by the real packaging collector.',
  PACKAGE_NOT_PACKAGED: 'A runtime package is omitted by the real packaging collector.',
  RUNTIME_FORBIDDEN_FILE: 'The helper package includes code/data outside its permitted runtime layers.',
  SCHEMA_REFERENCE_UNRESOLVED: 'The canonical schema contains an unresolved or nonlocal reference.',
  DYNAMIC_PROTOCOL_METHOD: 'A UI bridge method needs a statically bounded literal/union inventory.',
  DYNAMIC_PROTOCOL_EVENT: 'A protocol event needs a statically bounded literal inventory.',
  METHOD_CONTRACT_MISSING: 'An actual backend/native method has no canonical contract.',
  METHOD_OWNER_MISMATCH: 'Canonical method ownership must match its actual registered executor.',
  METHOD_HANDLER_MISSING: 'A canonical contract has no actual backend/native handler.',
  UI_METHOD_UNDECLARED: 'A UI call has no matching canonical handler contract.',
  EVENT_CONTRACT_MISSING: 'An actual backend/native/UI event has no canonical contract.',
  EVENT_SOURCE_MISSING: 'A canonical event has no actual source or consumer in the configured inventory.',
  METHOD_SCHEMA_UNRESOLVED: 'A method needs resolvable request/params and result/response schema references.',
  EVENT_SCHEMA_UNRESOLVED: 'An event needs a resolvable data schema reference.',
  RUNTIME_VALIDATION_MISSING: 'The process boundary does not call its canonical runtime validator.',
  GENERATED_TYPES_MISSING: 'Canonical generated TypeScript types are missing.',
  TYPES_PARITY_CHECK_MISSING: 'Generated type parity needs an actual deterministic generator --check gate.',
  DEPENDENCY_CYCLE:
    'A dependency cycle crosses module ownership; extract a shared lower-level invariant or explicitly ' +
    'review a policy exception.',
}
const v = (code, extra = {}, message = MESSAGE[code]) => ({ code, message, ...extra })
const violations = async (t, files, edit) => (await repo(t, files, edit)).violations
const unverified = (reason) => `Canonical runtime contracts could not be verified: ${reason}`
const EXTRA = 'native/backend/extra.js'
const reach =
  (extra = {}) =>
  ({ policy }) => {
    policy.reachability = {
      entries: ['native/backend/server.js', 'native/ui/src/main.ts'],
      entryDirectories: [],
      ...extra,
    }
  }
const manifest = (change) => {
  const value = structuredClone(MANIFEST)
  change(value)
  return { 'native/contracts/contract-manifest.json': JSON.stringify(value) }
}
const schema = (defs) => ({
  'native/contracts/album-studio.schema.json': JSON.stringify({ $defs: { ...SCHEMA.$defs, ...defs } }),
})

test('sources: a parse error is reported for each diagnostic', async (t) => {
  assert.deepEqual(await violations(t, { [EXTRA]: 'const = 1\nlet ;\n' }), [
    v('SOURCE_PARSE', { file: EXTRA }, 'Variable declaration expected.'),
    v('SOURCE_PARSE', { file: EXTRA }, 'Variable declaration expected.'),
  ])
})

test('sources: dynamic, unresolved and absolute dependencies', async (t) => {
  assert.deepEqual(
    await violations(t, { [EXTRA]: "require('./nowhere')\nrequire('/etc/hosts')\nconst p='x'\nrequire(p)\n" }),
    [
      v('DYNAMIC_DEPENDENCY', { file: EXTRA, line: 4, kind: 'require' }),
      v('MISSING_DEPENDENCY', { file: EXTRA, spec: './nowhere' }),
      v('ABSOLUTE_DEPENDENCY', { file: EXTRA, spec: '/etc/hosts' }),
    ],
  )
})

test('sources: a layer imports only what it allows, and nothing outside the layers', async (t) => {
  const outside = 'backend must not import outside the configured source layers.'
  assert.deepEqual(
    await violations(t, {
      [EXTRA]:
        "require('../../../outside')\nrequire('../../scripts/tool')\nrequire('../ui/src/bridge')\n" +
        "require('../../src/shared')\n",
      '../outside.js': '',
      'scripts/tool.js': '',
      'src/shared.js': '',
    }),
    [
      v('FORBIDDEN_LAYER', { file: EXTRA, target: '../outside.js' }, outside),
      v('FORBIDDEN_LAYER', { file: EXTRA, target: 'scripts/tool.js' }, outside),
      v('FORBIDDEN_LAYER', { file: EXTRA, target: 'native/ui/src/bridge.ts' }, 'backend must not import ui.'),
    ],
  )
})

test('sources: a file in no layer is unclassified', async (t) => {
  assert.deepEqual(
    await violations(t, { 'lib/x.js': "require('../src/y')\n", 'src/y.js': '' }, ({ policy }) =>
      policy.roots.push('lib'),
    ),
    [v('FORBIDDEN_LAYER', { file: 'lib/x.js', target: 'src/y.js' }, 'unclassified must not import shared.')],
  )
})

test('sources: forbidden packages by name or prefix, and builtins only from the interface', async (t) => {
  const ui = 'native/ui/src/extra.ts'
  assert.deepEqual(
    await violations(t, {
      [EXTRA]:
        "require('electron')\nrequire('@electron/remote')\nrequire('firebase-admin')\nrequire('electron-store')\n" +
        "require('node:fs')\nrequire('fs')\n",
      [ui]: "import fs from 'node:fs'\nimport path from 'path'\nimport store from 'electron-store'\n",
    }),
    [
      v('FORBIDDEN_PACKAGE', { file: EXTRA, spec: 'electron' }),
      v('FORBIDDEN_PACKAGE', { file: EXTRA, spec: '@electron/remote' }),
      v('FORBIDDEN_PACKAGE', { file: EXTRA, spec: 'firebase-admin' }),
      v('FORBIDDEN_PACKAGE', { file: ui, spec: 'node:fs' }),
      v('FORBIDDEN_PACKAGE', { file: ui, spec: 'path' }),
    ],
  )
})

test('reachability: modules no entry reaches are reported, .d.ts files aside, and a missing entry named', async (t) => {
  const unreached = [
    v('UNREACHABLE_MODULE', { file: 'native/backend/domain.js' }),
    v('UNREACHABLE_MODULE', { file: 'native/contracts/types.ts' }),
  ]
  assert.deepEqual(await violations(t, { 'native/contracts/extra.d.ts': '' }, reach()), unreached)
  assert.deepEqual(
    await violations(
      t,
      {},
      reach({ entries: ['native/backend/server.js', 'native/ui/src/main.ts', 'native/ui/src/gone.tsx'] }),
    ),
    [v('REACHABILITY_ENTRY_MISSING', { file: 'native/ui/src/gone.tsx' }), ...unreached],
  )
})

test('reachability: tool scripts are entries, not .d.ts or stylesheets; a missing folder is skipped', async (t) => {
  const files = {
    'tools/run.mjs': "import '../native/backend/domain.js'\n",
    'tools/types.d.ts': "import '../native/contracts/types'\n",
    'tools/look.css': "import '../native/contracts/types'\n",
  }
  const left = [v('UNREACHABLE_MODULE', { file: 'native/contracts/types.ts' })]
  assert.deepEqual(await violations(t, files, reach({ entryDirectories: ['tools', 'nowhere'] })), left)
  assert.deepEqual(
    await violations(
      t,
      files,
      reach({ entries: ['native/backend/server.js', 'native/ui/src/main.ts', 'tools/run.mjs'] }),
    ),
    left,
  )
})

test('reachability: a package an entry outside the roots imports is not looked for as a file beside it', async (t) => {
  const files = {
    'tools/run.mjs': "import 'left-pad'\nimport '../native/backend/domain.js'\n",
    'tools/left-pad.js': "import '../native/contracts/types'\n",
  }
  assert.deepEqual(
    await violations(
      t,
      files,
      reach({ entries: ['native/backend/server.js', 'native/ui/src/main.ts', 'tools/run.mjs'] }),
    ),
    [v('UNREACHABLE_MODULE', { file: 'native/contracts/types.ts' })],
  )
})
test('reachability: a reached stylesheet is not read for imports, and a missing target is passed over', async (t) => {
  assert.deepEqual(
    await violations(
      t,
      {
        'native/ui/src/main.ts': `${BRIDGE_IMPORT}import './look.css'\nrpc('alpha')\n`,
        'native/ui/src/look.css': "import './hidden.js'\n",
        'native/ui/src/hidden.js': '',
        'tools/run.mjs': "import './gone.js'\n",
      },
      reach({ entries: ['native/backend/server.js', 'native/ui/src/main.ts', 'tools/run.mjs'] }),
    ),
    [
      v('UNREACHABLE_MODULE', { file: 'native/backend/domain.js' }),
      v('UNREACHABLE_MODULE', { file: 'native/contracts/types.ts' }),
      v('UNREACHABLE_MODULE', { file: 'native/ui/src/hidden.js' }),
    ],
  )
})

test('runtime: no runtime policy, or one with no entries or resources, gives an empty closure', async (t) => {
  for (const change of [
    ({ policy }) => delete policy.runtime,
    ({ policy }) => (policy.runtime = { collector: 'x.mjs' }),
  ]) {
    const result = await repo(t, {}, change)
    assert.deepEqual(
      [result.violations, result.runtime],
      [[], { files: [], packages: [], comparedWithCollector: true }],
    )
  }
})

test('runtime: packages by name, scoped ones by scope and name; builtins and paths are not packages', async (t) => {
  const server = 'native/backend/server.js'
  const result = await repo(t, {
    [server]:
      `${FILES[server]}require('plain')\nrequire('@scope/name/sub')\nrequire('lodash/fp')\n` +
      `require('node:fs')\nrequire('fs')\nrequire('./nowhere')\nrequire('/etc/hosts')\n`,
  })
  assert.deepEqual(result.runtime.packages, ['@scope/name', 'lodash', 'plain'])
  assert.deepEqual(result.violations, [
    v('MISSING_DEPENDENCY', { file: server, spec: './nowhere' }),
    v('ABSOLUTE_DEPENDENCY', { file: server, spec: '/etc/hosts' }),
    v('PACKAGE_NOT_PACKAGED', { package: 'plain' }),
    v('PACKAGE_NOT_PACKAGED', { package: '@scope/name' }),
    v('PACKAGE_NOT_PACKAGED', { package: 'lodash' }),
  ])
})

test('runtime: a cycle in the closure ends, and is reported as a cycle', async (t) => {
  const result = await repo(t, {
    'native/backend/methods.js': "require('./server')\nconst methods={alpha:async()=>({})};module.exports={methods}\n",
  })
  assert.deepEqual(result.runtime.files, [
    'native/backend/methods.js',
    'native/backend/server.js',
    'native/contracts/album-studio.schema.json',
    'native/contracts/contract-manifest.json',
    'native/contracts/runtime.js',
    'src/license_public_key.pem',
  ])
  assert.deepEqual(result.violations, [
    v('DEPENDENCY_CYCLE', { files: ['native/backend/methods.js', 'native/backend/server.js'] }),
  ])
})

test('runtime: a resource that is not there is missing, and not packaged', async (t) => {
  const gone = 'native/contracts/gone.json'
  assert.deepEqual(await violations(t, {}, ({ policy }) => policy.runtime.resources.push(gone)), [
    v('MISSING_RUNTIME_RESOURCE', { file: gone }),
    v('RUNTIME_NOT_PACKAGED', { file: gone }),
  ])
})

const COLLECTOR = 'native/scripts/collect-backend.mjs'
const collect = ({ options }) => {
  options.packagedClosure = undefined
  options.verifyCollector = true
}

test('collector: run when asked and no closure is given, and its closure used', async (t) => {
  const closure = { files: PACKAGED.filter((file) => !file.endsWith('methods.js')), packages: [] }
  const result = await repo(
    t,
    { [COLLECTOR]: `process.stdout.write(${JSON.stringify(JSON.stringify(closure))})\n` },
    collect,
  )
  assert.deepEqual(result.violations, [v('RUNTIME_NOT_PACKAGED', { file: 'native/backend/methods.js' })])
  assert.equal(result.runtime.comparedWithCollector, true)
})

test('collector: a failing collector is reported with its message, and nothing is compared', async (t) => {
  const failed = await repo(t, { [COLLECTOR]: "process.stderr.write('no closure');process.exit(3)\n" }, collect)
  assert.deepEqual(
    failed.violations.map((item) => item.code),
    ['COLLECTOR_FAILED'],
  )
  assert.match(
    failed.violations[0].message,
    new RegExp(
      '^The actual packaging collector did not return a complete closure: ' +
        'Command failed: .*collect-backend\\.mjs\\nno closure$',
    ),
  )
  assert.equal(failed.runtime.comparedWithCollector, false)
  const garbled = await repo(t, { [COLLECTOR]: "process.stdout.write('not json')\n" }, collect)
  assert.match(
    garbled.violations[0].message,
    /^The actual packaging collector did not return a complete closure: Unexpected token/,
  )
})

test('collector: not run when told not to, or when a closure is given', async (t) => {
  const marker = `require('node:fs').writeFileSync('ran.txt','');process.stdout.write('{}')\n`
  let root
  const quiet = await repo(t, { [COLLECTOR]: marker.replace('require', 'require') }, (f) => {
    root = f.root
    f.options.packagedClosure = undefined
  })
  assert.deepEqual([quiet.violations, quiet.runtime.comparedWithCollector], [[], false])
  assert.equal(fs.existsSync(path.join(root, 'ran.txt')), false)
  const given = await repo(t, { [COLLECTOR]: marker }, (f) => {
    root = f.root
    f.options.verifyCollector = true
  })
  assert.deepEqual([given.violations, given.runtime.comparedWithCollector], [[], true])
  assert.equal(fs.existsSync(path.join(root, 'ran.txt')), false)
})

test('collector: run unless told otherwise, as the command line runs the check', async (t) => {
  // The gate runs the command line, which gives only a policy: the collector must run by default.
  const closure = { files: PACKAGED.filter((file) => !file.endsWith('methods.js')), packages: [] }
  const omitted = [v('RUNTIME_NOT_PACKAGED', { file: 'native/backend/methods.js' })]
  let root, policy
  const result = await repo(
    t,
    { [COLLECTOR]: `process.stdout.write(${JSON.stringify(JSON.stringify(closure))})\n` },
    (f) => {
      ;({ root, policy } = f)
      delete f.options.packagedClosure
      delete f.options.verifyCollector
    },
  )
  assert.deepEqual([result.violations, result.runtime.comparedWithCollector], [omitted, true])
  const policyFile = path.join(root, '..', 'policy.json')
  fs.writeFileSync(policyFile, JSON.stringify(policy))
  const run = spawnSync(process.execPath, [CHECK, '--root', root, '--policy', policyFile], { encoding: 'utf8' })
  const printed = JSON.parse(run.stdout)
  assert.deepEqual([run.status, run.stderr], [1, ''])
  assert.deepEqual([printed.violations, printed.runtime.comparedWithCollector], [omitted, true])
})

test('packaging: every runtime file must be packaged, and nothing outside the runtime layers', async (t) => {
  assert.deepEqual(
    await violations(t, {}, ({ packagedClosure }) => {
      packagedClosure.files = packagedClosure.files.filter((file) => !file.endsWith('methods.js'))
      packagedClosure.files.push('native/ui/src/main.ts', 'scripts/tool.js')
    }),
    [
      v('RUNTIME_NOT_PACKAGED', { file: 'native/backend/methods.js' }),
      v('RUNTIME_FORBIDDEN_FILE', { file: 'native/ui/src/main.ts' }),
      v('RUNTIME_FORBIDDEN_FILE', { file: 'scripts/tool.js' }),
    ],
  )
})

test('packaging: a closure with no file list, or no package list, packages none of them', async (t) => {
  const server = 'native/backend/server.js',
    files = { [server]: `${FILES[server]}require('plain')\n` }
  assert.deepEqual(
    await violations(t, files, ({ options }) => (options.packagedClosure = { packages: ['plain'] })),
    [
      'src/license_public_key.pem',
      'native/contracts/contract-manifest.json',
      'native/contracts/album-studio.schema.json',
      server,
      'native/contracts/runtime.js',
      'native/backend/methods.js',
    ].map((file) => v('RUNTIME_NOT_PACKAGED', { file })),
  )
  assert.deepEqual(await violations(t, files, ({ options }) => (options.packagedClosure = { files: [...PACKAGED] })), [
    v('PACKAGE_NOT_PACKAGED', { package: 'plain' }),
  ])
})

test('contracts: none configured', async (t) => {
  const result = await repo(t, {}, ({ policy }) => delete policy.contracts)
  assert.deepEqual([result.violations, result.contracts], [[], { status: 'not-configured' }])
})

test('contracts: an unreadable manifest stops the check, its inventory left empty', async (t) => {
  const result = await repo(t, { 'native/contracts/contract-manifest.json': null })
  assert.deepEqual(
    result.violations.map((item) => item.code),
    ['MISSING_RUNTIME_RESOURCE', 'CONTRACT_CONFIGURATION'],
  )
  assert.deepEqual(
    result.violations[0],
    v('MISSING_RUNTIME_RESOURCE', { file: 'native/contracts/contract-manifest.json' }),
  )
  assert.match(result.violations[1].message, /^Canonical runtime contracts could not be verified: ENOENT: no such file/)
  assert.deepEqual(result.contracts, { status: 'incomplete', methods: [], shellMethods: [], events: [], uiCalls: [] })
})

test('contracts: a manifest without method and event objects is refused', async (t) => {
  for (const [key, value] of [
    ['methods', undefined],
    ['methods', 'alpha'],
    ['methods', []],
    ['events', undefined],
    ['events', 'alpha.done'],
    ['events', []],
  ])
    assert.deepEqual(
      await violations(
        t,
        manifest((m) => (m[key] = value)),
      ),
      [
        v(
          'CONTRACT_CONFIGURATION',
          {},
          unverified('The canonical manifest must enumerate method and event contract objects.'),
        ),
      ],
      `${key}: ${JSON.stringify(value)}`,
    )
})

test('contracts: unresolved and nonlocal schema references', async (t) => {
  assert.deepEqual(
    await violations(
      t,
      schema({ Bad: { $ref: '#/$defs/Nope' }, Far: { properties: { a: { $ref: 'https://example.invalid/s.json' } } } }),
    ),
    [
      v('SCHEMA_REFERENCE_UNRESOLVED', { ref: '#/$defs/Nope' }),
      v('SCHEMA_REFERENCE_UNRESOLVED', { ref: 'https://example.invalid/s.json' }),
    ],
  )
})

test('contracts: duplicate registry keys stop the check, after what was already found', async (t) => {
  assert.deepEqual(
    await violations(t, {
      'native/backend/methods.js': 'const methods={alpha:async()=>({}),alpha:async()=>({})};module.exports={methods}\n',
      ...schema({ Bad: { $ref: '#/$defs/Nope' } }),
    }),
    [
      v('SCHEMA_REFERENCE_UNRESOLVED', { ref: '#/$defs/Nope' }),
      v('CONTRACT_CONFIGURATION', {}, unverified('Duplicate keys in methods: native/backend/methods.js')),
    ],
  )
})

test('contracts: with no native source the shell has no methods or events', async (t) => {
  const result = await repo(t, {}, ({ policy }) => delete policy.contracts.nativeSource)
  assert.deepEqual(result.violations, [
    v('METHOD_HANDLER_MISSING', { method: 'shell.fixture' }),
    v('EVENT_SOURCE_MISSING', { event: 'shell.fixtureEvent' }),
  ])
  assert.deepEqual(result.contracts.shellMethods, [])
})

test('contracts: a native source with no handler stops the check', async (t) => {
  assert.deepEqual(await violations(t, { 'native/photocraft/apps/album-studio/src/shell.rs': 'fn other(){}\n' }), [
    v('CONTRACT_CONFIGURATION', {}, unverified('The native shell handler inventory could not be located.')),
  ])
})

test('contracts: the handler’s methods end at the next indented function', async (t) => {
  const result = await repo(t, {
    'native/photocraft/apps/album-studio/src/shell.rs':
      'fn handle(method:&str){ match method {\n "shell.fixture" =>{},\n _=>{}\n}}\n' +
      '    fn later(method:&str){ match method {\n "shell.later" =>{},\n _=>{}\n}}\n' +
      'fn event(){json!({"event":"shell.fixtureEvent"});}\n',
  })
  assert.deepEqual([result.violations, result.contracts.shellMethods], [[], ['shell.fixture']])
})

test('contracts: native event sources count as event sources, and may be left out', async (t) => {
  const files = {
    ...manifest((m) => (m.events['backend.exit'] = { data: '#/$defs/Result' })),
    'native/photocraft/apps/album-studio/src/backend.rs': 'fn exit(){json!({"event" : "backend.exit"});}\n',
  }
  assert.deepEqual(await violations(t, files), [])
  assert.deepEqual(await violations(t, files, ({ policy }) => delete policy.contracts.nativeEventSources), [
    v('EVENT_SOURCE_MISSING', { event: 'backend.exit' }),
  ])
})

test('contracts: dynamic protocol calls and events are named with their line', async (t) => {
  assert.deepEqual(
    await violations(t, {
      'native/ui/src/main.ts': `${BRIDGE_IMPORT}declare const n:string\nrpc('alpha')\nrpc(n)\nonEvent(n,()=>{})\n`,
    }),
    [
      v('DYNAMIC_PROTOCOL_METHOD', { file: 'native/ui/src/main.ts', line: 4 }),
      v('DYNAMIC_PROTOCOL_EVENT', { file: 'native/ui/src/main.ts', line: 5, name: 'onEvent' }),
    ],
  )
})

test('contracts: methods need a contract, the right owner and a handler', async (t) => {
  assert.deepEqual(
    await violations(t, {
      'native/backend/methods.js': 'const methods={alpha:async()=>({}),beta:async()=>({})};module.exports={methods}\n',
    }),
    [v('METHOD_CONTRACT_MISSING', { method: 'beta' })],
  )
  assert.deepEqual(
    await violations(
      t,
      manifest((m) => (m.methods.alpha.owner = 'shell')),
    ),
    [v('METHOD_OWNER_MISMATCH', { method: 'alpha', expectedOwner: 'backend' })],
  )
  assert.deepEqual(
    await violations(
      t,
      manifest((m) => (m.methods['shell.fixture'].owner = 'backend')),
    ),
    [v('METHOD_OWNER_MISMATCH', { method: 'shell.fixture', expectedOwner: 'shell' })],
  )
  assert.deepEqual(
    await violations(
      t,
      manifest((m) => (m.methods.gamma = { owner: 'backend', params: '#/$defs/Params', result: '#/$defs/Result' })),
    ),
    [v('METHOD_HANDLER_MISSING', { method: 'gamma' })],
  )
})

test('contracts: a UI call needs both a handler and a contract', async (t) => {
  const ui = (name) => ({ 'native/ui/src/main.ts': `${BRIDGE_IMPORT}rpc('alpha')\nrpc('${name}')\n` })
  assert.deepEqual(await violations(t, ui('beta')), [v('UI_METHOD_UNDECLARED', { method: 'beta' })])
  assert.deepEqual(
    await violations(t, {
      ...ui('gamma'),
      ...manifest((m) => (m.methods.gamma = { owner: 'backend', params: '#/$defs/Params', result: '#/$defs/Result' })),
    }),
    [v('METHOD_HANDLER_MISSING', { method: 'gamma' }), v('UI_METHOD_UNDECLARED', { method: 'gamma' })],
  )
  assert.deepEqual(
    await violations(t, {
      ...ui('delta'),
      'native/backend/methods.js': 'const methods={alpha:async()=>({}),delta:async()=>({})};module.exports={methods}\n',
    }),
    [v('METHOD_CONTRACT_MISSING', { method: 'delta' }), v('UI_METHOD_UNDECLARED', { method: 'delta' })],
  )
})

test('contracts: every event used needs a contract, and every contract a use', async (t) => {
  assert.deepEqual(
    await violations(t, {
      'native/backend/domain.js':
        "function send(emit){emit('alpha.done',{});emit('beta.done')};module.exports={send}\n",
    }),
    [v('EVENT_CONTRACT_MISSING', { event: 'beta.done' })],
  )
  assert.deepEqual(
    await violations(
      t,
      manifest((m) => (m.events['gamma.done'] = { data: '#/$defs/Result' })),
    ),
    [v('EVENT_SOURCE_MISSING', { event: 'gamma.done' })],
  )
})

test('contracts: a method’s request and result resolve, by params or request and result or response', async (t) => {
  const alpha = (entry) => manifest((m) => (m.methods.alpha = { owner: 'backend', ...entry }))
  for (const entry of [
    { request: '#/$defs/Params', response: '#/$defs/Result' },
    { params: { $ref: '#/$defs/Params' }, result: '#/$defs/Result' },
  ])
    assert.deepEqual(await violations(t, alpha(entry)), [], JSON.stringify(entry))
  for (const entry of [
    { params: '#/$defs/Nope', result: '#/$defs/Result' },
    { result: '#/$defs/Result' },
    { params: '#/$defs/Params' },
    { params: '#/$defs/Params', result: 'Result' },
    { params: '#/', result: '#/$defs/Result' },
  ])
    assert.deepEqual(
      await violations(t, alpha(entry)),
      [v('METHOD_SCHEMA_UNRESOLVED', { method: 'alpha' })],
      JSON.stringify(entry),
    )
})

test('contracts: an event’s schema resolves through data, schema or the entry itself', async (t) => {
  const done = (entry) => manifest((m) => (m.events['alpha.done'] = entry))
  for (const entry of [{ schema: '#/$defs/Result' }, '#/$defs/Result', { $ref: '#/$defs/Result' }])
    assert.deepEqual(await violations(t, done(entry)), [], JSON.stringify(entry))
  for (const entry of [{ data: '#/$defs/Nope' }, {}, { data: '#/$defs/Result/type' }])
    assert.deepEqual(
      await violations(t, done(entry)),
      [v('EVENT_SCHEMA_UNRESOLVED', { event: 'alpha.done' })],
      JSON.stringify(entry),
    )
})

test('contracts: each domain section must be an object', async (t) => {
  for (const [key, value] of [
    ['dto', undefined],
    ['errors', 'Error'],
    ['persistedProject', []],
    ['schemaVersions', null],
  ])
    assert.deepEqual(
      await violations(
        t,
        manifest((m) => (m[key] = value)),
      ),
      [v('DOMAIN_CONTRACT_MISSING', {}, `The canonical manifest does not define ${key}.`)],
      key,
    )
})

test('contracts: generated types must exist, and the generator agree with them', async (t) => {
  const generator = 'native/scripts/gen.mjs',
    use = ({ policy }) => (policy.contracts.typesGenerator = generator)
  assert.deepEqual(await violations(t, { 'native/contracts/types.ts': null }), [
    v('GENERATED_TYPES_MISSING', { file: 'native/contracts/types.ts' }),
  ])
  assert.deepEqual(await violations(t, {}, use), [v('TYPES_PARITY_CHECK_MISSING', { file: generator })])
  const checked =
    "if(process.argv[2]!=='--check'||!require('node:fs').existsSync('native/contracts/types.ts'))process.exit(1)\n"
  assert.deepEqual(
    await violations(
      t,
      { [generator.replace('.mjs', '.cjs')]: '', [generator]: checked.replace('require', 'process.getBuiltinModule') },
      use,
    ),
    [],
  )
  assert.deepEqual(
    await violations(t, { [generator]: "process.stderr.write('  types differ  \\n');process.exit(1)\n" }, use),
    [v('GENERATED_TYPES_DRIFT', {}, 'Generated canonical types differ from the schema: types differ')],
  )
  const silent = await violations(t, { [generator]: 'process.exit(2)\n' }, use)
  assert.deepEqual(
    silent.map((item) => item.code),
    ['GENERATED_TYPES_DRIFT'],
  )
  assert.match(
    silent[0].message,
    /^Generated canonical types differ from the schema: Command failed: .*gen\.mjs --check$/,
  )
})

test('contracts: the complete inventory', async (t) => {
  const result = await repo(t)
  assert.deepEqual(result.contracts, {
    status: 'inventoried',
    backendMethods: ['alpha'],
    shellMethods: ['shell.fixture'],
    events: ['alpha.done', 'shell.fixtureEvent'],
    uiCalls: ['alpha'],
    schemaSha256: require('node:crypto').createHash('sha256').update(JSON.stringify(SCHEMA)).digest('hex'),
    limitations: [
      'Registry/reference/callsite parity does not prove validator semantics or migration correctness.',
      'Rust shell inventory is source-only; opaque serde_json::Value is not a typed Rust DTO or an ' +
        'executed native bridge test.',
    ],
  })
})

test('cycles: reported when the policy forbids them, listed either way', async (t) => {
  const files = { 'native/backend/a.js': "require('./b')\n", 'native/backend/b.js': "require('./a')\n" },
    pair = ['native/backend/a.js', 'native/backend/b.js']
  const forbidden = await repo(t, files)
  assert.deepEqual([forbidden.violations, forbidden.cycles], [[v('DEPENDENCY_CYCLE', { files: pair })], [pair]])
  for (const change of [({ policy }) => (policy.allowCycles = true), ({ policy }) => delete policy.allowCycles]) {
    const allowed = await repo(t, files, change)
    assert.deepEqual([allowed.violations, allowed.cycles], [[], [pair]])
  }
})

test('order: one broken rule in every section comes out in section order', async (t) => {
  const result = await repo(
    t,
    {
      [EXTRA]: "require('./nowhere')\n",
      'native/backend/a.js': "require('./b')\n",
      'native/backend/b.js': "require('./a')\n",
      'native/backend/methods.js': 'const methods={alpha:async()=>({}),beta:async()=>({})};module.exports={methods}\n',
    },
    (f) => {
      reach({
        entries: [
          'native/backend/server.js',
          'native/ui/src/main.ts',
          'native/backend/domain.js',
          EXTRA,
          'native/backend/a.js',
        ],
      })(f)
      f.policy.runtime.resources.push('native/contracts/gone.json')
    },
  )
  assert.deepEqual(
    result.violations.map((item) => item.code),
    [
      'MISSING_DEPENDENCY',
      'UNREACHABLE_MODULE',
      'MISSING_RUNTIME_RESOURCE',
      'RUNTIME_NOT_PACKAGED',
      'METHOD_CONTRACT_MISSING',
      'DEPENDENCY_CYCLE',
    ],
  )
})

test('reachability: a module only an unreachable module imports is unreachable too', async (t) => {
  assert.deepEqual(await violations(t, { [EXTRA]: "require('./domain')\n" }, reach()), [
    v('UNREACHABLE_MODULE', { file: 'native/backend/domain.js' }),
    v('UNREACHABLE_MODULE', { file: EXTRA }),
    v('UNREACHABLE_MODULE', { file: 'native/contracts/types.ts' }),
  ])
})

test('contracts: protocol calls and events are read only in the backend and the interface', async (t) => {
  const result = await repo(t, {
    'native/contracts/caller.ts':
      "import {call as rpc,onEvent} from '../ui/src/bridge'\ndeclare const n:string\nrpc('ghost')\nrpc(n)\n" +
      "onEvent('ghost.event',()=>{})\n",
  })
  assert.deepEqual(result.contracts.uiCalls, ['alpha'])
  assert.deepEqual(result.contracts.events, ['alpha.done', 'shell.fixtureEvent'])
  assert.deepEqual(result.violations, [
    v(
      'FORBIDDEN_LAYER',
      { file: 'native/contracts/caller.ts', target: 'native/ui/src/bridge.ts' },
      'contracts must not import ui.',
    ),
  ])
})

test('contracts: a refused manifest stops the check before any schema reference is read', async (t) => {
  assert.deepEqual(
    await violations(t, { ...schema({ Bad: { $ref: '#/$defs/Nope' } }), ...manifest((m) => (m.methods = [])) }),
    [
      v(
        'CONTRACT_CONFIGURATION',
        {},
        unverified('The canonical manifest must enumerate method and event contract objects.'),
      ),
    ],
  )
})

test('contracts: with both given, params, result and data win over request, response and schema', async (t) => {
  const P = '#/$defs/Params',
    R = '#/$defs/Result',
    NOPE = '#/$defs/Nope'
  const alpha = (entry) => manifest((m) => (m.methods.alpha = { owner: 'backend', ...entry }))
  assert.deepEqual(await violations(t, alpha({ params: P, request: NOPE, result: R, response: NOPE })), [])
  for (const entry of [
    { params: NOPE, request: P, result: R },
    { params: P, result: NOPE, response: R },
  ])
    assert.deepEqual(
      await violations(t, alpha(entry)),
      [v('METHOD_SCHEMA_UNRESOLVED', { method: 'alpha' })],
      JSON.stringify(entry),
    )
  const done = (entry) => manifest((m) => (m.events['alpha.done'] = entry))
  assert.deepEqual(await violations(t, done({ data: R, schema: NOPE })), [])
  assert.deepEqual(await violations(t, done({ data: NOPE, schema: R })), [
    v('EVENT_SCHEMA_UNRESOLVED', { event: 'alpha.done' }),
  ])
})

test('order: the contract checks report in the order they run', async (t) => {
  const result = await repo(
    t,
    {
      'native/backend/methods.js': 'const methods={alpha:async()=>({}),beta:async()=>({})};module.exports={methods}\n',
      'native/ui/src/main.ts':
        `${BRIDGE_IMPORT}declare const n:string\nrpc('alpha')\nrpc(n)\nonEvent(n,()=>{})\nrpc('delta')\n` +
        `onEvent('omega',()=>{})\n`,
      ...manifest((m) => {
        m.methods.alpha.owner = 'shell'
        m.methods.gamma = { owner: 'backend', params: '#/$defs/Nope', result: '#/$defs/Result' }
        m.events['unused.event'] = { data: '#/$defs/Nope' }
        delete m.dto
      }),
    },
    ({ policy }) => {
      policy.contracts.validationSites = [...(policy.contracts.validationSites || []), 'native/backend/gone.js']
      policy.contracts.types = 'native/contracts/gone.ts'
      policy.contracts.typesGenerator = 'native/scripts/gone.mjs'
    },
  )
  assert.deepEqual(
    result.violations.map((item) => item.code),
    [
      'DYNAMIC_PROTOCOL_METHOD',
      'DYNAMIC_PROTOCOL_EVENT',
      'METHOD_CONTRACT_MISSING',
      'METHOD_OWNER_MISMATCH',
      'METHOD_HANDLER_MISSING',
      'UI_METHOD_UNDECLARED',
      'EVENT_CONTRACT_MISSING',
      'EVENT_SOURCE_MISSING',
      'METHOD_SCHEMA_UNRESOLVED',
      'EVENT_SCHEMA_UNRESOLVED',
      'DOMAIN_CONTRACT_MISSING',
      'RUNTIME_VALIDATION_MISSING',
      'GENERATED_TYPES_MISSING',
      'TYPES_PARITY_CHECK_MISSING',
    ],
  )
})

test('order: missing resources come before the collector; packaging: files, packages, forbidden files', async (t) => {
  const failed = await repo(t, { [COLLECTOR]: 'process.exit(3)\n' }, (f) => {
    collect(f)
    f.policy.runtime.resources.push('native/contracts/gone.json')
  })
  assert.deepEqual(
    failed.violations.map((item) => item.code),
    ['MISSING_RUNTIME_RESOURCE', 'COLLECTOR_FAILED'],
  )
  const server = 'native/backend/server.js'
  assert.deepEqual(
    await violations(t, { [server]: `${FILES[server]}require('plain')\n` }, ({ packagedClosure }) => {
      packagedClosure.files = packagedClosure.files.filter((file) => !file.endsWith('methods.js'))
      packagedClosure.files.push('scripts/tool.js')
    }),
    [
      v('RUNTIME_NOT_PACKAGED', { file: 'native/backend/methods.js' }),
      v('PACKAGE_NOT_PACKAGED', { package: 'plain' }),
      v('RUNTIME_FORBIDDEN_FILE', { file: 'scripts/tool.js' }),
    ],
  )
})

test('order: undeclared events come out as found: the shell, then its event sources, then the code', async (t) => {
  const found = await violations(t, {
    'native/photocraft/apps/album-studio/src/shell.rs':
      'fn handle(method:&str){ match method {\n "shell.fixture" =>{},\n _=>{}\n}}\n' +
      'fn event(){json!({"event":"shell.fixtureEvent"});json!({"event":"shell.ghost"});}\n',
    'native/photocraft/apps/album-studio/src/backend.rs': 'fn exit(){json!({"event":"source.ghost"});}\n',
    'native/backend/domain.js': "function send(emit){emit('alpha.done',{});emit('code.ghost')};module.exports={send}\n",
  })
  assert.deepEqual(found, [
    v('EVENT_CONTRACT_MISSING', { event: 'shell.ghost' }),
    v('EVENT_CONTRACT_MISSING', { event: 'source.ghost' }),
    v('EVENT_CONTRACT_MISSING', { event: 'code.ghost' }),
  ])
})

test('a relative root is taken as its absolute path, the types generator included', async (t) => {
  const { checkArchitecture } = await checker
  let built
  const absolute = await repo(t, { 'native/scripts/gen.mjs': 'process.exit(0)\n' }, (f) => {
    f.policy.contracts.typesGenerator = 'native/scripts/gen.mjs'
    built = f
  })
  const relative = checkArchitecture(path.relative(process.cwd(), built.root), built.options)
  assert.deepEqual(absolute.violations, [])
  assert.deepEqual(relative, absolute)
})
