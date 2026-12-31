import { expect, test, type Page } from '@playwright/test'

const machine = { id: 'm-setup', name: 'Development machine', hostname: 'dev-host', status: 'online' }
const user = { id: 'setup-admin', email: 'setup@example.com', is_admin: true }

async function setup(page: Page, locale: string, theme: string, engines: () => unknown[] = () => [{ engine: 'codex-cli', version: '0.154.0' }], openDialog = true) {
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem('anygarden_token', 'setup-token')
    localStorage.setItem('anygarden_locale', locale)
    localStorage.setItem('anygarden-theme', theme)
  }, { locale, theme })
  await page.route('**/api/v1/**', async route => {
    const { pathname } = new URL(route.request().url())
    let body: unknown = []
    let status = 200
    if (pathname === '/api/v1/auth/me') body = user
    else if (pathname === '/api/v1/machines') body = [machine]
    else if (pathname === `/api/v1/machines/${machine.id}/engines`) body = engines()
    else if (pathname === `/api/v1/machines/${machine.id}/engines/rescan`) body = { status: 'rescanning' }
    else if (pathname === '/api/v1/agents/engines/available') body = [{ engine: 'codex-cli', machine_count: 1 }]
    else if (pathname === '/api/v1/agents/engines/codex-cli/models') body = { engine: 'codex-cli', default_model: '', models: [], reasoning_levels: [] }
    else if (pathname === '/api/v1/projects') body = [{ id: 'p-setup', name: 'Product' }]
    else if (pathname === '/api/v1/rooms') body = [{ id: 'r-setup', project_id: 'p-setup', name: 'Planning', is_dm: false }]
    else if (pathname === '/api/v1/system/version') body = { version: '0.19.0' }
    else if (pathname === '/api/v1/agents' && route.request().method() === 'POST') {
      // A rejected request leaves the draft visible and lets the test inspect
      // the exact contract without claiming an engine process was started.
      status = 409
      body = { detail: 'Machine disconnected. Reconnect and try again.' }
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto('/admin/machines')
  if (openDialog) await page.getByRole('button', { name: locale === 'ko' ? '새 에이전트' : 'New Agent', exact: true }).click()
}

for (const [width, locale, theme] of [[375, 'en', 'light'], [768, 'ko', 'dark'], [1024, 'en', 'dark'], [1440, 'ko', 'light']] as const) {
  test(`[AGT-14] agent setup is one screen at ${width}px in ${locale}/${theme}`, async ({ page }, testInfo) => {
    const ko = locale === 'ko'
    await page.setViewportSize({ width, height: 900 })
    await setup(page, locale, theme)
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const name = page.locator('#create-agent-name')
    const change = dialog.getByRole('button', { name: ko ? '변경' : 'Change', exact: true })
    const create = dialog.getByRole('button', { name: ko ? '만들고 대화하기' : 'Create and chat', exact: true })
    // A name is the only field; everything else is one summary line.
    await expect(change).toBeVisible()
    await expect(dialog.locator('input:visible, select:visible, textarea:visible')).toHaveCount(1)
    await expect(page.getByTestId('create-agent-summary')).toContainText('Codex')
    await expect(name).toBeFocused()
    await page.keyboard.type('Planning assistant')
    await page.screenshot({ path: testInfo.outputPath('agent-setup.png') })
    const nameBox = await name.boundingBox()
    expect(nameBox!.height).toBe(width < 768 ? 44 : 36)

    // The rest opens from the keyboard, right after the name.
    await page.keyboard.press('Tab')
    await expect(change).toBeFocused()
    await page.keyboard.press('Enter')
    expect((await page.locator('#create-agent-engine').boundingBox())!.height).toBe(nameBox!.height)
    await page.locator('#create-agent-permission').selectOption('restricted')
    await page.locator('#create-agent-description').fill('Coordinates the product launch')
    await dialog.getByRole('checkbox', { name: /Planning/ }).check()
    const bounds = await create.boundingBox()
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(900)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await expect.poll(() => dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('agent-setup-details.png') })
    const requestPromise = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/v1/agents'))
    await create.click()
    expect((await requestPromise).postDataJSON()).toMatchObject({
      name: 'Planning assistant', machine_id: machine.id, engine: 'codex-cli',
      description: 'Coordinates the product launch', permission_level: 'restricted', rooms: ['r-setup'],
    })
    await expect(dialog.getByRole('alert')).toHaveText('Machine disconnected. Reconnect and try again.')
    await expect(name).toHaveValue('Planning assistant')
    await expect(create).toBeEnabled()
  })
}

// #902 — a fresh machine has no engine: the machine page shows how to install
// one and finds it after "Detect again" without restarting the node.
test('[NODE-16] a machine without an engine shows how to install one and detects it again', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 })
  let installed = false
  await setup(page, 'en', 'light', () => installed ? [{ engine: 'codex-cli', version: '0.163.0' }] : [], false)

  const hint = page.getByTestId('engine-setup-hint')
  await expect(hint).toContainText('No engine on Development machine yet')
  await expect(hint).toContainText('npm i -g @openai/codex && codex login')
  await expect(page.getByRole('button', { name: 'New Agent', exact: true })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

  installed = true
  const rescan = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith(`/machines/${machine.id}/engines/rescan`))
  await hint.getByRole('button', { name: 'Detect again' }).click()
  await rescan
  await expect(hint).toBeHidden({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'New Agent', exact: true })).toBeEnabled()
})

