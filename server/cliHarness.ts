import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { env } from './env.ts'

export type CliHarnessId = 'agy' | 'claude' | 'codex' | 'opencode'

export interface CliHarnessModel {
  id: string
  label: string
}

export interface CliHarnessInfo {
  id: CliHarnessId
  label: string
  command: string
  installed: boolean
  supported: boolean
  path: string | null
  version: string | null
  models: CliHarnessModel[]
  defaultModel: string
  latencyMs: number
  error?: string
}

interface CliHarnessDef {
  id: CliHarnessId
  label: string
  command: string
  supported: boolean
  defaultModel: string
  fallbackModels: readonly CliHarnessModel[]
  fallbackPaths: readonly string[]
}

const HOME = os.homedir()

const CLI_HARNESS_DEFS: readonly CliHarnessDef[] = [
  {
    id: 'agy',
    label: 'Antigravity CLI (agy)',
    command: 'agy',
    supported: true,
    defaultModel: 'gemini-4-hydrogen-low',
    fallbackModels: [
      { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
      { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
      { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
      { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
      { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    ],
    fallbackPaths: [
      path.join(HOME, '.local', 'bin', 'agy'),
      '/usr/local/bin/agy',
      '/home/linuxbrew/.linuxbrew/bin/agy',
    ],
  },
  {
    id: 'claude',
    label: 'Claude Code',
    command: 'claude',
    supported: false,
    defaultModel: 'sonnet',
    fallbackModels: [],
    fallbackPaths: [
      '/home/linuxbrew/.linuxbrew/bin/claude',
      path.join(HOME, '.local', 'bin', 'claude'),
      '/usr/local/bin/claude',
    ],
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    command: 'codex',
    supported: false,
    defaultModel: 'gpt-5-codex',
    fallbackModels: [],
    fallbackPaths: [
      path.join(HOME, '.local', 'bin', 'codex'),
      '/usr/local/bin/codex',
      '/home/linuxbrew/.linuxbrew/bin/codex',
    ],
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    command: 'opencode',
    supported: false,
    defaultModel: 'default',
    fallbackModels: [],
    fallbackPaths: [
      path.join(HOME, '.opencode', 'bin', 'opencode'),
      path.join(HOME, '.local', 'bin', 'opencode'),
      '/usr/local/bin/opencode',
    ],
  },
]

const MODEL_CACHE_TTL_MS = 30_000
const modelCache = new Map<CliHarnessId, { fetchedAt: number; models: CliHarnessModel[] }>()

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g')

function stripAnsi(raw: string): string {
  // Strip ANSI escape sequences and carriage-return spinner frames
  return raw.replace(ANSI_ESCAPE_RE, '').replace(/\r/g, '\n')
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function resolveBinaryPath(def: CliHarnessDef): string | null {
  const pathDirs = env.PATH.split(path.delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    const candidate = path.join(dir, def.command)
    if (isExecutable(candidate)) return candidate
  }
  for (const candidate of def.fallbackPaths) {
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function runSpawnedCommand(
  binaryPath: string,
  args: string[],
  options: { cwd?: string; timeoutMs: number; signal?: AbortSignal },
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean; aborted: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, options.timeoutMs)

    const onAbort = () => {
      aborted = true
      child.kill('SIGTERM')
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    const cleanup = () => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }

    child.on('error', (err) => {
      cleanup()
      reject(err)
    })

    child.on('close', (code) => {
      cleanup()
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
        timedOut,
        aborted,
      })
    })
  })
}

export function parseAgyModelsOutput(raw: string): CliHarnessModel[] {
  const cleaned = stripAnsi(raw)
  const models: CliHarnessModel[] = []
  const seen = new Set<string>()
  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.includes('Fetching available models')) continue
    const match = line.match(/^([a-zA-Z0-9._:-]+)(?:\t|\s{2,})(.+)$/)
    if (!match) continue
    const id = match[1]!.trim()
    const label = match[2]!.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push({ id, label })
  }
  return models
}

async function discoverAgyModels(binaryPath: string, refresh: boolean): Promise<CliHarnessModel[]> {
  const cached = modelCache.get('agy')
  if (!refresh && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
    return cached.models
  }
  try {
    const res = await runSpawnedCommand(binaryPath, ['models'], { timeoutMs: 6000 })
    const parsed = parseAgyModelsOutput(`${res.stdout}\n${res.stderr}`)
    if (parsed.length > 0) {
      modelCache.set('agy', { fetchedAt: Date.now(), models: parsed })
      return parsed
    }
  } catch {
    /* fallback below */
  }
  return [...(CLI_HARNESS_DEFS.find((d) => d.id === 'agy')?.fallbackModels ?? [])]
}

async function probeHarness(
  def: CliHarnessDef,
  options: { includeModels?: boolean; refresh?: boolean } = {},
): Promise<CliHarnessInfo> {
  const startedAt = performance.now()
  const binaryPath = resolveBinaryPath(def)
  if (!binaryPath) {
    return {
      id: def.id,
      label: def.label,
      command: def.command,
      installed: false,
      supported: def.supported,
      path: null,
      version: null,
      models: [...def.fallbackModels],
      defaultModel: def.defaultModel,
      latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
    }
  }

  let version: string | null = null
  try {
    const verRes = await runSpawnedCommand(binaryPath, ['--version'], { timeoutMs: 2500 })
    const firstLine = stripAnsi(verRes.stdout || verRes.stderr)
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean)
    if (firstLine) {
      version = firstLine.replace(/^[^\d]*(\d+\.\d+[^\s]*).*$/, '$1').slice(0, 40)
    }
  } catch {
    /* version optional */
  }

  const models =
    def.id === 'agy' && options.includeModels
      ? await discoverAgyModels(binaryPath, Boolean(options.refresh))
      : [...def.fallbackModels]

  return {
    id: def.id,
    label: def.label,
    command: def.command,
    installed: true,
    supported: def.supported,
    path: binaryPath,
    version,
    models,
    defaultModel: def.defaultModel,
    latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
  }
}

