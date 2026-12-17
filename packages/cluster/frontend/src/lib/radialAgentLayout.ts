import type { AgentLink } from './agentLinks'

const TURN = 2 * Math.PI
// The footprint includes a two-line name below the circle.
const GAP = 168

interface Branch {
  id: string
  children: Branch[]
  depth: number
  weight: number
  start: number
  span: number
}

function branch(id: string): Branch {
  return { id, children: [], depth: 0, weight: 1, start: 0, span: TURN }
}

/** Stable polar coordinates, computed once per topology. A spanning tree
 * orders the neighbours only. The renderer still receives every directed link. */
export function radialCenters(ids: string[], links: readonly AgentLink[], outgoing: ReadonlyMap<string, number>, portrait: boolean) {
  const adjacent = new Map(ids.map(id => [id, new Set<string>()]))
  for (const { from_agent_id: from, to_agent_id: to } of links) {
    if (!adjacent.has(from) || !adjacent.has(to) || from === to) continue
    adjacent.get(from)!.add(to)
    adjacent.get(to)!.add(from)
  }
  const hubs = [...ids].sort((a, b) =>
    (outgoing.get(b) ?? 0) - (outgoing.get(a) ?? 0)
    || adjacent.get(b)!.size - adjacent.get(a)!.size || a.localeCompare(b))
  const centers = new Map<string, { x: number; y: number }>()
  const seen = new Set<string>()
  let left = 0
  for (const id of hubs) {
    if (seen.has(id)) continue
    const root = branch(id)
    const order = [root]
    seen.add(id)
    for (const parent of order) {
      for (const childId of [...adjacent.get(parent.id)!].sort()) {
        if (seen.has(childId)) continue
        seen.add(childId)
        const child = branch(childId)
        parent.children.push(child)
        order.push(child)
      }
    }
    // Give each subtree angular space proportional to the number of leaves.
    for (let i = order.length - 1; i >= 0; i--) {
      const item = order[i]
      item.depth = item.children.reduce((max, child) => Math.max(max, child.depth + 1), 0)
      item.weight = item.children.reduce((sum, child) => sum + child.weight, 0) || 1
    }
    // Keep linked siblings next to one another, including on cyclic maps.
    for (const parent of order) {
      parent.children.sort((a, b) => b.weight - a.weight || b.depth - a.depth)
      if (parent.children.length < 3) continue
      const remaining = new Map(parent.children.map(item => [item.id, item]))
      const sorted: Branch[] = []
      for (const first of remaining.values()) {
        const stack = [first]
        while (stack.length) {
          const item = stack.pop()!
          if (!remaining.delete(item.id)) continue
          sorted.push(item)
          for (const id of [...adjacent.get(item.id)!].sort()) {
            const sibling = remaining.get(id)
            if (sibling) stack.push(sibling)
          }
        }
      }
      parent.children = sorted
    }
    // Let the largest branch use the long axis of a phone screen.
    root.start = (portrait ? -Math.PI / 2 : -Math.PI / 8) - Math.PI * (root.children[0]?.weight ?? 1) / root.weight
    const points = [{ id, x: 0, y: 0 }]
    let parents = [root]
    let radius = 0
    while (parents.length) {
      const ring: Branch[] = []
      for (const parent of parents) {
        let angle = parent.start
        for (const child of parent.children) {
          child.start = angle
          child.span = parent.span * child.weight / parent.weight
          angle += child.span
          ring.push(child)
        }
      }
      if (!ring.length) break
      // Split a large fan of leaves over staggered rings. Angular neighbours
      // alternate between rings so that no two targets share the same ray.
      const rings = parents[0] === root && ring.length > 14 && ring.every(n => !n.children.length) ? Math.ceil(Math.sqrt(ring.length / 13)) : 1
      const perRing = Math.ceil(ring.length / rings)
      const step = TURN / perRing
      const angles = ring.map((item, i) => rings === 1
        ? item.start + item.span / 2
        : -Math.PI / 2 + step * (Math.floor(i / rings) + (i % rings) / rings))
      const separation = rings > 1 ? step : angles.reduce((min, a, i) =>
        Math.min(min, (angles[i + 1] ?? angles[0] + TURN) - a), Math.PI)
      radius = Math.max(radius + GAP, GAP / (2 * Math.sin(separation / 2)))
      ring.forEach((item, i) => {
        const r = radius + (i % rings) * GAP
        points.push({ id: item.id, x: r * Math.cos(angles[i]), y: r * Math.sin(angles[i]) })
      })
      parents = ring
    }
    const xs = points.map(p => p.x)
    const offset = left - Math.min(...xs)
    for (const p of points) centers.set(p.id, { x: p.x + offset, y: p.y })
    left = Math.max(...xs) + offset + GAP
  }
  return centers
}