const agent = { id: 'a-first', name: '기획 도우미', engine: 'codex-cli', desired_state: 'running', actual_state: 'pending', restart_policy: 'always' }

/** A server with one signed-in Codex, a project room and no agent yet. */
async function firstRun(page: Page, { theme = 'light', me = user as Record<string, unknown>, linksFail = false } = {}) {
  const server = { created: false, dmsFail: false, posts: [] as Record<string, unknown>[] }
  await page.addInitScript(theme => {
    localStorage.setItem('anygarden_token', 'setup-token')
    localStorage.setItem('anygarden_locale', 'ko')
    localStorage.setItem('anygarden-theme', theme)
    // The room socket stays quiet: this test is about what the screen offers.
    class SilentSocket extends EventTarget {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
      readyState = 0
      onopen: ((e: Event) => void) | null = null
      constructor() { super(); setTimeout(() => { this.readyState = 1; this.onopen?.(new Event('open')) }, 0) }
      send() {} close() {}
    }
    Object.assign(window, { WebSocket: SilentSocket })
  }, theme)
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    let body: unknown = []
    let status = 200
    if (path === '/api/v1/auth/me') body = me
    else if (path === '/api/v1/machines') body = [{ ...machine, labels: { 'anygarden.local_node_id': 'n' } }]
    else if (path === `/api/v1/machines/${machine.id}/engines`) body = [{ engine: 'codex-cli', version: '0.170.0', auth_status: 'chatgpt' }]
    else if (path === '/api/v1/agents/engines/available') body = [{ engine: 'codex-cli', machine_count: 1 }]
    else if (path === '/api/v1/agents/engines/codex-cli/models') body = { engine: 'codex-cli', default_model: '', models: [], reasoning_levels: [] }
    else if (path === '/api/v1/agent-links') { body = { agents: server.created ? [agent] : [], links: [] }; if (linksFail) status = 500 }
    else if (path === '/api/v1/system/version') body = { version: '0.32.0' }
    else if (path === '/api/v1/projects') body = [{ id: 'p-setup', name: 'Product' }]
    else if (path === '/api/v1/rooms/dm-first' || path === '/api/v1/rooms/r-setup') body = { id: path.split('/').pop(), participants: [
      { id: 'p-me', kind: 'user', display_name: 'me', user_id: user.id, role: 'owner' },
      ...(server.created ? [{ id: 'p-agent', kind: 'agent', display_name: agent.name, agent_id: agent.id, role: 'member' }] : []),
    ] }
    else if (path === '/api/v1/rooms' && url.searchParams.get('is_dm') === 'true') {
      if (server.dmsFail) status = 500
      body = server.created ? [{ id: 'dm-first', project_id: null, name: `DM: ${agent.name}`, is_dm: true, representative_agent_id: agent.id }] : []
    } else if (path === '/api/v1/rooms') body = [{ id: 'r-setup', project_id: 'p-setup', name: 'Planning', is_dm: false }]
    else if (path === '/api/v1/agents') {
      if (route.request().method() === 'POST') {
        server.posts.push(route.request().postDataJSON())
        server.created = true
        body = { ...agent, dm_room_id: 'dm-first' }
      } else body = server.created ? [agent] : []
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  })
  return server
}

