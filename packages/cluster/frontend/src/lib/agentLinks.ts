/**
 * Agent links (#1006) — global, one-directional "A may ask B" edges.
 *
 * Agents use their peers' public descriptions to decide when to ask.
 * The REST surface is
 * ``/api/v1/agent-links``; any signed-in user may edit it for now.
 *
 * The graph helpers below are pure so the relationship map's
 * reachability highlight and cycle warning can be unit-tested without
 * a canvas.
 */
import dagre from 'dagre'
import { radialCenters } from './radialAgentLayout'
import { apiFetch } from '@/lib/api'
import { deriveAgentOnline } from '@/lib/agent-liveness'

export interface AgentLink {
  id: string
  from_agent_id: string
  to_agent_id: string
  created_at: string
  updated_at: string
}

export interface LinkAgent {
  id: string
  name: string
  description: string | null
  actual_state: string
  /** #1023 — why it cannot answer, worded by the UI; null when fine. */
  unavailable_code?: string | null
  /** #1031 — drawn as the engine's logo. */
  engine?: string | null
}

export interface AgentLinkGraph {
  agents: LinkAgent[]
  links: AgentLink[]
}

/** A failed request with the HTTP status and the server's ``detail``. */
export class AgentLinkError extends Error {
  status: number
  detail: string | null
  constructor(status: number, detail: string | null) {
    super(detail ?? String(status))
    this.status = status
    this.detail = detail
  }
}

async function failure(response: Response): Promise<AgentLinkError> {
  const body = await response.json().catch(() => null) as { detail?: unknown } | null
  // FastAPI 422 bodies carry a list of validation errors, not a string.
  const detail = typeof body?.detail === 'string' ? body.detail : null
  return new AgentLinkError(response.status, detail)
}

export async function fetchAgentLinkGraph(signal?: AbortSignal): Promise<AgentLinkGraph> {
  const response = await apiFetch('/api/v1/agent-links', { signal })
  if (!response.ok) throw await failure(response)
  const body = await response.json() as Partial<AgentLinkGraph> | null
  return {
    agents: Array.isArray(body?.agents) ? body.agents : [],
    links: Array.isArray(body?.links) ? body.links : [],
  }
}

export async function createAgentLink(input: {
  from_agent_id: string
  to_agent_id: string
}): Promise<AgentLink> {
  const response = await apiFetch('/api/v1/agent-links', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  if (!response.ok) throw await failure(response)
  return response.json()
}

export async function deleteAgentLink(id: string): Promise<void> {
  const response = await apiFetch(`/api/v1/agent-links/${id}`, { method: 'DELETE' })
  // Already gone counts as deleted.
  if (!response.ok && response.status !== 404) throw await failure(response)
}

/**
 * Agents (and the links between them) that could become involved when
 * someone talks to ``startId``: everything reachable by following links
 * forward. The start agent itself is included.
 */
export function reachableFrom(
  startId: string,
  links: readonly AgentLink[],
): { agents: Set<string>; links: Set<string> } {
  const outgoing = new Map<string, AgentLink[]>()
  for (const link of links) {
    const list = outgoing.get(link.from_agent_id)
    if (list) list.push(link)
    else outgoing.set(link.from_agent_id, [link])
  }
  const agents = new Set<string>([startId])
  const used = new Set<string>()
  const queue = [startId]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const link of outgoing.get(current) ?? []) {
      used.add(link.id)
      if (!agents.has(link.to_agent_id)) {
        agents.add(link.to_agent_id)
        queue.push(link.to_agent_id)
      }
    }
  }
  return { agents, links: used }
}

/**
 * Directed cycles in the link graph, one entry per strongly connected
 * component with more than one agent (self-links are refused by the
 * server). Each entry is an agent-id path that starts and returns to
 * its first agent, e.g. ``[A, B, C]`` for A→B→C→A. A component with
 * several interleaved loops is reported once, through one of them, so
 * the warning stays short.
 *
 * Tarjan's algorithm keeps this linear in agents + links.
 */
