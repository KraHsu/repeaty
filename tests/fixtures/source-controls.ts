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
  if ((await preview.isVisible()) && (await toggle.isVisible())) {
    await toggle.click({ timeout: 5_000 }).catch(async (error) => {
      if (!(await text.isVisible())) throw error
    })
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

/** Click a source reader action directly on desktop, or via the mobile `⋯` actions sheet when inside Direction B mobile reader. */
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
  await page.getByRole('button', { name, exact }).click()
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
