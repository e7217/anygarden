import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import {
  BaseEdge, Controls, Background, Handle, NodeToolbar, Position, ReactFlow, ReactFlowProvider,
  applyNodeChanges, getBezierPath, useNodesInitialized, useNodesState,
  ViewportPortal, useReactFlow, useStore, useUpdateNodeInternals,
  type Connection, type Edge, type EdgeChange, type EdgeProps, type EdgeTypes, type FinalConnectionState,
  type Node, type NodeChange, type NodeProps, type NodeTypes,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './agentLinks.css'
import { CircleAlert, Clock3, LayoutGrid, Maximize2, Settings } from 'lucide-react'
import type { MessageKey } from '@/i18n/messages'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'
import { useAgentLinkView } from '@/hooks/useAgentLinkView'
import { EngineGlyph } from '@/components/EngineGlyph'
import { agentNodeDiameter, layoutAgentPositions, outgoingCounts, reachableFrom, unlinkedAgentIds, unlinkedFrame, topAlert, type ActivePeerEdge, type AgentActivity, type AgentAlertKind, type AgentAlerts, type AgentLink, type LinkAgent } from '@/lib/agentLinks'

export type LinkSelection = { kind: 'agent'; id: string } | { kind: 'link'; id: string } | null
interface Props {
  agents: LinkAgent[]
  links: AgentLink[]
  userId: string | null
  selection: LinkSelection
  onSelect: (selection: LinkSelection) => void
  onConnect: (fromId: string, toId: string) => void
  /** COL-19 — live state per agent id; agents missing here read as idle. */
  activity?: ReadonlyMap<string, AgentActivity>
  /** COL-19 — questions running now; matching links flow, others draw dashed. */
  activeEdges?: readonly ActivePeerEdge[]
  roomName?: (roomId: string) => string | null
  onOpenRoom?: (roomId: string) => void
  /** COL-20 — what needs the person, per agent id. */
  alerts?: ReadonlyMap<string, AgentAlerts>
  onOpenHref?: (href: string) => void
  /** #1077 — admins open an agent's settings from its circle. */
  onOpenSettings?: (agentId: string) => void
  /** #1035 — bring this agent into view; a new ``seq`` moves the map again. */
  focusAgent?: { id: string; seq: number } | null
  /** #1067 — the overview's counts at the top left, opposite the tools. */
  summary?: ReactNode
  /** Page actions around the layout buttons: secondary ones first, the primary one last. */
  leadingActions?: ReactNode
  actions?: ReactNode
}
interface AgentNodeData extends Record<string, unknown> {
  name: string; engine: string | null; diameter: number
  status: AgentActivity['state']; statusText: string | null
  room: { id: string; label: string } | null
  onOpenRoom?: (roomId: string) => void
  /** COL-20 — the one badge at the top right, the queued count at the bottom right, and the card's lines. */
  alert: AgentAlertKind | null
  queued: number
  alertLines: AlertLine[]
  onOpenHref?: (href: string) => void
  onOpenSettings?: (agentId: string) => void
  settingsLabel: string
}
interface AlertLine { key: string; kind: AgentAlertKind | 'queued'; text: string; roomId?: string | null; href?: string | null }
const ALERT_LABELS: Record<AgentAlertKind, MessageKey> = {
  issue: 'agentLinks.alert.issue', waiting: 'agentLinks.alert.waiting', unread: 'agentLinks.alert.unread',
}
const CARD_ROOMS = 3
const UNAVAILABLE_KEYS: Record<string, MessageKey> = {
  crashed: 'agentLinks.unavailable.crashed',
  crash_loop: 'agentLinks.unavailable.crashed',
  spawn_failed: 'agentLinks.unavailable.crashed',
  no_machine_for_engine: 'agentLinks.unavailable.noMachine',
  machine_removed: 'agentLinks.unavailable.noMachine',
  machine_busy: 'agentLinks.unavailable.noMachine',
  no_room: 'agentLinks.unavailable.noRoom',
}
const IDLE: AgentActivity = { state: 'idle', roomIds: [], unavailableCode: null }
function viewportDuration() { return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 220 }
const LinkAgentNode = memo(function LinkAgentNode({ id, data, selected }: NodeProps<Node<AgentNodeData>>) {
  const updateInternals = useUpdateNodeInternals()
  // React Flow must remeasure handles as a link changes the circle's size.
  useEffect(() => { updateInternals(id) }, [id, data.diameter, updateInternals])
  const [hovered, setHovered] = useState(false)
  const tone = data.status === 'busy' ? ' is-busy' : data.status === 'unavailable' ? ' is-unavailable' : ''
  // #1047 — one ring per circle: the slow gradient for the agent you picked, else a comet while it
  // answers. The card that opens on selection still says it is answering.
  const ring = selected ? 'select' : data.status === 'busy' ? 'busy' : null
  // #1031 — the circle carries the engine and the state; the card on hover or selection says the rest.
  return <div className={`agent-link-node${tone}${selected ? ' is-selected' : ''}`}
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
    {ring && <span className={`agent-link-node__aurora is-${ring}`} aria-hidden="true">
      <span className="agent-link-node__aurora-glow"><span className="agent-link-node__aurora-arc" /></span>
      <span className="agent-link-node__aurora-arc" />
    </span>}
    <span className="agent-link-node__icon" aria-hidden="true"><EngineGlyph engine={data.engine ?? undefined} size={Math.round(data.diameter / 2)} /></span>
    <span className="agent-link-node__name">{data.name}</span>
    {data.alert && <span className={`agent-link-alert is-${data.alert}`} aria-hidden="true">
      {data.alert === 'issue' ? <CircleAlert strokeWidth={2.5} /> : data.alert === 'waiting' ? <Clock3 strokeWidth={2.5} /> : null}
    </span>}
    {data.queued > 0 && <span className="agent-link-queue" aria-hidden="true">{data.queued}</span>}
    {/* #1077 — top left, the one free spot on the circle; it shows on hover, selection or focus. */}
    {data.onOpenSettings && <button type="button" className="agent-link-settings nodrag nopan" aria-label={data.settingsLabel} title={data.settingsLabel}
      onClick={event => { event.stopPropagation(); data.onOpenSettings!(id) }}><Settings aria-hidden="true" /></button>}
    <NodeToolbar isVisible={hovered || selected} position={Position.Top} offset={10}>
      <div className="agent-link-card nodrag nopan" data-testid={`agent-link-card-${id}`}>
        <span className="agent-link-card__name">{data.name}</span>
        {data.engine && <span className="agent-link-card__meta">{data.engine}</span>}
        {data.statusText && <span>
          {data.room && data.onOpenRoom
            ? <button type="button" className="agent-link-card__room" onClick={event => { event.stopPropagation(); data.onOpenRoom!(data.room!.id) }}>{data.statusText}</button>
            : data.statusText}
        </span>}
        {data.alertLines.map(line => {
          const open = line.href && data.onOpenHref ? () => data.onOpenHref!(line.href!)
            : line.roomId && data.onOpenRoom ? () => data.onOpenRoom!(line.roomId!) : null
          return <span key={line.key} className={`agent-link-card__alert is-${line.kind}`}>
            {open ? <button type="button" className="agent-link-card__room" onClick={event => { event.stopPropagation(); open() }}>{line.text}</button> : line.text}
          </span>
        })}
      </div>
    </NodeToolbar>
    <Handle type="target" position={Position.Left} isConnectableStart={false} />
    <Handle type="source" position={Position.Right} isConnectableEnd={false} />
  </div>
})
// A drop anywhere on a card links to it, not only within reach of its small port.
function nodeIdAt(event: MouseEvent | TouchEvent) {
  const point = 'changedTouches' in event ? event.changedTouches[0] : event
  if (!point) return null
  return document.elementFromPoint(point.clientX, point.clientY)?.closest('.react-flow__node')?.getAttribute('data-id') ?? null
}
const LinkEdge = memo(function LinkEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, style, data }: EdgeProps) {
  // A stronger curve keeps the run into each card level instead of hooking at the end.
  const [bezier, midX, midY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.5 })
  // A return connection uses a separate lane, keeping both arrows readable.
  const y = Math.max(sourceY, targetY) + 64
  const back = sourceX > targetX
  const path = back
    ? `M ${sourceX} ${sourceY} C ${sourceX + 48} ${sourceY}, ${sourceX + 48} ${y}, ${sourceX} ${y} L ${targetX - 24} ${y} C ${targetX - 48} ${y}, ${targetX - 48} ${targetY}, ${targetX} ${targetY}`
    : bezier
  const [x, badgeY] = back ? [(sourceX + targetX) / 2, y] : [midX, midY]
  return <>
    <BaseEdge id={id} path={path} style={style} interactionWidth={28} />
    {/* #1047 — a question running now carries the answering dots halfway along its line. */}
    {data?.live === true && <g className="agent-link-edge-busy" transform={`translate(${x} ${badgeY})`} aria-hidden="true">
      <rect x={-12} y={-7} width={24} height={14} rx={7} />
      <circle cx={-5} r={1.7} /><circle r={1.7} /><circle cx={5} r={1.7} />
    </g>}
  </>
})
// Reserve room for the top-right tools, the bottom-left zoom controls and the last row's names.
// #1067 — the top clears the floating tools however many rows they wrap to.
const fitViewOptions = (toolbar: HTMLElement | null) => ({
  padding: { top: `${Math.max(64, (toolbar?.offsetHeight ?? 0) + 32)}px`, bottom: '64px', left: '64px', right: '24px' }, maxZoom: 1,
} as const)
const nodeTypes: NodeTypes = { agent: LinkAgentNode }
const edgeTypes: EdgeTypes = { link: LinkEdge }

