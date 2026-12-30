// Inspect real, compiled component styles in Chromium without shipping a preview route.
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const server = await createServer({ server: { host: '127.0.0.1', hmr: false }, logLevel: 'error' })
let browser
try {
  await server.listen()
  browser = await chromium.launch()
  for (const hasTouch of [false, true]) {
    const page = await browser.newPage({ hasTouch })
    await page.goto(new URL('/design-preview.html#components', server.resolvedUrls.local[0]).href)
    const theme = page.locator('header [aria-pressed]')
    const nodes = page.locator('section button[aria-pressed]')
    await nodes.first().waitFor()
    for (const lang of ['ko', 'en']) {
      if (lang === 'en') await page.getByRole('button', { name: 'English' }).click()
      for (const dark of [false, true]) {
        if ((await theme.getAttribute('aria-pressed')) !== String(dark)) await theme.click()
        for (const width of [375, 768, 1024, 1440, 1920]) {
          await page.setViewportSize({ width, height: 900 })
          const context = [width, lang, dark ? 'dark' : 'light', hasTouch ? 'touch' : 'mouse'].join(' / ')
          const actual = await page.evaluate(() => {
            const root = document.documentElement
            const node = document.querySelector('section button[aria-pressed]')
            // Measure settled colors, even on slower CI machines.
            document.getAnimations().forEach((animation) => animation.finish())
            function luminance(rgb) {
              const channels = rgb
                .match(/\d+/g)
                .slice(0, 3)
                .map((v) => Number(v) / 255)
              return channels.reduce(
                (sum, v, i) =>
                  sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4),
                0,
              )
            }
            const contrast = Array.from(document.querySelectorAll('.agent-run-row td:last-child div'), (badge) => {
              const { color, backgroundColor } = getComputedStyle(badge)
              const [a, b] = [luminance(color), luminance(backgroundColor)]
              return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
            })
            return {
              lang: root.lang,
              theme: root.dataset.theme ?? 'light',
              overflow: root.scrollWidth > innerWidth,
              node: [node.offsetWidth, node.offsetHeight],
              fields: Array.from(document.querySelectorAll('input,select'), (field) => field.offsetHeight),
              rows: ['.agent-member-row', '.agent-run-row', '.settings-field', '.settings-properties dd'].map(
                (s) => document.querySelector(s).offsetHeight,
              ),
              type: ['html', 'h1', 'h2', 'table', '#name', '.text-badge'].map(
                (s) => getComputedStyle(document.querySelector(s)).fontSize,
              ),
              contrast,
            }
          })
          assert.equal(actual.lang, lang, context)
          assert.equal(actual.theme, dark ? 'dark' : 'light', context)
          assert.equal(actual.overflow, false, context)
          assert.deepEqual(actual.node, [158, 64], context)
          const compact = !hasTouch && width >= 768
          assert.deepEqual(actual.fields, compact ? [32, 32, 36, 36] : [44, 44, 44, 44], context)
          assert.deepEqual(
            actual.type,
            compact ? ['16px', '18px', '13px', '13px', '13px', '12px']
                    : ['16px', '24px', '16px', '14px', width < 768 ? '16px' : '14px', '12px'],
            context,
          )
          const minima = compact ? [52, 48, 36, 24] : [68, 56, 44, 24]
          assert.ok(actual.rows.every((height, i) => height >= minima[i]), context + ' rows ' + actual.rows)
          assert.equal(actual.rows[3], 24, context)
          assert.equal(actual.contrast.length, 3, context)
          assert.ok(Math.min(...actual.contrast) >= 4.5, context + ' approval contrast ' + actual.contrast)
        }
      }
    }
    await nodes.last().press('Enter')
    assert.equal(await nodes.last().getAttribute('aria-pressed'), 'true')
    const selected = await page.locator('#name').inputValue()
    assert.equal(selected, 'Mobile accessibility reviewer')
    assert.ok((await page.locator('.agent-member-row[data-state=selected]').innerText()).includes(selected))
    await page.getByRole('searchbox').fill('no matches')
    assert.equal(await page.locator('.agent-member-row').count(), 0)
    await page.getByRole('searchbox').clear()
    await page.locator('select').first().selectOption({ index: 1 })
    assert.equal(await page.locator('.agent-member-row').count(), 1)
    await page.close()
  }
  console.log('Workspace preview passed 40 viewport, language, theme and pointer combinations.')
  const page = await browser.newPage({ locale: 'ko-KR', reducedMotion: 'reduce' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const open = async (screen) => {
    await page.goto(new URL('/design-preview.html#' + screen, server.resolvedUrls.local[0]).href)
    await page.locator('.prototype').waitFor()
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  await open('graph')
  await page.waitForFunction(() => document.querySelector('.board button:last-child')?.offsetLeft > 0)
  assert.equal(await page.locator('.detail').evaluate((el) => el.offsetWidth), 320)
  assert.equal(await page.locator('.board button').count(), 8)
  assert.ok(await page.locator('.pan').evaluate((el) => el.scrollWidth === el.clientWidth))
  await button('개발자 진행 중').press('Enter')
  await button('대화 열기').click()
  await page.locator('.summary [aria-expanded]').click()
  await page.locator('.task-list button').last().press('Enter')
  assert.equal(await page.locator('[data-testid="peer-message"]').count(), 2)
  await page.getByText('전체 답글 보기').click()
  await button('공유 승인').click()
  await page.getByText('승인됨 · 전송 결과 미확인').waitFor()
  await button('시안에서 최종 답변 보기').click()
  await page.getByText('협업 3/3 완료').waitFor()
  await open('runs')
  await page.locator('.detail').getByText('승인됨 · 전송 결과 미확인').waitFor()
  await button('승인 예시 초기화').click()
  await button('만료 예시 보기').click()
  assert.equal(await button('공유 승인').count(), 0)
  await open('members')
  await page.getByRole('searchbox').fill('개발자')
  await page.locator('tbody button').first().press('Enter')
  await button('설정').click()
  await page.getByLabel('이름', { exact: true }).fill('개발자 초안')
  await page.locator('.top a').first().click()
  assert.equal(await page.getByRole('searchbox').inputValue(), '개발자')
  await button('설정').click()
  assert.equal(await page.getByLabel('이름', { exact: true }).inputValue(), '개발자 초안')
  for (const width of [375, 390, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 844 })
    for (const view of ['members', 'graph', 'runs', 'settings', 'chat']) {
      await open(view)
      await page.waitForSelector(
        {
          chat: '.conversation',
          graph: '.canvas',
          settings: '.fields',
          members: '.directory',
          runs: '.directory',
        }[view],
        { state: 'attached' },
      )
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        view + ' ' + width,
      )
    }
  }
  assert.deepEqual(errors, [])
  await page.close()
  console.log('Passed workspace navigation, draft, delegation, approval, expiry and viewport checks.')
} finally {
  await browser?.close()
  await server.close()
}
