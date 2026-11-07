'use strict'
// Pins the architecture check rule by rule on a miniature repository, one change per row: how it reads protocol
// names from the interface's bridge calls (staticStrings) and which validator calls count (usesValidator).
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const checker = import(pathToFileURL(path.resolve(__dirname, '../native/scripts/check-architecture.mjs')).href)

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
    "const {methods}=require('./methods');const {validateRequest}=require('../contracts/runtime');validateRequest({});module.exports=methods\n",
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
    'fn handle(method:&str){ match method {\n "shell.fixture" =>{},\n _=>{}\n}}\nfn event(){json!({"event":"shell.fixtureEvent"});}\n',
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

test('protocol names: literals, through brackets, as and satisfies; no argument or a template with a hole is dynamic', async (t) => {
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

test('protocol names: a destructured parameter, or one of another name, is passed over and the search goes outward', async (t) => {
  assert.deepEqual(await protocol(t, "const m='alpha'\nfunction go({m}:{m:string}){rpc(m)}\n"), calls(['alpha']))
  assert.deepEqual(await protocol(t, "const m='alpha'\nfunction go(other:'beta'){rpc(m)}\n"), calls(['alpha']))
})

test('protocol names: a constant at the top, in a block or in an enclosing function, by its type or its value', async (t) => {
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
