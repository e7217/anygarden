import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * Master chat widget (#1073, ROOM-17) in a real browser.
 *
 * The widget lives outside the routes, so the things worth a browser are
 * that it notices sign-in, survives navigation with its draft, does not
 * cover the composer, and becomes a full-screen sheet on a phone. REST and
 * WebSocket are stubbed; Vite serves the app.
 */

const user = { id: 'e2e-user', email: 'e2e@example.com', is_admin: false }
const agent = { id: 'agent-1', name: 'Guide', engine: 'codex', avatar_kind: null, avatar_value: null }

async function fulfillJson(route: Route, status: number, body: unknown) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

async function stubApi(page: Page, master: typeof agent | null = agent) {
  let roomOpens = 0
  await page.route('**/api/v1/**', async route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/v1/auth/dev-token') return fulfillJson(route, 404, { detail: 'Dev login disabled' })
    if (pathname === '/api/v1/auth/login') return fulfillJson(route, 200, { token: 'e2e-token', user })
    if (pathname === '/api/v1/auth/me') return fulfillJson(route, 200, user)
    if (pathname === '/api/v1/system/version') return fulfillJson(route, 200, { version: '0.30.0' })
    if (pathname === '/api/v1/projects') return fulfillJson(route, 200, [{ id: 'proj-1', name: 'e2e-proj' }])
    if (pathname === '/api/v1/master-chat') {
      return fulfillJson(route, 200, { agent: master, room_id: roomOpens ? 'dm-1' : null, can_designate: false })
    }
    if (pathname === '/api/v1/master-chat/room') {
      roomOpens += 1
      return fulfillJson(route, 200, { room_id: 'dm-1' })
    }
    if (pathname === '/api/v1/rooms/dm-1') {
      return fulfillJson(route, 200, {
        id: 'dm-1',
        name: 'DM: Guide',
        is_dm: true,
        participants: [
          { id: 'p-user', display_name: user.email, kind: 'user', user_id: user.id, role: 'owner', online: true },
          { id: 'p-agent', display_name: 'Guide', kind: 'agent', agent_id: agent.id, engine: 'codex', online: true },
        ],
      })
    }
    const room = { id: 'room-x', project_id: 'proj-1', name: 'e2e-room', is_dm: false, parent_room_id: null }
    if (pathname === '/api/v1/rooms' && new URL(route.request().url()).searchParams.get('is_dm') !== 'true') {
      return fulfillJson(route, 200, [room])
    }
    if (pathname === '/api/v1/rooms/room-x') {
      return fulfillJson(route, 200, {
        ...room,
        participants: [{ id: 'p-room-user', display_name: 'e2e', kind: 'user', user_id: user.id }],
      })
    }
    return fulfillJson(route, 200, [])
  })
  return { roomOpens: () => roomOpens }
}

async function stubWebSocket(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('anygarden_locale', 'en')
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

async function signIn(page: Page) {
  await page.goto('/login')
  await expect(page.getByTestId('master-chat-launcher')).toHaveCount(0)
  await page.locator('#login-email').fill(user.email)
  await page.locator('#login-password').fill('correct-password')
  await page.getByRole('button', { name: 'Sign In' }).click()
  await expect(page).toHaveURL(/\/$/)
}

/** In-app navigation without a reload, as a link click would do. */
async function navigate(page: Page, path: string) {
  await page.evaluate(to => {
    window.history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

const launcher = (page: Page) => page.getByTestId('master-chat-launcher')
const panel = (page: Page) => page.getByTestId('master-chat-panel')

test.describe('master chat (#1073)', () => {
  test('[ROOM-17] appears after sign-in and keeps its draft across pages', async ({ page }) => {
    await stubWebSocket(page)
    const api = await stubApi(page)
    await signIn(page)

    await expect(launcher(page)).toHaveAccessibleName('Open chat with Guide')
    await launcher(page).click()
    const composer = panel(page).getByRole('textbox', { name: 'Message' })
    await expect(composer).toBeVisible()
    await composer.fill('draft for the master')

    await navigate(page, '/inbox')
    await expect(page).toHaveURL(/\/inbox$/)
    await expect(panel(page).getByRole('textbox', { name: 'Message' })).toHaveValue('draft for the master')
    expect(api.roomOpens()).toBe(1)

    await page.keyboard.press('Escape')
    await expect(panel(page)).toHaveCount(0)
    await expect(launcher(page)).toBeFocused()
  })

  test('[ROOM-17] stays out of the way of the room composer', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page)
    await signIn(page)
    await navigate(page, '/rooms/room-x')
    const composer = page.getByTestId('composer-box')
    await expect(composer).toBeVisible()
    const button = await launcher(page).boundingBox()
    const box = await composer.boundingBox()
    expect(button).not.toBeNull()
    expect(box).not.toBeNull()
    // The launcher sits above the composer's top edge, never on it.
    expect(button!.y + button!.height).toBeLessThanOrEqual(box!.y)
  })

  test('[ROOM-17] opens as a full-screen sheet on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 })
    await stubWebSocket(page)
    await stubApi(page)
    await signIn(page)
    await launcher(page).click()
    // The sheet rises 4px as it opens; measure where it settles.
    await expect.poll(async () => await panel(page).boundingBox()).toEqual({ x: 0, y: 0, width: 375, height: 740 })
    await panel(page).getByRole('button', { name: 'Close chat' }).click()
    await expect(panel(page)).toHaveCount(0)
    await expect(launcher(page)).toBeVisible()
    const width = await page.evaluate(() => document.documentElement.scrollWidth)
    expect(width).toBeLessThanOrEqual(375)
  })

  test('[ROOM-17] is hidden from members while no master is set', async ({ page }) => {
    await stubWebSocket(page)
    await stubApi(page, null)
    await signIn(page)
    await navigate(page, '/inbox')
    await expect(page).toHaveURL(/\/inbox$/)
    await expect(launcher(page)).toHaveCount(0)
  })
})
