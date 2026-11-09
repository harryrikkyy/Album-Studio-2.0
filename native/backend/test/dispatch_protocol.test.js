'use strict'
// The request protocol: which request runs, which refusal speaks first, that each request answers
// once, and that an id stays taken until its reply is written. Fakes take a turn, as real work does.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const { spawnSync } = require('child_process')
const { Writable } = require('stream')
const { createDispatcher } = require('../server')
const { MAX_LINE_BYTES } = require('../lib/json_lines')
const { createProtocolWriter } = require('../lib/protocol_writer')

const turn = () => new Promise(setImmediate)
const PING = 'system.ping'
const line = (id, method = PING, params) => JSON.stringify({ id, method, params })
const pong = { pong: null, node: 'test' }
const COMPLETED =
  'The operation completed, but its reply did not match the supported format. Reopen the album to verify its ' +
  'state before retrying.'
const BAD_INPUT = 'backend: ignored invalid JSON protocol input\n'
const NO_ID = 'backend: ignored malformed request without a valid reply id\n'

function fixture(t, options = {}) {
  const replies = [],
    calls = [],
    errors = [],
    event = () => {}
  t.mock.method(process.stderr, 'write', (text) => {
    errors.push(text)
    return true
  })
  const registry = {
    async [PING](params, context) {
      calls.push([params, context])
      await turn()
      return pong
    },
  }
  const dispatch = createDispatcher({
    registry,
    allowed: () => true,
    event,
    async reply(message) {
      await turn()
      replies.push(message)
    },
    ...options,
  })
  return { dispatch, replies, calls, errors, event }
}

/** A method that stops until released, for what happens while a request is running. */
function held() {
  let release, reached
  const started = new Promise((resolve) => (reached = resolve)),
    gate = new Promise((resolve) => (release = resolve))
  const method = async () => {
    reached()
    await gate
    return pong
  }
  return { method, started, release }
}

for (const [name, input] of [
  ['a number', 5],
  ['nothing', undefined],
  ['bytes', Buffer.from('{}')],
  ['a line one byte too long', 'x'.repeat(MAX_LINE_BYTES + 1)],
  ['a line too long in bytes though not in characters', 'é'.repeat(MAX_LINE_BYTES / 2 + 1)],
])
  test(`${name} is dropped without a word`, async (t) => {
    const f = fixture(t)
    await f.dispatch(input)
    assert.deepEqual(f.replies, [])
    assert.deepEqual(f.errors, [])
  })

test('a line of exactly the limit is read', async (t) => {
  const f = fixture(t)
  await f.dispatch(' '.repeat(MAX_LINE_BYTES - 8) + 'nonsense')
  assert.deepEqual(f.errors, [BAD_INPUT])
})

test('text that isn’t JSON is reported to the log and gets no reply', async (t) => {
  const f = fixture(t)
  await f.dispatch('{not json')
  assert.deepEqual(f.replies, [])
  assert.deepEqual(f.errors, [BAD_INPUT])
  assert.deepEqual(f.calls, [])
})

for (const [name, text] of [
  ['null', 'null'],
  ['a list', '[]'],
  ['a number', '4'],
  ['true', 'true'],
  ['text', '"text"'],
  ['an id of 0', line(0)],
  ['a negative id', line(-1)],
  ['a fractional id', line(1.5)],
  ['an id in digits', line('1')],
  ['a null id', line(null)],
  ['a list as an id', line([1])],
  ['no id', JSON.stringify({ method: PING })],
  ['an unsafe id', `{"id":9007199254740992,"method":"${PING}"}`],
])
  test(`${name} has no id to answer, so it is logged and dropped`, async (t) => {
    const f = fixture(t)
    await f.dispatch(text)
    assert.deepEqual(f.replies, [])
    assert.deepEqual(f.errors, [NO_ID])
    assert.deepEqual(f.calls, [])
  })

