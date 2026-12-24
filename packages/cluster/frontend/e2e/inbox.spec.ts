import { expect, test } from '@playwright/test'

const question = {
  id: 'question:q',
  type: 'question',
  project_id: 'p',
  project_name: 'Project',
  execution_id: 'run',
  operating_room_id: 'room',
  operating_room_name: 'Operations',
  task_id: 'task',
  task_title: 'Choose display name',
  task_room_id: 'room',
  task_room_name: 'Research',
  source_message_id: null,
  task_href: '/rooms/room',
  source_href: null,
  status: 'pending',
  needs_action: true,
  current_action: 'answer',
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-01T01:00:00Z',
  question: {
    id: 'q',
    execution_id: 'run',
    operating_room_id: 'room',
    task_id: 'task',
    task_room_id: 'room',
    task_title: 'Choose display name',
    question: 'What name should appear in the document?',
    status: 'pending',
    can_answer: true,
    is_current: true,
    input_revision: 1,
    created_at: '2026-10-01T00:00:00Z',
  },
}
for (const width of [375, 1440]) {
  test(`inbox disclosure preserves drafts and links at ${width}px [INB-05]`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(() => {
      localStorage.setItem('anygarden_token', 'test-token')
      localStorage.setItem('anygarden_locale', 'en')
    })
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let body: unknown = []
      if (path === '/api/v1/auth/me') body = { id: 'user', email: 'review@example.test', is_admin: true }
      if (path === '/api/v1/inbox') body = { items: [question], projects: [{ id: 'p', name: 'Project' }] }
      if (path === '/api/v1/projects') body = [{ id: 'p', name: 'Project' }]
      if (path === '/api/v1/system/version') body = { version: 'test' }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    })
    await page.goto('/inbox')
    const item = page.getByTestId('inbox-item-question:q')
    const summary = item.getByRole('button')
    const input = page.getByTestId('execution-request-answer-q')
    await expect(item).toBeVisible()
    await expect(input).toBeHidden()
    await summary.focus()
    await page.keyboard.press('Enter')
    await expect(input).toBeVisible()
    await input.fill('Anygarden')
    await page.keyboard.press('Escape')
    await expect(summary).toBeFocused()
    await expect(input).toBeHidden()
    const refresh = page.waitForResponse((response) => response.url().endsWith('/api/v1/inbox'))
    await page.getByRole('button', { name: 'Refresh', exact: true }).click()
    await refresh
    await summary.click()
    await expect(input).toHaveValue('Anygarden')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.goto('/inbox?item=question%3Aq')
    await expect(page.locator('#inbox-details')).toBeVisible()
    await expect(item.locator('button')).toHaveAttribute('aria-expanded', 'true')
    if (width === 375) await expect(item).toBeHidden()
    await expect(input).toBeVisible()
    // The answer card links back to the originating request.
    await page.getByRole('link', { name: 'Open task' }).click()
    await expect(page).toHaveURL(/\/rooms\/room$/)
  })
}

test('pending questions survive a reload and a new sign-in [INB-04]', async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('anygarden_token')) localStorage.setItem('anygarden_token', 'first-session')
    localStorage.setItem('anygarden_locale', 'en')
  })
  const inboxTokens: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    let body: unknown = []
    if (path === '/api/v1/auth/me') body = { id: 'user', email: 'review@example.test', is_admin: true }
    if (path === '/api/v1/inbox') {
      inboxTokens.push(route.request().headers()['authorization'] ?? '')
      body = { items: [question], projects: [{ id: 'p', name: 'Project' }] }
    }
    if (path === '/api/v1/projects') body = [{ id: 'p', name: 'Project' }]
    if (path === '/api/v1/system/version') body = { version: 'test' }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  const item = page.getByTestId('inbox-item-question:q')
  await page.goto('/inbox')
  await expect(item).toContainText('Answer needed')

  await page.reload()
  await expect(item).toContainText('Answer needed')

  // Signing in again replaces the session token; the open question is still waiting.
  await page.evaluate(() => localStorage.setItem('anygarden_token', 'second-session'))
  await page.reload()
  await expect(item).toContainText('Answer needed')
  await expect(item).toContainText('Choose display name')
  expect(inboxTokens.at(-1)).toContain('second-session')
})

