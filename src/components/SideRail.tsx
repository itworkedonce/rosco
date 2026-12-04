import type { CSSProperties } from 'react'
import { canEditOpenCanvas, useStore, type PanelTab } from '../lib/store'
import { useOpenThreadCount } from '../lib/comments'
import { cn } from '@/lib/utils'
import { Tooltip } from './ui/tooltip'
import { Toolbar, ToolbarButton, ToolbarControl, ToolbarDivider, ToolbarDot } from './ui/toolbar'
import { BookOpenIcon, CommentIcon, GearIcon, HelpIcon, PulseIcon, SlidersIcon, SparkIcon } from './ui/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { useT } from '../lib/i18n'

const island = 'pointer-events-auto absolute z-[38]'
/* docked, both islands share one full-height column instead */
const dockedIsland = 'rounded-none bg-transparent shadow-none'

/** The right-hand icon islands, sitting just left of the open panels. The top
 *  island offers what is hidden: the Inspector for a selected frame, and one
 *  button per tab of the Agents panel (agents, comments, activity, memory),
 *  each opening the panel on that tab, with a live dot while an agent works or
 *  a message waits. Open panels close from their own header. The bottom
 *  island holds Settings, Help (docs, support chat) and your account menu. Docked, the two
 *  share one column at full height, the second at its foot. */
export function SideRail({
  style,
  agentsOpen,
  onToggleAgents,
  inspectorOpen,
  inspectorAvailable,
  inspectTarget = 'frame',
  onToggleInspector,
  docked = false,
  guest = false,
}: {
  /** carries `right`, so the islands follow the panels as they open */
  style: CSSProperties
  docked?: boolean
  /** a signed-out visitor: no panels to open, no settings, no name to change */
  guest?: boolean
  agentsOpen: boolean
  onToggleAgents: () => void
  inspectorOpen: boolean
  /** the properties slot has something to show: a frame, or the page itself */
  inspectorAvailable: boolean
  /** what the slot would open: the picked element, the selected frame, or the page's settings */
  inspectTarget?: 'element' | 'frame' | 'page'
  onToggleInspector: () => void
}) {
  const t = useT()
  const setPanelTab = useStore((s) => s.setPanelTab)
  const openTab = (tab: PanelTab) => {
    setPanelTab(tab)
    onToggleAgents()
  }
  const showInspector = inspectorAvailable && !inspectorOpen

  const islandStyle = docked ? undefined : style
  const islands = (
    <>
      {(showInspector || (!agentsOpen && !guest)) && (
        <Toolbar
          data-slot={docked ? 'toolbar' : 'side-rail'}
          aria-label={t('canvas.canvasPanels')}
          orientation="vertical"
          className={docked ? dockedIsland : cn(island, 'top-2.5')}
          style={islandStyle}
        >
          {showInspector && (
            <ToolbarControl
              label={
                inspectTarget === 'element'
                  ? t('canvas.inspectElement')
                  : inspectTarget === 'frame'
                    ? t('canvas.inspectFrame')
                    : t('canvas.pageSettings')
              }
              onClick={onToggleInspector}
            >
              <span data-slot="panel-icon" className="inline-flex items-center justify-center">
                <SlidersIcon />
              </span>
            </ToolbarControl>
          )}
          {!agentsOpen && !guest && <PanelTabButtons onOpen={openTab} />}
        </Toolbar>
      )}
      <Toolbar
        data-slot={docked ? 'toolbar' : 'side-rail'}
        aria-label={t('shell.account')}
        orientation="vertical"
        className={cn(docked ? cn(dockedIsland, 'mt-auto') : cn(island, 'bottom-3.5'), 'gap-1.5')}
        style={islandStyle}
      >
        {!guest && (
          <ToolbarControl label={t('shell.settings')} onClick={() => useStore.getState().openSettings('general')}>
            <span data-slot="panel-icon" className="inline-flex items-center justify-center">
              <GearIcon />
            </span>
          </ToolbarControl>
        )}
        <DropdownMenu>
          <Tooltip label={t('canvas.help')} side="left">
            <DropdownMenuTrigger asChild>
              <ToolbarButton
                aria-label={t('canvas.help')}
                className="data-[state=open]:bg-paper-deep data-[state=open]:text-ink"
              >
                <span data-slot="panel-icon" className="inline-flex items-center justify-center">
                  <HelpIcon />
                </span>
              </ToolbarButton>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent side="left" align="end" width="sm">
            <DropdownMenuItem asChild>
              <a href="/docs" target="_blank" rel="noopener noreferrer">
                <BookOpenIcon /> {t('canvas.docs')}
              </a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </Toolbar>
    </>
  )
  if (!docked) return islands
  return (
    <div
      data-slot="side-rail"
      className="pointer-events-auto absolute inset-y-0 z-[38] flex w-[var(--ui-rail-width,40px)] flex-col items-center border-l border-[var(--ui-border-color)] bg-[var(--ui-surface-elevated)] pb-3"
      style={style}
    >
      {islands}
    </div>
  )
}

