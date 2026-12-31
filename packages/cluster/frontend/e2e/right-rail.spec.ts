import { expect, test, type Locator, type Page, type Route } from '@playwright/test'

/**
 * Right-hand slot geometry (#760), exercised in a real browser.
 *
 * jsdom has no layout, so two contracts can only be checked here: the
 * header of whatever occupies the right slot (context rail or thread
 * panel) ends on the same line as the room header, whether that header
 * fits on one row or wraps onto two; and the slot's width follows the
 * resize handle and survives a reload.
 *
 * Like ``threads.spec.ts`` this runs against Vite alone with REST and
 * WebSocket stubbed.
 */

const user = { id: 'e2e-user', email: 'e2e@example.com', is_admin: true }
const PROJECT_ID = 'proj-1'
const ROOM_ID = 'room-1'
const ROOT_ID = 'msg-root'
const MY_PARTICIPANT = 'part-me'

async function fulfillJson(route: Route, status: number, body: unknown) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

const HISTORY = [
  {
    id: ROOT_ID,
    room_id: ROOM_ID,
    participant_id: MY_PARTICIPANT,
    content: 'root message',
    parent_message_id: null,
    root_message_id: null,
    seq: 1,
    created_at: '2026-08-09T00:00:00Z',
    metadata: null,
  },
  {
    id: 'msg-reply',
    room_id: ROOM_ID,
    participant_id: MY_PARTICIPANT,
    content: 'first reply',
    parent_message_id: ROOT_ID,
    root_message_id: ROOT_ID,
    seq: 2,
    created_at: '2026-08-09T00:00:01Z',
    metadata: null,
  },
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
    const room = {
      id: ROOM_ID,
      project_id: PROJECT_ID,
      name: 'e2e-room',
      is_dm: false,
      parent_room_id: null,
    }
    if (pathname === '/api/v1/rooms') return fulfillJson(route, 200, [room])
    if (pathname === `/api/v1/rooms/${ROOM_ID}`) {
      return fulfillJson(route, 200, {
        ...room,
        participants: [
          { id: MY_PARTICIPANT, display_name: 'e2e', kind: 'user', user_id: user.id },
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
    return fulfillJson(route, 200, [])
  })
}

async function stubWebSocket(page: Page) {
  await page.addInitScript(() => {
    class FakeWebSocket {
      static readonly OPEN = 1
      readyState = 1
      onopen: ((e: unknown) => void) | null = null
      onclose: ((e: unknown) => void) | null = null
      onerror: ((e: unknown) => void) | null = null
      onmessage: ((e: unknown) => void) | null = null
      constructor() {
        setTimeout(() => this.onopen?.({}), 0)
      }
      send() {}
      close() {
        this.readyState = 3
      }
      addEventListener() {}
      removeEventListener() {}
    }
    ;(window as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket
  })
}

async function openRoom(page: Page) {
  await page.goto('/login')
  await page.locator('#login-email').fill(user.email)
  await page.locator('#login-password').fill('correct-password')
  await page.getByRole('button', { name: 'Sign In' }).click()
  await expect(page).toHaveURL(/\/$/)
  await page.goto(`/rooms/${ROOM_ID}`)
  await expect(page.getByText('root message')).toBeVisible()
}

async function bottom(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!.y + box!.height
}

async function width(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!.width
}

const roomHeader = (page: Page) => page.getByTestId('room-header')
const rail = (page: Page) => page.getByTestId('right-rail-root')
const railHeader = (page: Page) => page.getByTestId('right-rail-header')
const handle = (page: Page) =>
  rail(page).getByRole('separator', { name: 'Resize context panel' })

test.describe('right slot geometry', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('anygarden_locale', 'en')
      // The list starts closed; these tests are about it being open.
      if (localStorage.getItem('anygarden_room_work_open') === null) {
        localStorage.setItem('anygarden_room_work_open', 'true')
      }
    })
    await stubWebSocket(page)
    await stubApi(page)
  })

  for (const viewport of [1024, 1280, 1440, 1920]) {
    test(`rail header ends on the room header's line at ${viewport}px`, async ({ page }) => {
      await page.setViewportSize({ width: viewport, height: 800 })
      await openRoom(page)
      await expect(railHeader(page)).toBeVisible()
      await expect
        .poll(async () =>
          Math.abs((await bottom(railHeader(page))) - (await bottom(roomHeader(page)))),
        )
        .toBeLessThanOrEqual(0.5)
    })
  }

  test('the room header stays on one row when both sidebars squeeze the chat column', async ({ page }) => {
    // 1280px with both sidebars open leaves the chat column narrow. Until
    // #897 the header wrapped its status onto a second row here; status
    // now appears only when it needs attention, so the header keeps one
    // row and the rail line still holds.
    await page.setViewportSize({ width: 1280, height: 800 })
    await openRoom(page)
    const headerBox = await roomHeader(page).boundingBox()
    expect(headerBox!.height).toBeLessThanOrEqual(60)
    expect(Math.abs((await bottom(railHeader(page))) - headerBox!.y - headerBox!.height))
      .toBeLessThanOrEqual(0.5)
  })

  test('the thread panel header also ends on the room header line', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openRoom(page)
    await page.locator(`[data-thread-trigger="${ROOT_ID}"]`).click()
    const header = page.getByTestId('thread-panel-header')
    await expect(header).toBeVisible()
    await expect
      .poll(async () => Math.abs((await bottom(header)) - (await bottom(roomHeader(page)))))
      .toBeLessThanOrEqual(0.5)
  })

  test('dragging the handle resizes the rail and the width survives a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openRoom(page)
    expect(await width(rail(page))).toBe(320)

    const box = await handle(page).boundingBox()
    expect(box).not.toBeNull()
    const x = box!.x + box!.width / 2
    const y = box!.y + box!.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 60, y, { steps: 3 })
    await page.mouse.move(x - 120, y, { steps: 3 })
    await page.mouse.up()

    expect(await width(rail(page))).toBe(440)
    // The header line still holds once the chat column narrows.
    expect(Math.abs((await bottom(railHeader(page))) - (await bottom(roomHeader(page)))))
      .toBeLessThanOrEqual(0.5)

    await page.reload()
    await expect(railHeader(page)).toBeVisible()
    expect(await width(rail(page))).toBe(440)
  })

  test('the thread panel takes the rail width', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await page.addInitScript(() => localStorage.setItem('anygarden_right_sidebar_width', '400'))
    await openRoom(page)
    expect(await width(rail(page))).toBe(400)
    await page.locator(`[data-thread-trigger="${ROOT_ID}"]`).click()
    await expect.poll(() => width(page.getByTestId('thread-panel-root'))).toBe(400)
  })

  test('the handle resizes from the keyboard and resets on double click', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openRoom(page)
    await handle(page).focus()
    await page.keyboard.press('ArrowLeft')
    // Outside a drag the rail keeps its open/close transition, so poll.
    await expect.poll(() => width(rail(page))).toBe(336)
    await expect(handle(page)).toHaveAttribute('aria-valuenow', '336')
    await handle(page).dblclick()
    await expect.poll(() => width(rail(page))).toBe(320)
  })

  test('the handle is absent below the desktop breakpoint', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 800 })
    await openRoom(page)
    await page.getByTestId('right-rail-toggle').click()
    await expect(railHeader(page)).toBeVisible()
    await expect(handle(page)).toBeHidden()
  })
})