const approval = {
  ...question,
  id: 'approval:a',
  type: 'approval',
  current_action: 'decide',
  question: undefined,
  task_title: 'Share accessibility findings',
  approval: {
    id: 'a',
    task_title: 'Share accessibility findings',
    task_room_id: 'room',
    status: 'pending',
    can_decide: true,
    is_current: true,
    action_kind: 'submission',
    target_alias: 'team',
    target_label: 'Product',
    target_url: 'https://example.org/report',
    summary: 'The product team will receive the report.',
    artifact_filename: 'review.pdf',
    artifact_url: '/api/v1/rooms/room/artifacts/report',
    input_revision: 1,
    source_result_version: 2,
    created_at: question.created_at,
  },
}
const task = {
  ...question,
  id: 'task:t',
  type: 'task',
  question: undefined,
  current_action: 'none',
  needs_action: false,
  status: 'done',
  task: {
    id: 't',
    title: 'Check mobile payments',
    status: 'done',
    assignee_display_name: 'Reviewer',
    artifacts: [],
    result_version: 1,
    result_markdown: 'Checks passed.',
  },
}
for (const [locale, touch] of [
  ['ko', true],
  ['en', false],
  ['en', true],
  ['ko', false],
] as const) {
  test(`unified inbox filters and approval in ${locale} with ${touch ? 'touch' : 'mouse'} [INB-02]`, async ({
    browser,
  }) => {
    const page = await browser.newPage({ hasTouch: touch, reducedMotion: 'reduce' })
    await page.addInitScript((lang) => {
      localStorage.setItem('anygarden_token', 'test-token')
      localStorage.setItem('anygarden_locale', lang)
    }, locale)
    let decisions = 0
    const answered = { ...approval.approval, status: 'approved', decision: 'approve', can_decide: false }
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let body: unknown = []
      if (path === '/api/v1/auth/me') body = { id: 'member', email: 'member@example.test', is_admin: false }
      if (path === '/api/v1/inbox')
        body = {
          items: [
            question,
            decisions ? { ...approval, approval: answered, needs_action: false, current_action: 'read' } : approval,
            task,
          ],
          projects: [{ id: 'p', name: 'Project' }],
        }
      if (path === '/api/v1/inbox/count') body = { count: decisions ? 1 : 2 }
      if (path === '/api/v1/execution-approvals/a/decision') {
        expect(route.request().postDataJSON()).toEqual({ decision: 'approve' })
        decisions++
        body = answered
      }
      await route.fulfill({ json: body })
    })
    try {
      await page.goto('/inbox?type=task')
      await expect(page.getByTestId('inbox-tab-task')).toHaveAttribute('aria-current', 'page')
      await expect(page.locator('tbody tr')).toHaveCount(1)
      await expect(page.getByTestId('inbox-item-task:t')).toContainText('Reviewer')
      await page.getByTestId('inbox-tab-all').click()
      await expect(page.locator('#inbox-mine')).toContainText('2')
      await expect(page.getByTestId('sidebar-inbox')).toContainText('2')
      await expect(page.getByTestId('sidebar-tasks')).toHaveCount(0)
      const search = page.locator('.inbox-search input')
      await search.fill('payments')
      await expect(page.locator('tbody tr')).toHaveCount(1)
      await search.clear()
      await page.locator('#inbox-mine').click()
      await expect(page.locator('tbody tr')).toHaveCount(2)
      await expect(page.locator('.inbox-footer')).not.toContainText('{count}')
      for (const width of [1440, 1024, 768, 375]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.locator('table')).toBeVisible()
        expect(await page.locator('.inbox-tabs').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
        expect(
          await page.locator('table').evaluate((e) => e.scrollWidth - e.parentElement!.clientWidth),
        ).toBeLessThanOrEqual(1)
        const row = page.getByTestId('inbox-item-approval:a')
        if (width === 1440) await expect(row).toHaveCSS('height', touch ? '56px' : '48px')
        if (touch) await row.getByRole('button').tap()
        else await row.getByRole('button').click()
        const panel = page.locator('#inbox-details')
        await expect(panel).toContainText('https://example.org/report')
        await expect(panel).toContainText('review.pdf')
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        if (width !== 375) await page.keyboard.press('Escape')
      }
      await page.getByTestId('execution-approval-approve-a').click()
      await expect(page.getByTestId('execution-approval-reject-a')).toHaveCount(0)
      await expect(page.getByTestId('execution-effect-a')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('tbody tr')).toHaveCount(1)
      await expect(page.locator('#inbox-mine')).toContainText('1')
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.getByTestId('sidebar-inbox')).toContainText('1')
      expect(decisions).toBe(1)
    } finally {
      await page.close()
    }
  })
}

test('a question in a room shows in the chat sidebar and leads back to its thread [INB-08] [INB-10]', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('anygarden_token', 'test-token')
    localStorage.setItem('anygarden_locale', 'ko')
  })
  const room = { id: 'room', project_id: 'p', name: 'release', is_dm: false, parent_room_id: null }
  const waiting = {
    ...question, id: 'question:r', question: undefined, execution_id: null, operating_room_id: null,
    operating_room_name: null, task_title: '배포 노트 정리', task_href: '/inbox?item=task%3At',
    source_href: '/rooms/room?message=asked',
    room_question: { question: '어느 버전인가요?', answer: null, requester_agent_id: 'a', assignee_display_name: '작성 담당' },
  }
  const requested: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    requested.push(path)
    let body: unknown = []
    if (path === '/api/v1/auth/me') body = { id: 'user', email: 'review@example.test', is_admin: false }
    if (path === '/api/v1/inbox/count') body = { count: 1 }
    if (path === '/api/v1/inbox') body = { items: [waiting], projects: [{ id: 'p', name: 'Project' }] }
    if (path === '/api/v1/projects') body = [{ id: 'p', name: 'Project' }]
    if (path === '/api/v1/rooms') body = [room]
    if (path === '/api/v1/rooms/room') body = { ...room, participants: [] }
    if (path === '/api/v1/system/version') body = { version: 'test' }
    await route.fulfill({ json: body })
  })
  await page.goto('/rooms/room')
  await expect(page.getByTestId('sidebar-inbox')).toContainText('1')
  // The chat screen asks for the number only, not for the whole list.
  expect(requested).not.toContain('/api/v1/inbox')

  await page.getByTestId('sidebar-inbox').click()
  await expect(page.getByTestId('sidebar-inbox')).toContainText('1')
  await expect(page.locator('#inbox-mine')).toContainText('1')
  await page.getByTestId('inbox-item-question:r').getByRole('button').click()
  const details = page.locator('#inbox-details')
  await expect(details).toContainText('어느 버전인가요?')
  await details.getByRole('link', { name: '방에서 답하기' }).click()
  await expect(page).toHaveURL(/\/rooms\/room\?message=asked$/)
})