for (const [name, text, path] of [
  ['no method', '{"id":7}', '/method'],
  ['a number as a method', '{"id":7,"method":5}', '/method'],
  ['a method of 1,025 characters', JSON.stringify({ id: 7, method: 'x'.repeat(1025) }), '/method'],
  ['an unknown field', `{"id":7,"method":"${PING}","extra":1}`, '/extra'],
  ['a list as parameters', `{"id":7,"method":"${PING}","params":[]}`, '/params'],
  ['parameters the method doesn’t take', `{"id":7,"method":"${PING}","params":{"x":1}}`, '/x'],
])
  test(`${name} is refused as a bad request that can't be retried`, async (t) => {
    const f = fixture(t)
    await f.dispatch(text)
    assert.equal(f.replies.length, 1)
    const [reply] = f.replies
    assert.equal(reply.id, 7)
    assert.equal(reply.ok, false)
    assert.equal(reply.code, 'CONTRACT_INVALID')
    assert.equal(reply.retryable, false)
    assert.equal(reply.details.issues[0].path, path)
    assert.deepEqual(f.calls, [])
  })

test('the largest safe id is answered', async (t) => {
  const f = fixture(t)
  await f.dispatch(line(Number.MAX_SAFE_INTEGER))
  assert.equal(f.replies[0].id, Number.MAX_SAFE_INTEGER)
})

test('a method the contract doesn’t know is named in the reply, whole', async (t) => {
  const f = fixture(t),
    method = 'x'.repeat(1024)
  await f.dispatch(line(7, method))
  assert.deepEqual(f.replies, [
    {
      id: 7,
      ok: false,
      error: `unknown method \`${method}\``,
      code: 'METHOD_UNKNOWN',
      details: { issues: [{ path: '/method', message: 'Unknown method.', keyword: 'enum' }] },
    },
  ])
})

for (const [name, registry] of [
  ['missing', {}],
  ['inherited', Object.create({ [PING]: async () => pong })],
  ['not a function', { [PING]: 5 }],
])
  test(`a known method that is ${name} here is unknown`, async (t) => {
    const f = fixture(t, { registry })
    await f.dispatch(line(7))
    assert.deepEqual(f.replies, [{ id: 7, ok: false, error: `unknown method \`${PING}\``, code: 'METHOD_UNKNOWN' }])
  })

test('a request gets what it asked with, and the event sender', async (t) => {
  const f = fixture(t)
  await f.dispatch(line(7, PING, { n: 3 }))
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0][0], { n: 3 })
  assert.equal(f.calls[0][1].emit, f.event)
  assert.deepEqual(f.replies, [{ id: 7, ok: true, result: pong }])
})

test('a request with no parameters gets an empty object', async (t) => {
  const f = fixture(t)
  await f.dispatch(line(7))
  assert.deepEqual(f.calls[0][0], {})
})

test('a method that returns nothing answers null', async (t) => {
  const f = fixture(t, { registry: { 'account.cancelSignIn': async () => {} } })
  await f.dispatch(line(7, 'account.cancelSignIn'))
  assert.deepEqual(f.replies, [{ id: 7, ok: true, result: null }])
})

test('a result outside the contract says the work is done, and not to retry', async (t) => {
  const f = fixture(t, { registry: { [PING]: async () => ({ ...pong, extra: true }) } })
  await f.dispatch(line(7))
  assert.equal(f.replies.length, 1)
  const [reply] = f.replies
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'CONTRACT_INVALID')
  assert.equal(reply.retryable, false)
  assert.ok(reply.error.startsWith(`${COMPLETED} Invalid ${PING} result`), reply.error)
})

test('a method’s failure with no code is reported as a failed operation', async (t) => {
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        throw new Error('disk full')
      },
    },
  })
  await f.dispatch(line(7))
  assert.deepEqual(f.replies, [{ id: 7, ok: false, error: 'disk full', code: 'OPERATION_FAILED' }])
})

test('a code that isn’t text is no code at all', async (t) => {
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        throw Object.assign(new Error('odd'), { code: 5 })
      },
    },
  })
  await f.dispatch(line(7))
  assert.deepEqual(f.replies, [{ id: 7, ok: false, error: 'odd', code: 'OPERATION_FAILED' }])
})

test('a method’s own code and recovery details reach the reply', async (t) => {
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        throw Object.assign(new Error('needs review'), { code: 'RENDER_HISTORY', recoveryRequired: true })
      },
    },
  })
  await f.dispatch(line(7))
  assert.deepEqual(f.replies, [
    { id: 7, ok: false, error: 'needs review', code: 'RENDER_HISTORY', recoveryRequired: true },
  ])
})

test('a contract failure inside a method keeps its words and its retry', async (t) => {
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        throw Object.assign(new Error('inner check'), { code: 'CONTRACT_INVALID' })
      },
    },
  })
  await f.dispatch(line(7))
  assert.deepEqual(f.replies, [{ id: 7, ok: false, error: 'inner check', code: 'CONTRACT_INVALID' }])
})