export function findCycles(links: readonly AgentLink[]): string[][] {
  const outgoing = new Map<string, string[]>()
  const nodes = new Set<string>()
  for (const link of links) {
    nodes.add(link.from_agent_id)
    nodes.add(link.to_agent_id)
    const list = outgoing.get(link.from_agent_id)
    if (list) list.push(link.to_agent_id)
    else outgoing.set(link.from_agent_id, [link.to_agent_id])
  }

  let counter = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const components: string[][] = []

  // Iterative DFS so a long chain cannot overflow the call stack.
  for (const root of [...nodes].sort()) {
    if (index.has(root)) continue
    const work: { node: string; next: number }[] = [{ node: root, next: 0 }]
    index.set(root, counter); low.set(root, counter); counter += 1
    stack.push(root); onStack.add(root)
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const targets = outgoing.get(frame.node) ?? []
      if (frame.next < targets.length) {
        const target = targets[frame.next++]
        if (!index.has(target)) {
          index.set(target, counter); low.set(target, counter); counter += 1
          stack.push(target); onStack.add(target)
          work.push({ node: target, next: 0 })
        } else if (onStack.has(target)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(target)!))
        }
        continue
      }
      work.pop()
      if (work.length > 0) {
        const parent = work[work.length - 1].node
        low.set(parent, Math.min(low.get(parent)!, low.get(frame.node)!))
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = []
        let member: string
        do {
          member = stack.pop()!
          onStack.delete(member)
          component.push(member)
        } while (member !== frame.node)
        if (component.length > 1) components.push(component)
      }
    }
  }

  return components.map(component => cycleThrough(component, outgoing))
}

/** One concrete loop inside a strongly connected component. */
function cycleThrough(component: string[], outgoing: Map<string, string[]>): string[] {
  const members = new Set(component)
  const start = [...component].sort()[0]
  // BFS back to ``start`` inside the component gives the shortest loop.
  const previous = new Map<string, string>()
  const queue = [start]
  const seen = new Set([start])
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const target of outgoing.get(current) ?? []) {
      if (!members.has(target)) continue
      if (target === start) {
        const path = [current]
        while (path[0] !== start) path.unshift(previous.get(path[0])!)
        return path
      }
      if (!seen.has(target)) {
        seen.add(target)
        previous.set(target, current)
        queue.push(target)
      }
    }
  }
  return [start]
}

/** Diameter in graph pixels. Each additional direct peer has less visual weight. */
const MIN_DIAMETER = 40
export const MAX_AGENT_DIAMETER = 72

export function agentNodeDiameter(outgoingCount: number) {
  const fraction = 1 - Math.exp(-Math.max(0, outgoingCount) / 9)
  return Math.round(MIN_DIAMETER + (MAX_AGENT_DIAMETER - MIN_DIAMETER) * fraction)
}

/** React Flow positions refer to the top left, but resizing should keep the centre still. */
export function resizeAroundCenter(position: { x: number; y: number }, previous: number, next: number) {
  const shift = (previous - next) / 2
  return shift ? { x: position.x + shift, y: position.y + shift } : position
}

/** The name sits under the circle: at most this wide and two lines tall. */
export const AGENT_NAME_WIDTH = 124
export const AGENT_NAME_HEIGHT = 40

/** Space the layout reserves for a circle and the name under it. */
export function agentNodeBox(outgoingCount: number) {
  const d = agentNodeDiameter(outgoingCount)
  return { width: Math.max(d, AGENT_NAME_WIDTH), height: d + AGENT_NAME_HEIGHT }
}

/** Distinct agents each agent may ask, counting only links between listed agents. */
export function outgoingCounts(agents: readonly Pick<LinkAgent, 'id'>[], links: readonly AgentLink[]) {
  const ids = new Set(agents.map(a => a.id)), targets = new Map<string, Set<string>>()
  for (const l of links) if (l.from_agent_id !== l.to_agent_id && ids.has(l.from_agent_id) && ids.has(l.to_agent_id)) {
    const set = targets.get(l.from_agent_id) ?? new Set<string>()
    set.add(l.to_agent_id); targets.set(l.from_agent_id, set)
  }
  return new Map([...targets].map(([id, set]) => [id, set.size]))
}

/** #1065 — agents with no link either way among the listed agents. */
export function unlinkedAgentIds(agents: readonly Pick<LinkAgent, 'id'>[], links: readonly AgentLink[]) {
  const ids = new Set(agents.map(a => a.id)), linked = new Set<string>()
  for (const l of links) if (ids.has(l.from_agent_id) && ids.has(l.to_agent_id)) { linked.add(l.from_agent_id); linked.add(l.to_agent_id) }
  return new Set([...ids].filter(id => !linked.has(id)))
}

const LAYOUT_MARGIN = 32
const GRID_GAP = 24
/** Room inside the unlinked frame: its padding and the label above the first row. */
const FRAME_PADDING = 16
const FRAME_LABEL = 28

/** A routing lane through the gap between two rows of a large peer group. */
export interface PeerLane {
  startX: number
  y: number
  targetX: number
  targetY: number
}

// Bundle only terminal peers with a single parent. Every shared, cyclic or
// delegating agent keeps its own rank in the directional graph.
function leafGroups(agents: readonly Pick<LinkAgent, 'id'>[], links: readonly AgentLink[], counts: Map<string, number>) {
  const ids = new Set(agents.map(agent => agent.id))
  const parents = new Map<string, Set<string>>()
  for (const { from_agent_id: from, to_agent_id: to } of links) {
    if (counts.has(to) || !ids.has(from) || !ids.has(to)) continue
    if (!parents.has(to)) parents.set(to, new Set())
    parents.get(to)!.add(from)
  }
  const groups = new Map<string, string[]>()
  for (const { id } of agents) {
    const sources = parents.get(id)
    if (sources?.size !== 1) continue
    const [source] = sources
    if (!groups.has(source)) groups.set(source, [])
    groups.get(source)!.push(id)
  }
  return [...groups.values()].filter(ids => ids.length > 8)
}

