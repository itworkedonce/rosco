export interface ActiveTabGateStats {
  activePluginId: string | null
  contextVersion: number
  loadedCount: number
  loadedPlugins: string[]
  deliveredVersions: Record<string, number>
  renderCalls: number
}

export type PluginRenderSender<TCtx> = (pluginId: string, ctx: TCtx) => void

/**
 * Pure TypeScript coordinator that routes PluginContext updates strictly to the
 * active plugin tab and flushes a single stale-on-demand snapshot when the user
 * activates a previously loaded background tab.
 */
export class ActiveTabContextGate<TCtx> {
  private activePluginId: string | null = null
  private latestCtx: TCtx | null = null
  private contextVersion = 0
  private loadedPlugins = new Set<string>()
  private deliveredVersionByPlugin = new Map<string, number>()
  private renderCalls = 0

  onContextChange(ctx: TCtx, sendRender: PluginRenderSender<TCtx>): boolean {
    this.latestCtx = ctx
    this.contextVersion += 1

    const activeId = this.activePluginId
    if (!activeId || !this.loadedPlugins.has(activeId)) {
      return false
    }

    sendRender(activeId, ctx)
    this.deliveredVersionByPlugin.set(activeId, this.contextVersion)
    this.renderCalls += 1
    return true
  }

  onTabActivated(nextPluginId: string | null, sendRender: PluginRenderSender<TCtx>): boolean {
    this.activePluginId = nextPluginId
    if (!nextPluginId || !this.loadedPlugins.has(nextPluginId) || this.latestCtx === null) {
      return false
    }

    if (this.deliveredVersionByPlugin.get(nextPluginId) === this.contextVersion) {
      return false
    }

    sendRender(nextPluginId, this.latestCtx)
    this.deliveredVersionByPlugin.set(nextPluginId, this.contextVersion)
    this.renderCalls += 1
    return true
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
    if (this.activePluginId === pluginId) {
      this.activePluginId = null
    }
  }

  reset(): void {
    this.activePluginId = null
    this.latestCtx = null
    this.contextVersion = 0
    this.loadedPlugins.clear()
    this.deliveredVersionByPlugin.clear()
    this.renderCalls = 0
  }

  getStats(): ActiveTabGateStats {
    return {
      activePluginId: this.activePluginId,
      contextVersion: this.contextVersion,
      loadedCount: this.loadedPlugins.size,
      loadedPlugins: [...this.loadedPlugins],
      deliveredVersions: Object.fromEntries(this.deliveredVersionByPlugin),
      renderCalls: this.renderCalls,
    }
  }
}
