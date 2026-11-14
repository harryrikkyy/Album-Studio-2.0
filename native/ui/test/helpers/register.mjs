// register.mjs — import this first in a view test: it installs the TypeScript loader.
import { register } from 'node:module'
register('./loader.mjs', import.meta.url)
