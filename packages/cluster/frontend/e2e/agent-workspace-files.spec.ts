import { expect, test, type Page } from '@playwright/test'

// #908 — instructions and work files share the Workspace tab; work files can
// be dropped in, downloaded, renamed and deleted.
const TOKEN = 'a'.repeat(64)
const agent = {
  id: 'agent-files', name: 'iac-agent', engine: 'codex-cli', desired_state: 'running', actual_state: 'running',
  restart_policy: 'restart_on_same_machine', placed_on_machine_id: 'm-home', machine_online: true,
  placement: { machine_id: 'm-home', machine_name: 'iac-agent-machine', machine_hostname: 'home', is_local: true },
  agents_md: '# 개발자 에이전트\n\n제품 기능을 구현하고 변경 사항을 검증합니다.\n\n## 작업 원칙\n\n- 기존 코드와 테스트를 먼저 확인합니다.\n- 사용자에게 보이는 문구는 한국어로 작성합니다.\n- 변경한 동작에는 회귀 테스트를 추가합니다.\n\n## 협업\n\n- UI 구현은 프론트엔드 에이전트와 함께 진행합니다.\n- 배포 전 코드 리뷰 에이전트에게 검토를 요청합니다.', instructions_mode: 'disk', instructions_revision: 2,
}

async function setup(page: Page, locale: string, theme: string, files: string[], uploads: string[]) {
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem('anygarden_token', 'files-test')
    localStorage.setItem('anygarden_locale', locale)
    localStorage.setItem('anygarden-theme', theme)
  }, { locale, theme })
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url())
    const { pathname } = url
    const method = route.request().method()
    const folder = () => ({
      status: 'ready', machine_id: 'm-home', machine_name: 'iac-agent-machine', agent_state: 'running',
      can_edit: true, can_manage_files: true,
      snapshot: { status: 'ready', cwd: '/home/sfa/.anygarden/agents/agent-files/workspace', engine: 'codex-cli', permission_level: 'trusted',
        reported_at: '2026-10-19T06:36:06Z', runtime_generation: 3, live: true, path: '',
        entries: [{ name: 'memory', kind: 'directory', size: null }, ...files.map(name => ({ name, kind: 'file', size: 2048 }))],
        next_cursor: null, text: null, preview_status: null, edit_token: TOKEN },
    })
    let body: unknown = []
    let contentType = 'application/json'
    if (pathname === '/api/v1/auth/me') body = { id: 'admin', email: 'admin@example.test', is_admin: true }
    else if (pathname === '/api/v1/machines') body = [{ id: 'm-home', name: 'iac-agent-machine', hostname: 'home', status: 'online' }]
    else if (pathname === '/api/v1/machines/m-home/engines') body = [{ engine: 'codex-cli', version: '0.154.0' }]
    else if (pathname === '/api/v1/machines/m-home/agents') body = [{ ...agent, rooms: [] }]
    else if (pathname === '/api/v1/agents' && method === 'GET') body = [agent]
    else if (pathname === '/api/v1/agents/engines/available') body = [{ engine: 'codex-cli', machine_count: 1 }]
    else if (pathname === `/api/v1/agents/${agent.id}/files`) body = [{ path: 'skills/deploy/SKILL.md', content: '# Deploy', updated_at: '2026-10-19T00:00:00Z' }]
    else if (pathname === `/api/v1/agents/${agent.id}/workspace/upload`) {
      uploads.push(JSON.parse(route.request().postData() ?? '{}').path)
      files.push(uploads[uploads.length - 1])
      body = folder()
    } else if (pathname.endsWith('/workspace/file')) {
      const path = url.searchParams.get('path')
      const result = folder()
      const text = path === 'README.md'
      body = { ...result, snapshot: { ...result.snapshot, path, entries: [],
        preview_status: text ? 'text' : 'binary', text: text ? 'original' : null, sha256: text ? 'b'.repeat(64) : null } }
    } else if (pathname.endsWith('/workspace/download') && url.searchParams.get('path') === '로그인.jpg') {
      return route.fulfill({ path: '../../../docs/research/agent-ui/workspace-login.jpg', contentType: 'image/jpeg' })
    } else if (pathname === `/api/v1/agents/${agent.id}/workspace/download`) {
      return route.fulfill({ status: 200, contentType: 'text/markdown', body: '# Report', headers: { 'content-disposition': 'attachment; filename="report.md"' } })
    } else if (pathname === `/api/v1/agents/${agent.id}/workspace`) body = folder()
    else if (pathname === '/api/v1/system/version') body = { version: 'test' }
    else if (pathname.endsWith('/models')) body = { engine: 'codex-cli', models: [], default_model: '', reasoning_levels: [] }
    else if (pathname === `/api/v1/agents/${agent.id}`) body = agent
    await route.fulfill({ status: 200, contentType, body: JSON.stringify(body) }).catch(() => {})
  })
  await page.goto('/admin/machines')
  await page.getByRole('button', { name: locale === 'ko' ? '에이전트 설정' : 'Agent settings' }).first().click()
  await page.getByTestId('agent-menu-settings').click()
  if (page.viewportSize()!.width < 1024) await page.locator('[data-testid=agent-settings-dialog] nav select').selectOption('workspace')
  else await page.getByTestId('agent-settings-tab-workspace').click()
  await expect(page.getByTestId('agent-settings-tab-manifest')).toHaveCount(0)
  await expect(page.getByTestId('agent-edit-file-AGENTS.md')).toBeVisible()

}