export function isCliHarnessId(val: unknown): val is CliHarnessId {
  return typeof val === 'string' && CLI_HARNESS_DEFS.some((d) => d.id === val)
}

export async function discoverCliHarnesses(
  options: { includeModels?: boolean; refresh?: boolean } = {},
): Promise<CliHarnessInfo[]> {
  return Promise.all(CLI_HARNESS_DEFS.map((def) => probeHarness(def, options)))
}

export async function getCliHarnessStatus(
  id: CliHarnessId,
  options: { includeModels?: boolean; refresh?: boolean } = {},
): Promise<CliHarnessInfo> {
  const def = CLI_HARNESS_DEFS.find((d) => d.id === id)
  if (!def) {
    throw new Error(`Unknown CLI harness: ${id}`)
  }
  return probeHarness(def, options)
}

export interface RunCliHarnessChatParams {
  harness: CliHarnessId
  model?: string
  systemPrompt?: string
  prompt: string
  cwd: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface RunCliHarnessChatResult {
  ok: boolean
  status: number
  reply: string
  latencyMs: number
  error?: string
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface AcpSessionState {
  binaryPath: string
  child: ChildProcessWithoutNullStreams
  availableModels: CliHarnessModel[]
  nextId: number
  pending: Map<number, PendingRpc>
  activeSessionId: string | null
  activeChunks: string[] | null
  stderrTail: string
  busy: boolean
}

const MAX_STDERR_TAIL_CHARS = 4096

export function buildAcpClientRequestReply(msg: {
  id: number | string
  method: string
  params?: Record<string, unknown>
}): Record<string, unknown> {
  if (msg.method === 'session/request_permission') {
    const rawOptions = Array.isArray(msg.params?.options) ? msg.params.options : []
    const rejectOpt = rawOptions.find((opt): opt is { optionId: string; kind?: string } => {
      if (!opt || typeof opt !== 'object') return false
      const rec = opt as Record<string, unknown>
      return (
        typeof rec.optionId === 'string' &&
        (rec.kind === 'reject_once' || rec.kind === 'reject_always' || rec.kind === 'reject')
      )
    })
    if (rejectOpt) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } },
      }
    }
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: { outcome: { outcome: 'cancelled' } },
    }
  }
  return {
    jsonrpc: '2.0',
    id: msg.id,
    error: {
      code: -32601,
      message: `Client method "${msg.method}" is disabled in Rosco headless mode; emit Rosco MCP JSON toolCalls instead.`,
    },
  }
}

let acpState: AcpSessionState | null = null
let acpBootPromise: Promise<AcpSessionState> | null = null

function teardownAcpState(reason: string): void {
  const cur = acpState
  acpState = null
  acpBootPromise = null
  if (!cur) return
  for (const [, entry] of cur.pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error(reason))
  }
  cur.pending.clear()
  cur.activeSessionId = null
  cur.activeChunks = null
  cur.busy = false
  try {
    cur.child.kill('SIGTERM')
  } catch {
    /* already exited */
  }
}

process.once('exit', () => teardownAcpState('Server shutting down'))

function writeAcpJson(state: AcpSessionState, payload: Record<string, unknown>): void {
  if (state.child.stdin.destroyed || !state.child.stdin.writable) return
  state.child.stdin.write(`${JSON.stringify(payload)}\n`)
}

