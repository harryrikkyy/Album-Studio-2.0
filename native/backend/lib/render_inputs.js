'use strict'
const { spreadInputs, hashInputValues } = require('./inputs')
const { BUILDER_VERSION, HEADROOM } = require('./render_recipe')

/**
 * @param {unknown[]} values
 */
function renderInputHash(values) {
  return hashInputValues([BUILDER_VERSION, HEADROOM], values)
}
/**
 * @param {Parameters<typeof spreadInputs>[0]} spread
 * @param {Parameters<typeof spreadInputs>[1]} album
 * @param {Parameters<typeof spreadInputs>[2]} workspace
 */
async function spreadHash(spread, album, workspace) {
  return renderInputHash(await spreadInputs(spread, album, workspace))
}

module.exports = { spreadHash, renderInputHash }
