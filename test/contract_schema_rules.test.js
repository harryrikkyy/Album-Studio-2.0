'use strict'
// Pins how one schema node becomes a TypeScript type (`type` in generate-contract-types.mjs) and which nodes the
// native copy accepts (`inspect` in generate-native-contracts.mjs). Each row writes a small schema to a temporary
// root, with the node under test as the definition X, and reads the generated line or the message thrown.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const types = () => import('../native/scripts/generate-contract-types.mjs')
const native = () => import('../native/scripts/generate-native-contracts.mjs')
const DISCRIMINATOR = 'Canonical discriminators must be primitive values in JS and Rust.'
const UNIQUE = 'Native uniqueItems supports primitive item policies only.'
const keyword = (name) => `Unsupported native schema keyword: ${name}`

/** A temporary root whose schema holds JsonValue, `defs` and X = node, with a manifest of no methods or events. */
function root(t, node, defs = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-schema-rules-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const folder = path.join(dir, 'native/contracts')
  fs.mkdirSync(folder, { recursive: true })
  const schema = { $defs: { JsonValue: { type: 'string' }, ...defs, X: node } }
  fs.writeFileSync(path.join(folder, 'album-studio.schema.json'), JSON.stringify(schema))
  fs.writeFileSync(path.join(folder, 'contract-manifest.json'), JSON.stringify({ methods: {}, events: {} }))
  fs.writeFileSync(path.join(folder, 'examples.json'), '[]')
  fs.writeFileSync(path.join(folder, 'native-runtime.rs'), '')
  return dir
}

/** The TypeScript type generated for X, or { error } holding the message thrown. */
async function typeOf(t, node, defs) {
  const { generateContractTypes } = await types()
  try {
    const line = generateContractTypes(root(t, node, defs))
      .split('\n')
      .find((text) => text.startsWith('  "X": '))
    return line.slice('  "X": '.length)
  } catch (error) {
    return { error: error.message }
  }
}

/** 'ok' when the native generator accepts X, or the message it throws. */
async function inspected(t, node, defs) {
  const { nativeContracts } = await native()
  try {
    nativeContracts(root(t, node, defs))
    return 'ok'
  } catch (error) {
    return error.message
  }
}

test('type: false is never, and true is refused', async (t) => {
  assert.equal(await typeOf(t, false), 'never')
  assert.deepEqual(await typeOf(t, true), { error: 'Unchecked open schemas cannot generate canonical types.' })
})

test('type: a reference names an existing canonical definition, JsonValue by itself', async (t) => {
  const Y = { type: 'string' }
  assert.equal(await typeOf(t, { $ref: '#/$defs/Y' }, { Y }), 'Definitions["Y"]')
  assert.equal(await typeOf(t, { $ref: '#/$defs/JsonValue' }), 'JsonValue')
  assert.equal(await typeOf(t, { $ref: '#/$defs/a~1b~0c' }, { 'a/b~c': Y }), 'Definitions["a/b~c"]')
  assert.equal(await typeOf(t, { $ref: '#/$defs/a~01' }, { 'a~1': Y }), 'Definitions["a~1"]')
  for (const ref of ['#/definitions/Y', '#/$defs/Y/Z'])
    assert.deepEqual(await typeOf(t, { $ref: ref }, { Y }), {
      error: `Only canonical definition references can be generated: ${ref}`,
    })
  assert.deepEqual(await typeOf(t, { $ref: '#/$defs/Missing' }), {
    error: 'Unresolved canonical definition: #/$defs/Missing',
  })
})

test('type: const and enum give literal types', async (t) => {
  assert.equal(await typeOf(t, { const: 'a' }), '"a"')
  assert.equal(await typeOf(t, { const: 3 }), '3')
  assert.equal(await typeOf(t, { const: null }), 'null')
  assert.equal(await typeOf(t, { const: false }), 'false')
  assert.equal(await typeOf(t, { const: { a: [1] } }), '{"a":[1]}')
  assert.equal(await typeOf(t, { enum: ['a', 1, null, true] }), '"a" | 1 | null | true')
  assert.equal(await typeOf(t, { enum: [] }), 'never')
})

