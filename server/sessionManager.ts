import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { nanoid } from 'nanoid'
import type { WebSocket } from 'ws'
import type { SessionStateInfo } from '../shared/types.ts'

const execFileAsync = promisify(execFile)
const SAFE_BRANCH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,120}$/

export interface BufferedEncryptedUpdate {
  iv: string
  ciphertext: string
  senderId: string
  seq?: number
}

interface LiveRoom {
  roomId: string
  createdAt: number
  peers: Map<string, WebSocket>
  bufferedUpdates: BufferedEncryptedUpdate[]
}

export interface CheckpointResult {
  committed: boolean
  sha: string | null
  branch: string | null
  message: string
}

export interface ParallelSessionRequest {
  name: string
  useWorktree?: boolean
  worktreePath?: string
  baseRef?: string
}

export interface SessionManagerCallbacks {
  onExternalBranchChange?: (branch: string | null) => void
  onSessionStateChanged?: (session: SessionStateInfo) => void
  onSwitchWorkspace?: (targetPath: string) => void
  onSnapshotBaseTokens?: () => void
}

async function runGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync('git', args, { cwd, timeout: 15_000 })
  return {
    stdout: typeof res.stdout === 'string' ? res.stdout : String(res.stdout),
    stderr: typeof res.stderr === 'string' ? res.stderr : String(res.stderr),
  }
}

function validateBranchName(raw: string): string {
  const clean = raw.trim()
  if (
    !clean ||
    !SAFE_BRANCH_RE.test(clean) ||
    clean.includes('..') ||
    clean.startsWith('-') ||
    clean.endsWith('.lock')
  ) {
    throw new Error(`Invalid Git branch/session name "${raw}".`)
  }
  return clean
}

export class SessionManager {
  private workspaceRoot = ''
  private gitRoot: string | null = null
  private gitDir: string | null = null
  private branch: string | null = null
  private worktreePath: string | null = null
  private branches: string[] = []
  private mode: 'local' | 'parallel' | 'live' = 'local'
  private activeRoomId: string | null = null
  private lastCheckpointAt: number | null = null
  private lastCommitSha: string | null = null
  private pendingCommits = 0
  private commitQueue: Promise<void> = Promise.resolve()

  private headWatcher: FSWatcher | null = null
  private headDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  private readonly rooms = new Map<string, LiveRoom>()
  private readonly socketRooms = new Map<WebSocket, Set<{ roomId: string; clientId: string }>>()
  private callbacks: SessionManagerCallbacks = {}

  setCallbacks(callbacks: SessionManagerCallbacks): void {
    this.callbacks = callbacks
  }

  async attachWorkspace(workspaceRoot: string, preserveLiveRoom = false): Promise<SessionStateInfo> {
    this.stopHeadWatcher()
    this.closed = false
    this.workspaceRoot = path.resolve(workspaceRoot)
    if (!preserveLiveRoom) {
      this.activeRoomId = null
      this.mode = 'local'
    }

    await this.refreshGitState()
    if (this.gitRoot && this.branch) {
      if (!preserveLiveRoom) {
        this.mode = 'parallel'
      }
      this.startHeadWatcher()
    }
    return this.getState()
  }