/**
 * Sidebar width and the chat column floor (#967). The sidebar resizes
 * like the right slot; neither has a fixed cap any more, and instead
 * both give way so the chat column keeps ``--chat-min-w`` (28rem).
 */
test.describe('panel widths', () => {
  const CHAT_MIN = 448
  const sidebar = (page: Page) => page.getByTestId('sidebar-root')
  const sidebarHandle = (page: Page) =>
    page.getByRole('separator', { name: 'Resize sidebar' })
  const chat = (page: Page) => page.locator('main').first()

  async function dragBy(locator: Locator, page: Page, dx: number) {
    const box = await locator.boundingBox()
    expect(box).not.toBeNull()
    const x = box!.x + box!.width / 2
    const y = box!.y + box!.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y, { steps: 3 })
    await page.mouse.move(x + dx, y, { steps: 3 })
    await page.mouse.up()
  }

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('anygarden_locale', 'en')
      if (localStorage.getItem('anygarden_room_work_open') === null) {
        localStorage.setItem('anygarden_room_work_open', 'true')
      }
    })
    await stubWebSocket(page)
    await stubApi(page)
  })

  test('the default layout at 1024px is unchanged', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 })
    await openRoom(page)
    expect(await width(sidebar(page))).toBe(256)
    expect(await width(rail(page))).toBe(320)
  })

  test('[ROOM-13] dragging the sidebar edge resizes it and the width survives a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openRoom(page)
    expect(await width(sidebar(page))).toBe(256)
    await dragBy(sidebarHandle(page), page, 120)
    expect(await width(sidebar(page))).toBe(376)

    await page.reload()
    await expect(page.getByText('root message')).toBeVisible()
    expect(await width(sidebar(page))).toBe(376)
    await sidebarHandle(page).dblclick()
    await expect.poll(() => width(sidebar(page))).toBe(256)
  })

  test('[ROOM-13] a wide screen lets the rail grow past the old 560px cap', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 900 })
    await openRoom(page)
    await dragBy(handle(page), page, -400)
    expect(await width(rail(page))).toBe(720)
  })

  test('[ROOM-13] wide saved widths give way to the chat column floor', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.addInitScript(() => {
      localStorage.setItem('anygarden_sidebar_width', '480')
      localStorage.setItem('anygarden_right_sidebar_width', '960')
    })
    await openRoom(page)
    expect(await width(chat(page))).toBeGreaterThanOrEqual(CHAT_MIN)
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBe(0)
    const headerBox = await roomHeader(page).boundingBox()
    expect(headerBox!.height).toBeLessThanOrEqual(60)

    // Narrowing the squeezed rail answers at once and stores what is on
    // screen, not the 960 that never fit.
    const before = await width(rail(page))
    await dragBy(handle(page), page, 40)
    const after = await width(rail(page))
    expect(after).toBeLessThan(before)
    expect(Number(await page.evaluate(() => localStorage.getItem('anygarden_right_sidebar_width'))))
      .toBeLessThan(960)
  })

  test('the mobile drawer keeps its width and has no handle', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await page.addInitScript(() => localStorage.setItem('anygarden_sidebar_width', '480'))
    await openRoom(page)
    await page.getByRole('button', { name: 'Open sidebar' }).first().click()
    await expect(sidebar(page)).not.toHaveClass(/-translate-x-full/)
    // Measured mid slide-in the box reads 255.99…; wait for it to settle.
    await expect.poll(() => width(sidebar(page))).toBe(256)
    await expect(sidebarHandle(page)).toHaveCount(0)
  })
})

