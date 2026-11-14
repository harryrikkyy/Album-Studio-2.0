import test from 'node:test'
import assert from 'node:assert/strict'
import { render, screen, fireEvent, seriousViolations } from './helpers/dom'

const { AboutDialog, openAbout } = await import('../src/app/About.tsx')

test('About: opens with a labelled title, closes from its button, no serious violations', async () => {
  render(<AboutDialog />)
  openAbout()
  await new Promise((r) => setTimeout(r, 10))
  const dialog = document.querySelector('dialog')!
  assert.ok(dialog.hasAttribute('open'))
  assert.equal(dialog.getAttribute('aria-labelledby'), 'about-title')
  assert.deepEqual(await seriousViolations(), [])
  fireEvent.click(screen.getByLabelText('Close'))
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(!dialog.hasAttribute('open'))
})
