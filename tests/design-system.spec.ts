import { expect, test, type Page } from '@playwright/test'
import { openSettings } from './fixtures/settings-flow'

// Playwright's Chromium defaults include --hide-scrollbars. These checks and
// screenshots exercise the rails users actually see in Chrome and WebView.
test.use({
  launchOptions: {
    ignoreDefaultArgs: ['--hide-scrollbars'],
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
  },
})

async function settings(page: Page) {
  await page.goto('./')
  await expect(page.getByRole('button', { name: '创建卡组', exact: true }).first()).toBeEnabled()
  await openSettings(page)
  for (const close of await page.getByRole('button', { name: '关闭提示', exact: true }).all())
    await close.click()
}

async function typography(page: Page) {
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toHaveCSS(
    'font-size',
    '24px',
  )
  await expect(page.getByRole('heading', { name: '界面', exact: true })).toHaveCSS(
    'font-size',
    '13px',
  )
  await expect(page.getByText('界面语言', { exact: true })).toHaveCSS('font-size', '14px')
  await expect(page.getByRole('combobox', { name: '界面语言', exact: true })).toHaveCSS(
    'font-size',
    '14px',
  )
  const descriptions = page.locator('.ui-setting-group__description')
  expect(await descriptions.count()).toBeGreaterThan(0)
  for (const description of await descriptions.all())
    await expect(description).toHaveCSS('font-size', '13px')
  await expect(page.locator('.ui-setting-field [data-slot="description"]').first()).toHaveCSS(
    'font-size',
    '13px',
  )
  const headingFamily = await page
    .getByRole('heading', { name: '设置', exact: true })
    .evaluate((el) => getComputedStyle(el).fontFamily)
  expect(headingFamily).toMatch(/IBM Plex Serif/i)
  expect(headingFamily).toMatch(/serif/i)
  const controlFamily = await page
    .getByRole('combobox', { name: '界面语言', exact: true })
    .evaluate((el) => getComputedStyle(el).fontFamily)
  expect(controlFamily).toMatch(/IBM Plex Sans/i)
  expect(controlFamily).toMatch(/sans-serif/i)
}

test('settings shares typography roles, visible hover feedback and a responsive layout', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 950 })
  await settings(page)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 950 })
    await typography(page)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
  }
  await page.setViewportSize({ width: 1280, height: 950 })
  const select = page.getByRole('combobox', { name: '界面语言', exact: true })
  await page.mouse.move(0, 0)
  const normal = await select.evaluate((el) => ({
    background: getComputedStyle(el).backgroundColor,
    shadow: getComputedStyle(el).boxShadow,
  }))
  await select.hover()
  await expect
    .poll(() =>
      select.evaluate((el) => ({
        background: getComputedStyle(el).backgroundColor,
        shadow: getComputedStyle(el).boxShadow,
      })),
    )
    .not.toEqual(normal)
  await page.mouse.move(0, 0)
  await expect
    .poll(() =>
      select.evaluate((el) => ({
        background: getComputedStyle(el).backgroundColor,
        shadow: getComputedStyle(el).boxShadow,
      })),
    )
    .toEqual(normal)
  await page.screenshot({ path: info.outputPath('settings-general-wide.png'), fullPage: true })
})

