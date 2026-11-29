import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as esbuild } from 'esbuild'
import type { PluginSummary } from '../shared/types.ts'
import { env } from './env.ts'

interface BunBuildOutputLike {
  text: () => Promise<string>
}

interface BunBuildLogLike {
  message?: string
}

interface BunBuildResultLike {
  success: boolean
  outputs: BunBuildOutputLike[]
  logs?: BunBuildLogLike[]
}

interface BunBuildRuntimeLike {
  build?: (config: {
    entrypoints: string[]
    target: 'browser'
    format: 'esm'
    minify?: boolean
  }) => Promise<BunBuildResultLike>
}

export interface LoadedPluginRecord {
  summary: PluginSummary
  bundleJs: string | null
  source: string
}

const CONTRACT_PATH = fileURLToPath(new URL('../packages/plugin-contract/plugin-contract.d.ts', import.meta.url))

function getBunBuild(): BunBuildRuntimeLike['build'] | undefined {
  const bun = (globalThis as { Bun?: BunBuildRuntimeLike }).Bun
  return typeof bun?.build === 'function' ? bun.build.bind(bun) : undefined
}

function extractStringField(source: string, key: string): string | undefined {
  const re = new RegExp(`\\b${key}\\s*:\\s*['"\`]([^'"\`]+)['"\`]`)
  const match = re.exec(source)
  return match?.[1]?.trim()
}

async function compilePluginInMemory(filePath: string): Promise<string> {
  const bunBuild = getBunBuild()
  if (bunBuild) {
    const result = await bunBuild({
      entrypoints: [filePath],
      target: 'browser',
      format: 'esm',
      minify: false,
    })
    if (!result.success || result.outputs.length === 0) {
      const logMsg = (result.logs ?? [])
        .map((l) => l.message ?? '')
        .filter(Boolean)
        .join('; ')
      throw new Error(logMsg || `Bun.build failed to compile ${path.basename(filePath)}`)
    }
    return await result.outputs[0]!.text()
  }

  const built = await esbuild({
    entryPoints: [filePath],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    logLevel: 'silent',
  })
  const output = built.outputFiles[0]?.text
  if (output === undefined) {
    throw new Error(`esbuild produced no output for ${path.basename(filePath)}`)
  }
  return output
}

export class PluginHost {
  private workspaceRoot: string
  private plugins = new Map<string, LoadedPluginRecord>()

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot)
  }

  getHomePluginsDir(): string {
    if (env.PLUGINS_HOME_DIR.trim()) {
      return path.resolve(env.PLUGINS_HOME_DIR.trim())
    }
    return path.join(homedir(), '.semantic-canvas', 'plugins')
  }

  getWorkspacePluginsDir(): string {
    return path.join(this.workspaceRoot, '.canvas', 'plugins')
  }

  getContractText(): string {
    return existsSync(CONTRACT_PATH) ? readFileSync(CONTRACT_PATH, 'utf8') : ''
  }

  async reload(workspaceRoot?: string): Promise<PluginSummary[]> {
    if (workspaceRoot) {
      this.workspaceRoot = path.resolve(workspaceRoot)
    }
    this.plugins.clear()

    const dirs: Array<{ dir: string; scope: 'workspace' | 'home' }> = [
      { dir: this.getHomePluginsDir(), scope: 'home' },
      { dir: this.getWorkspacePluginsDir(), scope: 'workspace' },
    ]

    for (const { dir, scope } of dirs) {
      if (!existsSync(dir)) continue
      let entries: Array<{ name: string; isFile: () => boolean }>
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }

      const files = entries
        .filter((e) => e.isFile() && /\.(ts|js|mts|mjs)$/i.test(e.name) && !e.name.endsWith('.d.ts'))
        .map((e) => e.name)
        .sort()

      for (const filename of files) {
        const absPath = path.join(dir, filename)
        const baseId = filename.replace(/\.(ts|js|mts|mjs)$/i, '')
        let source = ''
        try {
          source = readFileSync(absPath, 'utf8')
        } catch (err) {
          this.plugins.set(baseId, {
            summary: {
              id: baseId,
              name: baseId,
              title: baseId,
              description: '',
              version: '0.0.0',
              contractVersion: '1.0',
              sourcePath: absPath,
              scope,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            bundleJs: null,
            source: '',
          })
          continue
        }

        const id = extractStringField(source, 'id') || baseId
        const name = extractStringField(source, 'name') || id
        const description = extractStringField(source, 'description') || ''
        const version = extractStringField(source, 'version') || '1.0.0'
        const contractVersion = extractStringField(source, 'contractVersion') || '1.0'

        try {
          const bundleJs = await compilePluginInMemory(absPath)
          this.plugins.set(id, {
            summary: {
              id,
              name,
              title: name,
              description,
              version,
              contractVersion,
              sourcePath: absPath,
              scope,
              ok: true,
            },
            bundleJs,
            source,
          })
        } catch (err) {
          this.plugins.set(id, {
            summary: {
              id,
              name,
              title: name,
              description,
              version,
              contractVersion,
              sourcePath: absPath,
              scope,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            bundleJs: null,
            source,
          })
        }
      }
    }

    return this.list()
  }

  list(): PluginSummary[] {
    return [...this.plugins.values()].map((record) => record.summary)
  }

  get(id: string): LoadedPluginRecord | undefined {
    return this.plugins.get(id)
  }
}
