// The interface's Content Security Policy (index.html), and the code habits it depends on. The page loads
// only its own script and style sheet from as://app and images from as://file; it fetches nothing, since
// every call goes through window.ipc, which no directive governs. SECURITY.md explains each allowance.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const page = read('../index.html')

function policy(): Map<string, string[]> {
  const content = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)?.[1]
  assert.ok(content, 'index.html declares a Content-Security-Policy')
  return new Map(
    content
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((words) => words[0])
      .map(([name = '', ...sources]) => [name, sources]),
  )
}

test('the policy denies by default and allows only the page’s own files', () => {
  assert.deepEqual(
    Object.fromEntries(policy()),
    Object.fromEntries([
      ['default-src', ["'none'"]],
      ['script-src', ["'self'", 'as:']],
      ['style-src', ["'self'", 'as:']],
      ['img-src', ["'self'", 'as:']],
      ['connect-src', ["'none'"]],
      ['object-src', ["'none'"]],
      ['base-uri', ["'none'"]],
      ['form-action', ["'none'"]],
    ]),
  )
})

test('no directive allows inline code, eval, data: or blob: URLs, or another site', () => {
  for (const [name, sources] of policy())
    for (const source of sources) assert.ok(["'none'", "'self'", 'as:'].includes(source), `${name} allows ${source}`)
})

test('the page loads one script and one style sheet, both its own, and nothing inline', () => {
  assert.deepEqual(
    [...page.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]),
    ['<script src="dist/app.js">'],
  )
  const links = [...page.matchAll(/<link\b[^>]*>/g)].map((m) => m[0])
  assert.deepEqual(links, ['<link rel="stylesheet" href="dist/app.css">'])
  assert.doesNotMatch(page, /<style\b|\sstyle=|\son[a-z]+=/i)
})

function sources(dir: URL): { name: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return sources(new URL(`${entry.name}/`, dir))
    if (!/\.(tsx?|css)$/.test(entry.name)) return []
    return [{ name: entry.name, text: readFileSync(new URL(entry.name, dir), 'utf8') }]
  })
}

// Preact sets `style` props through the CSSOM (`element.style`), which style-src doesn't govern; markup
// strings, style attributes set by name, eval and data: URLs would each need an allowance the policy lacks.
const NEEDS_AN_ALLOWANCE = [
  /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write/,
  /setAttribute\(\s*['"]style['"]/,
  /createElement\(\s*['"](style|script|iframe)['"]/,
  /\beval\(|new Function\(/,
  /url\(\s*['"]?data:|['"`]data:|['"`]blob:|createObjectURL/,
  /\bfetch\(|XMLHttpRequest|WebSocket|EventSource/,
  // Elements and style rules that load something default-src 'none' refuses (a tag, not a generic: stored<object>).
  /(?<![\w$])<(iframe|frame|embed|object|video|audio|source|track|link|portal)[\s/>]/,
  /@font-face|@import/,
  // url() other than a reference to an element in the page, such as the inspector's colour filter.
  /url\(\s*['"]?[^#'"\s)]/,
  /['"`]https?:\/\//,
]

test('the interface’s source needs nothing the policy forbids', () => {
  const files = sources(new URL('../src/', import.meta.url))
  assert.ok(files.length >= 40, 'the source tree was found')
  for (const { name, text } of files)
    for (const pattern of NEEDS_AN_ALLOWANCE) assert.doesNotMatch(text, pattern, `${name} uses ${pattern}`)
})

test('the two development servers still find the directives they relax', () => {
  // dev/serve.mjs streams events and runs a shim inline; dev/fixtures.mjs runs its shim inline.
  const directive = (text: string) => [...text.matchAll(/\.replace\("([a-z-]+-src [^"]+)"/g)].map((m) => m[1] ?? '')
  for (const file of ['../dev/serve.mjs', '../dev/fixtures.mjs']) {
    const found = directive(read(file))
    assert.ok(found.length, `${file} relaxes a directive`)
    for (const text of found) assert.ok(page.includes(text), `${file} looks for “${text}”, which index.html lacks`)
  }
})
