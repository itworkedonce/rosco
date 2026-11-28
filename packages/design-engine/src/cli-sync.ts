import path from 'node:path'
import { reconcileArtifactsDir } from './sync.ts'

const targetArg = process.argv[2]
const artifactsDir = targetArg
  ? path.resolve(process.cwd(), targetArg)
  : path.resolve(process.cwd(), 'design-system', 'artifacts')

const result = reconcileArtifactsDir(artifactsDir)

for (const warning of result.warnings) {
  console.warn(`[sync:data] warning: ${warning}`)
}

if (result.updatedFiles.length === 0) {
  console.log('[sync:data] All HTML artifacts are already in sync with .data.yaml.')
} else {
  for (const file of result.updatedFiles) {
    console.log(`[sync:data] updated ${path.relative(process.cwd(), file)}`)
  }
}
