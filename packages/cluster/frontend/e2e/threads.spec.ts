import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * The thread composer contract, exercised in a real browser.
 *
 * Unit and component tests can show which controls render; they cannot
 * show what actually goes out on the wire. The rule this suite pins down
 * is narrow and easy to regress: a reply composer must address the
 * *top-level* root, and the room composer must not address a thread at
 * all. A mistake either way is invisible in the UI and only surfaces as
 * a server rejection or a reply landing in the wrong place.
 *
 * Like ``auth.spec.ts`` this runs against Vite alone. REST is stubbed,
 * and ``window.WebSocket`` is replaced with a recorder so the frames the
 * app sends can be read back exactly.
 */

const user = { id: 'e2e-user', email: 'e2e@example.com', is_admin: true }
const PROJECT_ID = 'proj-1'
const ROOM_ID = 'room-1'
const ROOT_ID = 'msg-root'
const MY_PARTICIPANT = 'part-me'

interface SentFrame {
  type: string
  content?: string
  thread_root_id?: string
}

declare global {
  interface Window {
    __wsSent: SentFrame[]
    __wsPush: (frame: unknown) => void
  }
}

async function fulfillJson(route: Route, status: number, body: unknown) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: ROOT_ID,
    room_id: ROOM_ID,
    participant_id: MY_PARTICIPANT,
    content: 'root message',
    parent_message_id: null,
    root_message_id: null,
    seq: 1,
    created_at: '2026-08-09T00:00:00Z',
    metadata: null,
    ...overrides,
  }
}

/** A room holding one root and one reply, so a thread already exists. */
const HISTORY = [
  message(),
  message({
    id: 'msg-reply',
    content: 'first reply',
    parent_message_id: ROOT_ID,
    root_message_id: ROOT_ID,
    seq: 2,
  }),
]

async function stubApi(page: Page) {
  await page.route('**/api/v1/**', async route => {
    const { pathname } = new URL(route.request().url())

    if (pathname === '/api/v1/auth/dev-token') {
      return fulfillJson(route, 404, { detail: 'Dev login disabled' })
    }
    if (pathname === '/api/v1/auth/login') {
      return fulfillJson(route, 200, { token: 'e2e-token', user })
    }
    if (pathname === '/api/v1/auth/me') return fulfillJson(route, 200, user)
    if (pathname === '/api/v1/system/version') {
      return fulfillJson(route, 200, { version: '0.18.0' })
    }
    if (pathname === '/api/v1/projects') {
      return fulfillJson(route, 200, [{ id: PROJECT_ID, name: 'e2e-proj' }])
    }
    if (pathname === '/api/v1/rooms') {
      return fulfillJson(route, 200, [
        {
          id: ROOM_ID,
          project_id: PROJECT_ID,
          name: 'e2e-room',
          is_dm: false,
          parent_room_id: null,
        },
      ])
    }
    if (pathname === `/api/v1/rooms/${ROOM_ID}`) {
      return fulfillJson(route, 200, {
        id: ROOM_ID,
        project_id: PROJECT_ID,
        name: 'e2e-room',
        is_dm: false,
        parent_room_id: null,
        participants: [
          {
            id: MY_PARTICIPANT,
            display_name: 'e2e',
            kind: 'user',
            user_id: user.id,
          },
          {
            id: 'part-agent',
            display_name: 'Long representative agent name',
            kind: 'agent',
            agent_id: 'agent-1',
            online: false,
          },
        ],
      })
    }
    if (pathname === `/api/v1/rooms/${ROOM_ID}/messages`) {
      return fulfillJson(route, 200, HISTORY)
    }
    if (pathname === `/api/v1/rooms/${ROOM_ID}/messages/msg-reply/context`) {
      return fulfillJson(route, 200, HISTORY)
    }

    // Everything else the room shell asks for is empty for this suite.
    return fulfillJson(route, 200, [])
  })
}

/**
 * Replace ``window.WebSocket`` before any app code runs. The fake opens
 * immediately, records every frame the app sends, and exposes a push so a
 * test can deliver server messages.
 */