/** One button per tab of the Agents panel — agents, comments, activity,
 *  memory — each opening the panel on that tab, with a live dot while an
 *  agent works or a message waits. Someone who cannot edit gets comments
 *  only: the agents, the activity feed and memory are the editors' tools. The desktop island stacks them; on phones
 *  they run along the top-right corner as their own island. */
export function PanelTabButtons({
  onOpen,
  tooltipSide = 'left',
}: {
  onOpen: (tab: PanelTab) => void
  tooltipSide?: 'left' | 'bottom'
}) {
  const t = useT()
  const working = useStore((s) => s.tasks.filter((t) => t.agentName && !t.endedAt && !t.failedAt).length)
  const proposalPending = useStore((s) => s.proposals.some((p) => p.status === 'pending'))
  const openComments = useOpenThreadCount()
  const canEdit = useStore(canEditOpenCanvas)
  return (
    <>
      {canEdit && (
        <ToolbarControl
          side={tooltipSide}
          label={working ? t('canvas.agentsWorking', { working }) : t('canvas.agents')}
          onClick={() => onOpen('tasks')}
        >
          <span data-slot="panel-icon" className="inline-flex items-center justify-center">
            <SparkIcon />
          </span>
          {working > 0 && <ToolbarDot className="bg-success" />}
        </ToolbarControl>
      )}
      <ToolbarControl
        side={tooltipSide}
        label={openComments ? t('canvas.commentsOpen', { open: openComments }) : t('canvas.comments')}
        onClick={() => onOpen('comments')}
      >
        <span data-slot="panel-icon" className="inline-flex items-center justify-center">
          <CommentIcon />
        </span>
        {openComments > 0 && <ToolbarDot className="bg-brand" />}
      </ToolbarControl>
      {canEdit && (
        <>
          <ToolbarControl side={tooltipSide} label={t('canvas.activity')} onClick={() => onOpen('activity')}>
            <span data-slot="panel-icon" className="inline-flex items-center justify-center">
              <PulseIcon />
            </span>
          </ToolbarControl>
          <ToolbarControl
            side={tooltipSide}
            label={proposalPending ? t('canvas.memorySuggestion') : t('canvas.memory')}
            onClick={() => onOpen('memory')}
          >
            <span data-slot="panel-icon" className="inline-flex items-center justify-center">
              <BookOpenIcon />
            </span>
            {proposalPending && <ToolbarDot className="bg-brand" />}
          </ToolbarControl>
        </>
      )}
    </>
  )
}

/** The phone-sized island of those buttons, in the top-right corner under the bar. */
export function MobilePanelTabs({ onOpen }: { onOpen: (tab: PanelTab) => void }) {
  const t = useT()
  return (
    <Toolbar aria-label={t('canvas.canvasPanels')} className={cn(island, 'top-2 right-2')}>
      <PanelTabButtons onOpen={onOpen} tooltipSide="bottom" />
    </Toolbar>
  )
}

/** Left-rail buttons dynamically registered by sandboxed PluginDock plugins. */
export function PluginRailTools() {
  const pluginTools = useStore((s) => s.pluginTools)
  if (pluginTools.length === 0) return null
  return (
    <>
      <ToolbarDivider className="md:mx-0 md:my-1 md:h-px md:w-[18px]" />
      {pluginTools.map((tool) => (
        <ToolbarControl
          key={`${tool.pluginId}:${tool.toolId}`}
          data-slot="plugin-tool-button"
          data-plugin-id={tool.pluginId}
          data-tool-id={tool.toolId}
          side="right"
          label={tool.shortcut ? `${tool.label} (${tool.shortcut})` : tool.label}
          aria-pressed={Boolean(tool.active)}
          className={cn(tool.active && 'bg-paper-deep text-ink')}
          onClick={() => useStore.getState().triggerPluginTool(tool.pluginId, tool.toolId)}
        >
          <span
            data-slot="panel-icon"
            className="inline-flex size-4 items-center justify-center [&>svg]:size-3.5"
            dangerouslySetInnerHTML={{ __html: tool.iconSvg }}
          />
        </ToolbarControl>
      ))}
    </>
  )
}
