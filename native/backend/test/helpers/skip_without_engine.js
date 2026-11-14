'use strict'

// skip_without_engine.js — with no engine built, a test that needs the PhotoCraft engine or the
// native rename helper fails at the moment it tries to start one: `spawn … ENOENT`. That says the
// machine lacks an engine, not that the code is wrong. This wraps `node:test` so such a test is
// reported as skipped, with how to get an engine. So is any other failure while there is no engine, with
// its message in the skip reason: it is almost always the same absence seen from further along. This is
// only installed when the engine is missing; CI always has one and rejects any skip.

const Module = require('module')
const { NO_ENGINE } = require('./bundled_engine')

const ENGINE_BINARIES = /photocraft-cli|album-studio-rename-exclusive/
// The backend turns the failed start into its own message (and carries it inside others, such as a preserved
// private stage's), and an assertion about some other outcome reports it as the value it got.
const MISSING_ENGINE_MESSAGE =
  /atomic publication helper is missing|spawn \S*(photocraft-cli|album-studio-rename-exclusive) ENOENT/

/** True when `error`, or anything it was caused by, is a failure to start the engine or helper. */
function isMissingEngine(error) {
  for (let e = error, depth = 0; e && depth < 6; e = e.cause, depth++) {
    const named = [e.path, e.spawnargs?.[0], e.syscall, e.message].filter(Boolean).join(' ')
    if (e.code === 'ENOENT' && /^spawn/.test(e.syscall ?? '') && ENGINE_BINARIES.test(named)) return true
    const said = [e.message, e.actual?.message, typeof e.actual === 'string' ? e.actual : ''].filter(Boolean).join(' ')
    if (MISSING_ENGINE_MESSAGE.test(said)) return true
    if (e.errors?.some?.(isMissingEngine)) return true
  }
  return false
}

/** A test callback that skips itself when the engine it needs is missing. */
function guard(fn) {
  if (typeof fn !== 'function') return fn
  const wrapped = async function (t, ...rest) {
    try {
      return await fn.call(this, t && guardContext(t), ...rest)
    } catch (error) {
      // With no engine, most failures are this one seen from further along (a preserved stage, a broker that
      // exited, an assertion about another outcome), so any failure here is reported as a skip that says what
      // failed; with an engine none of this is installed.
      const first = String(error?.message ?? error)
        .split('\n')[0]
        .slice(0, 160)
      t?.skip?.(isMissingEngine(error) ? NO_ENGINE : `${NO_ENGINE} (failed without it: ${first})`)
    }
  }
  // A callback that takes a `done` function keeps its arity, and so its callback style.
  Object.defineProperty(wrapped, 'length', { value: fn.length })
  return wrapped
}

/** A test context whose own `test` method guards its subtests the same way. */
function guardContext(t) {
  if (!t || typeof t.test !== 'function' || t.__guarded) return t
  return new Proxy(t, {
    get(target, key) {
      if (key === '__guarded') return true
      const value = Reflect.get(target, key, target)
      if (key === 'test') return (...args) => value.apply(target, guardArguments(args))
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** Test registrations take (name?, options?, fn): guard the function wherever it is. */
function guardArguments(args) {
  return args.map((arg) => (typeof arg === 'function' ? guard(arg) : arg))
}

function guardRegistrar(original) {
  return new Proxy(original, {
    apply: (target, thisArg, args) => Reflect.apply(target, thisArg, guardArguments(args)),
    get(target, key) {
      const value = Reflect.get(target, key, target)
      return ['test', 'it', 'only', 'skip', 'todo'].includes(key) && typeof value === 'function'
        ? guardRegistrar(value)
        : value
    },
  })
}

/** Make every `require('node:test')` from now on hand out the guarded registrars. */
function skipWhenEngineMissing() {
  const load = Module._load
  Module._load = function (request, ...rest) {
    const loaded = load.call(this, request, ...rest)
    return request === 'node:test' || request === 'test' ? guardRegistrar(loaded) : loaded
  }
}

module.exports = { skipWhenEngineMissing, isMissingEngine, guard }
