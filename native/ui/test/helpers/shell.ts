// shell.ts — a stand-in for Album Studio's native shell, installed as window.ipc, so views run
// through the real bridge, request validation and reply validation. Replies come from
// native/contracts/examples.json unless a test installs its own handler for a method.
import './window'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { validateDefinition } from '../../../contracts/runtime.js'

const examples = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../contracts/examples.json', import.meta.url)), 'utf8'),
).methods as Record<string, [unknown, unknown]>

const eventExamples = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../contracts/examples.json', import.meta.url)), 'utf8'),
).events as Record<string, unknown>

/** The contract's example payload for an event, with `over` merged on top: always schema-valid to start from. */
export function eventExample(name: string, over: Record<string, unknown> = {}) {
  return { ...(structuredClone(eventExamples[name]) as Record<string, unknown>), ...over }
}

type Handler = (params: Record<string, unknown>) => unknown
const handlers = new Map<string, Handler>()
/** Requests the shell has been asked and not yet answered: waiting helpers watch it. */
export const inflight = { count: 0 }
export const requests: { method: string; params: Record<string, unknown> }[] = []

/** Answer `method` with `reply` (a value, or a function of the request's params); throw to fail the call. */
export function answer(method: string, reply: unknown | Handler) {
  handlers.set(method, typeof reply === 'function' ? (reply as Handler) : () => reply)
}
export function resetShell() {
  handlers.clear()
  requests.length = 0
}

const w = window as unknown as {
  ipc: { postMessage(text: string): void }
  __asReply?: (reply: unknown) => void
  __asEvent?: (event: unknown) => void
}
w.ipc = {
  postMessage(text: string) {
    const { id, method, params } = JSON.parse(text)
    requests.push({ method, params })
    inflight.count++
    queueMicrotask(() => {
      void (async () => {
        try {
          const handler = handlers.get(method)
          const result = handler ? await handler(params) : examples[method]?.[1]
          if (result === undefined && !handler && !examples[method]) throw new Error(`no fixture for ${method}`)
          w.__asReply?.({ id, ok: true, result })
        } catch (e) {
          w.__asReply?.({ id, ok: false, error: (e as Error).message, code: 'TEST_FAILURE' })
        } finally {
          inflight.count--
        }
      })()
    })
  },
}

/** Deliver an unsolicited event, as the shell does. */
export function emit(event: string, data: unknown) {
  w.__asEvent?.({ event, data })
}

/** A valid album with `spreads` planned spreads and `photos` photos, built from the contract example. */
export function albumFixture(photos = 12, spreads = 3) {
  const album = structuredClone(examples['album.open']![1]) as Record<string, unknown>
  album.name = 'Maya & Arjun — Wedding'
  album.photoFolders = [{ path: '/shoot', name: 'Wedding day', exists: true, hasThumbs: true, count: photos }]
  album.photos = Object.fromEntries(
    Array.from({ length: photos }, (_, i) => {
      const id = `photo-${i + 1}`
      return [
        id,
        {
          id,
          base: `Wedding_${String(i + 1).padStart(4, '0')}.jpg`,
          folder: '/shoot',
          thumb: `/sample/${i % 6}.svg`,
          original: `/shoot/${id}.jpg`,
          width: 1800,
          height: 1200,
          orient: 'h',
          usedOn: i < spreads ? [i + 1] : [],
          rotation: 0,
        },
      ]
    }),
  )
  album.pool = Object.keys(album.photos as object)
  album.spreads = Array.from({ length: spreads }, (_, i) => ({
    id: `spread_fixture_${i}`,
    n: i + 1,
    photoIds: [`photo-${i + 1}`],
    missingPhotos: 0,
    template: { id: 'tpl-one', name: '1h0v.psd', h: 1, v: 0, file: '/templates/1h0v.psd', preview: '/sample/0.svg' },
    proof: '/sample/0.svg',
    sheet: null,
    edited: false,
  }))
  album.stats = { spreads, photos, used: spreads, planned: spreads }
  return validateDefinition('Album', album)
}
