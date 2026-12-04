import type { PluginZone } from '../../shared/types'

export interface ActiveTabGateStats {
  activePluginId: string | null
  activeByZone: Record<PluginZone, string | null>
  openZones: Record<PluginZone, boolean>
  contextVersion: number
  loadedCount: number
  loadedPlugins: string[]
  deliveredVersions: Record<string, number>
  renderCalls: number
}

export type PluginRenderSender<TCtx> = (pluginId: string, ctx: TCtx) => void

const ZONES: readonly PluginZone[] = ['left', 'right', 'top-bar', 'floating']

/**
 * Pure TypeScript coordinator that routes PluginContext updates strictly to each
 * open zone's active plugin tab and flushes a single stale-on-demand snapshot when
 * the user activates a previously loaded background tab or opens a hidden zone.
 */
export class ActiveTabContextGate<TCtx> {
  private activePluginByZone = new Map<PluginZone, string | null>()
  private zoneOpen = new Map<PluginZone, boolean>(ZONES.map((z) => [z, true]))
  private pluginZoneById = new Map<string, PluginZone>()
  private latestCtx: TCtx | null = null
  private contextVersion = 0
  private loadedPlugins = new Set<string>()
  private deliveredVersionByPlugin = new Map<string, number>()
  private renderCalls = 0

  registerPluginZone(pluginId: string, zone: PluginZone): void {
    this.pluginZoneById.set(pluginId, zone)
  }

  isZoneOpen(zone: PluginZone): boolean {
    return this.zoneOpen.get(zone) ?? true
  }

  setZoneOpen(zone: PluginZone, open: boolean, sendRender: PluginRenderSender<TCtx>): boolean {
    this.zoneOpen.set(zone, open)
    if (!open) return false
    const activeId = this.activePluginByZone.get(zone) ?? null
    return this.flushIfStale(activeId, sendRender)
  }

  private flushIfStale(pluginId: string | null, sendRender: PluginRenderSender<TCtx>): boolean {
    if (!pluginId || !this.loadedPlugins.has(pluginId) || this.latestCtx === null) {
      return false
    }
    if (this.deliveredVersionByPlugin.get(pluginId) === this.contextVersion) {
      return false
    }
    sendRender(pluginId, this.latestCtx)
    this.deliveredVersionByPlugin.set(pluginId, this.contextVersion)
    this.renderCalls += 1
    return true
  }

  onContextChange(ctx: TCtx, sendRender: PluginRenderSender<TCtx>): boolean {
    this.latestCtx = ctx
    this.contextVersion += 1

    let deliveredAny = false
    const sentThisTick = new Set<string>()
    for (const zone of ZONES) {
      if (!this.isZoneOpen(zone)) continue
      const activeId = this.activePluginByZone.get(zone)
      if (!activeId || sentThisTick.has(activeId) || !this.loadedPlugins.has(activeId)) continue
      sentThisTick.add(activeId)
      sendRender(activeId, ctx)
      this.deliveredVersionByPlugin.set(activeId, this.contextVersion)
      this.renderCalls += 1
      deliveredAny = true
    }

    return deliveredAny
  }

  onZoneTabActivated(zone: PluginZone, nextPluginId: string | null, sendRender: PluginRenderSender<TCtx>): boolean {
    this.activePluginByZone.set(zone, nextPluginId)
    if (nextPluginId) {
      this.pluginZoneById.set(nextPluginId, zone)
    }
    if (!this.isZoneOpen(zone)) {
      return false
    }
    return this.flushIfStale(nextPluginId, sendRender)
  }

  onTabActivated(nextPluginId: string | null, sendRender: PluginRenderSender<TCtx>): boolean {
    const zone = nextPluginId ? (this.pluginZoneById.get(nextPluginId) ?? 'right') : 'right'
    return this.onZoneTabActivated(zone, nextPluginId, sendRender)
  }

  isActiveInOpenZone(pluginId: string): boolean {
    for (const zone of ZONES) {
      if (!this.isZoneOpen(zone)) continue
      if (this.activePluginByZone.get(zone) === pluginId) return true
    }
    return false
  }

  markLoaded(pluginId: string, deliveredVersion?: number): void {
    this.loadedPlugins.add(pluginId)
    if (typeof deliveredVersion === 'number') {
      this.deliveredVersionByPlugin.set(pluginId, deliveredVersion)
    }
  }

  isLoaded(pluginId: string): boolean {
    return this.loadedPlugins.has(pluginId)
  }

  removePlugin(pluginId: string): void {
    this.loadedPlugins.delete(pluginId)
    this.deliveredVersionByPlugin.delete(pluginId)
    this.pluginZoneById.delete(pluginId)
    for (const zone of ZONES) {
      if (this.activePluginByZone.get(zone) === pluginId) {
        this.activePluginByZone.set(zone, null)
      }
    }
  }

  reset(): void {
    this.activePluginByZone.clear()
    this.zoneOpen = new Map<PluginZone, boolean>(ZONES.map((z) => [z, true]))
    this.pluginZoneById.clear()
    this.latestCtx = null
    this.contextVersion = 0
    this.loadedPlugins.clear()
    this.deliveredVersionByPlugin.clear()
    this.renderCalls = 0
  }

  getStats(): ActiveTabGateStats {
    return {
      activePluginId: this.activePluginByZone.get('right') ?? null,
      activeByZone: {
        left: this.activePluginByZone.get('left') ?? null,
        right: this.activePluginByZone.get('right') ?? null,
        'top-bar': this.activePluginByZone.get('top-bar') ?? null,
        floating: this.activePluginByZone.get('floating') ?? null,
      },
      openZones: {
        left: this.isZoneOpen('left'),
        right: this.isZoneOpen('right'),
        'top-bar': this.isZoneOpen('top-bar'),
        floating: this.isZoneOpen('floating'),
      },
      contextVersion: this.contextVersion,
      loadedCount: this.loadedPlugins.size,
      loadedPlugins: [...this.loadedPlugins],
      deliveredVersions: Object.fromEntries(this.deliveredVersionByPlugin),
      renderCalls: this.renderCalls,
    }
  }
}

export class PluginBridgeRateLimiter {
  private timestamps = new Map<string, number[]>()
  readonly maxMessages: number
  readonly windowMs: number

  constructor(maxMessages = 60, windowMs = 1000) {
    this.maxMessages = maxMessages
    this.windowMs = windowMs
  }

  allow(pluginId: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs
    const list = this.timestamps.get(pluginId)
    const active = list ? list.filter((ts) => ts > cutoff) : []
    if (active.length >= this.maxMessages) {
      this.timestamps.set(pluginId, active)
      return false
    }
    active.push(now)
    this.timestamps.set(pluginId, active)
    return true
  }

  reset(pluginId?: string): void {
    if (pluginId === undefined) {
      this.timestamps.clear()
    } else {
      this.timestamps.delete(pluginId)
    }
  }
}
