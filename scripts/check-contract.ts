import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { STARTER_PLUGIN_CONTRACT_DTS } from '../packages/design-engine/src/starterPlugins.ts'

const REPO_ROOT = path.resolve(import.meta.dir, '..')
const rootContractPath = path.join(REPO_ROOT, '.canvas', 'plugin-contract.d.ts')
const pkgContractPath = path.join(REPO_ROOT, 'packages', 'plugin-contract', 'plugin-contract.d.ts')

const rootContract = readFileSync(rootContractPath, 'utf8')
const pkgContract = readFileSync(pkgContractPath, 'utf8')

assert.equal(
  rootContract,
  pkgContract,
  'Plugin contract drift: .canvas/plugin-contract.d.ts !== packages/plugin-contract/plugin-contract.d.ts',
)
assert.equal(
  rootContract,
  STARTER_PLUGIN_CONTRACT_DTS,
  'Plugin contract drift: .canvas/plugin-contract.d.ts !== STARTER_PLUGIN_CONTRACT_DTS in packages/design-engine/src/starterPlugins.ts',
)

const lineCount = rootContract.split('\n').length
assert.ok(lineCount < 150, `Plugin contract line budget exceeded: ${lineCount} lines (must be < 150)`)

console.log(`check-contract: PASS (${lineCount} lines, 3 copies byte-for-byte identical)`)
