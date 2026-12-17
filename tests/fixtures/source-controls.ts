import { expect, type Page } from '@playwright/test'

/** Source-offset scenarios explicitly select raw text; Markdown otherwise opens in preview. */
export async function showSourceText(page: Page) {
  const text = page.locator('.source-text')
  const preview = page.locator('.source-markdown-preview')
  const toggle = page
    .locator('.source-reader')
    .getByRole('button', { name: /^(查看 Markdown 原文|View Markdown source)$/ })
  await expect(page.locator('.source-text, .source-markdown-preview')).toHaveAttribute(
    'aria-busy',
    'false',
    { timeout: 15_000 },
  )
  if (await preview.isVisible()) {
    if (await toggle.isVisible()) {
      await toggle.click({ timeout: 5_000 }).catch(async (error) => {
        if (!(await text.isVisible())) throw error
      })
    } else {
      await page.locator('.source-reader-heading .source-more-menu').click()
      await page
        .getByRole('menuitem', { name: /^(查看 Markdown 原文|View Markdown source)$/ })
        .click()
    }
  }
  await expect(text).toHaveAttribute('aria-busy', 'false')
}

export async function isMobileSourceReader(page: Page) {
  return page.locator('.sources-page.source-mobile-reader-active').isVisible()
}

export async function exitMobileSourceReader(page: Page) {
  const back = page.locator('.sources-page.source-mobile-reader-active .source-mobile-back')
  if (await back.isVisible()) {
    await back.click()
    await expect(page.locator('.sources-page.source-mobile-reader-active')).toHaveCount(0)
  }
}

/** On Direction B mobile web where Sources opens in list view, tap a source row to enter the full-screen reader. */
export async function openMobileSourceIfList(page: Page, title?: string) {
  await expect(page.locator('.sources-page')).toBeVisible()
  if (!(await page.locator('.sources-page.source-mobile-list-active').isVisible())) return
  const row = title
    ? page.locator('.source-list-title').filter({ hasText: title })
    : page.locator('.source-list-title').first()
  await row.click()
  await expect(page.locator('.sources-page.source-mobile-reader-active')).toBeVisible()
}

const SCHEDULE_MENU_ACTIONS = new Set([
  '稍后阅读',
  '归档材料',
  '重置间隔',
  '加入待阅读',
  'Read later',
  'Archive',
  'Reset interval',
  'Read now',
])

const MATERIAL_MENU_ACTIONS = new Set([
  '查看 Markdown 原文',
  '阅读 Markdown 预览',
  '返回阅读视图',
  '导出原件',
  '编辑正文',
  '编辑材料信息',
  '历史版本',
  '从头阅读',
  '导出原文',
  '删除材料',
  'View Markdown source',
  'Read Markdown preview',
  'Back to reader',
  'Export original',
  'Edit text',
  'Edit source details',
  'Previous versions',
  'Read from beginning',
  'Export source',
  'Delete source',
])

/** Click a source reader action directly when visible, or open the matching desktop split/overflow dropdown or mobile `⋯` sheet. */
export async function clickSourceReaderAction(page: Page, name: string | RegExp) {
  const exact = typeof name === 'string'
  if (await isMobileSourceReader(page)) {
    const direct = page
      .locator('.source-mobile-reader-dock, .source-mobile-reader-header, .source-reader')
      .getByRole('button', { name, exact })
    if (await direct.first().isVisible()) {
      await direct.first().click()
      return
    }
    await page
      .locator('.source-mobile-reader-header')
      .getByRole('button', { name: /^(更多操作|More actions)$/ })
      .click()
    const sheet = page.locator('.source-mobile-actions-sheet')
    await expect(sheet).toBeVisible()
    await sheet.getByRole('button', { name, exact }).click()
    return
  }
  const direct = page.getByRole('button', { name, exact })
  if (await direct.first().isVisible()) {
    await direct.first().click()
    return
  }
  const label = typeof name === 'string' ? name : ''
  if (SCHEDULE_MENU_ACTIONS.has(label)) {
    await page.locator('.source-reader-heading .source-split-trigger').click()
    await page.getByRole('menuitem', { name, exact }).click()
    return
  }
  const more = page.locator('.source-reader-heading .source-more-menu')
  if (MATERIAL_MENU_ACTIONS.has(label) || (await more.isVisible())) {
    await more.click()
    await page.getByRole('menuitem', { name, exact }).click()
    return
  }
  await direct.click()
}

/** Wait for automatic reading-position persistence to settle. */
export async function waitForReadingPositionSaved(page: Page) {
  await expect(page.locator('.reading-progress')).toHaveAttribute('data-reading-status', 'saved', {
    timeout: 15_000,
  })
}

/** Ensure the source context sidebar (properties, links, annotations, excerpts) is open. */
export async function openSourceContext(page: Page) {
  const panel = page.locator('.source-context-panel')
  if (await panel.isVisible()) return
  const toggle = page
    .locator('.sources-page')
    .getByRole('button', { name: /^(上下文|Context)$/ })
    .first()
  if (await toggle.isVisible()) {
    await toggle.click()
    await expect(panel).toBeVisible()
  }
}

/** Return the source priority combobox in the context sidebar, opening the sidebar if needed. */
export async function sourcePriorityControl(page: Page) {
  await openSourceContext(page)
  return page.locator('.source-context-panel').getByLabel(/^(优先级|Priority)$/)
}

export async function showSourceFilters(page: Page) {
  await exitMobileSourceReader(page)
  const region = page.locator('.source-filters')
  if (await region.isVisible()) return
  const toggle = page.getByRole('button', { name: /^(筛选材料|Filter materials)$/ })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.locator('.source-filters')).toBeVisible()
}

export async function showSourceSelection(page: Page) {
  await exitMobileSourceReader(page)
  if (await page.locator('.source-selection-toolbar').isVisible()) return
  const toggle = page.getByRole('button', { name: /^(批量选择|Select multiple)$/ })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.locator('.source-selection-toolbar')).toBeVisible()
}
