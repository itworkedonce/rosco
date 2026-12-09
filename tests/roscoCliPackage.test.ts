import { beforeAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/*
 * The rosco CLI as an npm package (scripts/pack-rosco-cli.mjs): what `npm publish` would send,
 * and that installing it puts a working `rosco` on the PATH.
 */

const run = promisify(execFile)

interface Manifest {
  name: string
  repository: { url: string }
  version: string
  bin: Record<string, string>
  dependencies?: Record<string, string>
  engines: { node: string }
}

describe('the rosco CLI package', () => {
  let manifest: Manifest

  beforeAll(async () => {
    await run('node', ['scripts/pack-rosco-cli.mjs'])
    manifest = JSON.parse(readFileSync('cli/dist/package.json', 'utf8')) as Manifest
  }, 60_000)

  it('carries its own version and one dependency-free file', async () => {
    const own = JSON.parse(readFileSync('cli/package.json', 'utf8')) as { version: string }
    expect(manifest).toMatchObject({ name: '@rosco-design/cli', version: own.version, bin: { rosco: 'rosco.mjs' } })
    expect(own.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(manifest.dependencies).toBeUndefined()
    expect(manifest.engines.node).toBe('>=20')
    /* npm's trusted publishing holds this against the repository of publish-cli.yml */
    expect(manifest.repository.url).toBe('git+https://github.com/rosco-design/rosco.git')

    const { stdout } = await run('npm', ['pack', '--dry-run', '--json'], { cwd: 'cli/dist' })
    const [packed] = JSON.parse(stdout) as [{ files: { path: string }[] }]
    const expected = ['README.md', 'rosco.mjs', 'package.json', ...(existsSync('LICENSE') ? ['LICENSE'] : [])]
    expect(packed.files.map((file) => file.path).sort()).toEqual(expected.sort())
  })

  it('installs a `rosco` command that runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rosco-cli-npm-'))
    try {
      const { stdout: tarball } = await run('npm', ['pack', '--pack-destination', dir], { cwd: 'cli/dist' })
      await run('npm', ['install', '--global', '--prefix', join(dir, 'prefix'), join(dir, tarball.trim())])
      const rosco = join(dir, 'prefix', 'bin', 'rosco')
      expect((await run(rosco, ['--version'])).stdout.trim()).toBe(manifest.version)
      expect((await run(rosco, ['help'])).stdout).toContain('design on a Rosco canvas from the shell')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