type Translate = ReturnType<typeof useLocale>['t']
/** COL-20 — the card lists every alert, each opening its room or item. */
function alertLinesFor(alerts: AgentAlerts, room: (id: string) => string, t: Translate): AlertLine[] {
  const lines: AlertLine[] = []
  const more = (key: string, kind: AlertLine['kind'], shown: number, total: number) => {
    if (total > shown) lines.push({ key: `${key}:more`, kind, text: t('agentLinks.alert.more', { count: total - shown }) })
  }
  for (const id of alerts.failed_rooms.slice(0, CARD_ROOMS)) lines.push({ key: `failed:${id}`, kind: 'issue', text: t('agentLinks.alert.failedRoom', { room: room(id) }), roomId: id })
  more('failed', 'issue', Math.min(CARD_ROOMS, alerts.failed_rooms.length), alerts.failed_rooms.length)
  for (const item of alerts.waiting) lines.push({ key: `wait:${item.id}`, kind: 'waiting', text: t('agentLinks.alert.waitingItem', { title: item.title }), roomId: item.room_id, href: item.href })
  more('wait', 'waiting', alerts.waiting.length, alerts.waiting_count)
  for (const id of alerts.unread_rooms.slice(0, CARD_ROOMS)) lines.push({ key: `unread:${id}`, kind: 'unread', text: t('agentLinks.alert.unreadRoom', { room: room(id) }), roomId: id })
  more('unread', 'unread', Math.min(CARD_ROOMS, alerts.unread_rooms.length), alerts.unread_rooms.length)
  if (alerts.queued_tasks > 0) lines.push({ key: 'queued', kind: 'queued', text: t('agentLinks.alert.queued', { count: alerts.queued_tasks }) })
  return lines
}
function CanvasInner({ agents, links, userId, selection, onSelect, onConnect, activity, activeEdges, roomName, onOpenRoom, alerts, onOpenHref, onOpenSettings, focusAgent, summary, leadingActions, actions }: Props) {
  const { t } = useLocale()
  const rf = useReactFlow()
  const { view, savePosition, saveViewport, reset } = useAgentLinkView(userId)
  const initialView = useRef(view)
  const initialized = useNodesInitialized()
  const restored = useRef(false)
  const canvasWidth = useStore(state => state.width)
  const canvasHeight = useStore(state => state.height)
  const previousSize = useRef({ width: 0, height: 0 })
  const toolbarRef = useRef<HTMLDivElement>(null)
  const fitOptions = useCallback(() => fitViewOptions(toolbarRef.current), [])
  const selectionRef = useRef(selection)
  selectionRef.current = selection
  const select = useCallback((next: LinkSelection) => { selectionRef.current = next; onSelect(next) }, [onSelect])
  const counts = useMemo(() => outgoingCounts(agents, links), [agents, links])
  const positions = useMemo(() => layoutAgentPositions(agents, links), [agents, links])
  const unlinked = useMemo(() => unlinkedAgentIds(agents, links), [agents, links])
  const [localNodes, setLocalNodes] = useNodesState<Node<AgentNodeData>>([])
  useEffect(() => {
    setLocalNodes(previous => {
      const old = new Map(previous.map(node => [node.id, node]))
      return agents.map(a => {
        const now = activity?.get(a.id) ?? IDLE
        const existing = old.get(a.id), diameter = agentNodeDiameter(counts.get(a.id) ?? 0)
        const firstRoom = now.roomIds[0]
        const label = firstRoom ? `#${roomName?.(firstRoom) ?? t('agentLinks.someRoom')}` : ''
        const statusText = now.state === 'busy'
          ? (now.roomIds.length > 1 ? t('agentLinks.busyInMany', { room: label, count: now.roomIds.length - 1 }) : t('agentLinks.busyIn', { room: label }))
          : now.state === 'unavailable'
            ? t(UNAVAILABLE_KEYS[now.unavailableCode ?? ''] ?? 'agentLinks.unavailable.offline')
            : null
        // COL-20 — an agent that cannot answer shows its outline only, no badges.
        const mine = now.state === 'unavailable' ? undefined : alerts?.get(a.id)
        const alertLines = mine ? alertLinesFor(mine, id => `#${roomName?.(id) ?? t('agentLinks.someRoom')}`, t) : []
        return { ...existing, id: a.id, type: 'agent', position: existing?.position ?? initialView.current.positions[a.id] ?? positions.get(a.id)!,
          style: { width: diameter, height: diameter }, data: { name: a.name, engine: a.engine ?? null, diameter, status: now.state, statusText,
            room: firstRoom ? { id: firstRoom, label } : null, onOpenRoom,
            alert: topAlert(mine), queued: mine?.queued_tasks ?? 0, alertLines, onOpenHref,
            onOpenSettings, settingsLabel: t('agentLinks.agentSettings', { name: a.name }) } }
      })
    })
  }, [agents, counts, positions, setLocalNodes, activity, roomName, onOpenRoom, alerts, onOpenHref, onOpenSettings, t])
  useEffect(() => {
    if (!initialized || restored.current) return
    restored.current = true
    if (initialView.current.viewport) void rf.setViewport(initialView.current.viewport)
    else void rf.fitView(fitOptions())
  }, [initialized, rf, fitOptions])
  useEffect(() => {
    const previous = previousSize.current
    previousSize.current = { width: canvasWidth, height: canvasHeight }
    // Details shrink the map horizontally on desktop and vertically on mobile.
    // Initial dimensions must not overwrite a restored user viewport.
    // #1067 — a closing panel only grows the map; nothing went out of view, so keep the zoom.
    if (previous.width > 0 && previous.height > 0 && restored.current
      && (canvasWidth < previous.width || canvasHeight < previous.height)) {
      // #1047 — on desktop, picking an agent reopens the side panel; keep the zoom and only
      // pan when the picked circle would sit outside the map. On mobile the details stack
      // below and take height, so the map still refits there to keep every agent in view.
      const picked = selectionRef.current
      if (picked?.kind === 'agent' && previous.height === canvasHeight) {
        const node = rf.getInternalNode(picked.id)
        if (!node) return
        const { x, y, zoom } = rf.getViewport(), at = node.internals.positionAbsolute
        const left = at.x * zoom + x, top = at.y * zoom + y
        const right = left + (node.measured.width ?? 0) * zoom, bottom = top + (node.measured.height ?? 0) * zoom
        if (left < 0 || top < 0 || right > canvasWidth || bottom > canvasHeight) {
          void rf.fitView({ nodes: [{ id: picked.id }], minZoom: zoom, maxZoom: zoom, duration: viewportDuration() })
        }
        return
      }
      void rf.fitView(fitOptions())
    }
  }, [canvasWidth, canvasHeight, rf, fitOptions])
  useEffect(() => {
    if (!focusAgent || !rf.getNode(focusAgent.id)) return
    // Pan only: keep the zoom the person chose.
    const zoom = rf.getZoom()
    void rf.fitView({ nodes: [{ id: focusAgent.id }], minZoom: zoom, maxZoom: zoom, duration: viewportDuration() })
  }, [focusAgent, rf])
  // #1065 — follows the unlinked agents where they are now, so a new link takes one out.
  const frame = useMemo(() => unlinkedFrame(localNodes, unlinked), [localNodes, unlinked])
  // #1069 — dragging the box carries every unlinked agent the same distance; the box follows them.
  const groupDrag = useRef<{ x: number; y: number; moved: boolean; from: Map<string, { x: number; y: number }> } | null>(null)
  const groupMove = useCallback((event: ReactPointerEvent) => {
    const drag = groupDrag.current
    if (!drag) return
    const zoom = rf.getZoom(), dx = (event.clientX - drag.x) / zoom, dy = (event.clientY - drag.y) / zoom
    drag.moved = drag.moved || dx !== 0 || dy !== 0
    setLocalNodes(nodes => nodes.map(node => {
      const from = drag.from.get(node.id)
      return from ? { ...node, position: { x: from.x + dx, y: from.y + dy } } : node
    }))
    return { dx, dy }
  }, [rf, setLocalNodes])
  const groupStart = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    groupDrag.current = { x: event.clientX, y: event.clientY, moved: false,
      from: new Map(localNodes.filter(node => unlinked.has(node.id)).map(node => [node.id, node.position])) }
  }, [localNodes, unlinked])
  const groupEnd = useCallback((event: ReactPointerEvent) => {
    const drag = groupDrag.current, delta = groupMove(event)
    groupDrag.current = null
    if (!drag?.moved || !delta) return
    for (const [id, from] of drag.from) savePosition(id, { x: from.x + delta.dx, y: from.y + delta.dy })
  }, [groupMove, savePosition])
  const reach = useMemo(() => selection?.kind === 'agent' ? reachableFrom(selection.id, links) : null, [selection, links])
  const names = useMemo(() => new Map(agents.map(a => [a.id, a.name])), [agents])
  const nodes = useMemo(() => localNodes.map(node => {
    return { ...node, selected: selection?.kind === 'agent' && selection.id === node.id,
      // The state moved off the circle into its card, so the accessible name keeps it.
      ariaLabel: [t('agentLinks.agentNode', { name: node.data.name }), node.data.statusText,
        node.data.alert && t(ALERT_LABELS[node.data.alert]),
        node.data.queued > 0 && t('agentLinks.alert.queued', { count: node.data.queued })].filter(Boolean).join(', ') }
  }), [localNodes, selection, t])
  const edges = useMemo<Edge[]>(() => {
    const running = new Set((activeEdges ?? []).map(e => `${e.from_agent_id}>${e.to_agent_id}`))
    const ids = new Set(agents.map(a => a.id))
    // #1035 — no arrowheads: a link always leaves the asker's right port and
    // enters the answerer's left port, so the side it meets tells its direction.
    const linked = links.map(l => {
      const emphasized = selection?.kind === 'link' && selection.id === l.id || !!reach?.links.has(l.id)
      const live = running.delete(`${l.from_agent_id}>${l.to_agent_id}`)
      // #1047 — teal belongs to a question running now; the selected agent's paths are drawn in ink.
      const color = live ? 'var(--color-brand-text)' : emphasized ? 'var(--color-foreground)' : 'var(--color-foreground-subtle)'
      // COL-19 — only a question running now flows; a resting link is a still line.
      return { id: l.id, source: l.from_agent_id, target: l.to_agent_id, type: 'link', animated: live, data: { live },
        selected: selection?.kind === 'link' && selection.id === l.id, focusable: true,
        ariaLabel: t(live ? 'agentLinks.linkLabelActive' : 'agentLinks.linkLabel', { from: names.get(l.from_agent_id) ?? '?', to: names.get(l.to_agent_id) ?? '?' }),
        className: [emphasized && 'is-emphasized', live && 'is-active', selection && !emphasized && !live && 'is-dimmed'].filter(Boolean).join(' ') || undefined,
        style: { stroke: color } }
    })
    // A question between room members needs no link; draw it dashed while it runs.
    const unlinked = [...running].map(key => key.split('>')).filter(([from, to]) => ids.has(from) && ids.has(to)).map(([from, to]) => ({
      id: `activity:${from}>${to}`, source: from, target: to, type: 'link', animated: true, data: { live: true },
      selectable: false, focusable: false, className: 'is-activity',
      style: { stroke: 'var(--color-brand-text)', strokeDasharray: '3 4' } }))
    return [...linked, ...unlinked]
  }, [agents, links, activeEdges, selection, reach, names, t])
  const onNodesChange = useCallback((changes: NodeChange<Node<AgentNodeData>>[]) => {
    const rest: NodeChange<Node<AgentNodeData>>[] = []
    for (const change of changes) {
      if (change.type !== 'select') rest.push(change)
      else if (change.selected) select({ kind: 'agent', id: change.id })
      else if (selectionRef.current?.kind === 'agent' && selectionRef.current.id === change.id) select(null)
    }
    if (rest.length) setLocalNodes(nodes => applyNodeChanges(rest, nodes))
  }, [select, setLocalNodes])
  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    for (const change of changes) if (change.type === 'select') {
      if (change.selected) select({ kind: 'link', id: change.id })
      else if (selectionRef.current?.kind === 'link' && selectionRef.current.id === change.id) select(null)
    }
  }, [select])
  const canLink = useCallback((from: string, to: string) => from !== to && !links.some(l => l.from_agent_id === from && l.to_agent_id === to), [links])
  const isValidConnection = useCallback((connection: Connection | Edge) => canLink(connection.source, connection.target), [canLink])
  const onConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    // A valid drop on a port already went through onConnect.
    if (state.isValid || !state.fromNode) return
    const to = nodeIdAt(event)
    if (to && canLink(state.fromNode.id, to)) onConnect(state.fromNode.id, to)
  }, [canLink, onConnect])
  const rearrange = useCallback(() => {
    reset()
    setLocalNodes(nodes => nodes.map(node => ({ ...node, position: positions.get(node.id) ?? node.position })))
    for (const [id, pos] of positions) savePosition(id, pos)
    requestAnimationFrame(() => { void rf.fitView({ ...fitOptions(), duration: viewportDuration() }) })
  }, [reset, positions, savePosition, rf, setLocalNodes, fitOptions])
  return <div className="agent-links-root relative h-full w-full" role="application" aria-label={t('agentLinks.canvasLabel')} onKeyDown={e => { if (e.key === 'Escape') select(null) }}>
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
      onConnect={c => { if (c.source && c.target) onConnect(c.source, c.target) }} onConnectEnd={onConnectEnd} isValidConnection={isValidConnection}
      onNodeDragStop={(_, node) => savePosition(node.id, node.position)}
      onMoveEnd={(_, viewport) => { if (restored.current) saveViewport(viewport) }}
      onPaneClick={() => select(null)} deleteKeyCode={null} connectionRadius={32}
      connectionLineStyle={{ stroke: 'var(--color-brand-text)', strokeWidth: 1.5 }}
      minZoom={0.3} maxZoom={2} proOptions={{ hideAttribution: true }}>
      <Background color="var(--color-border-strong)" gap={20} size={1.25} />
      {frame && <ViewportPortal>
        <div className="agent-links-unlinked nopan" data-testid="agent-links-unlinked" aria-hidden="true"
          onPointerDown={groupStart} onPointerMove={groupMove} onPointerUp={groupEnd} onPointerCancel={groupEnd}
          style={{ transform: `translate(${frame.x}px, ${frame.y}px)`, width: frame.width, height: frame.height }}>
          <span className="agent-links-unlinked__label">{t('agentLinks.unlinkedGroup', { count: frame.count })}</span>
        </div>
      </ViewportPortal>}
      <Controls showInteractive={false} showFitView={false} />
    </ReactFlow>
    {/* Only the two groups take the pointer, so the strip between them still pans the map. */}
    <div ref={toolbarRef} className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-start justify-between gap-2">
      <div className="pointer-events-auto">{summary}</div>
      <div className="pointer-events-auto ml-auto flex flex-wrap justify-end gap-2">
        {leadingActions}
        <Button variant="outline" size="sm" onClick={rearrange} title={t('agentLinks.rearrangeHint')}><LayoutGrid />{t('agentLinks.rearrange')}</Button>
        <Button variant="outline" size="icon" onClick={() => void rf.fitView({ ...fitOptions(), duration: viewportDuration() })} aria-label={t('agentLinks.fitView')} title={t('agentLinks.fitView')}><Maximize2 /></Button>
        {actions}
      </div>
    </div>
  </div>
}
export default function AgentLinksCanvas(props: Props) {
  return <ReactFlowProvider><CanvasInner {...props} /></ReactFlowProvider>
}
