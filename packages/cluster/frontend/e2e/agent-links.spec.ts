import { expect, test, type Locator, type Page, type Route } from '@playwright/test'

/**
 * #1006 — agent links and question chains, in a real browser.
 *
 * The link map is a React Flow canvas: component tests mock it away, so
 * this suite checks that the graph actually renders agents and arrows and
 * that the keyboard path (header "Add link") posts the link. The chain
 * half checks that a running chain shows its progress on the person's
 * thread reply row (#1013) and its call tree in the thread.
 *
 * REST is stubbed and ``window.WebSocket`` is a silent fake, like
 * ``threads.spec.ts``.
 */

const user = { id: 'e2e-user', email: 'e2e@example.com', is_admin: true }
const PROJECT_ID = 'proj-1'
const ROOM_ID = 'room-1'
const ROOT_ID = 'msg-root'
const WELCOME = 'Welcome to Anygarden'

const agents = [
  { id: 'a-dev', name: 'Developer', description: null, actual_state: 'running', engine: 'codex-cli' },
  { id: 'a-rev', name: 'Reviewer', description: null, actual_state: 'running' },
  { id: 'a-sec', name: 'Security', description: null, actual_state: 'idle' },
]

async function fulfillJson(route: Route, status: number, body: unknown) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

function chain() {
  return {
    id: 'chain-1',
    room_id: ROOM_ID,
    thread_root_id: ROOT_ID,
    origin_message_id: ROOT_ID,
    state: 'active',
    started_at: '2026-11-10T00:00:00Z',
    finished_at: null,
    max_depth: 2,
    agent_count: 3,
    call_count: 2,
    root: { participant_id: 'p-dev', agent_id: 'a-dev', name: 'Developer' },
    nodes: [
      {
        id: 't-rev', parent_id: null, depth: 1,
        caller_participant_id: 'p-dev', caller_name: 'Developer',
        target_participant_id: 'p-rev', target_agent_id: 'a-rev', target_name: 'Reviewer',
        question: 'Is the token check safe?', state: 'waiting', reason: null,
        question_message_id: 'msg-q1', reply_message_id: null,
        created_at: '2026-11-10T00:00:01Z', finished_at: null,
      },
      {
        id: 't-sec', parent_id: 't-rev', depth: 2,
        caller_participant_id: 'p-rev', caller_name: 'Reviewer',
        target_participant_id: 'p-sec', target_agent_id: 'a-sec', target_name: 'Security',
        question: 'Is this change in the audit log?', state: 'answering', reason: null,
        question_message_id: 'msg-q2', reply_message_id: null,
        created_at: '2026-11-10T00:00:02Z', finished_at: null,
      },
    ],
  }
}

function message(overrides: Record<string, unknown>) {
  return {
    room_id: ROOM_ID,
    parent_message_id: null,
    root_message_id: null,
    created_at: '2026-11-10T00:00:00Z',
    metadata: null,
    ...overrides,
  }
}

const HISTORY = [
  message({ id: ROOT_ID, participant_id: 'p-me', content: 'Please check the release', seq: 1 }),
  message({
    id: 'msg-q1', participant_id: 'p-dev', content: '<@user:p-rev> Is the token check safe?',
    parent_message_id: ROOT_ID, root_message_id: ROOT_ID, seq: 2,
    metadata: { kind: 'peer_query', peer_ask: { group_id: 'g1' } },
  }),
  message({
    id: 'msg-q2', participant_id: 'p-rev', content: '<@user:p-sec> Is this change in the audit log?',
    parent_message_id: ROOT_ID, root_message_id: ROOT_ID, seq: 3,
    metadata: { kind: 'peer_query', peer_ask: { group_id: 'g2' } },
  }),
]

async function stubApi(page: Page, posted: unknown[], dmPosts: string[] = [], isAdmin = true, history = HISTORY) {
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())

    if (pathname === '/api/v1/auth/dev-token') return fulfillJson(route, 404, { detail: 'off' })
    if (pathname === '/api/v1/auth/login') return fulfillJson(route, 200, { token: 'e2e-token', user: { ...user, is_admin: isAdmin } })
    if (pathname === '/api/v1/auth/me') return fulfillJson(route, 200, { ...user, is_admin: isAdmin })
    if (pathname === '/api/v1/system/version') return fulfillJson(route, 200, { version: '0.28.0' })
    if (pathname === '/api/v1/projects') return fulfillJson(route, 200, [{ id: PROJECT_ID, name: 'e2e-proj' }])
    if (pathname.match(/^\/api\/v1\/agents\/[^/]+\/dms$/) && request.method() === 'POST') {
      const agentId = pathname.split('/')[4]
      dmPosts.push(agentId)
      return fulfillJson(route, 201, { id: 'dm-new', name: 'New conversation', project_id: null, is_dm: true, representative_agent_id: agentId })
    }
    if (pathname === '/api/v1/rooms' && searchParams.get('is_dm') === 'true') {
      const target = searchParams.get('representative_agent_id')
      return fulfillJson(route, 200, target && target !== 'a-dev' ? [] : [
        { id: 'dm-dev-1', name: 'Release planning', project_id: null, is_dm: true, representative_agent_id: 'a-dev' },
        { id: 'dm-dev-2', name: 'Fix login', project_id: null, is_dm: true, representative_agent_id: 'a-dev' },
      ])
    }
    if (pathname === '/api/v1/rooms') {
      return fulfillJson(route, 200, [
        { id: ROOM_ID, project_id: PROJECT_ID, name: 'e2e-room', is_dm: false, parent_room_id: null },
      ])
    }
    if (pathname === '/api/v1/agent-links' && request.method() === 'POST') {
      const body = request.postDataJSON()
      posted.push(body)
      return fulfillJson(route, 201, {
        id: posted.length === 1 ? 'l-new' : `l-new-${posted.length}`, ...body, created_at: '2026-11-10T00:00:00Z', updated_at: '2026-11-10T00:00:00Z',
      })
    }
    if (pathname === '/api/v1/agent-links') {
      return fulfillJson(route, 200, {
        agents,
        links: [{
          id: 'l-1', from_agent_id: 'a-dev', to_agent_id: 'a-rev',
          created_at: '2026-11-10T00:00:00Z', updated_at: '2026-11-10T00:00:00Z',
        }],
      })
    }
    if (pathname === `/api/v1/rooms/${ROOM_ID}`) {
      return fulfillJson(route, 200, {
        id: ROOM_ID, project_id: PROJECT_ID, name: 'e2e-room', is_dm: false, parent_room_id: null,
        participants: [
          { id: 'p-me', display_name: 'e2e', kind: 'user', user_id: user.id },
          { id: 'p-dev', display_name: 'Developer', kind: 'agent', agent_id: 'a-dev' },
          { id: 'p-rev', display_name: 'Reviewer', kind: 'agent', agent_id: 'a-rev' },
          { id: 'p-sec', display_name: 'Security', kind: 'agent', agent_id: 'a-sec', joined_via: 'link' },
        ],
      })
    }
    if (pathname === `/api/v1/rooms/${ROOM_ID}/peer-chains`) {
      return fulfillJson(route, 200, { chains: [chain()] })
    }
    if (pathname === `/api/v1/rooms/${ROOM_ID}/messages`) return fulfillJson(route, 200, history)
    if (pathname.startsWith(`/api/v1/rooms/${ROOM_ID}/messages/`)) return fulfillJson(route, 200, history)
    return fulfillJson(route, 200, [])
  })
}

