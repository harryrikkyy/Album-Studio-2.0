// Cooperating operations reserve physical output namespaces independently of project paths.
// Generic namespace ownership lives below the project/output adapter.
'use strict'
const fs = require('fs')
const path = require('path')
const { readProjectSnapshot } = require('./project_transaction')
const { directory, marker, acquireNamespaceGroup } = require('./namespace_lock')
/**
 * @typedef {import('../../contracts/runtime').RecoverableError} RecoverableError
 * @typedef {import('./project_lock').ProjectLease} ProjectLease
 * @typedef {Awaited<ReturnType<typeof acquireOutputLease>>} OutputLease
 * @typedef {{
 *   kind?: string,
 *   delivery?: boolean,
 *   allowForeignCache?: boolean,
 *   allowUnreachable?: boolean,
 * }} OutputOptions
 */
/**
 * @param {string} output
 * @param {boolean} delivery
 */
async function contexts(output, delivery) {
  const sheet = await directory(output, true)
  await require('./output_paths').validateOutputPaths(output)
  const all = [await marker(sheet, 'sheets')]
  // Preserve the logical parent used by the existing delivery folder layout.
  if (delivery) all.push(await marker(await directory(path.dirname(output), false), 'delivery'))
  return all
}
/**
 * @param {string} output
 */
async function acquireOutputLease(output, { delivery = false, kind = 'output' } = {}) {
  const all = await contexts(output, delivery)
  for (const context of all) context.kind = `${kind}-${context.scope}`
  const group = await acquireNamespaceGroup(all, {
    validateExtra: () => require('./output_paths').validateOutputPaths(output),
  })
  return {
    output,
    delivery,
    /**
     * @param {string} requested
     * @param {string} scope
     */
    coversNamespace: (requested, scope) => group.coversNamespace(requested, scope),
    assertOwned: () => group.assertOwned(),
    /**
     * @param {string} requested
     */
    async assertFor(requested, needsDelivery = false) {
      if (needsDelivery && !delivery) throw new Error('This operation has no lease for its delivery folder.')
      await group.assertDirectory(requested, 'sheets')
      if (needsDelivery) await group.assertDirectory(path.dirname(requested), 'delivery')
    },
    release: () => group.release(),
  }
}
/**
 * @param {ProjectLease} project
 * @param {OutputLease} outputs
 */
function attachOutputLease(project, outputs) {
  const original = project.assertOwned,
    previous = project.outputNamespace
  if (previous) throw new Error('The project already holds an output namespace lease.')
  project.outputNamespace = outputs
  project.assertOwned = async () => {
    await original()
    await outputs.assertOwned()
  }
  return () => {
    project.assertOwned = original
    if (previous) project.outputNamespace = previous
    else delete project.outputNamespace
  }
}
/**
 * The album's sheet folder, as its saved project names it.
 * @param {{ file: string, folder: string }} project
 */
async function savedOutput(project) {
  const { data } = await readProjectSnapshot(project.file),
    ws = data.workspace || data
  require('./project_domain').validateProject(data)
  return ws.outputToken || path.join(project.folder, 'exports')
}
/**
 * True when the folder that holds the sheet folder is gone, as when its print drive is unplugged or renamed.
 * Nothing on that drive can be recovered until it is back, and whatever uses the sheet folder next takes
 * its lease, and recovers it, first.
 * @param {string} output
 */
const unreachable = (output) =>
  fs.promises.stat(path.dirname(output)).then(
    () => false,
    (error) => {
      if (error.code === 'ENOENT') return true
      throw error
    },
  )
/**
 * @param {ProjectLease} project
 * @param {OutputOptions} [options]
 */
async function acquireProjectOutputs(project, options = {}) {
  await project.assertOwned()
  const output = await savedOutput(project)
  const group = await acquireOutputLease(output, options)
  try {
    await project.assertOwned()
    await require('./publication_recovery').recoverOutputFiles(project, group, output, options)
    // Interrupted publication can leave either public name absent. Recover while both
    // namespaces are held, before any reader interprets missing ownership as a new album.
    await require('./render_transaction').recoverRenders(
      { albumFile: project.file, outputFolder: output },
      {
        assertOwned: () => project.assertOwned(),
        /**
         * @param {string} requested
         */
        assertOutput: (requested) => group.assertFor(requested),
      },
    )
    try {
      await require('./sheets').readRenderCache(output, { albumFile: project.file })
    } catch (error) {
      if (!options.allowForeignCache || /** @type {RecoverableError} */ (error).code !== 'OUTPUT_OWNED_BY_OTHER')
        throw error
    }
    return group
  } catch (/** @type {any} */ error) {
    try {
      await group.release()
    } catch (release) {
      error.message += ` ${/** @type {Error} */ (release).message}`
    }
    throw error
  }
}
/**
 * @param {ProjectLease} project
 * @template T
 * @param {(outputs: OutputLease | null) => T} work
 * @param {OutputOptions} [options]
 */
async function withProjectOutputs(project, work, options = {}) {
  if (project.outputNamespace) {
    await project.outputNamespace.assertFor(await savedOutput(project), !!options.delivery)
    return work(project.outputNamespace)
  }
  if (options.allowUnreachable && (await unreachable(await savedOutput(project)))) return work(null)
  const outputs = await acquireProjectOutputs(project, options),
    restore = attachOutputLease(project, outputs)
  let result, failure
  try {
    result = await work(outputs)
  } catch (error) {
    failure = error
  }
  restore()
  try {
    await outputs.release()
  } catch (release) {
    if (failure)
      /** @type {Error} */ (failure).message +=
        ` Output lease release also failed: ${/** @type {Error} */ (release).message}`
    else failure = release
  }
  if (failure) throw failure
  // The work finished without failing, so its result was set.
  return /** @type {Awaited<T>} */ (result)
}
module.exports = { acquireOutputLease, acquireProjectOutputs, attachOutputLease, withProjectOutputs }