// A new admin's path: the first screen, a name, and the conversation.
for (const [width, theme] of [[390, 'dark'], [1280, 'light']] as const) {
  test(`[AGT-14][AGT-15] the first screen leads to a first conversation in two clicks at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 })
    await firstRun(page, { theme })
    await page.goto('/')
    const first = page.getByRole('main').getByRole('button', { name: '에이전트 만들기' })
    await expect(first).toBeVisible()
    await expect(page.getByRole('main').getByRole('button', { name: /룸 만들기|프로젝트 만들기/ })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('first-screen.png') })

    await first.click()
    await expect(page.getByTestId('create-agent-summary')).toHaveText('Codex · 기본 모델 · 이 컴퓨터 · 표준 권한')
    await page.keyboard.type(agent.name)
    await page.getByRole('button', { name: '만들고 대화하기' }).click()

    await expect(page).toHaveURL(/\/rooms\/dm-first$/)
    await expect(page.getByRole('main').getByText('기획 도우미에게 무엇을 맡길까요?')).toBeVisible()
    // Ready to type, without the examples being covered by anything.
    await expect(page.getByRole('main').getByRole('textbox')).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('first-conversation.png') })
    await page.getByRole('button', { name: '할 수 있는 일' }).click()
    const composer = page.getByRole('main').getByRole('textbox')
    await expect(composer).toHaveValue('어떤 일을 도와줄 수 있는지 알려 줘.')
    await expect(composer).toBeFocused()
    // Filled, not sent: the examples stay until there is a message.
    await expect(page.getByText('기획 도우미에게 무엇을 맡길까요?')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

    // Back at the start with one agent, talking to it comes first.
    await page.goto('/')
    await page.getByRole('main').getByRole('button', { name: '기획 도우미에게 메시지 보내기' }).click()
    await expect(page).toHaveURL(/\/rooms\/dm-first$/)
  })
}

for (const [who, options] of [['a member', { me: { ...user, is_admin: false } }], ['an admin whose check failed', { linksFail: true }]] as const) {
  test(`[AGT-15] the first screen does not ask ${who} to make the first agent`, async ({ page }) => {
    await firstRun(page, options)
    await page.goto('/')
    const main = page.getByRole('main')
    await expect(main.getByRole('button', { name: '룸 만들기' })).toBeVisible()
    await expect(main.getByRole('button', { name: '에이전트 만들기' })).toHaveCount(0)
    await expect(main.getByRole('button', { name: /메시지 보내기/ })).toHaveCount(0)
  })
}

test('[AGT-14] a new conversation the list could not load offers a retry, not another agent', async ({ page }) => {
  const server = await firstRun(page)
  await page.goto('/')
  const main = page.getByRole('main')
  await main.getByRole('button', { name: '에이전트 만들기' }).click()
  await expect(page.getByTestId('create-agent-summary')).toBeVisible()
  await page.keyboard.type(agent.name)
  server.dmsFail = true
  await page.getByRole('button', { name: '만들고 대화하기' }).click()
  await expect(main.getByRole('heading', { name: '이 대화를 열 수 없습니다' })).toBeVisible()
  await expect(main.getByRole('button', { name: '에이전트 만들기' })).toHaveCount(0)
  server.dmsFail = false
  await main.getByRole('button', { name: '다시 시도' }).click()
  await expect(main.getByText('기획 도우미에게 무엇을 맡길까요?')).toBeVisible()
  expect(server.posts).toHaveLength(1)
})

test('[AGT-14] an agent made from a room on a phone leaves that room in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const server = await firstRun(page)
  await page.goto('/rooms/r-setup')
  await page.getByRole('main').getByRole('button', { name: '사이드바 열기' }).click()
  await page.getByTestId('sidebar-root').getByRole('button', { name: '에이전트 추가' }).click()
  await expect(page.getByTestId('create-agent-summary')).toContainText('#Planning')
  await page.getByRole('textbox', { name: '이름' }).fill(agent.name)
  await page.getByRole('button', { name: '만들고 대화하기' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('[data-drawer-close][aria-label="사이드바 닫기"]')).not.toBeInViewport()
  await expect(page).toHaveURL(/\/rooms\/r-setup$/)
  expect(server.posts[0]).toMatchObject({ rooms: ['r-setup'] })
})