test('shared scrollbars remain usable and settings respect high contrast and larger fonts', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await settings(page)
  expect(
    await page.evaluate(
      () => document.scrollingElement!.scrollHeight > document.scrollingElement!.clientHeight,
    ),
  ).toBe(true)
  await page.locator('.settings-panel').hover({ position: { x: 20, y: 80 } })
  await page.mouse.wheel(0, 400)
  await expect
    .poll(() => page.evaluate(() => document.scrollingElement!.scrollTop))
    .toBeGreaterThan(0)
  await page.mouse.move(-10, -10)
  const documentRail = await page.evaluate(() => {
    const rail = getComputedStyle(document.documentElement, '::-webkit-scrollbar')
    const track = getComputedStyle(document.documentElement, '::-webkit-scrollbar-track')
    const thumb = getComputedStyle(document.documentElement, '::-webkit-scrollbar-thumb')
    return {
      width: rail.width,
      track: track.backgroundColor,
      color: thumb.backgroundColor,
      radius: thumb.borderRadius,
    }
  })
  expect(documentRail.width).toBe('10px')
  expect(documentRail.track).toBe('rgba(0, 0, 0, 0)')
  const themeThumb = await page.evaluate(() => {
    const sample = document.createElement('span')
    sample.style.backgroundColor = 'var(--scrollbar-thumb)'
    document.body.append(sample)
    const value = getComputedStyle(sample).backgroundColor
    sample.remove()
    return value
  })
  expect(documentRail.color).toBe(themeThumb)
  expect(parseFloat(documentRail.radius)).toBeGreaterThan(10)
  await page.screenshot({ path: info.outputPath('settings-document-scrollbar.png') })
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          getComputedStyle(document.documentElement, '::-webkit-scrollbar-thumb').backgroundColor,
      ),
    )
    .toBe('rgba(0, 0, 0, 0)')

  await page.setViewportSize({ width: 1280, height: 950 })
  await page.locator('.main-nav').getByRole('button', { name: '学习概览', exact: true }).click()
  await page.getByRole('button', { name: '添加卡片', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  const metaBoxes = await dialog
    .locator('.note-metadata > .form-field')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
  expect(metaBoxes).toHaveLength(4)
  for (const top of metaBoxes) expect(Math.abs(top - metaBoxes[0]!)).toBeLessThanOrEqual(2)
  expect(
    await dialog.locator('.editor-scroll').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
  ).toBe(true)
  const sidesWidthBefore = await dialog
    .locator('.note-sides')
    .evaluate((el) => el.getBoundingClientRect().width)

  // Verify Markdown shortcut (Ctrl+B), expand-to-stacked toggle, and floating toast above modal.
  const textarea = dialog.getByLabel('正面 · 问题', { exact: true })
  const backTextarea = dialog.getByLabel('背面 · 答案', { exact: true })
  await textarea.fill('重点内容')
  await textarea.evaluate((el: HTMLTextAreaElement) => {
    el.focus()
    el.setSelectionRange(0, 4)
  })
  await page.keyboard.press('Control+b')
  await expect(textarea).toHaveValue('**重点内容**')

  // Clicking Cloze with collapsed selection opens a floating semantic popup (not bare modal text).
  await textarea.evaluate((el: HTMLTextAreaElement) => {
    el.focus()
    el.setSelectionRange(0, 0)
  })
  await dialog.getByRole('button', { name: /选中文字挖空/ }).click()
  await expect(dialog.locator('.import-warning')).toHaveCount(0)
  const clozePopup = page.locator('.notification-center .notification.warning')
  await expect(clozePopup).toBeVisible()
  await expect(clozePopup).toContainText('无法插入挖空')
  await expect(clozePopup).toContainText('请先选中正面中需要挖空的文字。')

  // Expand from side-by-side into stacked vertical layout.
  const sideRectsBefore = await Promise.all([textarea.boundingBox(), backTextarea.boundingBox()])
  expect(Math.abs(sideRectsBefore[0]!.y - sideRectsBefore[1]!.y)).toBeLessThanOrEqual(2)
  await dialog.getByRole('button', { name: '展开上下排布', exact: true }).click()
  const sideRectsStacked = await Promise.all([textarea.boundingBox(), backTextarea.boundingBox()])
  expect(sideRectsStacked[1]!.y).toBeGreaterThan(
    sideRectsStacked[0]!.y + sideRectsStacked[0]!.height,
  )
  await expect.poll(() => clozePopup.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
  await page.screenshot({ path: info.outputPath('editor-stacked-and-toast.png') })
  await clozePopup.getByRole('button', { name: '关闭提示', exact: true }).click()
  await expect(clozePopup).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '左右并排', exact: true }).click()

  await textarea.fill(
    Array.from({ length: 200 }, (_, i) => `第 ${i + 1} 行：验证内嵌编辑区仍可滚动。`).join('\n'),
  )
  // Expand the preview collapsible so .editor-scroll overflows vertically and verify 0px content narrowing.
  await dialog.getByRole('button', { name: /预览/ }).click()
  await expect
    .poll(() =>
      dialog.locator('.editor-scroll').evaluate((el) => el.scrollHeight > el.clientHeight),
    )
    .toBe(true)
  const sidesWidthAfter = await dialog
    .locator('.note-sides')
    .evaluate((el) => el.getBoundingClientRect().width)
  expect(Math.abs(sidesWidthAfter - sidesWidthBefore)).toBeLessThanOrEqual(0.5)
  await dialog.locator('.editor-scroll').evaluate((el) => el.scrollTo(0, 120))
  await page.screenshot({ path: info.outputPath('editor-scrolling-scrollbar.png') })
  await dialog.getByRole('button', { name: /预览/ }).click()
  await page.setViewportSize({ width: 1280, height: 600 })
  await textarea.press('Control+Home')
  const editorStart = await textarea.evaluate((el) => el.scrollTop)
  expect(editorStart).toBeLessThan(await textarea.evaluate((el) => el.clientHeight / 2))
  await textarea.hover()
  await page.mouse.wheel(0, 400)
  await expect.poll(() => textarea.evaluate((el) => el.scrollTop)).toBeGreaterThan(editorStart)
  await page.mouse.move(-10, -10)
  const editorRail = await textarea.evaluate((el) => {
    const rail = getComputedStyle(el, '::-webkit-scrollbar')
    const track = getComputedStyle(el, '::-webkit-scrollbar-track')
    const thumb = getComputedStyle(el, '::-webkit-scrollbar-thumb')
    return {
      width: rail.width,
      track: track.backgroundColor,
      color: thumb.backgroundColor,
      radius: thumb.borderRadius,
    }
  })
  expect(editorRail).toEqual(documentRail)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await openSettings(page)

  await page.emulateMedia({ forcedColors: 'active' })
  await expect(page.getByRole('switch', { name: '信息通知', exact: true })).toHaveCSS(
    'opacity',
    '1',
  )
  const notificationSwitch = page.getByRole('switch', { name: '信息通知', exact: true })
  const checked = await notificationSwitch.getAttribute('aria-checked')
  await notificationSwitch.focus()
  await notificationSwitch.press('Space')
  await expect(notificationSwitch).toHaveAttribute(
    'aria-checked',
    checked === 'true' ? 'false' : 'true',
  )
  await notificationSwitch.press('Space')
  await expect(notificationSwitch).toHaveAttribute('aria-checked', checked!)
  expect(
    await page.evaluate(() => ({
      width: getComputedStyle(document.documentElement).getPropertyValue('scrollbar-width'),
      color: getComputedStyle(document.documentElement).getPropertyValue('scrollbar-color'),
    })),
  ).toEqual({ width: 'auto', color: 'auto' })

  await page.emulateMedia({ forcedColors: 'none' })
  await page.setViewportSize({ width: 1280, height: 950 })
  const select = page.getByRole('combobox', { name: '界面语言', exact: true })
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%'
  })
  await expect(select).toHaveCSS('font-size', '28px')
  await select.click()
  await expect(page.getByRole('option', { name: 'English', exact: true })).toHaveCSS(
    'font-size',
    '28px',
  )
  await page.keyboard.press('Escape')
  await expect(page.getByText('界面语言', { exact: true })).toHaveCSS('font-size', '28px')
  await expect(page.locator('.ui-setting-field [data-slot="description"]').first()).toHaveCSS(
    'font-size',
    '26px',
  )
  const field = page.locator('.ui-setting-field').filter({ has: select })
  expect(await field.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(
    await select.evaluate(
      (el) =>
        el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right + 1,
    ),
  ).toBe(true)
})
