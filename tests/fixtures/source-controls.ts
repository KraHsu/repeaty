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

export async function showSourceFilters(page: Page) {
  const region = page.locator('.source-filters')
  if (await region.isVisible()) return
  const toggle = page.getByRole('button', { name: /^(筛选材料|Filter materials)$/ })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.locator('.source-filters')).toBeVisible()
}

export async function showSourceSelection(page: Page) {
  if (await page.locator('.source-selection-toolbar').isVisible()) return
  const toggle = page.getByRole('button', { name: /^(批量选择|Select multiple)$/ })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.locator('.source-selection-toolbar')).toBeVisible()
}