function sendAcpRpc<T = unknown>(
  state: AcpSessionState,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  const id = state.nextId++
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (!state.pending.has(id)) return
      state.pending.delete(id)
      cleanup()
      reject(new Error('Request cancelled.'))
    }
    const timer = setTimeout(() => {
      if (!state.pending.has(id)) return
      state.pending.delete(id)
      cleanup()
      const err = new Error(`ACP ${method} timed out after ${Math.round(timeoutMs / 1000)}s.`)
      err.name = 'TimeoutError'
      reject(err)
    }, timeoutMs)

    if (signal?.aborted) {
      cleanup()
      reject(new Error('Request cancelled.'))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    state.pending.set(id, {
      resolve: (val) => {
        cleanup()
        resolve(val as T)
      },
      reject: (err) => {
        cleanup()
        reject(err)
      },
      timer,
    })
    writeAcpJson(state, { jsonrpc: '2.0', id, method, params })
  })
}

function sendAcpNotification(state: AcpSessionState, method: string, params: Record<string, unknown>): void {
  writeAcpJson(state, { jsonrpc: '2.0', method, params })
}

async function ensureAgyAcpProcess(binaryPath: string): Promise<AcpSessionState> {
  if (acpState && acpState.binaryPath === binaryPath && !acpState.child.killed && acpState.child.exitCode === null) {
    return acpState
  }
  if (acpBootPromise) return acpBootPromise

  acpBootPromise = (async () => {
    teardownAcpState('Restarting ACP session')
    const child = spawn(binaryPath, ['acp', '--include-default-customizations=false'], {
      cwd: os.tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const state: AcpSessionState = {
      binaryPath,
      child,
      availableModels: [],
      nextId: 1,
      pending: new Map(),
      activeSessionId: null,
      activeChunks: null,
      stderrTail: '',
      busy: false,
    }

    // Drain stderr continuously so Linux pipe buffers (64 KB) never block and deadlock agy acp.
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      state.stderrTail = (state.stderrTail + chunk).slice(-MAX_STDERR_TAIL_CHARS)
    })

    let lineBuffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      lineBuffer += chunk
      while (true) {
        const nl = lineBuffer.indexOf('\n')
        if (nl < 0) break
        const line = lineBuffer.slice(0, nl).trim()
        lineBuffer = lineBuffer.slice(nl + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line) as {
            id?: number | string
            result?: unknown
            error?: { message?: string }
            method?: string
            params?: Record<string, unknown> & {
              sessionId?: string
              update?: {
                sessionUpdate?: string
                content?: { text?: string }
              }
            }
          }
          // Server-to-client JSON-RPC request (has both id and method, e.g. session/request_permission).
          // Reply immediately so agy acp never blocks waiting for user approval until the 90s timeout.
          if ((typeof msg.id === 'number' || typeof msg.id === 'string') && typeof msg.method === 'string') {
            writeAcpJson(
              state,
              buildAcpClientRequestReply({
                id: msg.id,
                method: msg.method,
                params: msg.params,
              }),
            )
            continue
          }
          if (typeof msg.id === 'number') {
            const entry = state.pending.get(msg.id)
            if (entry) {
              state.pending.delete(msg.id)
              clearTimeout(entry.timer)
              if (msg.error) {
                entry.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)))
              } else {
                entry.resolve(msg.result)
              }
            }
          } else if (msg.method === 'session/update') {
            const updateSessionId = typeof msg.params?.sessionId === 'string' ? msg.params.sessionId : null
            if (updateSessionId && state.activeSessionId && updateSessionId !== state.activeSessionId) {
              continue
            }
            const u = msg.params?.update
            if (
              u?.sessionUpdate === 'agent_message_chunk' &&
              typeof u.content?.text === 'string' &&
              state.activeChunks
            ) {
              state.activeChunks.push(u.content.text)
            }
          }
        } catch {
          /* ignore non-JSON lines */
        }
      }
    })

    child.on('exit', () => {
      if (acpState === state) {
        const suffix = state.stderrTail.trim() ? `: ${state.stderrTail.trim().slice(-240)}` : ''
        teardownAcpState(`agy acp process exited${suffix}`)
      }
    })
    child.on('error', (err) => {
      if (acpState === state) teardownAcpState(err.message)
    })

    await sendAcpRpc(state, 'initialize', { protocolVersion: 1, clientCapabilities: {} }, 10_000)

    acpState = state
    acpBootPromise = null
    return state
  })().catch((err) => {
    acpBootPromise = null
    teardownAcpState(err instanceof Error ? err.message : String(err))
    throw err
  })

  return acpBootPromise
}