for (const [width, locale, theme] of [[375, 'ko', 'light'], [1440, 'en', 'dark']] as const) {
  test(`work files can be dropped in and downloaded at ${width}px [WS-02]`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const files = ['report.md']
    const uploads: string[] = []
    await setup(page, locale, theme, files, uploads)
    await expect(page.getByTestId('manifest-panel')).toBeVisible()
    const list = page.getByTestId('workspace-file-list')
    await expect(list).toContainText('report.md')

    const dataTransfer = await page.evaluateHandle(() => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['one'], 'notes.txt', { type: 'text/plain' }))
      transfer.items.add(new File(['two'], 'plan.md', { type: 'text/markdown' }))
      return transfer
    })
    await list.dispatchEvent('dragenter', { dataTransfer })
    await expect(page.getByTestId('workspace-drop-overlay')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`workspace-drop-${width}.png`) })
    await list.dispatchEvent('drop', { dataTransfer })
    await expect(page.getByTestId('workspace-upload-results')).toContainText('plan.md')
    expect(uploads).toEqual(['notes.txt', 'plan.md'])

    if (width > 740) await page.getByTestId('workspace-entry-report.md').hover()
    const download = page.waitForEvent('download')
    await page.getByTestId('workspace-download-report.md').click()
    expect((await download).suggestedFilename()).toBe('report.md')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByTestId('workspace-file-list').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`workspace-files-${width}.png`) })
  })
}

for (const width of [375, 768, 1024, 1440]) {
  test(`one workspace retains changes across instructions, text, JPEG and ZIP at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const reads: string[] = []
    const writes: unknown[] = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (!url.pathname.endsWith('/workspace/file')) return
      if (request.method() === 'GET') reads.push(url.searchParams.get('path')!)
      else writes.push(request.postDataJSON())
    })
    await setup(page, 'ko', width === 1024 ? 'dark' : 'light', ['README.md', '로그인.jpg', '결과물.zip'], [])
    const shot = async (name: string) => {
      await page.mouse.move(0, 0)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({path: info.outputPath(`workspace-${name}-${width}.png`)})
    }
    const back = async () => {
      if (await page.locator('.ws-back').isVisible()) await page.locator('.ws-back').click()
    }
    const instruction = page.getByTestId('agent-edit-file-AGENTS.md')
    const editor = page.getByTestId('agent-edit-file-content')
    const open = (name: string) => page.getByTestId('workspace-entry-' + name).click()
    await expect(page.getByTestId('workspace-entry-README.md')).toBeVisible()
    expect(reads).toEqual([])
    await page.getByTestId('agent-edit-dir-skills/deploy').click()
    await shot('list')
    const search = page.locator('.ws-search input')
    await search.fill('README')
    await expect(instruction).toHaveCount(0)
    await expect(page.getByTestId('workspace-entry-README.md')).toBeVisible()
    await search.fill('no-match')
    await expect(page.getByText('일치하는 파일이 없습니다.')).toBeVisible()
    await search.clear()
    await page.locator('.ws-menu summary').click()
    await page.getByTestId('agent-edit-toggle-new-file').click()
    await expect(page.getByTestId('agent-edit-new-file-path')).toBeVisible()
    await page.locator('.ws-tree').getByRole('button', {name:'취소'}).click()
    expect(await instruction.evaluate(el => el.getBoundingClientRect().height)).toBe(width === 375 ? 44 : 28)
    await instruction.click()
    await expect(editor).toBeVisible()
    await shot('editor')
    if (width === 1440 || width === 375) expect(await editor.evaluate(el => getComputedStyle(el).lineHeight)).toBe(width === 375 ? '25px' : '24px')
    await editor.fill('수정 중')
    await back()
    await expect(instruction).toContainText('•')
    await open('README.md')
    const work = page.locator('.ws-work-editor textarea')
    await expect(work).toHaveValue('original')
    await work.fill('pending change')
    await back()
    await open('로그인.jpg')
    const preview = page.getByTestId('workspace-image-preview')
    await expect(preview).toBeVisible()
    await preview.evaluate((image: HTMLImageElement) => image.decode())
    await shot('image')
    await back()
    await open('결과물.zip')
    await expect(page.locator('.ws-preview')).toContainText('미리 볼 수 없습니다')
    await shot('zip')
    await back()
    await instruction.click()
    await expect(editor).toHaveValue('수정 중')
    await back()
    await open('README.md')
    await expect(work).toHaveValue('pending change')
    expect(reads).toEqual(['README.md', '로그인.jpg', '결과물.zip', 'README.md'])
    expect(writes).toEqual([])
    await page.locator('.ws-work-editor').getByRole('button', {name: '저장', exact: true}).click()
    await expect.poll(() => writes).toEqual([{path: 'README.md', text: 'pending change', expected_sha256: 'b'.repeat(64), edit_token: TOKEN}])
  })
}