async function stubWebSocket(page: Page) {
  await page.addInitScript(() => {
    window.__wsSent = []
    const listeners = new Map<string, Set<(e: unknown) => void>>()

    class FakeWebSocket {
      static readonly OPEN = 1
      readyState = 1
      onopen: ((e: unknown) => void) | null = null
      onclose: ((e: unknown) => void) | null = null
      onerror: ((e: unknown) => void) | null = null
      onmessage: ((e: unknown) => void) | null = null

      constructor(_url: string, _protocols?: string | string[]) {
        if (_url.includes('/ws/rooms/')) window.__wsPush = frame => this.onmessage?.({ data: JSON.stringify(frame) })
        setTimeout(() => this.onopen?.({}), 0)
      }
      send(data: string) {
        try {
          window.__wsSent.push(JSON.parse(data))
        } catch {
          // Non-JSON frames aren't part of this contract.
        }
      }
      close() {
        this.readyState = 3
      }
      addEventListener(type: string, fn: (e: unknown) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      }
      removeEventListener(type: string, fn: (e: unknown) => void) {
        listeners.get(type)?.delete(fn)
      }
    }

    window.__wsPush = (frame: unknown) => {
      const ev = { data: JSON.stringify(frame) }
      for (const fn of listeners.get('message') ?? []) fn(ev)
    }
    ;(window as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket
  })
}

async function signIn(page: Page) {
  await page.goto('/login')
  await page.locator('#login-email').fill(user.email)
  await page.locator('#login-password').fill('correct-password')
  await page.getByRole('button', { name: 'Sign In' }).click()
  await expect(page).toHaveURL(/\/$/)
}

async function openRoom(page: Page) {
  await signIn(page)
  await page.goto(`/rooms/${ROOM_ID}`)
  await expect(page.getByText('root message')).toBeVisible()
}

/** Frames the app sent, newest last, ignoring typing pings. */
async function sentSends(page: Page): Promise<SentFrame[]> {
  return page.evaluate(() =>
    window.__wsSent.filter(f => f.type === 'send'),
  )
}

const threadTrigger = (page: Page) =>
  page.locator(`[data-thread-trigger="${ROOT_ID}"]`)

test.describe('thread composer contract', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('anygarden_locale', 'en'))
    await stubWebSocket(page)
    await stubApi(page)
  })

  test('the room composer addresses no thread', async ({ page }) => {
    await openRoom(page)

    await page
      .getByPlaceholder('Type a message... (@ to mention, # for rooms)')
      .fill('a top-level message')
    await page.getByRole('button', { name: 'Send message' }).click()

    await expect.poll(async () => (await sentSends(page)).length).toBe(1)
    const [frame] = await sentSends(page)
    expect(frame.content).toBe('a top-level message')
    expect(frame.thread_root_id).toBeUndefined()
  })

  test('the panel composer addresses the top-level root [MSG-05]', async ({ page }) => {
    await openRoom(page)
    await threadTrigger(page).click()

    const panel = page.getByTestId('thread-panel-root')
    await expect(panel).toBeVisible()
    await panel.getByPlaceholder('Reply to thread…').fill('panel reply')
    await panel.getByRole('button', { name: 'Send message' }).click()

    await expect.poll(async () => (await sentSends(page)).length).toBe(1)
    const [frame] = await sentSends(page)
    expect(frame.content).toBe('panel reply')
    expect(frame.thread_root_id).toBe(ROOT_ID)
  })

  test('opening focuses the reply composer', async ({ page }) => {
    await openRoom(page)
    await threadTrigger(page).click()

    const composer = page
      .getByTestId('thread-panel-root')
      .getByPlaceholder('Reply to thread…')
    await expect(composer).toBeFocused()
  })

  test('Escape closes the thread and returns focus to its trigger', async ({
    page,
  }) => {
    await openRoom(page)
    await threadTrigger(page).click()
    await expect(page.getByTestId('thread-panel-root')).toBeVisible()

    await page.keyboard.press('Escape')

    await expect(page.getByTestId('thread-panel-root')).toHaveCount(0)
    await expect(threadTrigger(page)).toBeFocused()
  })

  test('the close button also returns focus to the trigger', async ({ page }) => {
    await openRoom(page)
    await threadTrigger(page).click()

    await page
      .getByTestId('thread-panel-root')
      .getByRole('button', { name: 'Close thread' })
      .click()

    await expect(page.getByTestId('thread-panel-root')).toHaveCount(0)
    await expect(threadTrigger(page)).toBeFocused()
  })

  test('a link to a reply opens it in the panel even with a stale inline preference', async ({
    page,
  }) => {
    // Inline threads were removed (#810). A browser that once picked them
    // still carries the old preference, which must no longer matter.
    await page.addInitScript(() =>
      localStorage.setItem('anygarden.threadDisplayMode', 'inline'),
    )
    await signIn(page)
    await page.goto(`/rooms/${ROOM_ID}?message=msg-reply`)

    const panel = page.getByTestId('thread-panel-root')
    await expect(panel).toBeVisible()
    await expect(
      panel.locator('[data-message-id="msg-reply"]'),
    ).toHaveAttribute('data-message-focused', 'true')
  })

  test('re-clicking the open trigger closes it and discards the draft', async ({
    page,
  }) => {
    // The affordance doubles as a close control. That is still an
    // explicit close, so it must behave like Escape rather than merely
    // hiding the panel and leaving the draft to resurface.
    await openRoom(page)
    await threadTrigger(page).click()
    await page
      .getByTestId('thread-panel-root')
      .getByPlaceholder('Reply to thread…')
      .fill('toggled away')

    await threadTrigger(page).click()
    await expect(page.getByTestId('thread-panel-root')).toHaveCount(0)
    await expect(threadTrigger(page)).toBeFocused()

    await threadTrigger(page).click()
    await expect(
      page.getByTestId('thread-panel-root').getByPlaceholder('Reply to thread…'),
    ).toHaveValue('')
  })

  test('the room title stays readable with the panel open at 1024px', async ({
    page,
  }) => {
    // The control cluster opposite the title is shrink-0, so the title
    // group must grow-then-truncate. Without that it collapsed to ~1.5px
    // once the thread panel narrowed the column.
    await page.setViewportSize({ width: 1024, height: 800 })
    await openRoom(page)
    await threadTrigger(page).click()
    await expect(page.getByTestId('thread-panel-root')).toBeVisible()

    const title = page.getByRole('heading', { name: 'e2e-room', level: 1 })
    await expect(title).toBeVisible()
    const box = await title.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.width).toBeGreaterThan(60)

    // Auxiliary controls yield first; the title never overlaps them.
    const controls = page.getByRole('button', { name: 'Room settings' })
    const controlsBox = await controls.boundingBox()
    expect(controlsBox).not.toBeNull()
    expect(box!.x + box!.width).toBeLessThanOrEqual(controlsBox!.x + 1)
  })

  test('room navigation and actions remain clickable at key widths', async ({ page }) => {
    await openRoom(page)

    for (const width of [375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      const title = page.getByRole('heading', { name: 'e2e-room', level: 1 })
      await expect(title).toBeVisible()
      const titleBox = await title.boundingBox()
      expect(titleBox).not.toBeNull()
      expect(titleBox!.width).toBeGreaterThan(60)
      expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(width)

      const settings = page.getByTestId('room-header-settings-menu-trigger')
      await settings.click()
      await expect(page.getByRole('group', { name: 'Room settings' })).toBeVisible()
      await page.keyboard.press('Escape')

      if (width < 768) {
        await page.getByRole('button', { name: 'Open sidebar' }).click()
        await expect(page.getByTestId('sidebar-root')).not.toHaveClass(/-translate-x-full/)
        await page.getByTestId('sidebar-root').getByRole('button', { name: 'Close sidebar' }).click()
      }
    }
  })

  test('header controls share a compact desktop size and a touch size on phones', async ({ page }) => {
    await openRoom(page)
    for (const width of [375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      const settings = await page.getByTestId('room-header-settings-menu-trigger').boundingBox()
      const context = await page.getByTestId('right-rail-toggle').boundingBox()
      expect(settings).not.toBeNull()
      expect(context).not.toBeNull()
      expect(settings!.height).toBe(width < 768 ? 44 : 32)
      expect(context!.height).toBe(settings!.height)
      expect(context!.width).toBe(settings!.width)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  })

  test('collapse sits at the end of the sidebar header and expand restores from the rail without covering the title', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openRoom(page)
    const sidebar = await page.getByTestId('sidebar-root').boundingBox()
    const collapse = page.getByTestId('sidebar-collapse')
    const before = await collapse.boundingBox()
    // #827 — trailing slot of the header, after the wordmark.
    expect(before!.x + before!.width).toBeGreaterThan(sidebar!.x + sidebar!.width - 24)
    await collapse.click()
    const expand = page.getByTestId('sidebar-expand')
    await expect(expand).toBeVisible()
    const after = await expand.boundingBox()
    expect(after!.x).toBeLessThan(24)
    expect(after!.y).toBe(before!.y)
    const title = await page.getByRole('heading', { name: 'e2e-room', level: 1 }).boundingBox()
    expect(title!.x).toBeGreaterThanOrEqual(after!.x + after!.width)
    await expand.click()
    await expect(collapse).toBeVisible()
  })

  test('sidebar footer and composer share one top divider line', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openRoom(page)
    const footer = await page.getByTestId('sidebar-footer').boundingBox()
    const composer = await page.getByTestId('message-composer').boundingBox()
    expect(Math.abs(footer!.y - composer!.y)).toBeLessThanOrEqual(1)
  })

  test('context rail overlays the chat at tablet width', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 800 })
    await openRoom(page)

    const header = page.getByRole('heading', { name: 'e2e-room', level: 1 }).locator('..').locator('..')
    const before = await header.boundingBox()
    await page.getByTestId('right-rail-toggle').click()
    await expect(page.getByTestId('right-rail-root')).toBeVisible()
    const after = await header.boundingBox()
    expect(before).not.toBeNull()
    expect(after).not.toBeNull()
    expect(after!.width).toBe(before!.width)
  })

  test('the mobile backdrop closes the thread, restores focus, and drops the draft', async ({
    page,
  }) => {
    // Below md the panel is an overlay with a scrim. Dismissing by scrim
    // is an explicit close and must behave like Escape.
    await page.setViewportSize({ width: 640, height: 800 })
    await openRoom(page)
    await threadTrigger(page).click()
    await page
      .getByTestId('thread-panel-root')
      .getByPlaceholder('Reply to thread…')
      .fill('dismissed by scrim')

    const backdrop = page.getByTestId('thread-panel-backdrop')
    await expect(backdrop).toBeVisible()
    // The scrim spans the viewport and the panel sits on top of its right
    // edge, so click near the left where the scrim is actually exposed.
    await backdrop.click({ position: { x: 10, y: 10 } })

    await expect(page.getByTestId('thread-panel-root')).toHaveCount(0)
    await expect(threadTrigger(page)).toBeFocused()

    await threadTrigger(page).click()
    await expect(
      page.getByTestId('thread-panel-root').getByPlaceholder('Reply to thread…'),
    ).toHaveValue('')
  })

  test('closing a thread discards its draft', async ({ page }) => {
    // The counterpart to the rule above: an explicitly closed thread is a
    // discarded one, so reopening starts clean.
    await openRoom(page)
    await threadTrigger(page).click()
    await page
      .getByTestId('thread-panel-root')
      .getByPlaceholder('Reply to thread…')
      .fill('abandoned reply')

    await page.keyboard.press('Escape')
    await threadTrigger(page).click()

    await expect(
      page.getByTestId('thread-panel-root').getByPlaceholder('Reply to thread…'),
    ).toHaveValue('')
  })
})

