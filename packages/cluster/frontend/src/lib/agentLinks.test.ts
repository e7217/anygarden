import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentLinkError, agentActivity, createAgentLink, deleteAgentLink, fetchActivePeerEdges, fetchAgentAlerts, fetchAgentLinkGraph, topAlert, findCycles, reachableFrom, agentNodeDiameter, agentNodeBox, outgoingCounts, resizeAroundCenter, layoutAgentMap, unlinkedAgentIds, unlinkedFrame, type AgentLink, type LinkAgent } from './agentLinks'
import { isLinkParticipant, roomMembers, type Participant } from './participants'
import { apiFetch } from './api'

vi.mock('./api', () => ({ apiFetch: vi.fn() }))
const fetchMock = vi.mocked(apiFetch)
afterEach(() => vi.resetAllMocks())

function link(from: string, to: string): AgentLink {
  return { id: `${from}>${to}`, from_agent_id: from, to_agent_id: to, created_at: '', updated_at: '' }
}

describe('reachableFrom', () => {
  it('follows links forward only, transitively', () => {
    const links = [link('a', 'b'), link('b', 'c'), link('d', 'a'), link('x', 'y')]
    const { agents, links: used } = reachableFrom('a', links)
    expect([...agents].sort()).toEqual(['a', 'b', 'c'])
    expect([...used].sort()).toEqual(['a>b', 'b>c'])
  })

  it('terminates on cycles and includes every link inside the loop', () => {
    const links = [link('a', 'b'), link('b', 'c'), link('c', 'a')]
    const { agents, links: used } = reachableFrom('b', links)
    expect([...agents].sort()).toEqual(['a', 'b', 'c'])
    expect(used.size).toBe(3)
  })

  it('returns just the agent when it has no links', () => {
    expect([...reachableFrom('lonely', [link('a', 'b')]).agents]).toEqual(['lonely'])
  })
})

describe('findCycles', () => {
  it('finds nothing in a DAG', () => {
    expect(findCycles([link('a', 'b'), link('b', 'c'), link('a', 'c')])).toEqual([])
  })

  it('reports a three-agent loop once, as a path back to its start', () => {
    expect(findCycles([link('a', 'b'), link('b', 'c'), link('c', 'a')])).toEqual([['a', 'b', 'c']])
  })

  it('reports a two-way pair', () => {
    expect(findCycles([link('a', 'b'), link('b', 'a')])).toEqual([['a', 'b']])
  })

  it('reports separate loops separately and ignores links that only lead into them', () => {
    const cycles = findCycles([link('a', 'b'), link('b', 'a'), link('c', 'd'), link('d', 'e'), link('e', 'c'), link('z', 'a')])
    expect(cycles).toHaveLength(2)
    expect(cycles).toContainEqual(['a', 'b'])
    expect(cycles).toContainEqual(['c', 'd', 'e'])
  })

  it('reports interleaved loops in one component once, through the shortest loop', () => {
    const cycles = findCycles([link('a', 'b'), link('b', 'a'), link('b', 'c'), link('c', 'd'), link('d', 'a')])
    expect(cycles).toEqual([['a', 'b']])
  })

  it('handles a long chain without recursion limits', () => {
    const chain = Array.from({ length: 5000 }, (_, i) => link(`n${i}`, `n${i + 1}`))
    expect(findCycles(chain)).toEqual([])
    expect(findCycles([...chain, link('n5000', 'n0')])).toHaveLength(1)
  })
})

describe('agent link requests', () => {
  it('tolerates a body without agents or links', async () => {
    fetchMock.mockResolvedValue(new Response('[]', { status: 200 }))
    await expect(fetchAgentLinkGraph()).resolves.toEqual({ agents: [], links: [] })
  })

  it('carries status and string detail of a failed write', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: 'duplicate link' }), { status: 409 }))
    const error = await createAgentLink({ from_agent_id: 'a', to_agent_id: 'b' }).catch(e => e)
    expect(error).toBeInstanceOf(AgentLinkError)
    expect(error.status).toBe(409)
    expect(error.detail).toBe('duplicate link')
  })

  it('drops a non-string 422 detail', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: [{ msg: 'too long' }] }), { status: 422 }))
    const error = await createAgentLink({ from_agent_id: 'a', to_agent_id: 'b' }).catch(e => e)
    expect(error.status).toBe(422)
    expect(error.detail).toBeNull()
  })

  it('treats deleting an already deleted link as done', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }))
    await expect(deleteAgentLink('gone')).resolves.toBeUndefined()
  })
})

describe('room members', () => {
  it('drops participants that joined through an agent link', () => {
    const roster: Record<string, Participant> = {
      p1: { id: 'p1', display_name: 'Alice', kind: 'user' },
      p2: { id: 'p2', display_name: 'Coder', kind: 'agent', joined_via: null },
      p3: { id: 'p3', display_name: 'Security', kind: 'agent', joined_via: 'link' },
    }
    expect(Object.keys(roomMembers(roster))).toEqual(['p1', 'p2'])
    expect(isLinkParticipant(roster.p3)).toBe(true)
  })
})

