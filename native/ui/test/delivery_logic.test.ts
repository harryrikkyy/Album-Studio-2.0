import test from 'node:test'
import assert from 'node:assert/strict'
import { canDeliver, exportHold, folderChangeNote } from '../src/delivery_logic.ts'

test('whole-album delivery blocks missing, blocked and unknown states', () => {
  const kinds = { jpegs: true, pdf: true }
  for (const bad of ['nosheet', 'blocked', 'unknown']) assert.equal(canDeliver(['ready', bad], kinds), false)
  assert.equal(canDeliver(['ready', 'todo', 'stale'], kinds), true)
})
test('PDF-only requires every review JPEG to be current', () => {
  const kinds = { jpegs: false, pdf: true }
  assert.equal(canDeliver(['ready', 'ready'], kinds), true)
  for (const state of ['todo', 'stale', 'nosheet', 'blocked']) assert.equal(canDeliver(['ready', state], kinds), false)
})
test('loading, empty selection and an active heavy job cannot start delivery', () => {
  const kinds = { jpegs: true, pdf: true }
  assert.equal(canDeliver(null, kinds), false)
  assert.equal(canDeliver([], kinds), false)
  assert.equal(canDeliver(['ready'], { jpegs: false, pdf: false }), false)
  assert.equal(canDeliver(['ready'], kinds, true), false)
  assert.equal(canDeliver(['ready'], kinds, false, true), false)
})

const BOTH = { jpegs: true, pdf: true }
test('Export says why it is locked', () => {
  const held = (states: string[] | null, kinds = BOTH, busy = false, rendering = false) =>
    exportHold(states, kinds, busy, rendering)
  assert.equal(held(null), 'Checking every sheet and photo…')
  assert.equal(held(['todo', 'nosheet'], BOTH, false, true), 'Export unlocks when the render finishes.')
  assert.equal(held(null, BOTH, false, true), 'Export unlocks when the render finishes.')
  assert.equal(
    held(['todo', 'nosheet']),
    'Export unlocks when every spread has a sheet in this folder. Use Render at the top of this page.',
  )
  assert.equal(held(['todo', 'blocked']), 'Export unlocks when the spreads listed here are fixed.')
  assert.equal(held(['ready'], { jpegs: false, pdf: false }), 'Choose the JPEGs, the PDF or both.')
  assert.equal(held(['ready', 'todo'], { jpegs: false, pdf: true }), 'The PDF is made from the JPEGs, so include them.')
  assert.equal(held([]), 'This album has no spreads yet.')
  assert.equal(
    held(['ready', 'stale'], { jpegs: false, pdf: true }),
    'The PDF is made from the JPEGs, so include them.',
  )
  assert.equal(held(['ready', 'mystery']), 'Export unlocks when every spread is ready.')
  assert.equal(held(['todo', 'mystery']), 'Export unlocks when every spread is ready.')
  assert.equal(held(['ready', 'mystery'], { jpegs: false, pdf: true }), 'Export unlocks when every spread is ready.')
})
test('a sheet with no copy here is named before a kind of file that was left off', () => {
  assert.match(exportHold(['nosheet'], { jpegs: false, pdf: false }) ?? '', /^Choose/)
  assert.match(exportHold(['nosheet'], { jpegs: false, pdf: true }) ?? '', /sheet in this folder/)
})
test('Export gives a reason exactly when it is locked', () => {
  const states = [
    null,
    [],
    ['ready'],
    ['todo'],
    ['stale'],
    ['nosheet'],
    ['blocked'],
    ['ready', 'todo'],
    ['todo', 'nosheet'],
  ]
  for (const list of states)
    for (const jpegs of [true, false])
      for (const pdf of [true, false])
        for (const rendering of [true, false]) {
          const kinds = { jpegs, pdf }
          const label = JSON.stringify({ list, kinds, rendering })
          assert.equal(
            exportHold(list, kinds, false, rendering) === null,
            canDeliver(list, kinds, false, rendering),
            label,
          )
        }
})
test('a check that stopped says why, unless a render or an export is running', () => {
  const failed = "ENOENT: no such file or directory, mkdir '/Volumes/Prints/Wedding sheets'"
  assert.equal(exportHold(null, BOTH, false, false, failed), `Couldn’t check the sheets and photos: ${failed}`)
  assert.equal(exportHold(null, BOTH, false, true, failed), 'Export unlocks when the render finishes.')
  assert.equal(exportHold(null, BOTH, true, false, failed), null)
  assert.equal(exportHold(null, BOTH, false, false, null), 'Checking every sheet and photo…')
})
test('a running export is shown by its own button, not as a lock', () => {
  assert.equal(exportHold(['todo'], BOTH, true), null)
  assert.equal(exportHold(null, BOTH, true), null)
})
test('a new folder says which rendered sheets stay behind', () => {
  assert.equal(folderChangeNote([]), null)
  assert.equal(folderChangeNote([{ state: 'missing' }, { state: 'blocked' }]), null)
  assert.equal(
    folderChangeNote([{ state: 'current' }]),
    'The sheet rendered here stays in this folder. Export locks until it’s rendered again in the new one.',
  )
  assert.equal(
    folderChangeNote([{ state: 'current' }, { state: 'missing' }]),
    'The sheet rendered here stays in this folder. Export locks until it’s rendered again in the new one.',
  )
  assert.equal(
    folderChangeNote([{ state: 'current' }, { state: 'stale' }, { state: 'missing' }]),
    'The 2 sheets rendered here stay in this folder. Export locks until they’re rendered again in the new one.',
  )
  assert.equal(
    folderChangeNote([{ state: 'current', edited: true }, { state: 'stale', edited: true }, { state: 'current' }]),
    'The 3 sheets rendered here stay in this folder. Export locks until they’re rendered again in the new one. ' +
      'Rendering again won’t bring back the hand edits in 2 of them.',
  )
  assert.equal(
    folderChangeNote([{ state: 'current', edited: true }]),
    'The sheet rendered here stays in this folder. Export locks until it’s rendered again in the new one. ' +
      'Rendering again won’t bring back its hand edits.',
  )
})