test('type: anyOf and oneOf put each choice in brackets, anyOf winning when both are given', async (t) => {
  assert.equal(await typeOf(t, { anyOf: [{ type: 'string' }, { const: 1 }] }), '(string) | (1)')
  assert.equal(await typeOf(t, { oneOf: [{ type: 'null' }, { type: 'boolean' }] }), '(null) | (boolean)')
  assert.equal(await typeOf(t, { anyOf: [{ type: 'string' }], oneOf: [{ type: 'null' }] }), '(string)')
})

test('type: the JSON types, and an array of its items', async (t) => {
  for (const [node, expected] of [
    [{ type: 'null' }, 'null'],
    [{ type: 'boolean' }, 'boolean'],
    [{ type: 'number' }, 'number'],
    [{ type: 'integer' }, 'number'],
    [{ type: 'string' }, 'string'],
    [{ type: 'array', items: { type: 'string' } }, 'Array<string>'],
    [{ type: 'array', items: { type: 'array', items: false } }, 'Array<Array<never>>'],
  ])
    assert.equal(await typeOf(t, node), expected, JSON.stringify(node))
  assert.deepEqual(await typeOf(t, { type: 'array' }), {
    error: "Cannot read properties of undefined (reading '$ref')",
  })
})

test('type: objects list their fields sorted, optional unless required, with any index signature last', async (t) => {
  const object = (extra) => ({ type: 'object', ...extra })
  assert.equal(
    await typeOf(t, object({ properties: { b: { type: 'string' }, a: { type: 'number' } }, required: ['b'] })),
    '{ "a"?: number; "b": string; }',
  )
  assert.equal(
    await typeOf(
      t,
      object({ properties: { a: { type: 'null' } }, required: ['a'], additionalProperties: { type: 'boolean' } }),
    ),
    '{ "a": null; [key: string]: boolean | undefined; }',
  )
  assert.equal(
    await typeOf(t, object({ additionalProperties: { type: 'string' } })),
    '{ [key: string]: string | undefined; }',
  )
  assert.deepEqual(await typeOf(t, object({ additionalProperties: true })), {
    error: 'Unchecked object extensions cannot generate canonical types.',
  })
  assert.equal(await typeOf(t, object({ additionalProperties: false })), 'Record<string, never>')
  assert.equal(await typeOf(t, object({})), 'Record<string, never>')
})

test('type: any other shape is refused with its JSON', async (t) => {
  assert.deepEqual(await typeOf(t, {}), { error: 'Unsupported canonical schema shape: {}' })
  assert.deepEqual(await typeOf(t, { type: 'float' }), {
    error: 'Unsupported canonical schema shape: {"type":"float"}',
  })
})

test('type: the first matching rule wins', async (t) => {
  const Y = { type: 'string' }
  assert.equal(await typeOf(t, { $ref: '#/$defs/Y', const: 1 }, { Y }), 'Definitions["Y"]')
  assert.equal(await typeOf(t, { const: 'a', enum: ['b'] }), '"a"')
  assert.equal(await typeOf(t, { enum: ['a'], anyOf: [{ type: 'string' }] }), '"a"')
  assert.equal(await typeOf(t, { anyOf: [{ type: 'null' }], type: 'string' }), '(null)')
  assert.equal(await typeOf(t, { anyOf: [{ type: 'string' }], type: 'null' }), '(string)')
})

test('inspect: true and false pass; null, a list, a number and a string are refused', async (t) => {
  assert.equal(await inspected(t, true), 'ok')
  assert.equal(await inspected(t, false), 'ok')
  for (const node of [null, [], 3, 'string'])
    assert.equal(await inspected(t, node), 'A native schema node must be an object or boolean.', JSON.stringify(node))
})

test('inspect: every allowed keyword passes, and the first unknown one is named', async (t) => {
  for (const node of [
    { type: 'string', minLength: 1, maxLength: 2, pattern: 'a', description: 'd', title: 't' },
    { type: 'number', minimum: 0, maximum: 1 },
    { type: 'array', minItems: 0, maxItems: 1, uniqueItems: false, items: true },
    {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
      maxProperties: 3,
      propertyNames: true,
    },
  ])
    assert.equal(await inspected(t, node), 'ok', JSON.stringify(node))
  assert.equal(await inspected(t, { type: 'string', format: 'date' }), keyword('format'))
  assert.equal(await inspected(t, { zeta: 1, alpha: 2 }), keyword('zeta'))
})