it('grows more slowly as the number of peers increases and caps the diameter [COL-14]', () => {
  expect([-1, 0, 1, 3, 5, 10, 20, 50, 1000].map(agentNodeDiameter)).toEqual([40, 40, 43, 49, 54, 61, 69, 72, 72])
  for (let n = 1; n < 100; n++) expect(agentNodeDiameter(n)).toBeGreaterThanOrEqual(agentNodeDiameter(n - 1))
})

it('counts each visible direct target once, excluding self, incoming and transitive links', () => {
  const peers = outgoingCounts(['a', 'b', 'c'].map(id => ({ id })), [
    link('a', 'b'), link('a', 'b'), link('a', 'a'), link('a', 'hidden'), link('b', 'c'), link('c', 'a'),
  ])
  expect(peers.get('a')).toBe(1)
})

it('keeps the centre fixed through repeated changes of diameter', () => {
  const start = { x: -10, y: 100 }
  const grown = resizeAroundCenter(start, 40, 69)
  expect(grown).toEqual({ x: -24.5, y: 85.5 })
  expect(resizeAroundCenter(grown, 69, 40)).toEqual(start)
})

it('lays out the circle with room for a two-line name under it', () => {
  expect(agentNodeBox(0)).toEqual({ width: 124, height: 40 + 40 })
  expect(agentNodeBox(60)).toEqual({ width: 124, height: 72 + 40 })
})

describe('agentActivity', () => {
  const agent = (over: Partial<LinkAgent> = {}): LinkAgent =>
    ({ id: 'a', name: 'A', description: null, actual_state: 'running', unavailable_code: null, ...over })

  it('is busy in the rooms where it is answering [COL-19]', () => {
    expect(agentActivity(agent(), ['r1', 'r2'])).toEqual({ state: 'busy', roomIds: ['r1', 'r2'], unavailableCode: null })
  })

  it('is idle when running with nothing to answer [COL-19]', () => {
    expect(agentActivity(agent(), [])).toEqual({ state: 'idle', roomIds: [], unavailableCode: null })
  })

  it('cannot answer when stopped or carrying an unavailable code [COL-19]', () => {
    expect(agentActivity(agent({ actual_state: 'stopped' }), []).state).toBe('unavailable')
    expect(agentActivity(agent({ unavailable_code: 'crashed' }), ['r1']))
      .toEqual({ state: 'unavailable', roomIds: [], unavailableCode: 'crashed' })
  })
})

describe('active peer edges', () => {
  it('reads the running questions [COL-19]', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      edges: [{ chain_id: 'c', room_id: 'r', from_agent_id: 'a', to_agent_id: 'b' }],
    }), { status: 200 }))
    expect(await fetchActivePeerEdges()).toEqual([{ chain_id: 'c', room_id: 'r', from_agent_id: 'a', to_agent_id: 'b' }])
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/peer-chains/active', expect.anything())
  })
})


describe('agent alerts [COL-20]', () => {
  const none = { agent_id: 'a', failed_rooms: [], waiting: [], waiting_count: 0, unread_rooms: [], queued_tasks: 0 }

  it('shows one alert: a problem, then waiting, then unread', () => {
    expect(topAlert(undefined)).toBeNull()
    expect(topAlert({ ...none, queued_tasks: 3 })).toBeNull()
    expect(topAlert({ ...none, unread_rooms: ['r'] })).toBe('unread')
    expect(topAlert({ ...none, unread_rooms: ['r'], waiting_count: 1 })).toBe('waiting')
    expect(topAlert({ ...none, waiting_count: 1, failed_rooms: ['r'] })).toBe('issue')
  })

  it('reads the alerts endpoint', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ agents: [none] }), { status: 200 }))
    expect(await fetchAgentAlerts()).toEqual([none])
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/agent-links/alerts', expect.anything())
  })
})