export async function runCliHarnessChat(params: RunCliHarnessChatParams): Promise<RunCliHarnessChatResult> {
  const startedAt = performance.now()
  const def = CLI_HARNESS_DEFS.find((d) => d.id === params.harness)
  if (!def) {
    return { ok: false, status: 400, reply: '', latencyMs: 0, error: `Unknown CLI harness: ${params.harness}` }
  }
  if (!def.supported) {
    return {
      ok: false,
      status: 501,
      reply: '',
      latencyMs: 0,
      error: `${def.label} CLI execution is not wired yet.`,
    }
  }
  const binaryPath = resolveBinaryPath(def)
  if (!binaryPath) {
    return {
      ok: false,
      status: 404,
      reply: '',
      latencyMs: 0,
      error: `${def.command} CLI was not found on PATH.`,
    }
  }

  const cliFastDirective =
    'IMPORTANT: Do NOT invoke external CLI/shell/filesystem tools or read workspace files directly. To inspect or edit Rosco artboards/tokens, emit only structured Rosco MCP JSON tool calls (```json {"toolCalls": [...]} ```) using the provided schemas, or reply directly with text.'
  const combinedSystem = params.systemPrompt?.trim()
    ? `${params.systemPrompt.trim()}\n${cliFastDirective}`
    : cliFastDirective
  const fullPrompt = `${combinedSystem}\n\nUser request:\n${params.prompt.trim()}`
  const timeoutMs = Math.min(180_000, Math.max(5_000, params.timeoutMs ?? 90_000))
  const requestedModel = params.model?.trim() || def.defaultModel

  let state: AcpSessionState | null = null
  let sessionId: string | null = null
  const onAbort = () => {
    if (state && sessionId) {
      sendAcpNotification(state, 'session/cancel', { sessionId })
    }
  }
  params.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    state = await ensureAgyAcpProcess(binaryPath)
    if (params.signal?.aborted) {
      return {
        ok: false,
        status: 499,
        reply: '',
        latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        error: 'Request cancelled.',
      }
    }
    if (state.busy) {
      return {
        ok: false,
        status: 409,
        reply: '',
        latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
        error: 'Another CLI prompt is already running.',
      }
    }
    state.busy = true
    state.activeChunks = []

    // Create a fresh ACP session per call (~65ms on the warm process) so conversation history
    // and duplicated system prompts never accumulate across multi-step builds or separate turns.
    const sess = await sendAcpRpc<{
      sessionId: string
      models?: {
        currentModelId?: string
        availableModels?: Array<{ modelId?: string; name?: string }>
      }
    }>(state, 'session/new', { cwd: os.tmpdir(), mcpServers: [] }, 15_000, params.signal)

    sessionId = sess.sessionId
    state.activeSessionId = sessionId

    const discoveredModels = (sess.models?.availableModels ?? [])
      .filter((m): m is { modelId: string; name?: string } => typeof m.modelId === 'string' && m.modelId.length > 0)
      .map((m) => ({ id: m.modelId, label: m.name ?? m.modelId }))
    if (discoveredModels.length > 0) {
      state.availableModels = discoveredModels
      modelCache.set('agy', { fetchedAt: Date.now(), models: discoveredModels })
    }

    if (requestedModel && sess.models?.currentModelId !== requestedModel) {
      await sendAcpRpc(state, 'session/set_model', { sessionId, modelId: requestedModel }, 10_000, params.signal)
    }

    await sendAcpRpc(
      state,
      'session/prompt',
      {
        sessionId,
        prompt: [{ type: 'text', text: fullPrompt }],
      },
      timeoutMs,
      params.signal,
    )

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt))
    if (params.signal?.aborted) {
      return { ok: false, status: 499, reply: '', latencyMs, error: 'Request cancelled.' }
    }
    const reply = state.activeChunks.join('').trim()
    return { ok: true, status: 200, reply, latencyMs }
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt))
    if (state && sessionId) {
      sendAcpNotification(state, 'session/cancel', { sessionId })
    }
    const isTimeout = err instanceof Error && err.name === 'TimeoutError'
    if (isTimeout) {
      // Tear down a wedged ACP process so the next prompt starts cleanly.
      teardownAcpState('ACP request timed out; resetting process')
    }
    if (params.signal?.aborted) {
      return { ok: false, status: 499, reply: '', latencyMs, error: 'Request cancelled.' }
    }
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, status: isTimeout ? 504 : 502, reply: '', latencyMs, error: message }
  } finally {
    params.signal?.removeEventListener('abort', onAbort)
    if (state) {
      state.activeSessionId = null
      state.activeChunks = null
      state.busy = false
    }
  }
}