const PEER_COLUMN = AGENT_NAME_WIDTH + 52
const PEER_ROW = agentNodeBox(0).height + GRID_GAP

function leafGrid(ids: string[]) {
  // Even row count leaves a clear horizontal channel through the middle.
  const rows = 2 * Math.ceil(Math.sqrt(ids.length * 1.5) / 2)
  const columns = Math.ceil(ids.length / rows)
  return { ids, rows, columns, width: columns * PEER_COLUMN, height: rows * PEER_ROW }
}

/**
 * Linked agents radiate from hubs or run left to right. #1065 — unlinked
 * agents sit in a grid under them instead of stacking in the first column.
 * Positions are each circle's top-left corner.
 */
export function layoutAgentMap(agents: readonly Pick<LinkAgent, 'id'>[], links: readonly AgentLink[], layout: 'layered' | 'radial' | 'radial-portrait' = 'layered') {
  const counts = outgoingCounts(agents, links), unlinked = unlinkedAgentIds(agents, links)
  const at = new Map<string, { x: number; y: number }>()
  const lanes = new Map<string, PeerLane>()
  let width = 0, bottom = 0
  if (layout !== 'layered' && unlinked.size < agents.length) {
    const connected = agents.map(a => a.id).filter(id => !unlinked.has(id))
    const centers = radialCenters(connected, links, counts, layout === 'radial-portrait')
    const top = Math.min(...[...centers.values()].map(center => center.y))
    for (const [id, center] of centers) {
      const diameter = agentNodeDiameter(counts.get(id) ?? 0)
      const x = center.x + LAYOUT_MARGIN + AGENT_NAME_WIDTH / 2
      const y = center.y - top + LAYOUT_MARGIN + MAX_AGENT_DIAMETER / 2
      at.set(id, resizeAroundCenter({ x, y }, 0, diameter))
      width = Math.max(width, x + AGENT_NAME_WIDTH / 2 + LAYOUT_MARGIN)
      bottom = Math.max(bottom, y + diameter / 2 + AGENT_NAME_HEIGHT)
    }
  } else if (unlinked.size < agents.length) {
    const graph = new dagre.graphlib.Graph()
    graph.setGraph({ rankdir: 'LR', nodesep: 48, ranksep: 96, marginx: LAYOUT_MARGIN, marginy: LAYOUT_MARGIN })
    graph.setDefaultEdgeLabel(() => ({}))
    // Reserve a single Dagre box for a grid, using its first agent as the representative.
    const grids = new Map(leafGroups(agents, links, counts).map(ids => [ids[0], leafGrid(ids)]))
    const grouped = new Set([...grids.values()].flatMap(grid => grid.ids.slice(1)))
    for (const { id } of agents) {
      if (unlinked.has(id) || grouped.has(id)) continue
      const grid = grids.get(id)
      graph.setNode(id, grid ? { width: grid.width, height: grid.height } : agentNodeBox(counts.get(id) ?? 0))
    }
    for (const l of links) if (graph.hasNode(l.from_agent_id) && graph.hasNode(l.to_agent_id)) graph.setEdge(l.from_agent_id, l.to_agent_id)
    dagre.layout(graph)
    for (const id of graph.nodes()) {
      const n = counts.get(id) ?? 0, box = graph.node(id), grid = grids.get(id)
      if (grid) {
        const left = box.x - grid.width / 2
        grid.ids.forEach((peer, i) => {
          const column = i % grid.columns
          const row = Math.floor(i / grid.columns)
          const x = left + (column + 0.5) * PEER_COLUMN
          const y = box.y + (row + 0.5 - grid.rows / 2) * PEER_ROW - AGENT_NAME_HEIGHT / 2
          const radius = agentNodeDiameter(0) / 2
          at.set(peer, { x: x - radius, y: y - radius })
          lanes.set(peer, { startX: left, y: box.y, targetX: x - radius, targetY: y })
        })
        bottom = Math.max(bottom, box.y + grid.height / 2)
        continue
      }
      const size = agentNodeBox(n)
      at.set(id, { x: box.x - agentNodeDiameter(n) / 2, y: box.y - size.height / 2 })
      bottom = Math.max(bottom, box.y + size.height / 2)
    }
    width = graph.graph().width ?? 0
  }
  const rest = agents.filter(a => unlinked.has(a.id))
  if (!rest.length) return { positions: at, lanes }
  const box = agentNodeBox(0), d = agentNodeDiameter(0)
  const cellWidth = box.width + GRID_GAP, cellHeight = box.height + GRID_GAP
  const columns = Math.min(rest.length, at.size
    ? Math.max(3, Math.floor((width - 2 * LAYOUT_MARGIN + GRID_GAP) / cellWidth))
    : Math.ceil(Math.sqrt(rest.length)))
  const top = at.size ? bottom + LAYOUT_MARGIN + FRAME_LABEL + FRAME_PADDING : LAYOUT_MARGIN
  rest.forEach((a, i) => at.set(a.id, {
    x: LAYOUT_MARGIN + (i % columns) * cellWidth + (box.width - d) / 2,
    y: top + Math.floor(i / columns) * cellHeight,
  }))
  return { positions: at, lanes }
}

