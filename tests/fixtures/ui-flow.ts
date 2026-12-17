import { expect, type Locator, type Page } from '@playwright/test'

/** Select a real, portalled Nuxt UI option by its public field value or label. */
export async function selectUiValue(control: Locator, value: string | { label: string }) {
  await control.click()
  const options = control.page().getByRole('option')
  const target =
    typeof value === 'string'
      ? options.filter({
          has: control.page().locator(`[data-select-value=${JSON.stringify(value)}]`),
        })
      : control.page().getByRole('option', { name: value.label, exact: true })
  await target.click()
}

/** Expand the NoteEditor collapsible ("更多选项" / "More options") when collapsed. */
export async function openNoteEditorMore(scope: Page | Locator) {
  const trigger = scope.locator('.note-desktop-more-trigger, .note-more-toggle').first()
  if ((await trigger.isVisible()) && (await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  }
}

/** Expand the Deck editor study rules collapsible ("学习规则") when collapsed. */
export async function openDeckRules(scope: Page | Locator) {
  const trigger = scope.locator('.deck-rules-trigger').first()
  if ((await trigger.isVisible()) && (await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  }
}

/** Trigger an action from a card table row's `⋯` overflow menu. */
export async function clickCardRowMenuAction(row: Locator, name: string | RegExp) {
  await row.locator('.row-menu-trigger').click()
  await row
    .page()
    .getByRole('menuitem', { name, exact: typeof name === 'string' })
    .click()
}

/** Trigger an action inside the Card Collection batch bar's "更多" overflow menu. */
export async function clickBatchMoreAction(page: Page, name: string | RegExp) {
  await page
    .locator('.batch-panel')
    .getByRole('button', { name: /^(更多|More)$/ })
    .click()
  await page.getByRole('menuitem', { name, exact: typeof name === 'string' }).click()
}

/** Open a specific tab on the five-tab BackupPage ("导入与导出" / "快照" / "完整备份" / "存储空间"). */
export async function openBackupTab(page: Page, label: string | RegExp) {
  const tab = page.getByRole('tab', { name: label, exact: typeof label === 'string' })
  if ((await tab.count()) > 0 && (await tab.getAttribute('aria-selected')) !== 'true') {
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
  }
}

/** Delete the currently focused deck on CardsPage via its `⋯` deck overflow menu. */
export async function clickDeleteCurrentDeck(page: Page) {
  await page
    .getByRole('button', { name: /^(更多卡组操作|More deck actions)/ })
    .first()
    .click()
  await page.getByRole('menuitem', { name: /^(删除卡组|Delete deck)/i }).click()
}

/** Expand the "其他格式" / "Other formats" collapsible on BackupPage and click legacy JSON export. */
export async function clickExportLegacyJson(page: Page, english = false) {
  await openBackupTab(page, english ? 'Import & Export' : '导入与导出')
  const trigger = page.getByRole('button', {
    name: english ? 'Other formats' : '其他格式',
    exact: true,
  })
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  }
  await page
    .getByRole('button', {
      name: english ? 'Export compatibility format' : '导出兼容格式',
      exact: true,
    })
    .click()
}

/** Expand the PluginPanel "技术信息" collapsible and click "重新扫描插件". */
export async function rescanPlugins(page: Page) {
  const trigger = page.locator('.plugin-tech-trigger').first()
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  }
  await page.getByRole('button', { name: '重新扫描插件', exact: true }).click()
}