describe('#1065 unlinked agents', () => {
  const agent = (id: string) => ({ id, name: id }) as LinkAgent
  const ids = (n: number) => Array.from({ length: n }, (_, i) => agent(`u${i}`))

  it('[COL-22] counts an agent as unlinked only without links in either direction among listed agents', () => {
    const agents = [agent('a'), agent('b'), agent('c'), agent('d')]
    const links = [link('a', 'b'), link('c', 'gone')]
    expect([...unlinkedAgentIds(agents, links)].sort()).toEqual(['c', 'd'])
  })

  it('[COL-22] places unlinked agents in a grid below the linked graph, without overlaps', () => {
    const agents = [agent('a'), agent('b'), agent('c'), ...ids(7)]
    const links = [link('a', 'b'), link('a', 'c')]
    const { positions: at } = layoutAgentMap(agents, links)
    const linkedBottom = Math.max(...['a', 'b', 'c'].map(id => at.get(id)!.y + agentNodeBox(id === 'a' ? 2 : 0).height))
    const box = agentNodeBox(0)
    const cells = ids(7).map(a => at.get(a.id)!)
    for (const p of cells) expect(p.y).toBeGreaterThan(linkedBottom)
    for (const [i, p] of cells.entries()) for (const q of cells.slice(i + 1)) {
      expect(Math.abs(p.x - q.x) >= box.width || Math.abs(p.y - q.y) >= box.height).toBe(true)
    }
    // A grid, not one column: the unlinked agents use at least three columns.
    expect(new Set(cells.map(p => p.x)).size).toBeGreaterThanOrEqual(3)
  })

  it('[COL-22] lays out a map without links as a grid', () => {
    const { positions: at } = layoutAgentMap(ids(9), [])
    expect(new Set([...at.values()].map(p => p.y)).size).toBe(3)
  })

  it('[COL-22] frames the unlinked agents only when some agents are linked', () => {
    const agents = [agent('a'), agent('b'), agent('c')]
    const nodes = [{ id: 'a', position: { x: 0, y: 0 } }, { id: 'b', position: { x: 200, y: 0 } }, { id: 'c', position: { x: 0, y: 300 } }]
    expect(unlinkedFrame(nodes, unlinkedAgentIds(agents, []))).toBeNull()
    const frame = unlinkedFrame(nodes, unlinkedAgentIds(agents, [link('a', 'b')]))!
    const d = agentNodeDiameter(0), box = agentNodeBox(0)
    expect(frame.count).toBe(1)
    expect(frame.x).toBeLessThanOrEqual(d / 2 - box.width / 2)
    expect(frame.y).toBeLessThan(300)
    expect(frame.x + frame.width).toBeGreaterThanOrEqual(d / 2 + box.width / 2)
    expect(frame.y + frame.height).toBeGreaterThanOrEqual(300 + box.height)
  })
})

it.each([9, 20, 50])('packs %i terminal peers without overlapping names or bundling shared nodes', count => {
  const leaves = Array.from({ length: count }, (_, i) => ({ id: 'leaf-' + i }))
  const agents = [{ id: 'hub' }, { id: 'shared' }, { id: 'other' }, ...leaves]
  const links = [...leaves.map(a => link('hub', a.id)), link('hub', 'shared'), link('other', 'shared')]
  const { positions, lanes } = layoutAgentMap(agents, links)
  expect(positions.size).toBe(agents.length)
  expect(lanes.size).toBe(count)
  expect(lanes.has('shared')).toBe(false)
  const peers = leaves.map(a => positions.get(a.id)!)
  expect(new Set(peers.map(p => p.x)).size).toBeGreaterThan(1)
  const box = agentNodeBox(0)
  for (const [i, p] of peers.entries()) {
    for (const q of peers.slice(i + 1)) {
      expect(Math.abs(p.x - q.x) >= box.width || Math.abs(p.y - q.y) >= box.height).toBe(true)
    }
    const lane = lanes.get(leaves[i].id)!
    expect(lane.y <= p.y || lane.y >= p.y + box.height).toBe(true)
  }
})

describe('radial layout', () => {
  it.each([8, 20, 50])('separates %i peers and preserves a deterministic centre', count => {
    const agents = Array.from({ length: count + 1 }, (_, i) => ({ id: String(i) }))
    const links = agents.slice(1).map(a => link('0', a.id))
    const { positions } = layoutAgentMap(agents, links, 'radial')
    expect(positions.size).toBe(agents.length)
    expect(positions).toEqual(layoutAgentMap([...agents].reverse(), [...links].reverse(), 'radial').positions)
    const center = resizeAroundCenter(positions.get('0')!, agentNodeDiameter(count), 0)
    const leaves = agents.slice(1).map(a => positions.get(a.id)!)
    expect(leaves.some(p => p.x > center.x)).toBe(true)
    expect(leaves.some(p => p.x < center.x)).toBe(true)
    for (const [i, p] of leaves.entries()) for (const q of leaves.slice(i + 1)) {
      expect(Math.abs(p.x - q.x) >= 124 || Math.abs(p.y - q.y) >= 80).toBe(true)
    }
  })

  it('places a long chain along the vertical axis on phones', () => {
    const agents = ['a', 'b', 'c', 'd'].map(id => ({ id }))
    const links = [link('a', 'b'), link('a', 'c'), link('c', 'd')]
    const { positions } = layoutAgentMap(agents, links, 'radial-portrait')
    expect(Math.abs(positions.get('a')!.x - positions.get('d')!.x)).toBeLessThan(5)
    expect(positions.get('a')!.y - positions.get('d')!.y).toBeGreaterThan(300)
  })

  it('keeps cyclic, shared, disconnected and standalone agents reachable', () => {
    const agents = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id }))
    const links = [link('a', 'b'), link('a', 'c'), link('b', 'c'), link('c', 'a'), link('d', 'e')]
    const { positions } = layoutAgentMap(agents, links, 'radial')
    expect(positions.size).toBe(6)
    expect(positions.get('f')!.y).toBeGreaterThan(Math.max(...agents.slice(0, 5).map(a => positions.get(a.id)!.y)))
  })
})