/** The room shows the conversation first; the work list opens on request. */
test.describe('room work list', () => {
  const toggle = (page: Page) => page.getByTestId('right-rail-toggle')
  const TASK = {
    id: 'task-1', room_id: ROOM_ID, title: 'Fix the login message', status: 'in_progress',
    assignee_participant_id: 'part-agent', source_message_id: ROOT_ID,
    created_at: '2026-08-09T00:00:00Z', started_at: '2026-08-09T00:00:00Z',
  }

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('anygarden_locale', 'en'))
    await stubWebSocket(page)
    await stubApi(page)
    await page.route(`**/api/v1/rooms/${ROOM_ID}/tasks*`, route => fulfillJson(route, 200, [TASK]))
  })

  test('[ROOM-19] starts closed on desktop, opens from the header and stays as it was left', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openRoom(page)
    await expect(rail(page)).toBeHidden()
    await expect(toggle(page)).toHaveAccessibleName('Tasks 1')
    await toggle(page).click()
    await rail(page).getByTestId('right-rail-task-open-task-1').click()
    await expect(rail(page).getByTestId('right-rail-task-detail-task-1')).toBeVisible()
    await rail(page).getByTestId('room-work-back').click()
    await expect(rail(page).getByTestId('right-rail-task-open-task-1')).toBeFocused()
    await page.reload()
    await expect(rail(page)).toBeVisible()
  })

  test('[ROOM-22] stays at the newest message when task marks arrive after it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const long = Array.from({ length: 30 }, (_, i) => ({ ...HISTORY[0], id: `long-${i}`, seq: i + 1, content: i ? `message ${i}` : HISTORY[0].content }))
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(`**/api/v1/rooms/${ROOM_ID}/messages*`, route => fulfillJson(route, 200, long))
    await page.route(`**/api/v1/rooms/${ROOM_ID}/tasks*`, async route => {
      await held
      await fulfillJson(route, 200, [28, 29].map(i => ({ ...TASK, id: `task-${i}`, source_message_id: `long-${i}` })))
    })
    await openRoom(page)
    const below = () => page.getByTestId('chat-column').evaluate(column => {
      const viewport = column.closest('[data-radix-scroll-area-viewport]')!
      return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
    })
    await expect(page.getByText('message 29')).toBeVisible()
    await expect.poll(below).toBeLessThan(24)
    release()
    await expect(page.locator('[data-thread-trigger="long-29"]')).toHaveAccessibleName(/Fix the login message/)
    await page.waitForTimeout(500)
    expect(await below()).toBeLessThan(24)
    // Anything else that loads late is followed too, until the reader acts:
    // opening something at the end must not scroll it away.
    const grow = () => page.getByTestId('chat-column').evaluate(column => {
      column.append(Object.assign(document.createElement('div'), { style: 'height: 120px; flex-shrink: 0' }))
    })
    await grow()
    await expect.poll(below).toBeLessThan(24)
    await page.getByText('message 29').click()
    await grow()
    await page.waitForTimeout(500)
    expect(await below()).toBeGreaterThan(100)
  })

  test('[ROOM-19] the header button swaps an open thread for the list', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openRoom(page)
    await page.locator(`[data-thread-trigger="${ROOT_ID}"]`).click()
    await expect(page.getByTestId('thread-panel-root')).toBeVisible()
    await toggle(page).click()
    await expect(page.getByTestId('thread-panel-root')).toHaveCount(0)
    await expect(rail(page)).toBeVisible()
  })

  for (const width of [390, 800]) {
    test(`[ROOM-20] the list and its detail work as a drawer at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await openRoom(page)
      await toggle(page).click()
      const open = rail(page).getByTestId('right-rail-task-open-task-1')
      await expect(open).toBeVisible()
      await open.click()
      const detail = rail(page).getByTestId('right-rail-task-detail-task-1')
      await expect(detail).toBeVisible()
      if (width < 640) await expect.poll(async () => (await rail(page).boundingBox())!.height).toBe(844)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      // Tab goes round the detail's controls without stopping at the last one:
      // the list hidden beneath still has buttons, out of reach.
      const focused = () => page.evaluate(() => {
        const all = [...document.querySelectorAll('#room-context-rail *')]
        return all.indexOf(document.activeElement!)
      })
      const first = await focused()
      let previous = first
      let rounds = 0
      for (let i = 0; i < 30 && rounds === 0; i++) {
        await page.keyboard.press('Tab')
        const now = await focused()
        expect(now).toBeGreaterThanOrEqual(0)
        expect(now, 'focus moves on every Tab').not.toBe(previous)
        previous = now
        if (now === first) rounds++
      }
      expect(rounds).toBe(1)
      // Escape goes back one step, then closes.
      await page.keyboard.press('Escape')
      await expect(detail).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(toggle(page)).toBeFocused()
      await expect(rail(page)).toHaveAttribute('aria-hidden', 'true')
    })
  }

  test('[ROOM-23] unfolds the open room in the sidebar once and respects folding it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openRoom(page)
    const sidebar = page.getByTestId('sidebar-root')
    // The stub lists the room as a DM too, so look at what only the tree has.
    const unfolded = sidebar.getByRole('button', { name: 'New Room' })
    await expect(unfolded).toBeVisible()
    await sidebar.getByText('e2e-proj', { exact: true }).click()
    await expect(unfolded).toBeHidden()
    await page.waitForTimeout(500)
    await expect(unfolded).toBeHidden()
  })
})

test.describe('message actions on touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('[ROOM-22] one button per message holds reply, and closing the thread returns to it', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('anygarden_locale', 'en'))
    await stubWebSocket(page)
    await stubApi(page)
    await page.route(`**/api/v1/rooms/${ROOM_ID}/messages*`, route => fulfillJson(route, 200, [HISTORY[0]]))
    await openRoom(page)
    await expect(page.getByRole('button', { name: 'Reply in thread' })).toBeHidden()
    const menu = page.locator(`[data-message-actions="${ROOT_ID}"]`)
    expect((await menu.boundingBox())!.height).toBe(44)
    await menu.tap()
    await page.getByTestId('message-action-reply').tap()
    await expect(page.getByTestId('thread-panel-root')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('thread-panel-root')).toHaveCount(0)
    await expect(menu).toBeFocused()
  })
})