/**
 * #1065 — the box drawn behind the unlinked agents where they are now, so
 * an agent that gets a link leaves it. Only drawn beside linked agents.
 */
export function unlinkedFrame(nodes: readonly { id: string; position: { x: number; y: number } }[], unlinked: ReadonlySet<string>) {
  const inside = nodes.filter(n => unlinked.has(n.id))
  if (!inside.length || inside.length === nodes.length) return null
  const box = agentNodeBox(0), d = agentNodeDiameter(0)
  const left = Math.min(...inside.map(n => n.position.x + d / 2 - box.width / 2)) - FRAME_PADDING
  const right = Math.max(...inside.map(n => n.position.x + d / 2 + box.width / 2)) + FRAME_PADDING
  const top = Math.min(...inside.map(n => n.position.y)) - FRAME_PADDING - FRAME_LABEL
  const bottom = Math.max(...inside.map(n => n.position.y + box.height)) + FRAME_PADDING
  return { x: left, y: top, width: right - left, height: bottom - top, count: inside.length }
}

/** #1023 — an agent-to-agent question running now in a room the person can open. */
export interface ActivePeerEdge {
  chain_id: string
  room_id: string
  from_agent_id: string
  to_agent_id: string
}

export async function fetchActivePeerEdges(signal?: AbortSignal): Promise<ActivePeerEdge[]> {
  const response = await apiFetch('/api/v1/peer-chains/active', { signal })
  if (!response.ok) throw await failure(response)
  const body = await response.json() as { edges?: unknown } | null
  return Array.isArray(body?.edges) ? body.edges as ActivePeerEdge[] : []
}

/** #1032 — something waiting on a person that an agent asked for. */
export interface AgentWaitingItem {
  kind: 'workspace_action' | 'approval' | 'question'
  id: string
  /** For a workspace action: the name of what it acts on. */
  title: string
  /** Which workspace action it is; absent for the other kinds. */
  action?: string
  room_id: string | null
  href: string | null
}

/** #1032 — what needs the person, per agent, across the rooms they can open. */
export interface AgentAlerts {
  agent_id: string
  failed_rooms: string[]
  waiting: AgentWaitingItem[]
  waiting_count: number
  unread_rooms: string[]
  queued_tasks: number
}

export async function fetchAgentAlerts(signal?: AbortSignal): Promise<AgentAlerts[]> {
  const response = await apiFetch('/api/v1/agent-links/alerts', { signal })
  if (!response.ok) throw await failure(response)
  const body = await response.json() as { agents?: unknown } | null
  return Array.isArray(body?.agents) ? body.agents as AgentAlerts[] : []
}

export type AgentAlertKind = 'issue' | 'waiting' | 'unread'

/** The one alert the circle shows: a problem, then a request waiting on you, then an unread answer. */
export function topAlert(alerts: AgentAlerts | undefined): AgentAlertKind | null {
  if (!alerts) return null
  if (alerts.failed_rooms.length > 0) return 'issue'
  if (alerts.waiting_count > 0) return 'waiting'
  if (alerts.unread_rooms.length > 0) return 'unread'
  return null
}

export interface AgentActivity {
  state: 'busy' | 'idle' | 'unavailable'
  /** Rooms it is answering in; empty unless busy. */
  roomIds: string[]
  unavailableCode: string | null
}

/**
 * COL-19 — what the overview shows on an agent's card. An agent that cannot
 * answer reads as such even while a stale turn lingers in one of its rooms.
 */
export function agentActivity(agent: LinkAgent, answeringIn: readonly string[]): AgentActivity {
  const code = agent.unavailable_code ?? null
  if (code || !deriveAgentOnline(agent.actual_state)) {
    return { state: 'unavailable', roomIds: [], unavailableCode: code }
  }
  if (answeringIn.length > 0) return { state: 'busy', roomIds: [...answeringIn], unavailableCode: null }
  return { state: 'idle', roomIds: [], unavailableCode: null }
}
