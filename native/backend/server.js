// server.js — Album Studio's background helper (Node.js, no Electron).
//
// The native shell starts this process and talks to it over stdin/stdout, one JSON object per
// line:
//   in:  {"id": 7, "method": "album.open", "params": {...}}
//   out: {"id": 7, "ok": true, "result": ...} | {"id": 7, "ok": false, "error": "..."}
//   out: {"event": "thumbs.progress", "data": {...}}   (unsolicited progress)
// stdout carries protocol lines only; diagnostics go to stderr, which the shell logs.

'use strict'

const fs = require('fs')
const util = require('util')
const { jsonLines, MAX_LINE_BYTES } = require('./lib/json_lines')
const { createProtocolWriter } = require('./lib/protocol_writer')
const { validateRequest, validateResult, validateEvent, serializeError } = require('../contracts/runtime')
/**
 * @typedef {import('../contracts/runtime').RecoverableError} RecoverableError
 * @typedef {import('../contracts/types').RequestEnvelope} RequestEnvelope
 * @typedef {import('./methods').MethodContext} MethodContext
 */
/**
 * The methods by name. A handler's params depend on its method, which the server has checked them against
 * before the call.
 * @typedef {Record<string, ((p: never, ctx: MethodContext) => unknown) | undefined>} Registry
 */
/**
 * What the server knows of a request while it is being answered.
 * @typedef {{
 *   request?: RequestEnvelope,
 *   id?: number,
 *   invoked: boolean,
 *   completed: boolean,
 *   held: boolean,
 * }} Call
 */

// stdout is the protocol: anything a module prints (some shared modules log with
// console.log) goes to stderr, the shell's log, instead of breaking a reply line.
for (const level of /** @type {const} */ (['log', 'info', 'debug'])) {
  console[level] = (...args) => process.stderr.write(util.format(...args) + '\n')
}

/**
 * The request on a line, or undefined when the line is dropped.
 * @param {unknown} line
 */
function parsedRequest(line) {
  if (typeof line !== 'string' || Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) return undefined
  try {
    return JSON.parse(line)
  } catch (_) {
    process.stderr.write('backend: ignored invalid JSON protocol input\n')
    return undefined
  }
}

/**
 * The id to answer, if the request has one. Read before validation so a bad request still gets a reply.
 * @param {RequestEnvelope | null | undefined} request
 */
function replyId(request) {
  if (request && typeof request === 'object' && Number.isSafeInteger(request.id) && request.id > 0) return request.id
  return undefined
}

/**
 * @param {string} message
 * @param {Partial<RecoverableError>} fields
 */
const refused = (message, fields) => Object.assign(new Error(message), fields)

/**
 * @param {Registry} registry
 * @param {string} method
 */
function handlerFor(registry, method) {
  const fn = Object.prototype.hasOwnProperty.call(registry, method) ? registry[method] : null
  if (typeof fn !== 'function') throw refused(`unknown method \`${method}\``, { code: 'METHOD_UNKNOWN' })
  return fn
}

// The writer refused these whole, with nothing submitted, so the request can still be answered.
const REFUSED_WHOLE = ['PROTOCOL_MESSAGE_LIMIT', 'PROTOCOL_SERIALIZE']
/** @param {RecoverableError} error */
const channelFailed = (error) =>
  typeof error.code === 'string' && error.code.startsWith('PROTOCOL_') && !REFUSED_WHOLE.includes(error.code)

/**
 * The reply to a request that failed, or null when there is no id to answer.
 * @param {RecoverableError} error
 * @param {Call} call
 */
function failureReply(error, { request, id, invoked, completed }) {
  if (id === undefined) {
    process.stderr.write('backend: ignored malformed request without a valid reply id\n')
    return null
  }
  if (error.code === 'METHOD_UNKNOWN' && typeof (/** @type {RequestEnvelope} */ (request).method) === 'string')
    error.message = `unknown method \`${/** @type {RequestEnvelope} */ (request).method.slice(0, 1024)}\``
  if (completed && ['CONTRACT_INVALID', ...REFUSED_WHOLE].includes(/** @type {string} */ (error.code))) {
    error.message =
      'The operation completed, but its reply did not match the supported format. ' +
      `Reopen the album to verify its state before retrying. ${error.message}`
    error.retryable = false
  }
  // Errors before dispatch cannot report a completed operation. Errors thrown by the
  // domain keep their commit/recovery metadata, rather than collapsing to a string.
  const failure = serializeError(error)
  if (!invoked && error.code === 'CONTRACT_INVALID') failure.retryable = false
  return { id, ok: false, ...failure }
}