test('a method that throws METHOD_UNKNOWN is answered with the request’s method', async (t) => {
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        throw Object.assign(new Error('from inside'), { code: 'METHOD_UNKNOWN' })
      },
    },
  })
  await f.dispatch(line(7))
  assert.equal(f.replies[0].error, `unknown method \`${PING}\``)
})

test('a method’s failure that is a channel failure sends nothing and rejects', async (t) => {
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        throw Object.assign(new Error('stream gone'), { code: 'PROTOCOL_STREAM_FAILED' })
      },
    },
  })
  await assert.rejects(f.dispatch(line(7)), { code: 'PROTOCOL_STREAM_FAILED' })
  assert.deepEqual(f.replies, [])
})

test('a channel failure on the reply sends no second reply, and frees the id', async (t) => {
  let fail = true
  const replies = [],
    f = fixture(t, {
      async reply(message) {
        await turn()
        if (fail) throw Object.assign(new Error('stream gone'), { code: 'PROTOCOL_STREAM_FAILED' })
        replies.push(message)
      },
    })
  await assert.rejects(f.dispatch(line(7)), { code: 'PROTOCOL_STREAM_FAILED' })
  assert.deepEqual(replies, [])
  fail = false
  await f.dispatch(line(7))
  assert.deepEqual(replies, [{ id: 7, ok: true, result: pong }])
})

test('a reply that fails for another reason is answered with that failure, unmarked', async (t) => {
  const replies = [],
    f = fixture(t, {
      async reply(message) {
        await turn()
        replies.push(message)
        if (message.ok) throw new Error('pipe hiccup')
      },
    })
  await f.dispatch(line(7))
  assert.deepEqual(replies, [
    { id: 7, ok: true, result: pong },
    { id: 7, ok: false, error: 'pipe hiccup', code: 'OPERATION_FAILED' },
  ])
})

test('a reply the contract refuses after the work is done says the work is done', async (t) => {
  const replies = [],
    f = fixture(t, {
      async reply(message) {
        await turn()
        replies.push(message)
        if (message.ok) throw Object.assign(new Error('bad reply'), { code: 'CONTRACT_INVALID' })
      },
    })
  await f.dispatch(line(7))
  assert.equal(replies[1].error, `${COMPLETED} bad reply`)
  assert.equal(replies[1].retryable, false)
})

test('when the failure reply fails too, dispatch rejects and the id is free', async (t) => {
  let fail = true
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        if (fail) throw new Error('first')
        return pong
      },
    },
    async reply() {
      await turn()
      if (fail) throw new Error('second')
    },
  })
  await assert.rejects(f.dispatch(line(7)), { message: 'second' })
  fail = false
  await f.dispatch(line(7))
})

test('a request that is refused by the sign-in check runs nothing', async (t) => {
  const f = fixture(t, { allowed: () => false })
  await f.dispatch(line(7))
  assert.deepEqual(f.replies, [{ id: 7, ok: false, error: 'Sign in to Album Studio first.', code: 'signedOut' }])
  assert.deepEqual(f.calls, [])
})

test('the sign-in check is asked about the method, once', async (t) => {
  const asked = [],
    f = fixture(t, {
      allowed: (method) => {
        asked.push(method)
        return true
      },
    })
  await f.dispatch(line(7))
  assert.deepEqual(asked, [PING])
})

test('a sign-in check that throws is reported, and the id isn’t held', async (t) => {
  let fail = true
  const f = fixture(t, {
    allowed() {
      if (fail) throw new Error('no answer')
      return true
    },
  })
  await f.dispatch(line(7))
  assert.deepEqual(f.replies, [{ id: 7, ok: false, error: 'no answer', code: 'OPERATION_FAILED' }])
  fail = false
  await f.dispatch(line(7))
  assert.equal(f.replies[1].ok, true)
})

test('a running id refuses a second request, and that refusal doesn’t free it', async (t) => {
  const running = held(),
    f = fixture(t, { registry: { [PING]: running.method } }),
    first = f.dispatch(line(7))
  await running.started
  await f.dispatch(line(7))
  await f.dispatch(line(7))
  const refused = { id: 7, ok: false, error: 'This request id is already running.', code: 'REQUEST_DUPLICATE' }
  assert.deepEqual(f.replies, [refused, refused])
  running.release()
  await first
  assert.deepEqual(f.replies[2], { id: 7, ok: true, result: pong })
})