test('inspect: each JSON type passes, and any other is refused', async (t) => {
  for (const type of ['integer', 'number', 'string', 'boolean', 'null', 'array', 'object'])
    assert.equal(await inspected(t, { type }), 'ok', type)
  assert.equal(await inspected(t, { type: 'float' }), 'Unsupported native schema type.')
  assert.equal(await inspected(t, { type: ['string', 'null'] }), 'Unsupported native schema type.')
  assert.equal(await inspected(t, { type: null }), 'Unsupported native schema type.')
})

test('inspect: const and enum hold only primitive values', async (t) => {
  for (const value of [null, 'a', 1, false]) assert.equal(await inspected(t, { const: value }), 'ok', String(value))
  assert.equal(await inspected(t, { const: {} }), DISCRIMINATOR)
  assert.equal(await inspected(t, { const: [1] }), DISCRIMINATOR)
  assert.equal(await inspected(t, { enum: ['a', 1, null, true] }), 'ok')
  assert.equal(await inspected(t, { enum: ['a', { b: 1 }] }), DISCRIMINATOR)
  assert.equal(
    await inspected(t, { const: {}, enum: 'x' }),
    DISCRIMINATOR,
    'the const is judged before an enum that is no list',
  )
})

test('inspect: a reference names an existing canonical definition', async (t) => {
  assert.equal(await inspected(t, { $ref: '#/$defs/Y' }, { Y: true }), 'ok')
  for (const ref of ['#/definitions/Y', '#/$defs/Y/Z', '#/$defs/Missing'])
    assert.equal(await inspected(t, { $ref: ref }, { Y: true }), `Unresolved native schema reference: ${ref}`)
  assert.equal(await inspected(t, { $ref: 5 }, { Y: true }), 'Unresolved native schema reference: 5')
})

test('inspect: uniqueItems needs primitive items, by their type or their enum', async (t) => {
  for (const type of ['integer', 'number', 'string', 'boolean', 'null'])
    assert.equal(await inspected(t, { uniqueItems: true, items: { type } }), 'ok', type)
  assert.equal(await inspected(t, { uniqueItems: true, items: { enum: ['a', 1, null, false] } }), 'ok')
  for (const items of [{ type: 'object' }, { type: 'array' }, { enum: ['a', {}] }, true, undefined])
    assert.equal(await inspected(t, { uniqueItems: true, items }), UNIQUE, JSON.stringify(items))
  assert.equal(await inspected(t, { uniqueItems: false, items: { type: 'object' } }), 'ok')
})

test('inspect: every child schema is checked, and a null child refused', async (t) => {
  const bad = { format: 'x' }
  for (const node of [
    { items: bad },
    { additionalProperties: bad },
    { propertyNames: bad },
    { properties: { a: true, b: bad } },
    { anyOf: [true, bad] },
    { oneOf: [true, bad] },
    { items: { items: { items: bad } } },
  ])
    assert.equal(await inspected(t, node), keyword('format'), JSON.stringify(node))
  assert.equal(await inspected(t, { anyOf: [true], oneOf: [bad] }), 'ok')
  assert.equal(await inspected(t, { additionalProperties: null }), 'A native schema node must be an object or boolean.')
})

test('inspect: the first failure wins, in the order the checks run', async (t) => {
  for (const [node, message] of [
    [{ type: 'float', format: 'x' }, keyword('format')],
    [{ type: 'float', const: {} }, 'Unsupported native schema type.'],
    [{ const: {}, $ref: '#/definitions/Y' }, DISCRIMINATOR],
    [{ $ref: '#/definitions/Y', uniqueItems: true }, 'Unresolved native schema reference: #/definitions/Y'],
    [{ uniqueItems: true, items: { type: 'object', format: 'x' } }, UNIQUE],
    [{ propertyNames: { c: 1 }, additionalProperties: { b: 1 }, items: { a: 1 } }, keyword('a')],
    [{ propertyNames: { c: 1 }, additionalProperties: { b: 1 } }, keyword('b')],
    [{ properties: { p: { d: 1 } }, propertyNames: { c: 1 } }, keyword('c')],
    [{ anyOf: [{ e: 1 }], properties: { p: { d: 1 } } }, keyword('d')],
    [{ properties: { p: { d: 1 }, q: { e: 1 } } }, keyword('d')],
    [{ anyOf: [{ d: 1 }, { e: 1 }] }, keyword('d')],
  ])
    assert.equal(await inspected(t, node), message, JSON.stringify(node))
})