  private async refreshGitState(): Promise<void> {
    if (!this.workspaceRoot || !existsSync(this.workspaceRoot)) {
      this.gitRoot = null
      this.gitDir = null
      this.branch = null
      this.worktreePath = null
      this.branches = []
      return
    }

    try {
      const top = await runGit(this.workspaceRoot, ['rev-parse', '--show-toplevel'])
      const gDir = await runGit(this.workspaceRoot, ['rev-parse', '--git-dir'])
      this.gitRoot = path.resolve(top.stdout.trim())
      const rawGitDir = gDir.stdout.trim()
      this.gitDir = path.isAbsolute(rawGitDir) ? rawGitDir : path.resolve(this.workspaceRoot, rawGitDir)

      const branchRes = await runGit(this.workspaceRoot, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ({
        stdout: '',
        stderr: '',
      }))
      const branchName = branchRes.stdout.trim()
      this.branch = branchName && branchName !== 'HEAD' ? branchName : null

      const shaRes = await runGit(this.workspaceRoot, ['rev-parse', '--short', 'HEAD']).catch(() => ({
        stdout: '',
        stderr: '',
      }))
      this.lastCommitSha = shaRes.stdout.trim() || null

      const listRes = await runGit(this.workspaceRoot, ['branch', '--format=%(refname:short)']).catch(() => ({
        stdout: '',
        stderr: '',
      }))
      this.branches = listRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)

      this.worktreePath = this.gitRoot !== this.workspaceRoot ? this.workspaceRoot : this.gitRoot
    } catch {
      this.gitRoot = null
      this.gitDir = null
      this.branch = null
      this.worktreePath = null
      this.branches = []
    }
  }

  private stopHeadWatcher(): void {
    if (this.headDebounceTimer) {
      clearTimeout(this.headDebounceTimer)
      this.headDebounceTimer = null
    }
    if (this.headWatcher) {
      try {
        this.headWatcher.close()
      } catch {
        /* ignore watcher close errors */
      }
      this.headWatcher = null
    }
  }

  private startHeadWatcher(): void {
    if (!this.gitDir || this.closed) return
    const headDir = this.gitDir
    if (!existsSync(headDir)) return
    try {
      this.headWatcher = watch(headDir, (_eventType, filename) => {
        if (this.closed || typeof filename !== 'string' || filename !== 'HEAD') return
        if (this.headDebounceTimer) clearTimeout(this.headDebounceTimer)
        this.headDebounceTimer = setTimeout(() => {
          this.headDebounceTimer = null
          if (this.closed) return
          const prevBranch = this.branch
          void this.refreshGitState().then(() => {
            if (this.closed) return
            if (this.branch !== prevBranch) {
              this.callbacks.onSnapshotBaseTokens?.()
              this.callbacks.onExternalBranchChange?.(this.branch)
              this.callbacks.onSessionStateChanged?.(this.getState())
            }
          })
        }, 25)
        if (typeof this.headDebounceTimer.unref === 'function') {
          this.headDebounceTimer.unref()
        }
      })
    } catch {
      /* .git directory might not be watchable in constrained environments */
    }
  }

  getState(): SessionStateInfo {
    const activeRoom = this.activeRoomId ? this.rooms.get(this.activeRoomId) : undefined
    return {
      mode: this.mode,
      isGitRepo: this.gitRoot !== null,
      branch: this.branch,
      worktreePath: this.worktreePath,
      branches: [...this.branches],
      roomId: this.activeRoomId,
      peerCount: activeRoom ? activeRoom.peers.size : 0,
      pendingCommits: this.pendingCommits,
      lastCheckpointAt: this.lastCheckpointAt,
      lastCommitSha: this.lastCommitSha,
    }
  }

  async createParallelSession(req: ParallelSessionRequest): Promise<SessionStateInfo> {
    await this.refreshGitState()
    if (!this.gitRoot) {
      throw new Error('Current workspace is not a Git repository.')
    }
    const branchName = validateBranchName(req.name)
    const branchExists = this.branches.includes(branchName)

    if (req.useWorktree) {
      const safeDir = branchName.replace(/[^a-zA-Z0-9._-]+/g, '-')
      const targetDir = req.worktreePath
        ? path.resolve(req.worktreePath)
        : path.join(path.dirname(this.gitRoot), `.semantic-canvas-worktrees`, path.basename(this.gitRoot), safeDir)
      mkdirSync(path.dirname(targetDir), { recursive: true })
      if (!existsSync(targetDir)) {
        const args = branchExists
          ? ['worktree', 'add', targetDir, branchName]
          : ['worktree', 'add', '-b', branchName, targetDir, ...(req.baseRef ? [req.baseRef] : [])]
        await runGit(this.gitRoot, args)
      }
      this.callbacks.onSwitchWorkspace?.(targetDir)
      await this.attachWorkspace(targetDir, false)
      this.mode = 'parallel'
      this.callbacks.onSnapshotBaseTokens?.()
      const state = this.getState()
      this.callbacks.onSessionStateChanged?.(state)
      return state
    }

    const checkoutArgs = branchExists
      ? ['checkout', branchName]
      : ['checkout', '-b', branchName, ...(req.baseRef ? [req.baseRef] : [])]
    await runGit(this.workspaceRoot, checkoutArgs)
    await this.refreshGitState()
    this.mode = 'parallel'
    this.callbacks.onSnapshotBaseTokens?.()
    const state = this.getState()
    this.callbacks.onSessionStateChanged?.(state)
    return state
  }

  async switchSession(input: {
    branch?: string
    worktreePath?: string
    roomId?: string | null
  }): Promise<SessionStateInfo> {
    if (input.worktreePath && input.worktreePath.trim()) {
      const targetDir = path.resolve(input.worktreePath)
      this.callbacks.onSwitchWorkspace?.(targetDir)
      await this.attachWorkspace(targetDir, false)
      this.mode = this.gitRoot ? 'parallel' : 'local'
      this.callbacks.onSnapshotBaseTokens?.()
      const state = this.getState()
      this.callbacks.onSessionStateChanged?.(state)
      return state
    }

    if (input.branch && input.branch.trim()) {
      await this.refreshGitState()
      if (!this.gitRoot) {
        throw new Error('Current workspace is not a Git repository.')
      }
      const branchName = validateBranchName(input.branch)
      await runGit(this.workspaceRoot, ['checkout', branchName])
      await this.refreshGitState()
      this.mode = 'parallel'
      this.callbacks.onSnapshotBaseTokens?.()
    }

    if (input.roomId !== undefined) {
      if (input.roomId === null || input.roomId === '') {
        this.activeRoomId = null
        this.mode = this.gitRoot ? 'parallel' : 'local'
      } else {
        this.ensureRoom(input.roomId)
        this.activeRoomId = input.roomId
        this.mode = 'live'
      }
    }

    const state = this.getState()
    this.callbacks.onSessionStateChanged?.(state)
    return state
  }

  enqueueCheckpoint(message?: string): Promise<CheckpointResult> {
    const commitMsg = (message?.trim() || 'checkpoint: design-system session update').slice(0, 200)
    const targetRoot = this.workspaceRoot
    this.pendingCommits += 1

    const resultPromise = new Promise<CheckpointResult>((resolve, reject) => {
      this.commitQueue = this.commitQueue.then(async () => {
        try {
          const designDir = path.join(targetRoot, 'design-system')
          if (!existsSync(designDir)) {
            resolve({
              committed: false,
              sha: this.lastCommitSha,
              branch: this.branch,
              message: 'No design-system/ directory.',
            })
            return
          }
          await runGit(targetRoot, ['add', '--', 'design-system'])
          let hasChanges = false
          try {
            await runGit(targetRoot, ['diff', '--cached', '--quiet', '--', 'design-system'])
          } catch {
            hasChanges = true
          }
          if (!hasChanges) {
            resolve({
              committed: false,
              sha: this.lastCommitSha,
              branch: this.branch,
              message: 'No staged design-system changes to commit.',
            })
            return
          }

          await runGit(targetRoot, [
            '-c',
            'user.name=Semantic Canvas',
            '-c',
            'user.email=local@semantic-canvas.local',
            'commit',
            '-m',
            commitMsg,
            '--',
            'design-system',
          ])
          const shaRes = await runGit(targetRoot, ['rev-parse', '--short', 'HEAD']).catch(() => ({
            stdout: '',
            stderr: '',
          }))
          this.lastCommitSha = shaRes.stdout.trim() || null
          this.lastCheckpointAt = Date.now()
          await this.refreshGitState()
          const state = this.getState()
          this.callbacks.onSessionStateChanged?.(state)
          resolve({
            committed: true,
            sha: this.lastCommitSha,
            branch: this.branch,
            message: commitMsg,
          })
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)))
        } finally {
          this.pendingCommits = Math.max(0, this.pendingCommits - 1)
        }
      })
    })

    return resultPromise
  }

  private ensureRoom(roomId: string): LiveRoom {
    const clean = roomId.trim()
    if (!clean) throw new Error('roomId must be a non-empty string.')
    let room = this.rooms.get(clean)
    if (!room) {
      room = {
        roomId: clean,
        createdAt: Date.now(),
        peers: new Map(),
        bufferedUpdates: [],
      }
      this.rooms.set(clean, room)
    }
    return room
  }

  createLiveSession(roomId?: string): { roomId: string; session: SessionStateInfo } {
    const id = roomId?.trim() || `room-${nanoid(8)}`
    this.ensureRoom(id)
    this.activeRoomId = id
    this.mode = 'live'
    this.callbacks.onSnapshotBaseTokens?.()
    const session = this.getState()
    this.callbacks.onSessionStateChanged?.(session)
    return { roomId: id, session }
  }

  joinRoom(
    roomId: string,
    clientId: string,
    ws: WebSocket,
  ): { peers: string[]; bufferedUpdates: BufferedEncryptedUpdate[]; session: SessionStateInfo } {
    const room = this.ensureRoom(roomId)
    room.peers.set(clientId, ws)
    const joinedSet = this.socketRooms.get(ws) ?? new Set()
    joinedSet.add({ roomId: room.roomId, clientId })
    this.socketRooms.set(ws, joinedSet)
    this.activeRoomId = room.roomId
    this.mode = 'live'
    return {
      peers: [...room.peers.keys()],
      bufferedUpdates: [...room.bufferedUpdates],
      session: this.getState(),
    }
  }

  leaveSocket(ws: WebSocket): void {
    const entries = this.socketRooms.get(ws)
    if (!entries) return
    this.socketRooms.delete(ws)
    for (const { roomId, clientId } of entries) {
      const room = this.rooms.get(roomId)
      if (!room) continue
      if (room.peers.get(clientId) === ws) {
        room.peers.delete(clientId)
      }
    }
  }

  relayYjsUpdate(roomId: string, update: BufferedEncryptedUpdate, senderWs: WebSocket): WebSocket[] {
    const room = this.ensureRoom(roomId)
    room.bufferedUpdates.push(update)
    if (room.bufferedUpdates.length > 500) {
      room.bufferedUpdates.shift()
    }
    const recipients: WebSocket[] = []
    for (const peerWs of room.peers.values()) {
      if (peerWs !== senderWs) recipients.push(peerWs)
    }
    return recipients
  }

  getRoomPeersExcept(roomId: string, senderWs: WebSocket): WebSocket[] {
    const room = this.rooms.get(roomId)
    if (!room) return []
    const recipients: WebSocket[] = []
    for (const peerWs of room.peers.values()) {
      if (peerWs !== senderWs) recipients.push(peerWs)
    }
    return recipients
  }

  async getDiffSummary(): Promise<{
    isGitRepo: boolean
    branch: string | null
    files: Array<{ status: string; path: string }>
    summary: string
  }> {
    await this.refreshGitState()
    if (!this.gitRoot) {
      return { isGitRepo: false, branch: null, files: [], summary: 'Not a Git repository.' }
    }
    try {
      const { stdout } = await runGit(this.workspaceRoot, ['status', '--porcelain'])
      const files = stdout
        .split(/\r?\n/)
        .filter((line) => line.length >= 4)
        .map((line) => ({
          status: line.slice(0, 2).trim() || 'M',
          path: line.slice(3).trim(),
        }))
      const summary =
        files.length === 0
          ? 'Working tree clean against HEAD.'
          : `${files.length} changed file${files.length === 1 ? '' : 's'} against HEAD.`
      return { isGitRepo: true, branch: this.branch, files, summary }
    } catch {
      return { isGitRepo: true, branch: this.branch, files: [], summary: 'Unable to read git status.' }
    }
  }

  async pushCurrentBranch(): Promise<{ ok: boolean; branch: string | null; output: string }> {
    await this.refreshGitState()
    if (!this.gitRoot || !this.branch) {
      throw new Error('No active Git branch to push.')
    }
    const res = await runGit(this.workspaceRoot, ['push', '-u', 'origin', this.branch])
    return {
      ok: true,
      branch: this.branch,
      output: (res.stdout || res.stderr || `Pushed ${this.branch}`).trim(),
    }
  }

  close(): void {
    this.closed = true
    this.stopHeadWatcher()
  }
}