test('an id stays taken until its reply is written', async (t) => {
  let writing, finish
  const reached = new Promise((resolve) => (writing = resolve)),
    gate = new Promise((resolve) => (finish = resolve)),
    replies = [],
    f = fixture(t, {
      async reply(message) {
        replies.push(message)
        if (message.result) {
          writing()
          await gate
        }
      },
    }),
    first = f.dispatch(line(7))
  await reached
  await f.dispatch(line(7))
  assert.equal(replies.at(-1).code, 'REQUEST_DUPLICATE')
  finish()
  await first
  await f.dispatch(line(7))
  assert.equal(f.calls.length, 2)
})

test('a free id can run again after a failure', async (t) => {
  let fail = true
  const f = fixture(t, {
    registry: {
      [PING]: async () => {
        if (fail) throw new Error('first')
        return pong
      },
    },
  })
  await f.dispatch(line(7))
  fail = false
  await f.dispatch(line(7))
  assert.deepEqual(f.replies[1], { id: 7, ok: true, result: pong })
})

test('requests run together up to the limit, and the next one is told to wait', async (t) => {
  const running = held(),
    f = fixture(t, { maximum: 2, registry: { [PING]: running.method } }),
    first = f.dispatch(line(1)),
    second = f.dispatch(line(2))
  await running.started
  await turn()
  await f.dispatch(line(3))
  assert.deepEqual(f.replies, [
    {
      id: 3,
      ok: false,
      error: 'Album Studio is handling too many requests. Wait for a current operation to finish.',
      code: 'REQUEST_BUSY',
      retryable: true,
    },
  ])
  running.release()
  await Promise.all([first, second])
  assert.deepEqual(
    f.replies.slice(1).map((reply) => [reply.id, reply.ok]),
    [
      [1, true],
      [2, true],
    ],
  )
  await f.dispatch(line(3))
  assert.equal(f.replies.at(-1).ok, true)
})

for (const [name, order] of [
  ['an unknown method before a running id', { line: line(1, 'nope'), code: 'METHOD_UNKNOWN' }],
  ['a missing method before a running id', { line: line(1, 'album.recent'), code: 'METHOD_UNKNOWN' }],
  ['a running id before the limit', { line: line(1), code: 'REQUEST_DUPLICATE' }],
  ['the limit before the sign-in check', { line: line(2), code: 'REQUEST_BUSY', allowed: false }],
  ['a bad envelope before a running id', { line: '{"id":1}', code: 'CONTRACT_INVALID', allowed: false }],
])
  test(`first failure wins: ${name}`, async (t) => {
    const running = held()
    let permit = true
    const f = fixture(t, { maximum: 1, registry: { [PING]: running.method }, allowed: () => permit }),
      first = f.dispatch(line(1))
    await running.started
    if (order.allowed === false) permit = false
    await f.dispatch(order.line)
    assert.equal(f.replies[0].code, order.code)
    running.release()
    await first
  })

for (const maximum of [0, 129, 1.5, '5'])
  test(`a concurrency limit of ${maximum} is refused`, () => {
    assert.throws(() => createDispatcher({ maximum }), { message: 'Choose a request concurrency limit from 1 to 128.' })
  })

for (const maximum of [1, 128])
  test(`a concurrency limit of ${maximum} is accepted`, () => {
    assert.equal(typeof createDispatcher({ maximum }), 'function')
  })

// ── A reply the writer refuses whole ─────────────────────────

/** A real writer over a pipe that keeps what it is given, or breaks when told to. */
function channel({ broken = false, limit = 512 } = {}) {
  const sent = [],
    stream = new Writable({
      write(chunk, encoding, done) {
        if (broken) return done(new Error('pipe closed'))
        sent.push(JSON.parse(chunk))
        done()
      },
    })
  return { sent, reply: createProtocolWriter(stream, { maxMessageBytes: limit }).write }
}
const tooBig = async () => ({ pong: null, node: 'x'.repeat(1024) })
const TOO_BIG = (limit) => `The protocol frame exceeds its ${limit}-byte limit; no bytes were submitted.`
const NOT_JSON = 'The protocol message could not be serialized; no bytes were submitted.'
const completedBut = (code, detail) => ({ id: 1, ok: false, error: `${COMPLETED} ${detail}`, code, retryable: false })