async function stubWebSocket(page: Page, locale = 'en') {
  await page.addInitScript(locale => {
    class FakeWebSocket {
      static readonly OPEN = 1
      readyState = 1
      onopen: ((e: unknown) => void) | null = null
      onclose: ((e: unknown) => void) | null = null
      onerror: ((e: unknown) => void) | null = null
      onmessage: ((e: unknown) => void) | null = null
      constructor() { setTimeout(() => this.onopen?.({}), 0) }
      send() {}
      close() { this.readyState = 3 }
      addEventListener() {}
      removeEventListener() {}
    }
    ;(window as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket
    localStorage.setItem('anygarden_locale', locale)
  }, locale)
}

async function signIn(page: Page, locale = 'en') {
  await page.goto('/login')
  await page.locator('#login-email').fill(user.email)
  await page.locator('#login-password').fill('correct-password')
  await page.getByRole('button', { name: locale === 'ko' ? '로그인' : 'Sign in', exact: true }).click()
  // ROOM-16 — with two or more agents, home is the overview.
  await expect(page).toHaveURL(/\/(agents\/links)?$/)
}

async function dragLink(page: Page, source: Locator, target: Locator, targetRight = false) {
  const handle = source.locator('.react-flow__handle.source')
  await expect(handle).toHaveCSS('opacity', '1')
  const start = (await handle.boundingBox())!
  const end = (await target.boundingBox())!
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(end.x + (targetRight ? end.width - 4 : end.width / 2), end.y + end.height / 2, { steps: 16 })
  await page.mouse.up()
}

test.describe('agent links', () => {
  test('[COL-14] horizontal drag creates a link immediately with compact names and keyboard-selectable edges', async ({ page }) => {
    const posted: unknown[] = []
    await stubWebSocket(page)
    await stubApi(page, posted)
    await signIn(page)
    await page.goto('/agents/links')
    const source = page.getByTestId('rf__node-a-rev')
    const target = page.getByTestId('rf__node-a-sec')
    await expect(source).toBeVisible()
    await expect(page.getByTestId('rf__edge-l-1')).toHaveAttribute('aria-label', 'Developer asks Reviewer')
    const handle = source.locator('.react-flow__handle.source')
    await expect(handle).toHaveCSS('opacity', '1')
    await expect(target.locator('.react-flow__handle.target')).toHaveCSS('opacity', '1')
    await expect.poll(async () => (await handle.boundingBox())?.width).toBeGreaterThan(0)
    const start = (await handle.boundingBox())!
    const end = (await target.boundingBox())!
    const localCenter = () => source.evaluate(el => {
      const matrix = new DOMMatrix(getComputedStyle(el).transform)
      return [matrix.e + el.offsetWidth / 2, matrix.f + el.offsetHeight / 2]
    })
    const centerBefore = await localCenter()
    const before = (await source.boundingBox())!
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 16 })
    await page.mouse.up()
    await expect.poll(() => posted).toEqual([{ from_agent_id: 'a-rev', to_agent_id: 'a-sec' }])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(async () => (await source.boundingBox())!.width).toBeGreaterThan(before.width)
    await expect(source.locator('.agent-link-node__name')).toHaveText('Reviewer')
    const sourceHandle = (await handle.boundingBox())!
    const sourceBox = (await source.boundingBox())!
    expect(await localCenter()).toEqual(centerBefore)
    expect(Math.abs(sourceHandle.x + sourceHandle.width / 2 - sourceBox.x - sourceBox.width)).toBeLessThan(2)
    await page.getByRole('button', { name: 'Close details' }).click()
    const edge = page.getByTestId('rf__edge-l-new')
    await edge.focus()
    await edge.press('Enter')
    await expect(page.getByTestId('agent-link-details')).toContainText('Reviewer → Security')
    await expect(page.getByText('When to ask', { exact: true })).toHaveCount(0)
  })

  test('[COL-14] ports stay visible through hover, keyboard focus and selection without moving edge anchors', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto('/agents/links')
    const node = page.getByTestId('rf__node-a-dev')
    const other = page.getByTestId('rf__node-a-sec')
    const handle = node.locator('.react-flow__handle.source')
    const edge = page.getByTestId('rf__edge-l-1').locator('.react-flow__edge-path')
    await expect(edge).toHaveAttribute('d', /M/)
    const path = await edge.getAttribute('d')
    await expect(handle).toHaveCSS('opacity', '1')
    await expect(handle).toHaveCSS('pointer-events', 'all')
    // Radial links face their peer on the circumference. Drag handles stay on the right.
    const box = (await node.boundingBox())!
    const [, sx, sy] = path!.match(/^M\s*([\d.-]+)[ ,]+([\d.-]+)/)!.map(Number)
    const viewport = await page.locator('.react-flow__viewport').evaluate(el => new DOMMatrix(getComputedStyle(el).transform))
    const pane = (await page.locator('.react-flow').boundingBox())!
    const port = (await handle.boundingBox())!
    const dx = viewport.a * sx + viewport.e + pane.x - (box.x + box.width / 2)
    const dy = viewport.d * sy + viewport.f + pane.y - (box.y + box.height / 2)
    expect(Math.abs(Math.hypot(dx, dy) - box.width / 2)).toBeLessThan(1.5)
    expect(Math.abs(port.x + port.width / 2 - box.x - box.width)).toBeLessThan(1.5)
    await node.hover()
    await expect(edge).toHaveAttribute('d', path!)
    await page.mouse.move(0, 0)
    await node.focus()
    await expect(handle).toHaveCSS('opacity', '1')
    await expect(edge).toHaveAttribute('d', path!)
    await node.press('Enter')
    await page.getByRole('button', { name: 'Close details' }).focus()
    await expect(handle).toHaveCSS('opacity', '1')
    await expect(other).toHaveCSS('opacity', '1')
    await expect(node.locator('.agent-link-node__name')).toHaveText('Developer')
    // Starting a connection leaves existing endpoint geometry intact.
    const start = (await handle.boundingBox())!
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await other.hover()
    await expect(other.locator('.react-flow__handle.target')).toHaveCSS('opacity', '1')
    await expect(handle).toHaveCSS('opacity', '1')
    await expect(edge).toHaveAttribute('d', path!)
    await page.mouse.move(0, 0)
    await page.mouse.up()
    await expect(page.locator('.react-flow__connection')).toHaveCount(0)
    // The name region still moves the node instead of creating a link.
    const before = (await node.boundingBox())!
    await page.mouse.move(before.x + 12, before.y + before.height / 2)
    await page.mouse.down()
    await page.mouse.move(before.x + 42, before.y + before.height / 2 + 25, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await node.boundingBox())!.y).toBeGreaterThan(before.y + 15)
  })

  test('[COL-14] rejects self and duplicate drops and leaves no edge after a failed creation', async ({ page }) => {
    const posted: unknown[] = []
    await stubWebSocket(page)
    await stubApi(page, posted)
    await signIn(page)
    await page.goto('/agents/links')
    const developer = page.getByTestId('rf__node-a-dev')
    const reviewer = page.getByTestId('rf__node-a-rev')
    await dragLink(page, developer, developer)
    await dragLink(page, developer, reviewer)
    expect(posted).toEqual([])
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await page.route('**/api/v1/agent-links', async route => {
      if (route.request().method() !== 'POST') return route.fallback()
      posted.push(route.request().postDataJSON())
      await fulfillJson(route, 500, { detail: 'Could not save the relationship' })
    })
    await dragLink(page, reviewer, page.getByTestId('rf__node-a-sec'), true)
    await expect.poll(() => posted.length).toBe(1)
    await expect(page.getByText('Could not save the relationship')).toBeVisible()
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await expect(page.locator('.react-flow__connection')).toHaveCount(0)
  })

  test('[COL-14] dropping exactly on the target port saves the link once', async ({ page }) => {
    const posted: unknown[] = []
    await stubWebSocket(page)
    await stubApi(page, posted)
    await signIn(page)
    await page.goto('/agents/links')
    const start = (await page.getByTestId('rf__node-a-rev').locator('.react-flow__handle.source').boundingBox())!
    const end = (await page.getByTestId('rf__node-a-sec').locator('.react-flow__handle.target').boundingBox())!
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 16 })
    await page.mouse.up()
    await expect.poll(() => posted).toEqual([{ from_agent_id: 'a-rev', to_agent_id: 'a-sec' }])
    await page.waitForTimeout(300)
    expect(posted).toHaveLength(1)
  })

  test('[COL-14] a resting link is a still line from the asker\'s right port to the answerer\'s left port, without an arrow', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto('/agents/links')
    const radial = page.getByRole('button', { name: 'Radial', exact: true })
    await expect(radial).toHaveAttribute('aria-pressed', 'true')
    await radial.click()
    await expect(radial).toHaveAttribute('aria-pressed', 'false')
    const edge = page.getByTestId('rf__edge-l-1')
    const path = edge.locator('.react-flow__edge-path')
    await expect(edge).not.toHaveClass(/animated/)
    await expect(path).toHaveCSS('animation-name', 'none')
    await expect(path).toHaveCSS('marker-end', 'none')
    await expect(path).toHaveCSS('stroke-width', '1.5px')
    // The line reaches the left port of the agent that is asked, like the right one it leaves.
    const d = (await path.getAttribute('d'))!
    const [ex, ey] = d.trim().split(/[\s,]+/).slice(-2).map(Number)
    const viewport = await page.locator('.react-flow__viewport').evaluate(el => new DOMMatrix(getComputedStyle(el).transform))
    const pane = (await page.locator('.react-flow').boundingBox())!
    const port = (await page.getByTestId('rf__node-a-rev').locator('.react-flow__handle.target').boundingBox())!
    expect(Math.abs(viewport.a * ex + viewport.e + pane.x - port.x)).toBeLessThan(1.5)
    expect(Math.abs(viewport.d * ey + viewport.f + pane.y - (port.y + port.height / 2))).toBeLessThan(1.5)
  })

  test('[COL-14] a linked agent in the details opens that agent and its row deletes the link', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto('/agents/links')
    await page.getByTestId('rf__node-a-dev').click()
    const details = page.getByTestId('agent-reach-details')
    await expect(details).toContainText('Following links can involve up to 1 agents')
    await details.getByRole('button', { name: 'Reviewer', exact: true }).click()
    await expect(details.getByRole('heading', { level: 2 })).toHaveText('Reviewer')
    await expect(page.getByTestId('rf__node-a-rev').locator('.agent-link-node')).toHaveClass(/is-selected/)
    await expect(details.getByRole('button', { name: 'Delete link from Developer' })).toBeVisible()
  })

  test('[COL-19] a running question flows, and stays a solid line under reduced motion', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await page.route('**/api/v1/peer-chains/active', route => fulfillJson(route, 200, {
      edges: [
        { chain_id: 'c1', room_id: ROOM_ID, from_agent_id: 'a-dev', to_agent_id: 'a-rev' },
        { chain_id: 'c1', room_id: ROOM_ID, from_agent_id: 'a-rev', to_agent_id: 'a-dev' },
      ],
    }))
    await signIn(page)
    await page.goto('/agents/links')
    const edge = page.getByTestId('rf__edge-l-1')
    const path = edge.locator('.react-flow__edge-path')
    await expect(edge).toHaveClass(/animated/)
    await expect(path).toHaveCSS('animation-name', 'dashdraw')
    await expect(path).toHaveCSS('marker-end', 'none')
    // A question between room members needs no link; it draws while it runs.
    await expect(page.getByTestId('rf__edge-activity:a-rev>a-dev')).toBeVisible()
    // #1047 — both running lines carry the answering dots halfway along.
    await expect(edge.locator('.agent-link-edge-busy')).toHaveCount(1)
    await expect(page.getByTestId('rf__edge-activity:a-rev>a-dev').locator('.agent-link-edge-busy')).toHaveCount(1)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(path).toHaveCSS('animation-name', 'none')
    await expect(path).toHaveCSS('stroke-dasharray', 'none')
    await expect(path).toHaveCSS('marker-end', 'none')
    await expect(path).toHaveCSS('stroke-width', '2px')
    await expect(edge.locator('.agent-link-edge-busy circle').first()).toHaveCSS('animation-name', 'none')
  })

  test('[COL-19] an answering agent wears a comet; the selected one wears the turning gradient instead', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await page.route('**/api/v1/turns/active', route => fulfillJson(route, 200, [{ room_id: ROOM_ID, agent_ids: ['a-dev'] }]))
    await signIn(page)
    await page.goto('/agents/links')
    const dev = page.getByTestId('rf__node-a-dev'), sec = page.getByTestId('rf__node-a-sec')
    await expect(dev.locator('.agent-link-node__aurora')).toHaveClass(/is-busy/)
    await expect(sec.locator('.agent-link-node__aurora')).toHaveCount(0)
    // A resting link has no dots.
    await expect(page.getByTestId('rf__edge-l-1').locator('.agent-link-edge-busy')).toHaveCount(0)

    const circle = sec.locator('.agent-link-node')
    const border = await circle.evaluate(el => getComputedStyle(el).borderColor)
    await circle.click()
    await expect(sec.locator('.agent-link-node__aurora')).toHaveClass(/is-select/)
    await expect(circle).toHaveCSS('border-color', border)
    await expect(sec.locator('.agent-link-node__aurora > .agent-link-node__aurora-arc')).toHaveCSS('animation-duration', '3s')
    // A link off the picked agent's paths steps back.
    await expect(page.getByTestId('rf__edge-l-1')).toHaveClass(/is-dimmed/)
    await expect(dev.locator('.agent-link-node__aurora')).toHaveClass(/is-busy/)

    // One ring per circle: picking the answering agent swaps its comet for the gradient; the card still says it answers.
    await dev.locator('.agent-link-node').click()
    await expect(dev.locator('.agent-link-node__aurora')).toHaveCount(1)
    await expect(dev.locator('.agent-link-node__aurora')).toHaveClass(/is-select/)
    await expect(page.getByTestId('agent-link-card-a-dev')).toContainText('Answering in')
    await expect(sec.locator('.agent-link-node__aurora')).toHaveCount(0)
    // Its paths are drawn in ink; teal stays for a question running now.
    await expect(page.getByTestId('rf__edge-l-1').locator('.react-flow__edge-path')).toHaveAttribute('style', /var\(--color-foreground\)/)
    await expect(page.getByTestId('rf__edge-l-1')).not.toHaveClass(/is-dimmed/)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(dev.locator('.agent-link-node__aurora > .agent-link-node__aurora-arc')).toHaveCSS('animation-name', 'none')
  })

  test('[COL-19] picking an agent opens the panel without changing the zoom', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto('/agents/links')
    await expect(page.getByTestId('rf__node-a-dev')).toBeVisible()
    // #1067 — nothing picked means no panel; picking opens it beside the map.
    await expect(page.getByTestId('agent-reach-details')).toHaveCount(0)
    const scale = () => page.locator('.react-flow__viewport').evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a)
    await expect.poll(scale).toBeGreaterThan(0)
    const before = await scale()
    await page.getByTestId('rf__node-a-dev').locator('.agent-link-node').click()
    await expect(page.getByTestId('agent-reach-details')).toBeVisible()
    await page.waitForTimeout(400)
    expect(await scale()).toBeCloseTo(before, 5)
  })

  test('[ROOM-16] home opens the overview and its cards show who is answering', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await page.route('**/api/v1/turns/active', route => fulfillJson(route, 200, [{ room_id: ROOM_ID, agent_ids: ['a-dev'] }]))
    await signIn(page)
    await expect(page).toHaveURL(/\/agents\/links$/)
    await expect(page.getByTestId('sidebar-agent-links')).toHaveAttribute('aria-current', 'page')
    const dev = page.getByTestId('rf__node-a-dev')
    await expect(dev.locator('.agent-link-node')).toHaveClass(/is-busy/)
    await expect(dev.locator('.agent-link-node__name')).toHaveText('Developer')
    // #1031 — the state lives in the card that opens on hover, and in the accessible name.
    await expect(dev).toHaveAttribute('aria-label', /Developer, Answering in/)
    await dev.locator('.agent-link-node').hover()
    await expect(page.getByTestId('agent-link-card-a-dev')).toContainText('Answering in')
    await expect(page.getByTestId('agent-link-card-a-dev')).toContainText('codex-cli')
    await page.getByTestId('rf__node-a-sec').locator('.agent-link-node').hover()
    await expect(page.getByTestId('agent-link-card-a-sec')).toContainText('Offline')
    // #1067 — no side panel until something is picked; the counts sit on the map.
    await expect(page.locator('#agent-links-panel')).toHaveCount(0)
    await page.getByRole('button', { name: 'Running 1' }).click()
    await expect(page.getByRole('region', { name: 'Running now' })).toContainText('Developer')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('region', { name: 'Running now' })).toHaveCount(0)
  })

  test('[COL-19] on a phone the counts and the tools wrap without overlapping', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await stubWebSocket(page)
    await stubApi(page, [])
    await page.route('**/api/v1/turns/active', route => fulfillJson(route, 200, [{ room_id: ROOM_ID, agent_ids: ['a-dev'] }]))
    await signIn(page)
    await page.goto('/agents/links')
    const chip = page.getByRole('button', { name: 'Running 1' })
    await expect(chip).toBeVisible()
    const overlaps = await page.evaluate(() => {
      const chips = [...document.querySelectorAll('[data-testid="agent-overview-chips"] button')].map(el => el.getBoundingClientRect())
      const tools = [...document.querySelectorAll('.agent-links-root button')]
        .filter(el => !el.closest('[data-testid="agent-overview-chips"]') && !el.closest('.react-flow__controls'))
        .map(el => el.getBoundingClientRect()).filter(r => r.width > 0)
      return chips.some(c => tools.some(r => c.left < r.right && r.left < c.right && c.top < r.bottom && r.top < c.bottom))
    })
    expect(overlaps).toBe(false)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  })

  test('[COL-19] on a phone the empty-map hint stays clear of the tools and the agents', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await stubApi(page, [])
    await stubWebSocket(page)
    await page.route('**/api/v1/agent-links', route => fulfillJson(route, 200, { agents, links: [] }))
    await signIn(page)
    await page.goto('/agents/links')
    const hint = page.getByTestId('agent-links-empty')
    await expect(hint).toBeVisible()
    await expect(page.locator('.react-flow__node').first()).toBeVisible()
    const box = (await hint.boundingBox())!
    const tools = (await page.locator('.agent-map-tools').boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(tools.y + tools.height)
    for (const node of await page.locator('.react-flow__node').all()) {
      expect((await node.boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height)
    }
  })

  test('[COL-22] dragging the box moves its agents together and keeps the map still', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto('/agents/links')
    const frame = page.getByTestId('agent-links-unlinked')
    const sec = page.getByTestId('rf__node-a-sec')
    await expect(frame).toBeVisible()
    const viewport = () => page.locator('.react-flow__viewport').evaluate(el => getComputedStyle(el).transform)
    const before = { view: await viewport(), sec: (await sec.boundingBox())!, dev: (await page.getByTestId('rf__node-a-dev').boundingBox())! }
    const box = (await frame.boundingBox())!
    // Grab an empty corner of the box, away from the agent in it.
    const x = box.x + 6, y = box.y + box.height - 6
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 60, y + 20, { steps: 4 })
    await page.mouse.move(x + 120, y + 40, { steps: 4 })
    await page.mouse.up()
    const after = (await sec.boundingBox())!
    expect(after.x - before.sec.x).toBeCloseTo(120, 0)
    expect(after.y - before.sec.y).toBeCloseTo(40, 0)
    expect(await viewport()).toBe(before.view)
    expect((await page.getByTestId('rf__node-a-dev').boundingBox())!).toEqual(before.dev)
    const moved = (await frame.boundingBox())!
    expect(moved.x - box.x).toBeCloseTo(120, 0)

    // The new place is saved like a dragged agent.
    await page.reload()
    await expect(sec).toBeVisible()
    await expect.poll(async () => Math.round((await sec.boundingBox())!.x)).toBe(Math.round(after.x))

    // Outside the box a drag still pans the map.
    await page.mouse.move(box.x + box.width + 120, box.y - 40)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width + 180, box.y - 20, { steps: 4 })
    await page.mouse.up()
    expect(await viewport()).not.toBe(before.view)
  })

  test('[COL-22] unlinked agents gather in a box under the map and leave it once linked', async ({ page }) => {
    const posted: unknown[] = []
    await stubWebSocket(page)
    await stubApi(page, posted)
    await signIn(page)
    await page.goto('/agents/links')
    const frame = page.getByTestId('agent-links-unlinked')
    await expect(frame).toHaveText('No links · 1')
    const box = (await frame.boundingBox())!
    const sec = (await page.getByTestId('rf__node-a-sec').boundingBox())!
    expect(sec.x >= box.x && sec.y >= box.y && sec.x + sec.width <= box.x + box.width && sec.y + sec.height <= box.y + box.height).toBe(true)
    for (const id of ['a-dev', 'a-rev']) {
      const linked = (await page.getByTestId(`rf__node-${id}`).boundingBox())!
      expect(linked.y + linked.height).toBeLessThan(box.y)
    }
    // The box only sits behind: a drag through it still links, and the agent leaves it.
    await dragLink(page, page.getByTestId('rf__node-a-rev'), page.getByTestId('rf__node-a-sec'))
    await expect.poll(() => posted).toEqual([{ from_agent_id: 'a-rev', to_agent_id: 'a-sec' }])
    await expect(frame).toHaveCount(0)
  })

  test('[COL-20] agents carry one alert badge and a queued count, with the details in their card', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    const none = { failed_rooms: [], waiting: [], waiting_count: 0, unread_rooms: [], queued_tasks: 0 }
    await page.route('**/api/v1/agent-links/alerts', route => fulfillJson(route, 200, { agents: [
      { ...none, agent_id: 'a-dev', failed_rooms: [ROOM_ID],
        waiting: [{ kind: 'workspace_action', id: 'w1', title: 'Create a room', room_id: ROOM_ID, href: null }], waiting_count: 1, queued_tasks: 3 },
      { ...none, agent_id: 'a-rev', waiting: [{ kind: 'approval', id: 'ap1', title: 'Publish', room_id: ROOM_ID, href: '/inbox' }], waiting_count: 1, unread_rooms: [ROOM_ID] },
      { ...none, agent_id: 'a-sec', unread_rooms: [ROOM_ID], queued_tasks: 1 },
    ] }))
    await signIn(page)
    await page.goto('/agents/links')
    const dev = page.getByTestId('rf__node-a-dev')
    // A problem wins over a request waiting on you; the queue sits apart.
    await expect(dev.locator('.agent-link-alert')).toHaveClass(/is-issue/)
    await expect(dev.locator('.agent-link-queue')).toHaveText('3')
    await expect(dev).toHaveAttribute('aria-label', /Has a problem, 3 queued tasks/)
    await expect(page.getByTestId('rf__node-a-rev').locator('.agent-link-alert')).toHaveClass(/is-waiting/)
    // An agent that cannot answer shows its outline only.
    await expect(page.getByTestId('rf__node-a-sec').locator('.agent-link-alert, .agent-link-queue')).toHaveCount(0)
    await dev.locator('.agent-link-node').hover()
    const card = page.getByTestId('agent-link-card-a-dev')
    await expect(card).toContainText('Last answer failed in')
    // #1077 — failed tasks are not listed in the card.
    await expect(card).not.toContainText('Failed:')
    await expect(card).toContainText('Waiting for you: Create a room')
    await expect(card).toContainText('3 queued tasks')
    // The mobile sheet takes over the selected card's room and alert actions.
    await page.setViewportSize({ width: 375, height: 900 })
    await dev.click()
    await expect(card).toBeHidden()
    const sheet = page.getByTestId('agent-reach-details')
    await expect(sheet).toContainText('3 queued tasks')
    const alert = sheet.getByRole('button', { name: 'Waiting for you: Create a room' })
    await expect(alert).toBeVisible()
    expect((await alert.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await alert.click()
    await expect(page).toHaveURL(/rooms\/room-1$/)
  })

  test('[COL-23] an admin opens an agent\'s settings from the gear on its circle', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    const devAgent = {
      id: 'a-dev', name: 'Developer', engine: 'codex-cli', desired_state: 'running', actual_state: 'running',
      restart_policy: 'never', placed_on_machine_id: 'm-home', machine_online: true, permission_level: 'trusted',
      placement: { machine_id: 'm-home', machine_name: 'home', machine_hostname: 'home', is_local: true },
    }
    await page.route('**/api/v1/agents', route => fulfillJson(route, 200, [devAgent]))
    await page.route('**/api/v1/agents/a-dev', route => fulfillJson(route, 200, devAgent))
    await page.route('**/api/v1/**/models', route => fulfillJson(route, 200, { engine: 'codex-cli', models: [], default_model: '', reasoning_levels: [] }))
    await signIn(page)
    await page.goto('/agents/links')
    const dev = page.getByTestId('rf__node-a-dev')
    const gear = dev.getByRole('button', { name: 'Settings for Developer' })
    await expect(gear).toHaveCSS('opacity', '0')
    await dev.locator('.agent-link-node').hover()
    await expect(gear).toHaveCSS('opacity', '1')
    const node = await dev.elementHandle()
    await gear.click()
    const dialog = page.getByTestId('agent-settings-dialog')
    await expect(dialog).toHaveCSS('width', '944px')
    await expect(dialog).toHaveCSS('height', Math.min(700, page.viewportSize()!.height - 64) + 'px')
    await page.mouse.click(12, 12)
    await expect(dialog).toBeVisible()
    await page.getByTestId('settings-expand').click()
    await expect(dialog).toHaveCSS('width', page.viewportSize()!.width + 'px')
    await page.getByTestId('settings-expand').click()
    await expect(page.getByTestId('settings-header').getByText('Developer', { exact: true })).toBeVisible()
    // Editing and dismissing a field must not dismiss the dialog, or select a graph node.
    const name = page.getByTestId('overview-name-input')
    await name.fill('Do not save')
    await name.press('Escape')
    await expect(name).toHaveValue('Developer')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(gear).toBeFocused()
    expect(await node!.evaluate(el => el.isConnected)).toBe(true)
    await expect(page.getByTestId('agent-reach-details')).toHaveCount(0)
    await page.goForward()
    await expect(dialog).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('overview-name-input')).toHaveValue('Developer')
    await expect(dialog).toHaveCount(0)
  })

  test('[COL-23] on touch, tapping an agent shows its gear with a 44px target', async ({ browser }) => {
    const context = await browser.newContext({ hasTouch: true, viewport: { width: 375, height: 900 } })
    try {
      const page = await context.newPage()
      await stubWebSocket(page)
      await stubApi(page, [])
      await signIn(page)
      await page.goto('/agents/links')
      const node = page.getByTestId('rf__node-a-dev')
      const gear = node.getByRole('button', { name: 'Settings for Developer' })
      await expect(gear).toHaveCSS('opacity', '0')
      await node.tap()
      await expect(page.getByTestId('agent-reach-details')).toBeVisible()
      await expect(gear).toHaveCSS('opacity', '1')
      const hit = await gear.evaluate(element => {
        const after = getComputedStyle(element, '::after')
        return Math.min(parseFloat(after.width), parseFloat(after.height))
      })
      expect(hit).toBeGreaterThanOrEqual(44)
    } finally { await context.close() }
  })

  test('[COL-23] someone who is not an admin gets no gear', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [], [], false)
    await signIn(page)
    await page.goto('/agents/links')
    const dev = page.getByTestId('rf__node-a-dev')
    await dev.locator('.agent-link-node').hover()
    await expect(page.getByTestId('agent-link-card-a-dev')).toBeVisible()
    await expect(page.locator('.agent-link-settings')).toHaveCount(0)
  })

  test('[ROOM-16] home keeps the welcome screen with fewer than two agents', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await page.route('**/api/v1/agent-links', route => fulfillJson(route, 200, { agents: agents.slice(0, 1), links: [] }))
    await signIn(page)
    await expect(page.getByRole('heading', { name: WELCOME })).toBeVisible()
    await expect(page).toHaveURL(/\/$/)
  })

  test('[COL-14] keyboard picker, reverse and confirmed deletion remain available', async ({ page }) => {
    const posted: unknown[] = []
    await stubWebSocket(page)
    await stubApi(page, posted)
    await page.route('**/api/v1/agent-links/l-new-2', route => route.fulfill({ status: 204 }))
    await signIn(page)
    await page.goto('/agents/links')
    const add = page.getByRole('button', { name: 'Add link', exact: true })
    await add.focus()
    await add.press('Enter')
    const dialog = page.getByRole('dialog')
    const from = dialog.getByLabel('Agent that asks', { exact: true })
    const to = dialog.getByLabel('Agent it can ask', { exact: true })
    await from.focus()
    await from.press('r')
    await from.press('Tab')
    await expect(to).toBeFocused()
    await to.press('s')
    await to.press('Tab')
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: 'Add link', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => posted).toEqual([{ from_agent_id: 'a-rev', to_agent_id: 'a-sec' }])
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: 'Close details' }).click()
    const original = page.getByTestId('rf__edge-l-1')
    await original.focus()
    await original.press('Enter')
    await page.getByRole('button', { name: 'Link the other direction' }).click()
    await expect.poll(() => posted.length).toBe(2)
    expect(posted[1]).toEqual({ from_agent_id: 'a-rev', to_agent_id: 'a-dev' })
    await page.getByTestId('agent-link-details').getByRole('button', { name: 'Delete', exact: true }).click()
    await page.getByRole('dialog', { name: 'Delete this link?' }).getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByTestId('rf__edge-l-new-2')).toHaveCount(0)
    await original.focus()
    await original.press('Enter')
    await expect(page.getByTestId('agent-link-details')).toContainText('Developer → Reviewer')
  })

  test('[COL-14] touch keeps a usable port and the picker creates a link', async ({ browser }) => {
    const context = await browser.newContext({ hasTouch: true, viewport: { width: 375, height: 900 } })
    try {
      const page = await context.newPage()
      const posted: unknown[] = []
      await stubWebSocket(page)
      await stubApi(page, posted)
      await signIn(page)
      await page.goto('/agents/links')
      const node = page.getByTestId('rf__node-a-rev')
      const handle = node.locator('.react-flow__handle.source')
      await expect(handle).toHaveCSS('opacity', '1')
      await node.tap()
      const targetSize = await handle.evaluate(element => {
        const hit = getComputedStyle(element, '::after')
        return [parseFloat(hit.width), parseFloat(hit.height)]
      })
      expect(Math.min(...targetSize)).toBeGreaterThanOrEqual(44)
      const add = page.getByTestId('agent-reach-details').getByRole('button', { name: 'Add link', exact: true })
      await add.tap()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByLabel('Agent that asks', { exact: true })).toHaveValue('a-rev')
      await dialog.getByLabel('Agent it can ask', { exact: true }).selectOption('a-sec')
      await dialog.getByRole('button', { name: 'Add link', exact: true }).tap()
      await expect.poll(() => posted).toEqual([{ from_agent_id: 'a-rev', to_agent_id: 'a-sec' }])
      await expect(page.getByTestId('rf__edge-l-new')).toBeAttached()
    } finally { await context.close() }
  })

  for (const theme of ['light', 'dark']) {
    for (const locale of ['en', 'ko']) {
      test(`[COL-14] agent circles fit reference widths in ${theme}/${locale}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 1440, height: 1000 })
        await stubWebSocket(page, locale)
        await stubApi(page, [])
        await signIn(page, locale)
        await page.evaluate(({ theme, locale }) => {
          localStorage.setItem('anygarden-theme', theme)
          localStorage.setItem('anygarden_locale', locale)
        }, { theme, locale })
        const graphAgents = [...agents,
          { id: 'a-design', name: '아주 긴 에이전트 이름 · Product design', description: null, actual_state: 'idle' },
          { id: 'a-docs', name: 'Documentation', description: null, actual_state: 'idle' },
        ]
        const pairs = graphAgents.slice(1).map(agent => ['a-dev', agent.id])
        pairs.push(['a-rev', 'a-dev'])
        await page.route('**/api/v1/agent-links', route => fulfillJson(route, 200, {
          agents: graphAgents,
          links: pairs.map(([from_agent_id, to_agent_id], i) => ({
            id: `visual-${i}`, from_agent_id, to_agent_id,
            created_at: '2026-11-10T00:00:00Z', updated_at: '2026-11-10T00:00:00Z',
          })),
        }))
        async function capture(name: string) {
          const path = testInfo.outputPath(`${name}.png`)
          await page.screenshot({ path })
          await testInfo.attach(name, { path, contentType: 'image/png' })
        }
        // Auto-fit must leave cards clear of the canvas's floating controls. #1067 — on desktop a
        // picked agent opens the panel without changing the zoom, so this is checked before picking.
        async function expectFitted() {
          const canvas = (await page.locator('.agent-links-root').boundingBox())!
          // #1077 — the gear lives inside its agent's circle; only the floating controls count.
          const controls = await page.locator('.agent-links-root button:not(.react-flow__node button)').all()
          for (const card of await page.locator('.react-flow__node').all()) {
            const box = (await card.boundingBox())!
            expect(box.x).toBeGreaterThanOrEqual(canvas.x)
            expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width)
            expect(box.y).toBeGreaterThanOrEqual(canvas.y)
            expect(box.y + box.height).toBeLessThanOrEqual(canvas.y + canvas.height)
            for (const control of controls) {
              // The panel fold button (#1042) is desktop only and has no box below lg.
              const button = await control.boundingBox()
              if (!button) continue
              expect(box.x >= button.x + button.width || box.x + box.width <= button.x
                || box.y >= button.y + button.height || box.y + box.height <= button.y).toBe(true)
            }
          }
        }
        for (const width of [375, 768, 1024, 1440]) {
          await page.setViewportSize({ width, height: 1000 })
          await page.evaluate(() => {
            localStorage.removeItem('anygarden_agent_links_view_v1_e2e-user')
            localStorage.removeItem('anygarden_agent_links_radial_v2_e2e-user')
            localStorage.removeItem('anygarden_agent_links_view_v2_e2e-user')
          })
          await page.goto('/agents/links')
          const hub = page.getByTestId('rf__node-a-dev')
          await expect(hub).toBeVisible()
          await expect(page.locator('.react-flow__edge')).toHaveCount(5)
          await expect(page.getByTestId('rf__node-a-design').locator('.agent-link-node__name')).toHaveText(graphAgents[3].name)
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
          // The map scales the name independently at overview zoom. Check the
          // rendered line, since font-size alone does not include transforms.
          await expect.poll(() => hub.locator('.agent-link-node__name').evaluate(el =>
            el.getBoundingClientRect().height,
          )).toBeGreaterThanOrEqual(9)
          await capture(`${theme}-${locale}-${width}`)
          await expectFitted()
          await hub.click()
          const details = page.getByRole('complementary', { name: locale === 'en' ? 'Details' : '상세', exact: true })
          await expect(details).toBeVisible()
          await expect(page.getByTestId('rf__node-a-sec')).toHaveCSS('opacity', '1')
          await expect.poll(async () => {
            const card = await hub.boundingBox(), panel = await details.boundingBox()
            return !!card && !!panel && card.x >= 0 && card.y >= 0 && card.x + card.width <= width
              && (width >= 1024 ? card.x + card.width <= panel.x : card.y + card.height <= panel.y)
          }).toBe(true)
          // On phones the details sheet takes height, so the map fits again around every agent.
          if (width < 1024) await expectFitted()
          await capture(`${theme}-${locale}-${width}-selected`)
        }
      })
    }
  }

  test('[COL-18] opens the selected existing conversation and restores the map view on return', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto('/agents/links')
    await page.getByTestId('rf__node-a-dev').click()
    await page.locator('#agent-links-panel').getByRole('button', { name: 'Open chat' }).click()
    await expect(page.getByRole('link', { name: 'Release planning', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Fix login', exact: true })).toBeVisible()
    await page.locator('.react-flow__controls-zoomin').click()
    const viewport = page.locator('.react-flow__viewport')
    await expect.poll(async () => viewport.getAttribute('style')).toContain('scale(1.2)')
    const before = await viewport.getAttribute('style')
    await page.getByRole('link', { name: 'Release planning', exact: true }).click()
    await expect(page).toHaveURL(/\/rooms\/dm-dev-1$/)
    await page.goBack()
    await expect(page).toHaveURL(/\/agents\/links$/)
    await expect(viewport).toHaveAttribute('style', before!)
  })

  test('[COL-18] narrow-screen details keep the selected node visible', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 900 })
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto('/agents/links')
    const node = page.getByTestId('rf__node-a-dev')
    await node.click()
    const details = page.getByRole('complementary', { name: 'Details', exact: true })
    await page.locator('#agent-links-panel').getByRole('button', { name: 'Open chat' }).click()
    await expect(details.getByRole('link', { name: 'Release planning', exact: true })).toBeVisible()
    await expect.poll(async () => {
      const n = await node.boundingBox(), d = await details.boundingBox()
      return !!n && !!d && n.y >= 0 && n.y + n.height <= d.y
    }).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  })

  test('[COL-18] creates one new conversation for the selected agent', async ({ page }) => {
    const dmPosts: string[] = []
    await stubWebSocket(page)
    await stubApi(page, [], dmPosts)
    await signIn(page)
    await page.goto('/agents/links')
    await page.getByTestId('rf__node-a-dev').click()
    await page.getByRole('button', { name: 'New conversation', exact: true }).click()
    await expect(page).toHaveURL(/\/rooms\/dm-new$/)
    expect(dmPosts).toEqual(['a-dev'])
  })

  test('[COL-18] non-admins can open accessible history without a create button', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [], [], false)
    await signIn(page)
    await page.goto('/agents/links')
    await page.getByTestId('rf__node-a-dev').click()
    await page.locator('#agent-links-panel').getByRole('button', { name: 'Open chat' }).click()
    await expect(page.getByRole('link', { name: 'Release planning', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0)
  })
})

test.describe('question chains', () => {
  test('[COL-17] a running chain shows on the thread reply row and its call tree in the thread', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await page.goto(`/rooms/${ROOM_ID}`)
    await expect(page.getByText('Please check the release')).toBeVisible()

    // #1013 — the thread reply row carries the progress; no separate card.
    await expect(page.getByTestId('thread-working')).toHaveText('Security answering')
    await expect(page.getByTestId('peer-chain-progress')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Stop/ })).toHaveCount(1)
    const row = page.locator(`[data-thread-trigger="${ROOT_ID}"]`)
    await row.hover()
    await expect(page.getByTestId('peer-chain-hover')).toContainText('Reviewer → Security')
    await row.click()

    await expect(page.getByTestId('thread-panel-root').getByText('Reviewer → Security').first()).toBeVisible()
  })

  test('a thread with long questions opens scrolled to its end, without shifting the panel', async ({ page }) => {
    // #1013 — following the newest reply used scrollIntoView, whose default
    // block "start" could not be met by the viewport alone, so the browser
    // scrolled the overflow-hidden ScrollArea root too: the top slid under
    // the header and the bottom went blank.
    const long = 'The release notes, the audit log and the token check all need a look. '.repeat(40)
    const history = HISTORY.map(msg => (msg.id === ROOT_ID ? msg : { ...msg, content: `${msg.content} ${long}` }))
    await page.setViewportSize({ width: 1280, height: 900 })
    await stubWebSocket(page)
    await stubApi(page, [], [], true, history)
    await signIn(page)
    await page.goto(`/rooms/${ROOM_ID}`)
    await page.locator(`[data-thread-trigger="${ROOT_ID}"]`).first().click()

    const viewport = page.getByTestId('thread-panel-root').locator('[data-radix-scroll-area-viewport]')
    await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
    expect(await viewport.evaluate(el => (el.parentElement as HTMLElement).scrollTop)).toBe(0)
  })
})

/** #1042 — the details panel folds and resizes like the chat rail, on its own (#1067: only with a selection). */
test.describe('overview side panel', () => {
  const panel = (page: Page) => page.getByRole('complementary', { name: 'Details' })
  const handle = (page: Page) => page.getByTestId('agent-links-panel-resize-handle')
  const width = async (locator: Locator) => Math.round((await locator.boundingBox())!.width)
  const pick = (page: Page, id = 'a-dev') => page.getByTestId(`rf__node-${id}`).locator('.agent-link-node').click()

  async function openOverview(page: Page, width = 1440) {
    await page.setViewportSize({ width, height: 800 })
    await stubWebSocket(page)
    await stubApi(page, [])
    await signIn(page)
    await expect(page).toHaveURL(/\/agents\/links$/)
  }

  test('[COL-21] dragging the edge resizes the panel and the width survives a reload', async ({ page }) => {
    await openOverview(page)
    await expect(page.locator('#agent-links-panel')).toHaveCount(0)
    await pick(page)
    await expect(panel(page)).toBeVisible()
    expect(await width(panel(page))).toBe(320)

    const box = (await handle(page).boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 60, y, { steps: 3 })
    await page.mouse.move(x - 120, y, { steps: 3 })
    await page.mouse.up()
    expect(await width(panel(page))).toBe(440)

    await page.reload()
    await pick(page)
    await expect(panel(page)).toBeVisible()
    expect(await width(panel(page))).toBe(440)

    await handle(page).dblclick()
    await expect.poll(() => width(panel(page))).toBe(320)
  })

  test('[COL-21] the toolbar folds the panel, the map widens, and picking an agent opens it again', async ({ page }) => {
    // Folding the chat rail must not fold the overview panel.
    await page.addInitScript(() => localStorage.setItem('anygarden_room_work_open', 'false'))
    await openOverview(page)
    const canvas = page.getByRole('region', { name: 'Agent link map' })
    await expect(page.getByRole('button', { name: 'Hide side panel' })).toHaveCount(0)
    await pick(page)
    await expect(panel(page)).toBeVisible()
    const before = await width(canvas)

    await page.getByRole('button', { name: 'Hide side panel' }).click()
    await expect(panel(page)).toBeHidden()
    await expect.poll(() => width(canvas)).toBeGreaterThan(before)

    await pick(page, 'a-rev')
    await expect(panel(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Hide side panel' })).toHaveAttribute('aria-expanded', 'true')
  })

  test('[COL-21] below the desktop breakpoint there is no fold button or handle', async ({ page }) => {
    await openOverview(page, 800)
    await pick(page)
    await expect(panel(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Hide side panel' })).toBeHidden()
    await expect(handle(page)).toBeHidden()
  })
})

test.describe('Agent directory', () => {
  test('a member can move between views and open a chosen conversation without requesting admin data', async ({
    page,
  }) => {
    await stubWebSocket(page)
    const dmPosts: string[] = []
    await stubApi(page, [], dmPosts, false)
    const adminCalls: string[] = []
    page.on('request', (request) => {
      if (/^\/api\/v1\/(agents(?:\/|$)|turns$)/.test(new URL(request.url()).pathname)) adminCalls.push(request.url())
    })
    await signIn(page)
    await page.getByRole('link', { name: 'Members', exact: true }).click()
    await expect(page.getByTestId('sidebar-agent-links')).toHaveAttribute('aria-current', 'page')
    const search = page.getByRole('searchbox')
    await search.fill('devel')
    const row = page.getByTestId('member-a-dev')
    await row.getByRole('button', { name: 'Developer' }).press('Enter')
    const panel = page.locator('#agent-links-panel')
    await page.locator('#agent-links-panel').getByRole('button', { name: 'Open chat' }).click()
    await expect(panel.getByRole('link', { name: 'Fix login' })).toBeVisible()
    await expect(panel.getByRole('link', { name: /e2e-room/ })).toHaveAttribute('href', '/rooms/room-1')
    await expect(panel.getByRole('button', { name: 'Settings' })).toHaveCount(0)
    await expect(panel.getByTestId('agent-open-tasks')).toHaveCount(0)
    await expect(panel.getByTestId('agent-open-activity')).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'Workspace' })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'New conversation' })).toHaveCount(0)
    await panel.getByRole('link', { name: 'Show on map' }).click()
    await expect(page.getByTestId('agent-reach-details')).toContainText('Developer')
    await page.goBack()
    await expect(search).toHaveValue('devel')
    await expect(row).toHaveAttribute('data-state', 'selected')
    await expect(panel.getByRole('button', { name: 'Open chat' })).toHaveAttribute('aria-expanded', 'true')
    await panel.getByRole('link', { name: 'Fix login' }).click()
    await expect(page).toHaveURL(/\/rooms\/dm-dev-2$/)
    const chats = page.locator('#sidebar-agents-list').getByRole('group', { name: 'Developer' })
    await expect(chats.getByTestId('sidebar-dm-dm-dev-2')).toHaveCount(1)
    await expect(chats.getByTestId('sidebar-dm-dm-dev-1')).toHaveCount(1)
    await page.goBack()
    await expect(search).toHaveValue('devel')
    await expect(row).toHaveAttribute('data-state', 'selected')
    await search.fill('not here')
    await expect(panel).toHaveCount(0)
    await expect(page.getByText('No matching agents.')).toBeVisible()
    await page.getByRole('button', { name: 'Reset filters' }).last().click()
    await expect(page.locator('tbody tr')).toHaveCount(3)
    await page.getByLabel('Status', { exact: true }).selectOption('unavailable')
    await expect(page.locator('tbody tr')).toHaveCount(1)
    await expect(page.getByTestId('member-a-sec')).toBeVisible()
    expect(adminCalls).toEqual([])
    expect(dmPosts).toEqual([])
  })

  test('admins filter by machine, engine and model and reach the selected settings page', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, [])
    const devAgent = {
      ...agents[0],
      desired_state: 'running',
      restart_policy: 'never',
      model: 'custom-v1',
      permission_level: 'standard',
      placement: { machine_id: 'm', machine_name: 'studio-02', machine_hostname: 'lab', is_local: true },
    }
    await page.route('**/api/v1/agents', (route) => fulfillJson(route, 200, [devAgent]))
    await page.route('**/api/v1/agents/a-dev', (route) => fulfillJson(route, 200, devAgent))
    await page.route('**/api/v1/**/models', (route) =>
      fulfillJson(route, 200, { engine: 'codex-cli', models: [], default_model: '', reasoning_levels: [] }),
    )
    await signIn(page)
    await page.goto('/agents/members')
    const search = page.getByRole('searchbox')
    await search.fill('STUDIO-02')
    const row = page.getByTestId('member-a-dev')
    await expect(row).toBeVisible()
    await search.fill('custom-v1')
    await page.getByLabel('Engine', { exact: true }).selectOption('codex-cli')
    await expect(page.locator('tbody tr')).toHaveCount(1)
    const choose = row.getByRole('button', { name: 'Developer', exact: true })
    await choose.click()
    const rail = page.getByTestId('agent-reach-details')
    await expect(rail).toContainText('studio-02')
    for (const [name, target] of [
      [/custom-v1/, 'runtime'],
      [/studio-02/, 'runtime'],
      [/Permission/, 'permissions'],
      [/Workspace/, 'workspace'],
    ] as const) {
      const shortcut = rail.getByRole('button', { name }).first()
      await shortcut.press('Enter')
      const dialog = page.getByTestId('agent-settings-dialog')
      await expect(dialog.locator('nav button')).toHaveCount(7)
      await expect(page.getByTestId('agent-settings-tab-' + target)).toHaveAttribute('aria-current', 'page')
      if (target === 'workspace') await expect(page.getByTestId('manifest-panel')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(shortcut).toBeFocused()
      await expect(search).toHaveValue('custom-v1')
    }
    for (const view of ['tasks', 'activity']) {
      const trigger = rail.getByTestId('agent-open-' + view)
      await trigger.press('Enter')
      await expect(page.getByRole('dialog')).toContainText('Developer')
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
    }
    await choose.click()
    await expect(page.locator('#agent-links-panel')).toHaveCount(0)
    await row.getByRole('button', { name: 'Settings for Developer' }).press('Enter')
    await expect(page.getByTestId('settings-header').getByText('Developer', { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/agents\/a-dev\/settings$/)
    await page.getByTestId('settings-return').click()
    await expect(row.getByRole('button', { name: 'Settings for Developer' })).toBeFocused()
    await expect(search).toHaveValue('custom-v1')
    await expect(row).toHaveAttribute('data-state', 'selected')
    await expect(page.getByTestId('sidebar-tasks')).toHaveCount(0)
    await page.getByTestId('sidebar-inbox').click()
    await page.getByTestId('inbox-tab-task').click()
    await expect(page).toHaveURL(/inbox\?type=task$/)
    await expect(page.getByTestId('sidebar-inbox')).toHaveAttribute('aria-current', 'page')
    await page.getByTestId('sidebar-inbox').click()
    await expect(page.getByTestId('inbox-tab-all')).toHaveAttribute('aria-current', 'page')
  })

  test('narrow directory retains scroll and the selected row after a tab switch', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await stubWebSocket(page, 'ko')
    await stubApi(page, [], [], false)
    const team = Array.from({ length: 40 }, (_, i) => ({
      ...agents[0],
      id: 'a-' + i,
      name: '사용자 접근성 테스트를 담당하는 품질 검증 에이전트 ' + i,
    }))
    await page.route('**/api/v1/agent-links', (route) => fulfillJson(route, 200, { agents: team, links: [] }))
    await signIn(page, 'ko')
    await page.goto('/agents/members')
    const row = page.getByTestId('member-a-27')
    await row.getByRole('button').click()
    await expect(page.locator('#agent-links-panel')).toContainText(team[27].name)
    await page.getByRole('link', { name: '관계도', exact: true }).click()
    await page.getByRole('link', { name: '멤버', exact: true }).click()
    await expect(row).toBeInViewport()
    await expect(page.getByTestId('members-scroll')).toHaveJSProperty(
      'scrollWidth',
      await page.getByTestId('members-scroll').evaluate((el) => el.clientWidth),
    )
    await page.getByRole('button', { name: '상세 닫기' }).click()
    await expect(page.locator('#agent-links-panel')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  })
})

test('radial view preserves the original centres and zoom and fits a dense hub', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  await signIn(page)
  const peers = Array.from({ length: 50 }, (_, i) => ({ ...agents[1], id: 'peer-' + i, name: 'Peer ' + i }))
  await page.route('**/api/v1/agent-links', route => fulfillJson(route, 200, {
    agents: [agents[0], ...peers],
    links: peers.map(peer => ({ id: peer.id, from_agent_id: agents[0].id, to_agent_id: peer.id })),
  }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => {
    localStorage.setItem('anygarden_agent_links_layout_e2e-user', 'layered')
    localStorage.removeItem('anygarden_agent_links_view_v2_e2e-user')
    localStorage.setItem('anygarden_agent_links_view_v1_e2e-user', JSON.stringify({
      positions: { 'a-dev': { x: 100, y: 120 } }, viewport: { x: 24, y: 48, zoom: 1 },
    }))
  })
  await page.goto('/agents/links')
  const hub = page.getByTestId('rf__node-a-dev')
  const radial = page.getByRole('button', { name: 'Radial', exact: true })
  await expect(hub).toHaveCSS('width', '72px')
  const center = () => hub.evaluate(el => {
    const m = new DOMMatrix(getComputedStyle(el).transform)
    return [m.e + el.offsetWidth / 2, m.f + el.offsetHeight / 2]
  })
  await expect.poll(center).toEqual([170, 190])
  const viewport = page.locator('.react-flow__viewport')
  await expect(viewport).toHaveAttribute('style', /translate\(24px, 48px\) scale\(1\)/)
  await radial.press('Enter')
  await expect(radial).toHaveAttribute('aria-pressed', 'true')
  await expect(radial).toBeFocused()
  await expect(page.locator('.agent-link-direction')).toHaveCount(50)
  await expect.poll(() => page.locator('.react-flow').evaluate(el => {
    const bounds = el.getBoundingClientRect()
    return [...el.querySelectorAll('.react-flow__node')].every(node => {
      const r = node.getBoundingClientRect()
      return r.left >= bounds.left && r.right <= bounds.right && r.top >= bounds.top && r.bottom <= bounds.bottom
    })
  })).toBe(true)
  await page.reload()
  await expect(radial).toHaveAttribute('aria-pressed', 'true')
  await radial.click()
  await expect.poll(center).toEqual([170, 190])
  await expect(viewport).toHaveAttribute('style', /translate\(24px, 48px\) scale\(1\)/)
})

test('settings opens the selected agent on the map and mobile shortcuts preserve its sheet', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  const directory = agents.map(agent => ({ ...agent, permission_level: 'standard', restart_policy: 'never' }))
  await page.route('**/api/v1/agents', route => fulfillJson(route, 200, directory))
  await page.route('**/api/v1/master-chat', route => fulfillJson(route, 200, { agent: null, room_id: null, can_designate: true }))
  await signIn(page)
  await page.goto('/agents/a-dev/settings')
  await page.getByRole('link', { name: 'Manage links on map' }).click()
  await expect(page).toHaveURL(/agents\/links$/)
  const rail = page.getByTestId('agent-reach-details')
  await expect(rail.getByRole('heading', { level: 2 })).toHaveText('Developer')
  for (const width of [768, 375]) {
    await page.setViewportSize({ width, height: 812 })
    const launcher = page.getByTestId('master-chat-launcher')
    await expect(page.locator('.launcher-dock button')).toHaveCount(1)
    await expect.poll(async () => (await launcher.boundingBox())!.y).toBeLessThan(60)
    await rail.getByRole('button', { name: /Permission/ }).click()
    await expect(page.getByTestId('agent-settings-dialog').locator('nav select')).toHaveValue('permissions')
    await expect(page.getByTestId('overview-permission-select')).toHaveValue('standard')
    await page.getByTestId('settings-return').click()
    await expect(rail).toBeVisible()
  }
})

test('agent instructions stay scoped to the agent across navigation, then save explicitly', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  const directory = agents.map(agent => ({ ...agent, agents_md: agent.name, permission_level: 'standard', restart_policy: 'never' }))
  const saved: string[] = []
  await page.route('**/api/v1/agents', route => fulfillJson(route, 200, directory))
  await page.route('**/api/v1/**/models', route => fulfillJson(route, 200, { models: [], reasoning_levels: [] }))
  await page.route(/\/api\/v1\/agents\/a-(dev|rev)$/, route => {
    const item = directory.find(agent => route.request().url().endsWith('/' + agent.id))!
    if (route.request().method() === 'PUT') {
      saved.push(item.id)
      item.agents_md = route.request().postDataJSON().agents_md
    }
    return fulfillJson(route, 200, item)
  })
  await signIn(page)
  await page.goto('/agents/members')
  const search = page.getByRole('searchbox')
  const editor = page.getByTestId('agent-edit-file-content')
  const open = async (id: string) => {
    await page.locator('#member-settings-' + id).press('Enter')
    await page.getByTestId('agent-settings-tab-permissions').click()
    await expect(page.getByTestId('overview-permission-select')).toHaveValue('standard')
    await page.getByTestId('agent-settings-tab-workspace').click()
  }
  await search.fill('Developer')
  await open('a-dev')
  await editor.fill('개발자 작업 지침')
  await page.getByTestId('settings-expand').click()
  await expect(editor).toHaveValue('개발자 작업 지침')
  await page.goBack()
  await expect(search).toHaveValue('Developer')
  await expect(page.locator('#member-settings-a-dev')).toBeFocused()
  await expect(page.getByTestId('member-a-dev')).toHaveAttribute('data-state', 'selected')
  await search.clear()
  await open('a-rev')
  await expect(editor).toHaveValue('Reviewer')
  await page.getByTestId('settings-return').click()
  await open('a-dev')
  await expect(editor).toHaveValue('개발자 작업 지침')
  expect(saved).toEqual([])
  await page.getByTestId('agent-edit-save').click()
  await expect.poll(() => saved).toEqual(['a-dev'])
  await expect(page.getByTestId('agent-edit-save')).toBeDisabled()
  await page.reload()
  await page.getByTestId('agent-settings-tab-workspace').click()
  await expect(editor).toHaveValue('개발자 작업 지침')
})

test('chat retains the same composer and unsent text behind agent settings', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  await page.route('**/api/v1/agents', route => fulfillJson(route, 200, [agents[0]]))
  await page.route('**/api/v1/**/models', route => fulfillJson(route, 200, { models: [], reasoning_levels: [] }))
  await signIn(page)
  await page.goto('/rooms/' + ROOM_ID)
  const composer = page.getByTestId('message-composer').locator('textarea')
  await composer.fill('후속 질문 작성 중')
  const original = await composer.elementHandle()
  const trigger = page.getByTestId('sidebar-agent-actions-a-dev').getByTestId('agent-settings-menu-trigger')
  await trigger.press('Enter')
  await page.getByTestId('agent-menu-settings').click()
  await expect(page.getByTestId('overview-name-input')).toHaveValue('Developer')
  await page.getByTestId('settings-return').click()
  await expect(trigger).toBeFocused()
  expect(await original!.evaluate(el => el.isConnected)).toBe(true)
  await expect(composer).toHaveValue('후속 질문 작성 중')
})

test('a blur save that completes after closing refreshes the mounted directory', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  const directory = agents.map(agent => ({ ...agent, restart_policy: 'never' }))
  await page.route('**/api/v1/**/models', route => fulfillJson(route, 200, { models: [], reasoning_levels: [] }))
  await page.route('**/api/v1/agents', route => fulfillJson(route, 200, directory))
  await page.route('**/api/v1/agent-links', route => fulfillJson(route, 200, { agents: directory, links: [] }))
  let resume!: () => void
  const closed = new Promise<void>(resolve => { resume = resolve })
  await page.route('**/api/v1/agents/a-dev', async route => {
    const dev = directory.find(a => a.id === 'a-dev')!
    if (route.request().method() === 'PUT') {
      await closed
      dev.name = route.request().postDataJSON().name
    }
    return fulfillJson(route, 200, dev)
  })
  await signIn(page)
  await page.goto('/agents/members')
  await page.locator('#member-settings-a-dev').click()
  await page.getByTestId('overview-name-input').fill('Developer 2')
  await page.getByTestId('settings-return').click()
  await expect(page.getByTestId('agent-settings-dialog')).toHaveCount(0)
  resume()
  await expect(page.getByTestId('member-a-dev')).toContainText('Developer 2')
})

test('non-admin direct settings links redirect before the admin directory is requested', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [], [], false)
  let reads = 0
  await page.route('**/api/v1/agents', route => { reads++; return fulfillJson(route, 403, {}) })
  await signIn(page)
  await page.goto('/agents/a-dev/settings')
  await expect(page).toHaveURL(/\/agents\/links$/)
  await expect(page.getByTestId('agent-settings-page')).toHaveCount(0)
  expect(reads).toBe(0)
})

test('returning from settings restores a scrolled directory and its keyboard target', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  const team = Array.from({ length: 48 }, (_, i) => ({
    ...agents[0], id: 'dev-' + i, name: 'Developer ' + i, permission_level: 'standard',
  }))
  await page.route('**/api/v1/agent-links', route => fulfillJson(route, 200, { agents: team, links: [] }))
  await page.route('**/api/v1/agents', route => fulfillJson(route, 200, team))
  await page.route('**/api/v1/**/models', route => fulfillJson(route, 200, { models: [], reasoning_levels: [] }))
  await signIn(page)
  await page.goto('/agents/members')
  const row = page.getByTestId('member-dev-36')
  const scroll = page.getByTestId('members-scroll')
  await row.getByRole('button', { name: 'Developer 36', exact: true }).click()
  const gear = page.locator('#member-settings-dev-36')
  await gear.focus()
  const top = await scroll.evaluate(el => el.scrollTop)
  expect(top).toBeGreaterThan(0)
  await gear.press('Enter')
  await expect(page.getByTestId('overview-name-input')).toHaveValue('Developer 36')
  await page.getByTestId('settings-return').click()
  await expect(gear).toBeFocused()
  await expect(row).toHaveAttribute('data-state', 'selected')
  await expect(scroll).toHaveJSProperty('scrollTop', top)
})

// The same authenticated fixture exercises the map, history and original room.
async function stubRuns(page: Page, locale = 'en') {
  const ko = locale === 'ko'
  const makeRun = (i: number) => ({
    request_id: 'run-' + i, agent_id: i % 2 ? 'a-rev' : 'a-dev',
    agent_name: i % 2 ? 'Reviewer' : 'Developer', room_id: ROOM_ID, room_name: ko ? '제품팀' : 'Product',
    title: (ko ? ['로그인 화면 오류 안내 개선', '변경 사항 코드 리뷰', '모바일 입력 화면 점검', '검토 보고서 공유', '로그인 화면 테스트'] :
      ['Improve login error messages', 'Review the changes', 'Check mobile input', 'Share the review', 'Test login'])[i] ?? 'Task ' + i,
    created_at: '2026-12-17T10:00:00.123456+00:00', completed_at: null, retry_count: 0,
    state: ['completed', 'leased', 'pending', 'failed', 'cancelled'][i % 5],
    source_message_id: i === 1 ? null : ROOT_ID,
  })
  const runs = Array.from({ length: 28 }, (_, i) => makeRun(i))
  if (ko) {
    const more = ['회원가입 폼 문구 검토', '모바일 키보드 동작 확인', '비밀번호 재설정 안내 수정', '로그인 요청 시간 초과 조사', '인증 화면 대비 점검', '입력 오류 재현', '테스트 결과 정리', '웹 접근성 기준 확인', '변경 이력 작성', '회귀 테스트 실행']
    runs.forEach((run, i) => {
      if (i >= 5 && i < 5 + more.length) run.title = more[i - 5]
      run.created_at = new Date(Date.parse(run.created_at) - i * 720000).toISOString()
    })
  }
  const approval = {
    id: 'report', task_title: ko ? '검토 보고서 공유' : 'Share review', operating_room_id: ROOM_ID, task_room_id: ROOM_ID,
    artifact_filename: 'login-review.pdf', artifact_url: '/api/v1/rooms/room-1/artifacts/report',
    target_label: ko ? '제품팀' : 'Product team', target_alias: 'product', target_url: 'https://example.test/reviews',
    action_kind: 'submission', summary: ko ? '제품팀에 검토 보고서를 전송합니다.' : 'Send the report to the product team.',
    input_revision: 2, source_result_version: 1, created_at: runs[0].created_at,
    status: 'pending', is_current: true, can_decide: true,
  }
  const calls = { decisions: 0, error: 0, queries: [] as URLSearchParams[], approval }
  await page.route(/\/api\/v1\/turns(\?|\/run-|$)/, route => {
    const { pathname, searchParams } = new URL(route.request().url())
    const id = pathname.split('/')[4]
    if (calls.error) return fulfillJson(route, calls.error, {})
    if (id) {
      const run = runs.find(r => r.request_id === id)
      return run ? fulfillJson(route, 200, { ...run, parents: id === 'run-1' ? [runs[0]] : [],
        children: id === 'run-0' ? [runs[1]] : [], approval_room_id: ROOM_ID, approval_ids: id === 'run-0' ? ['report'] : [] })
        : fulfillJson(route, 404, {})
    }
    calls.queries.push(searchParams)
    const filtered = runs.filter(r => (!searchParams.has('agent_id') || r.agent_id === searchParams.get('agent_id'))
      && (!searchParams.has('state') || r.state === searchParams.get('state'))
      && (!searchParams.has('q') || r.title.includes(searchParams.get('q')!)))
    const start = filtered.findIndex(r => r.request_id === searchParams.get('before_request_id')) + 1
    return fulfillJson(route, 200, filtered.slice(start, start + Number(searchParams.get('limit'))))
  })
  await page.route('**/rooms/room-1/execution-approvals?request_id=run-0', route =>
    fulfillJson(route, 200, [approval, { ...approval, id: 'unrelated' }]))
  await page.route('**/execution-approvals/report/decision', async route => {
    calls.decisions++
    Object.assign(approval, { status: 'unknown', decision: 'approve', can_decide: false })
    await fulfillJson(route, 200, approval)
  })
  return calls
}

test('[COL-24] [EXE-06] run detail keeps delegation, original, approval and delivery distinct', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  const calls = await stubRuns(page)
  await signIn(page)
  await page.getByTestId('rf__node-a-dev').click()
  const recent = page.getByTestId('recent-runs')
  await expect(recent.locator('a')).toHaveCount(4)
  await page.getByRole('link', { name: 'Runs', exact: true }).click()
  await expect(page).toHaveURL(/runs\?run=run-0$/)
  const detail = page.getByTestId('run-detail')
  await expect(detail).toContainText('Improve login error messages')
  await expect(detail.getByTestId('execution-approval-unrelated')).toHaveCount(0)
  await detail.getByRole('link', { name: /Review the changes/ }).press('Enter')
  await expect(detail).toContainText('Original message unavailable')
  await expect(detail.getByTestId('execution-approval-report')).toHaveCount(0)
  await detail.getByRole('link', { name: /Improve login/ }).click()
  await detail.getByTestId('execution-approval-approve-report').click()
  await expect(detail.getByTestId('execution-effect-report')).toBeVisible()
  await expect(detail.getByTestId('execution-approval-approve-report')).toHaveCount(0)
  expect(calls.decisions).toBe(1)
  await detail.getByRole('link', { name: 'Open triggering message' }).click()
  await expect(page).toHaveURL(/rooms\/room-1\?message=msg-root/)
  await page.goBack()
  await expect(detail.getByTestId('execution-effect-report')).toBeVisible()
  await page.getByRole('link', { name: 'Map', exact: true }).click()
  await page.getByRole('link', { name: 'View runs' }).click()
  await expect(page).toHaveURL(/runs\?agent=a-dev$/)
  await expect(page.locator('tbody tr')).toHaveCount(14)
})

test('[COL-24] run history retries, pages, filters and drops revoked data', async ({ page }) => {
  await stubWebSocket(page)
  await stubApi(page, [])
  const calls = await stubRuns(page)
  await signIn(page)
  calls.error = 503
  await page.goto('/agents/runs')
  await expect(page.getByText('Could not load records.')).toBeVisible()
  calls.error = 0
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await page.getByRole('button', { name: 'Older runs' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(3)
  expect(calls.queries.at(-1)?.get('before_request_id')).toBe('run-24')
  await page.getByRole('button', { name: 'Newer runs' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(25)
  await page.getByRole('searchbox').fill('login')
  await page.getByRole('searchbox').press('Enter')
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.getByRole('combobox', { name: 'Status' }).selectOption('completed')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  calls.approval.is_current = false
  await page.locator('tbody button').click()
  await expect(page.getByTestId('execution-approval-report')).toBeVisible()
  await expect(page.getByTestId('execution-approval-approve-report')).toHaveCount(0)
  calls.error = 403
  await page.locator('main > div').first().getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByTestId('run-detail')).toHaveCount(0)
  await expect(page).not.toHaveURL(/agents\/runs/)
})

test('[COL-24] regular users cannot open run history or fetch admin data', async ({ page }) => {
  const calls: string[] = []
  await stubWebSocket(page)
  await stubApi(page, [], [], false)
  page.on('request', req => { if (/\/api\/v1\/turns(\?|\/run-|$)/.test(req.url())) calls.push(req.url()) })
  await signIn(page)
  await page.goto('/agents/runs?run=run-0')
  await expect(page.getByTestId('rf__node-a-dev')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Runs', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('recent-runs')).toHaveCount(0)
  expect(calls).toEqual([])
})

for (const theme of ['light', 'dark']) for (const locale of ['ko', 'en']) {
  test(`[COL-24] workspace viewport checks in ${theme}/${locale}`, async ({ browser }, testInfo) => {
    test.setTimeout(90000)
    const hasTouch = theme === 'dark'
    const page = await browser.newPage({ hasTouch, reducedMotion: 'reduce' })
    try {
      await stubWebSocket(page, locale)
      await stubApi(page, [])
      await stubRuns(page, locale)
      const directory = agents.map(agent => ({ ...agent, engine: 'codex-cli', permission_level: 'standard', restart_policy: 'never' }))
      await page.route('**/api/v1/agents', route => fulfillJson(route, 200, directory))
      await page.route('**/api/v1/agents/a-dev', route => fulfillJson(route, 200, directory[0]))
      await page.route('**/api/v1/**/models', route => fulfillJson(route, 200, { models: [], reasoning_levels: [] }))
      await page.addInitScript(value => localStorage.setItem('anygarden-theme', value), theme)
      await signIn(page, locale)
      const views = [
        ['/agents/links', 'rf__node-a-dev'],
        ['/agents/members', 'member-a-dev'],
        ['/agents/a-dev/settings', 'agent-settings-page'],
        ['/rooms/room-1', 'message-composer'],
        ['/agents/runs?run=run-0', 'execution-approval-approve-report'],
      ]
      for (const [path, id] of views) {
        await page.goto(path)
        await expect(page.getByTestId(id).first()).toBeAttached()
        for (const width of [1440, 1024, 768, 375]) {
          await page.setViewportSize({ width, height: 900 })
          await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
          const compact = !hasTouch && width >= 768
          const labelSize = compact ? '13px' : '14px'
          if (path === '/agents/links') {
            await expect(page.getByTestId(id).locator('.agent-link-node__name')).toHaveCSS('font-size', '12px')
            await expect(page.locator('main h1.text-lead')).toHaveCSS('font-size', compact ? '18px' : '20px')
            await expect(page.locator('main h1.text-lead').locator('..')).toHaveCSS('height', compact ? '52px' : '60px')
          }
          if (path === '/agents/members') {
            await expect(page.getByTestId(id)).toHaveCSS('font-size', labelSize)
            await expect(page.getByTestId(id)).toHaveCSS('height', compact ? '52px' : '68px')
          }
          if (path.endsWith('/settings')) {
            await expect(page.locator('#section-title')).toHaveCSS('font-size', compact ? '18px' : '20px')
            const name = page.getByTestId('overview-name-input')
            await expect(name).toHaveCSS('font-size', width < 768 ? '16px' : labelSize)
            if (compact && width === 1440) {
              await expect(page.locator('.settings-field').filter({ has: name })).toHaveCSS('height', '40px')
              await expect(page.getByTestId('overview-connection-summary')).toHaveCSS('min-height', '24px')
            }
          }
          if (path.startsWith('/rooms/')) {
            await expect(page.getByTestId('sidebar-root').locator('.text-caption').first()).toHaveCSS('font-size', labelSize)
            await expect(page.locator('.markdown-prose').first()).toHaveCSS('font-size', '14px')
            await expect(page.getByTestId(id).locator('textarea')).toHaveCSS('font-size', width < 768 ? '16px' : '14px')
          }
          if (path.startsWith('/agents/runs')) {
            const row = page.locator('tbody button').first()
            await expect(row).toBeVisible()
            await expect(row).toHaveCSS('font-size', labelSize)
            await expect(row).toHaveCSS('height', compact ? '48px' : '56px')
            await expect(page.locator('.agent-run-row').first()).toHaveCSS('height', compact ? '48px' : '56px')
            const button = page.getByTestId(id)
            await button.scrollIntoViewIfNeeded()
            const bounds = (await button.boundingBox())!
            expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
            if (hasTouch) expect(bounds.height).toBeGreaterThanOrEqual(44)
            await button.click({ trial: true })
            await page.locator('#agent-links-panel > div').last().evaluate(el => el.scrollTop = 0)
          }
          if (process.env.WORKSPACE_CAPTURES && locale === 'ko' && ((width === 1440 && theme === 'light') || (width === 375 && theme === 'dark'))) {
            await page.screenshot({ path: testInfo.outputPath(`${id}-${width}.png`), animations: 'disabled' })
          }
        }
      }
    } finally {
      await page.close()
    }
  })
}

test('[COL-14] [COL-18] [COL-24] map and members share the selected agent, actions and latest run', async ({ page }) => {
  const dms: string[] = []
  const posted: unknown[] = []
  await stubWebSocket(page)
  await stubApi(page, posted, dms)
  const calls = await stubRuns(page)
  const dev = {
    ...agents[0], desired_state: 'running', model: 'custom-v1', permission_level: 'standard',
    placement: { machine_id: 'm', machine_name: 'studio-02', is_local: true },
  }
  await page.route('**/api/v1/agents', route => fulfillJson(route, 200, [dev]))
  await page.route('**/api/v1/agents/a-dev', route => fulfillJson(route, 200, dev))
  await page.route('**/api/v1/**/models', route => fulfillJson(route, 200, { models: [], reasoning_levels: [] }))
  await page.route('**/api/v1/rooms?is_dm=true&representative_agent_id=a-dev', route =>
    fulfillJson(route, 200, [{ id: 'dm-existing', name: 'Existing chat', is_dm: true, representative_agent_id: 'a-dev' }]))
  await signIn(page)
  await page.getByTestId('rf__node-a-dev').click()
  const rail = page.getByTestId('agent-reach-details')
  const latest = rail.getByTestId('agent-latest-run')
  for (const view of ['Map', 'Members']) {
    if (view === 'Members') await page.getByRole('link', { name: view, exact: true }).click()
    await expect(rail.getByRole('heading', { name: 'Developer' })).toBeVisible()
    await expect(rail.locator('h2')).toHaveCSS('font-size', '18px')
    await expect(rail.locator('h3').first()).toHaveCSS('font-size', '13px')
    await expect(latest.locator('time')).toHaveCSS('font-size', '12px')
    await expect(rail.getByRole('link', { name: 'Open chat' })).toHaveAttribute('href', '/rooms/dm-existing')
    await expect(rail.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    await expect(rail).toContainText('custom-v1')
    await expect(rail).toContainText('studio-02')
    await expect(rail.getByRole('button', { name: 'Reviewer', exact: true })).toHaveAccessibleDescription('Available')
    await expect(latest.getByRole('link', { name: /Improve login/ })).toHaveAttribute('href', '/agents/runs?agent=a-dev&run=run-0')
    await expect(latest.locator('time')).toHaveAttribute('datetime', /2026-12-17/)
    if (view === 'Map') {
      await expect(page.getByTestId('recent-runs').locator('a')).toHaveCount(4)
      expect(calls.queries.filter(q => q.get('agent_id') === 'a-dev')).toHaveLength(1)
      await rail.getByRole('button', { name: 'Settings', exact: true }).press('Enter')
      await page.getByTestId('settings-return').click()
      await expect(rail.getByRole('button', { name: 'Settings', exact: true })).toBeFocused()
    }
  }
  await rail.getByRole('button', { name: 'Reviewer', exact: true }).click()
  await expect(latest).toContainText('Review the changes')
  await expect(latest).not.toContainText('Improve login')
  await expect(rail.getByRole('link', { name: 'Open chat' })).toHaveCount(0)
  await expect(rail.getByRole('button', { name: 'New conversation' })).toBeVisible()
  await rail.getByRole('button', { name: 'Add link' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Agent it can ask', { exact: true }).selectOption('a-sec')
  await dialog.getByRole('button', { name: 'Add link' }).click()
  await expect(rail.getByRole('button', { name: 'Security', exact: true })).toBeVisible()
  expect(posted).toEqual([{ from_agent_id: 'a-rev', to_agent_id: 'a-sec' }])
  expect(dms).toEqual([])
})