// A real DM with three peer questions. The final reply is written by the
// initiating agent after its last child has already answered.
async function collaborationRoom(page: Page, collapsed: boolean) {
  await page.addInitScript(collapsed => {
    localStorage.setItem('anygarden_locale', 'en')
    localStorage.setItem('anygarden_right_sidebar_collapsed', String(collapsed))
  }, collapsed)
  await stubWebSocket(page)
  await stubApi(page)
  const people = ['개발자', '프론트엔드', '품질 검증', '코드 리뷰']
  const questions = ['입력란별 오류 안내를 추가해 주세요.', '모바일에서 오류 메시지 위치를 확인해 주세요.', '입력값 검증 로직을 검토해 주세요.']
  const request = '로그인 화면에서 잘못 입력한 항목을 바로 알 수 있게 개선해 줘.'
  const result = '입력값 검증 로직을 확인했습니다. 비밀번호가 로그에 남지 않습니다.'
  const room = { id: ROOM_ID, name: '로그인 화면 개선', project_id: null, is_dm: true, representative_agent_id: 'agent-0' }
  const participants = [
    { id: MY_PARTICIPANT, user_id: user.id, display_name: '민지', kind: 'user' },
    ...people.map((display_name, i) => ({
      id: 'p' + i, display_name, kind: 'agent', agent_id: 'agent-' + i, joined_via: i ? 'link' : 'direct',
    })),
  ]
  let phase: 'working' | 'finishing' | 'done' = 'working'
  let visible = true
  const history = [
    message({ content: request }),
    ...questions.map((content, i) => message({
      id: 'q' + i, participant_id: i === 1 ? 'p1' : 'p0', content, seq: i + 2,
      parent_message_id: ROOT_ID, root_message_id: ROOT_ID, metadata: { kind: 'peer_query' },
    })),
    message({ id: 'review', participant_id: 'p3', content: result, seq: 5, parent_message_id: ROOT_ID, root_message_id: ROOT_ID }),
  ]
  await page.route('**/api/v1/rooms?*', route => fulfillJson(route, 200,
    visible && new URL(route.request().url()).searchParams.get('is_dm') === 'true' ? [room] : []))
  await page.route('**/api/v1/rooms/room-1', route => fulfillJson(route, 200, { ...room, participants }))
  await page.route('**/api/v1/rooms/room-1/messages?*', route => fulfillJson(route, 200, history))
  await page.route('**/api/v1/rooms/room-1/peer-chains?*', route => fulfillJson(route, 200, { chains: [{
    id: 'collaboration', room_id: ROOM_ID, thread_root_id: ROOT_ID, origin_message_id: ROOT_ID,
    state: phase === 'done' ? 'done' : 'active', started_at: history[0].created_at, max_depth: 2,
    agent_count: 4, call_count: 3, root: { name: people[0], participant_id: 'p0', agent_id: 'agent-0' },
    nodes: questions.map((question, i) => ({
      id: 'n' + i, parent_id: i === 1 ? 'n0' : null, depth: i === 1 ? 2 : 1,
      caller_name: people[i === 1 ? 1 : 0], target_name: people[i + 1], target_participant_id: 'p' + (i + 1),
      question, question_message_id: 'q' + i, reply_message_id: i === 2 ? 'review' : null,
      state: phase !== 'working' || i === 2 ? 'completed' : i === 0 ? 'waiting' : 'answering',
      created_at: history[0].created_at,
    })),
  }] }))
  await signIn(page)
  await page.goto('/rooms/' + ROOM_ID)
  const toggle = page.getByTestId('peer-summary-toggle')
  await expect(toggle).toHaveAccessibleName(/1\/3 answered/)
  return {
    toggle, result, questions,
    async advance(to: 'finishing' | 'done') {
      phase = to
      if (to === 'done') {
        await page.evaluate(frame => window.__wsPush(frame), message({
          type: 'message', id: 'final', participant_id: 'p0', seq: 6,
          content: '입력란 아래에 오류 안내를 추가했습니다. 모바일에서도 확인했고 코드 검토를 마쳤습니다.',
        }))
      }
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    },
    async revoke() {
      visible = false
      await page.evaluate(room_id => window.__wsPush({
        type: 'room_membership_changed', action: 'removed', room_id, user_id: 'e2e-user',
      }), ROOM_ID)
    },
  }
}