test('a result too big to send is answered as an operation that completed', async (t) => {
  const c = channel(),
    f = fixture(t, { registry: { [PING]: tooBig }, reply: c.reply })
  await f.dispatch(line(1))
  assert.deepEqual(c.sent, [completedBut('PROTOCOL_MESSAGE_LIMIT', TOO_BIG(512))])
})

test('an id is free again after a result too big to send', async (t) => {
  const c = channel(),
    f = fixture(t, { registry: { [PING]: tooBig }, reply: c.reply })
  await f.dispatch(line(1))
  await f.dispatch(line(1))
  assert.deepEqual(
    c.sent.map((reply) => reply.code),
    ['PROTOCOL_MESSAGE_LIMIT', 'PROTOCOL_MESSAGE_LIMIT'],
  )
})

test('a result that can’t be written as JSON is answered as an operation that completed', async (t) => {
  const c = channel(),
    f = fixture(t, { reply: (message) => c.reply(message.ok ? { ...message, size: 1n } : message) })
  await f.dispatch(line(1))
  assert.deepEqual(c.sent, [completedBut('PROTOCOL_SERIALIZE', NOT_JSON)])
})

test('a method stopped by an event too big to send says so, and isn’t reported as completed', async (t) => {
  const c = channel(),
    f = fixture(t, {
      registry: { [PING]: (params, context) => context.emit('x'.repeat(1024)) },
      event: (name) => c.reply({ event: name }),
      reply: c.reply,
    })
  await f.dispatch(line(1))
  assert.deepEqual(c.sent, [{ id: 1, ok: false, error: TOO_BIG(512), code: 'PROTOCOL_MESSAGE_LIMIT' }])
})

test('a failure too big to send rejects: there is nothing left to answer with', async (t) => {
  const c = channel({ limit: 64 }),
    f = fixture(t, { registry: { [PING]: tooBig }, reply: c.reply })
  await assert.rejects(f.dispatch(line(1)), { code: 'PROTOCOL_MESSAGE_LIMIT' })
  assert.deepEqual(c.sent, [])
})

test('a broken pipe rejects through the real writer, with no second reply', async (t) => {
  const c = channel({ broken: true }),
    f = fixture(t, { reply: c.reply })
  await assert.rejects(f.dispatch(line(1)), { code: 'PROTOCOL_STREAM_FAILED' })
  assert.deepEqual(c.sent, [])
})

for (const code of ['PROTOCOL_CAPACITY', 'PROTOCOL_WAITERS_LIMIT', 'PROTOCOL_WRITE_TIMEOUT'])
  test(`${code} is a channel failure, with no second reply`, async (t) => {
    let tries = 0
    const f = fixture(t, {
      async reply() {
        tries++
        throw Object.assign(new Error('refused'), { code })
      },
    })
    await assert.rejects(f.dispatch(line(1)), { code })
    assert.equal(tries, 1)
  })

/** One `system.ping` through a real helper's own writer and output, with a small frame limit. */
function helper(method) {
  const script = `
    const writer = require('./lib/protocol_writer')
    const real = writer.createProtocolWriter
    writer.createProtocolWriter = (stream) => real(stream, { maxMessageBytes: 512 })
    const { createDispatcher } = require('./server')
    const registry = { 'system.ping': ${method} }
    createDispatcher({ registry, allowed: () => true })(JSON.stringify({ id: 1, method: 'system.ping' }))
  `
  return spawnSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), encoding: 'utf8' })
}

test('the helper answers a result too big to send and stays up', () => {
  const child = helper(`async () => ({ pong: null, node: 'x'.repeat(1024) })`)
  assert.equal(child.status, 0, child.stderr)
  assert.deepEqual(JSON.parse(child.stdout), completedBut('PROTOCOL_MESSAGE_LIMIT', TOO_BIG(512)))
  assert.doesNotMatch(child.stderr, /protocol output failed/)
})

test('an event too big to send fails its request and closes the channel, visibly', () => {
  const data = `{ stage: 'thumbs', current: 'x'.repeat(1024), done: 1, total: 1 }`,
    child = helper(`async (params, context) => context.emit('album.folders', ${data})`)
  assert.equal(child.status, 0, child.stderr)
  assert.deepEqual(JSON.parse(child.stdout), { id: 1, ok: false, error: TOO_BIG(512), code: 'PROTOCOL_MESSAGE_LIMIT' })
  assert.match(child.stderr, /protocol output failed/)
})
