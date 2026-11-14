// loader.mjs — lets `node --test` run the interface's TypeScript and TSX: it resolves the
// extensionless imports the sources use and compiles each .ts/.tsx file with esbuild, the same
// compiler the app's build uses. Registered by register.mjs, which every view test imports first.
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { transform } from 'esbuild'

const SUFFIXES = ['.ts', '.tsx', '/index.ts', '/index.tsx']

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith('.') || specifier.startsWith('/')) && context.parentURL) {
    const base = new URL(specifier, context.parentURL)
    const path = fileURLToPath(base)
    if (!/\.\w+$/.test(path) || /\.(test|spec)$/.test(path)) {
      for (const s of SUFFIXES) {
        if (existsSync(path + s)) return next(pathToFileURL(path + s).href, context)
      }
    }
  }
  return next(specifier, context)
}

export async function load(url, context, next) {
  if (url.endsWith('.css')) return { format: 'module', source: 'export {}', shortCircuit: true }
  if (/\.tsx?$/.test(url)) {
    const source = await readFile(fileURLToPath(url), 'utf8')
    const { code } = await transform(source, {
      loader: url.endsWith('x') ? 'tsx' : 'ts',
      jsx: 'automatic',
      jsxImportSource: 'preact',
      format: 'esm',
      sourcemap: 'inline',
      sourcefile: fileURLToPath(url),
    })
    return { format: 'module', source: code, shortCircuit: true }
  }
  return next(url, context)
}