if (require.main === module && process.argv[2] === '--native-publication') {
  require('./lib/publication_broker')
    .run()
    .then(
      (ok) => {
        process.exitCode = ok ? 0 : 1
      },
      (error) => {
        process.stderr.write(`native publication: ${error.message}\n`)
        process.exitCode = 1
      },
    )
} else {
  const { permits } = require('./lib/account')
  const { methods } = require('./methods')
  const output = createProtocolWriter(process.stdout)
  /** @type {Error | null} */
  let channelFailure = null
  /** @param {Error} error */
  function outputFailed(error) {
    if (channelFailure) return
    channelFailure = error
    process.stderr.write(
      `backend: protocol output failed; completed operations must be verified before retrying: ${error.message}\n`,
    )
    if (require.main === module) {
      // Stop admitting new operations. Existing filesystem/engine work completes under
      // its current capabilities; the native parent receives a terminal channel failure.
      process.exitCode = 1
      process.stdin.destroy()
    }
  }

  /**
   * Push an unsolicited event to the interface (progress, completion).
   * @param {string} event
   * @param {unknown} data
   */
  function emit(event, data) {
    const pending = output.write(validateEvent({ event, data }))
    // Progress producers may be synchronous. Every event write is still observed;
    // output failure closes admission visibly instead of silently dropping an event.
    pending.catch(outputFailed)
    return pending
  }

  /**
   * @param {{
   *   registry?: Registry,
   *   allowed?: (method: string) => boolean,
   *   reply?: (reply: object) => Promise<unknown>,
   *   event?: (event: string, data: unknown) => unknown,
   *   maximum?: number,
   * }} [options]
   */
  function createDispatcher({
    registry = methods,
    allowed = permits,
    reply = output.write,
    event = emit,
    maximum = 128,
  } = {}) {
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 128)
      throw new Error('Choose a request concurrency limit from 1 to 128.')
    const active = new Set()
    /** @param {unknown} line */
    return async function dispatch(line) {
      /** @type {Call} */
      const call = { request: undefined, id: undefined, invoked: false, completed: false, held: false }
      try {
        call.request = parsedRequest(line)
        if (call.request === undefined) return
        call.id = replyId(call.request)
        validateRequest(call.request)
        const { method, params = {} } = call.request
        const fn = handlerFor(registry, method)
        if (active.has(call.id)) throw refused('This request id is already running.', { code: 'REQUEST_DUPLICATE' })
        if (active.size >= maximum)
          throw refused('Album Studio is handling too many requests. Wait for a current operation to finish.', {
            code: 'REQUEST_BUSY',
            retryable: true,
          })
        if (!allowed(method)) throw refused('Sign in to Album Studio first.', { code: 'signedOut' })
        active.add(call.id)
        call.held = true
        call.invoked = true
        const value = await /** @type {(p: object, ctx: MethodContext) => unknown} */ (fn)(params, { emit: event }),
          result = value === undefined ? null : value
        call.completed = true
        validateResult(method, result)
        await reply({ id: call.id, ok: true, result })
      } catch (error) {
        // never send a second, possibly duplicate reply after a channel failure
        if (channelFailed(/** @type {RecoverableError} */ (error))) throw error
        const failure = failureReply(/** @type {RecoverableError} */ (error), call)
        if (failure) await reply(failure)
      } finally {
        if (call.held) active.delete(call.id)
      }
    }
  }
  const dispatch = createDispatcher()

  if (require.main === module) {
    // Requests run concurrently; each reply carries its id. When the shell closes our input, the
    // requests already running still finish and answer before the process exits.
    const inFlight = new Set()
    const input = jsonLines(
      (line) => {
        const p = dispatch(line)
          .catch(outputFailed)
          .finally(() => inFlight.delete(p))
        inFlight.add(p)
      },
      (message) => process.stderr.write(`backend: ${message}\n`),
    )
    process.stdin.on('data', (chunk) => input.write(chunk))
    // No process.exit(): a pipe write still in progress would be cut off. Once input is closed and
    // the last reply is handed to stdout, nothing keeps the event loop alive and Node exits after
    // flushing it.
    process.stdin.on('end', () => {
      input.end()
      Promise.allSettled([...inFlight])
        .then(() => output.flush())
        .catch(outputFailed)
        .finally(() => {
          process.exitCode = channelFailure ? 1 : 0
        })
    })
    // An unexpected error leaves this process in an unknown state, possibly holding project locks
    // for work that can no longer finish. Log it and exit at once: the shell restarts the helper,
    // whose leases reclaim a dead owner's locks and recover interrupted journals.
    /** @param {string} kind */
    const fatal = (kind) => (/** @type {unknown} */ e) => {
      try {
        fs.writeSync(2, `backend: ${kind} ${(e && /** @type {Error} */ (e).stack) || e}\n`)
      } finally {
        process.exit(1)
      }
    }
    process.on('uncaughtException', fatal('uncaught'))
    process.on('unhandledRejection', fatal('unhandled'))
    emit('backend.ready', { pid: process.pid, node: process.version })
  }

  module.exports = { dispatch, createDispatcher }
}
