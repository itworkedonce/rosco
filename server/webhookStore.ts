import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { flushFileToDisk } from '../packages/design-engine/src/index.ts'
import {
  WEBHOOK_EVENTS,
  type WebhookDeliveryResult,
  type WebhookEventType,
  type WebhookInfo,
} from '../shared/webhooks.ts'

interface StoredWebhook extends WebhookInfo {
  secret: string
}

const VALID_EVENTS = new Set<string>(WEBHOOK_EVENTS)

export class WebhookStoreError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function webhooksFilePath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), '.canvas', 'webhooks.json')
}

function readStoredWebhooks(workspaceRoot: string): StoredWebhook[] {
  const filePath = webhooksFilePath(workspaceRoot)
  if (!existsSync(filePath)) return []
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (Array.isArray(parsed)) return parsed as StoredWebhook[]
    if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { webhooks?: unknown }).webhooks)) {
      return (parsed as { webhooks: StoredWebhook[] }).webhooks
    }
    return []
  } catch {
    return []
  }
}

async function writeStoredWebhooks(workspaceRoot: string, webhooks: StoredWebhook[]): Promise<void> {
  await flushFileToDisk(webhooksFilePath(workspaceRoot), JSON.stringify({ webhooks }, null, 2) + '\n')
}

function toWebhookInfo(hook: StoredWebhook): WebhookInfo {
  const { secret: _secret, ...info } = hook
  return info
}

function validateWebhookUrl(rawUrl: string): string {
  const clean = rawUrl.trim()
  if (!clean) throw new WebhookStoreError(400, 'Webhook URL is required.')
  let parsed: URL
  try {
    parsed = new URL(clean)
  } catch {
    throw new WebhookStoreError(400, 'Invalid webhook URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WebhookStoreError(400, 'Webhook URL must use http:// or https://.')
  }
  return parsed.toString()
}

function validateEvents(rawEvents: unknown): WebhookEventType[] {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    throw new WebhookStoreError(400, 'Select at least one webhook event.')
  }
  const filtered = [
    ...new Set(rawEvents.filter((e): e is WebhookEventType => typeof e === 'string' && VALID_EVENTS.has(e))),
  ]
  if (filtered.length === 0) {
    throw new WebhookStoreError(400, 'No valid webhook events specified.')
  }
  return filtered
}

function generateSecret(): string {
  return `whsec_${randomBytes(24).toString('hex')}`
}

export function signWebhookPayload(secret: string, body: string): string {
  const digest = createHmac('sha256', secret).update(body, 'utf8').digest('hex')
  return `sha256=${digest}`
}

export function listWebhooks(workspaceRoot: string): WebhookInfo[] {
  return readStoredWebhooks(workspaceRoot).map(toWebhookInfo)
}

export async function createWebhook(
  workspaceRoot: string,
  input: { url: string; events: unknown },
): Promise<WebhookInfo & { secret: string }> {
  const url = validateWebhookUrl(input.url)
  const events = validateEvents(input.events)
  const secret = generateSecret()
  const hook: StoredWebhook = {
    id: `wh-${nanoid(10)}`,
    url,
    events,
    enabled: true,
    secret,
    createdAt: Date.now(),
    lastStatus: null,
    lastAt: null,
    lastError: null,
    failures: 0,
  }
  const existing = readStoredWebhooks(workspaceRoot)
  await writeStoredWebhooks(workspaceRoot, [hook, ...existing])
  return { ...toWebhookInfo(hook), secret }
}

export async function updateWebhook(
  workspaceRoot: string,
  id: string,
  patch: { url?: string; events?: unknown; enabled?: boolean },
): Promise<WebhookInfo | null> {
  const hooks = readStoredWebhooks(workspaceRoot)
  const idx = hooks.findIndex((h) => h.id === id)
  if (idx === -1) return null

  const current = hooks[idx]!
  const next: StoredWebhook = {
    ...current,
    ...(patch.url !== undefined ? { url: validateWebhookUrl(patch.url) } : {}),
    ...(patch.events !== undefined ? { events: validateEvents(patch.events) } : {}),
    ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
  }
  hooks[idx] = next
  await writeStoredWebhooks(workspaceRoot, hooks)
  return toWebhookInfo(next)
}

export async function deleteWebhook(workspaceRoot: string, id: string): Promise<boolean> {
  const hooks = readStoredWebhooks(workspaceRoot)
  const next = hooks.filter((h) => h.id !== id)
  if (next.length === hooks.length) return false
  await writeStoredWebhooks(workspaceRoot, next)
  return true
}

export async function rotateWebhookSecret(workspaceRoot: string, id: string): Promise<{ secret: string } | null> {
  const hooks = readStoredWebhooks(workspaceRoot)
  const idx = hooks.findIndex((h) => h.id === id)
  if (idx === -1) return null

  const secret = generateSecret()
  hooks[idx] = { ...hooks[idx]!, secret }
  await writeStoredWebhooks(workspaceRoot, hooks)
  return { secret }
}

async function deliverToHook(
  workspaceRoot: string,
  hook: StoredWebhook,
  eventName: string,
  data: Record<string, unknown>,
): Promise<WebhookDeliveryResult> {
  const timestamp = String(Date.now())
  const payload = JSON.stringify({
    id: `evt-${nanoid(10)}`,
    type: eventName,
    timestamp: Number(timestamp),
    data,
  })
  const signature = signWebhookPayload(hook.secret, payload)

  let result: WebhookDeliveryResult
  try {
    const res = await fetch(hook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Rosco-Event': eventName,
        'X-Rosco-Timestamp': timestamp,
        'X-Rosco-Signature': signature,
      },
      body: payload,
      signal: AbortSignal.timeout(5000),
    })
    result = res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `HTTP ${res.status}` }
  } catch (err) {
    result = {
      ok: false,
      status: null,
      error: err instanceof Error ? err.message : 'Delivery failed',
    }
  }

  const hooks = readStoredWebhooks(workspaceRoot)
  const idx = hooks.findIndex((h) => h.id === hook.id)
  if (idx !== -1) {
    const cur = hooks[idx]!
    hooks[idx] = {
      ...cur,
      lastAt: Date.now(),
      lastStatus: result.status,
      lastError: result.ok ? null : (result.error ?? 'Delivery failed'),
      failures: result.ok ? 0 : cur.failures + 1,
    }
    await writeStoredWebhooks(workspaceRoot, hooks).catch(() => {})
  }

  return result
}

export async function testWebhook(workspaceRoot: string, id: string): Promise<WebhookDeliveryResult | null> {
  const hook = readStoredWebhooks(workspaceRoot).find((h) => h.id === id)
  if (!hook) return null
  return deliverToHook(workspaceRoot, hook, 'webhook.test', {
    message: 'Rosco Studio webhook test delivery',
    webhookId: hook.id,
  })
}

export function dispatchWebhookEvent(
  workspaceRoot: string,
  event: WebhookEventType,
  data: Record<string, unknown>,
): void {
  const targets = readStoredWebhooks(workspaceRoot).filter((h) => h.enabled && h.events.includes(event))
  if (targets.length === 0) return
  for (const hook of targets) {
    void deliverToHook(workspaceRoot, hook, event, data).catch(() => {})
  }
}