for (const collapsed of [false, true]) {
  test(`collaboration keeps the selected path, draft and previous rail (collapsed=${collapsed})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const { toggle, result, questions, advance } = await collaborationRoom(page, collapsed)
    const panel = page.getByTestId('thread-panel-root')
    const rail = page.getByTestId('right-rail-root')
    const main = page.getByPlaceholder('Type a message... (@ to mention, # for rooms)')
    await expect(page.locator('main textarea')).toHaveCount(1)
    await main.fill('본문 초안')
    await toggle.press('Enter')
    await expect(panel).toHaveCount(0)
    await expect(rail).toBeVisible({ visible: !collapsed })
    await page.locator('[data-question-id="n2"] button').click()
    await expect(panel.getByText(result)).toBeVisible()
    await expect(panel.getByText(questions[0])).toHaveCount(0)
    await panel.getByRole('button', { name: 'Show all', exact: true }).click()
    await expect(panel.getByText(questions[0])).toBeVisible()
    await page.locator('[data-question-id="n1"] button').click()
    await expect(panel.getByTestId('peer-branch-filter')).toContainText('프론트엔드 → 품질 검증')
    const reply = panel.getByPlaceholder('Reply to thread…')
    await reply.fill('모바일도 확인해 주세요')
    await advance('finishing')
    await expect(toggle).toHaveAccessibleName(/3\/3 answered.*finishing/)
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await advance('done')
    await expect(page.locator('[data-message-id="final"]')).toHaveCount(1)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(reply).toBeFocused()
    await expect(reply).toHaveValue('모바일도 확인해 주세요')
    await expect(main).toHaveValue('본문 초안')
    await expect(panel.getByTestId('peer-branch-filter')).toContainText('품질 검증')
    await page.keyboard.press('Escape')
    await expect(rail).toBeVisible({ visible: !collapsed })
    await expect(threadTrigger(page)).toBeFocused()
    await toggle.click()
    await expect(page.locator('[data-question-id="n1"] button')).toBeVisible()
  })
}

test('revoking DM access removes an open thread and its messages', async ({ page }) => {
  const { toggle, revoke } = await collaborationRoom(page, true)
  await toggle.click()
  await page.locator('[data-question-id="n2"] button').click()
  await page.getByPlaceholder('Reply to thread…').fill('private')
  await revoke()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByTestId('thread-panel-root')).toHaveCount(0)
  await expect(page.locator('[data-message-id="msg-root"]')).toHaveCount(0)
})

test('compact collaboration can be operated by pointer and keyboard at all chat widths', async ({ page }) => {
  const { toggle } = await collaborationRoom(page, true)
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 })
    await toggle.click()
    const row = page.locator('[data-question-id="n1"] button')
    await expect(row).toBeVisible()
    expect(await page.getByTestId('chat-column').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await row.press('Enter')
    await expect(page.getByTestId('peer-branch-filter')).toContainText('품질 검증')
    await page.keyboard.press('Escape')
    await expect(row).toBeFocused()
    await toggle.press('Space')
    await expect(row).toHaveCount(0)
  }
})

test('[COL-17] after delegation a Korean follow-up still goes to the original DM', async ({ page }) => {
  const { toggle, advance } = await collaborationRoom(page, false)
  await toggle.click()
  await page.locator('[data-question-id="n1"] button').click()
  const panel = page.getByTestId('thread-panel-root')
  const reply = panel.getByPlaceholder('Reply to thread…')
  await reply.fill('답글 작성 중')
  await reply.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await advance('finishing')
  await advance('done')
  await expect(page.locator('[data-message-id="final"]')).toHaveCount(1)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const main = page.getByPlaceholder('Type a message... (@ to mention, # for rooms)')
  const followUp = '모바일에서 확인한 결과도 알려줘.'
  await main.fill(followUp)
  await main.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  expect(await sentSends(page)).toEqual([])
  await main.press('Enter')
  await expect.poll(async () => (await sentSends(page)).length).toBe(1)
  const [frame] = await sentSends(page)
  expect(frame.content).toBe(followUp)
  expect(frame.thread_root_id).toBeUndefined()
  await expect(reply).toHaveValue('답글 작성 중')
  await expect(page).toHaveURL(new RegExp('/rooms/' + ROOM_ID + '$'))
})
