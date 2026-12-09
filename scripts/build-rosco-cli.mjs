import { mkdir } from 'node:fs/promises'
import { bundleCli } from './rosco-cli-bundle.mjs'

/* The rosco CLI as the file Rosco serves at /cli/rosco.mjs, so a server hands out the CLI that
   matches its own tools. Behaviour: .context/reference/agents.md. */
const out = new URL('../public/cli/', import.meta.url)
await mkdir(out, { recursive: true })
await bundleCli(new URL('rosco.mjs', out).pathname)
console.log('Built the rosco CLI in public/cli')
