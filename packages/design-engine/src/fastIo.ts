import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

interface BunRuntimeLike {
  hash?: (input: string) => number | bigint
  write?: (destination: string, input: string | Uint8Array) => Promise<number>
}

function getBunRuntime(): BunRuntimeLike | undefined {
  return (globalThis as { Bun?: BunRuntimeLike }).Bun
}

/** Return true when running on Bun with native `Bun.hash` and `Bun.write`. */
export function isBunFastPath(): boolean {
  const bun = getBunRuntime()
  return typeof bun?.hash === 'function' && typeof bun?.write === 'function'
}

/** Compute a fast deterministic content hash using `Bun.hash` under Bun (or SHA-256 on Node). */
export function fastContentHash(content: string): string {
  const bun = getBunRuntime()
  if (typeof bun?.hash === 'function') {
    return String(bun.hash(content))
  }
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

/** Flush file contents directly to disk via `Bun.write` under Bun (or `node:fs/promises`). */
export async function flushFileToDisk(absPath: string, content: string): Promise<void> {
  mkdirSync(path.dirname(absPath), { recursive: true })
  const bun = getBunRuntime()
  if (typeof bun?.write === 'function') {
    await bun.write(absPath, content)
    return
  }
  await writeFile(absPath, content, 'utf8')
}

/** Flush binary bytes directly to disk via `Bun.write` under Bun (or `node:fs/promises`). */
export async function flushBinaryToDisk(absPath: string, bytes: Uint8Array): Promise<void> {
  mkdirSync(path.dirname(absPath), { recursive: true })
  const bun = getBunRuntime()
  if (typeof bun?.write === 'function') {
    await bun.write(absPath, bytes)
    return
  }
  await writeFile(absPath, bytes)
}
