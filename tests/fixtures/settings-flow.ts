import { expect, type Locator, type Page } from '@playwright/test'
import { selectUiValue as chooseUiValue } from './ui-flow'

export async function selectUiOption(page: Page, control: Locator, label: string | RegExp) {
  if (typeof label === 'string') return chooseUiValue(control, { label })
  await control.click()
  await page.getByRole('option', { name: label, exact: typeof label === 'string' }).click()
}
export function uiOption(page: Page, value: string) {
  return page
    .getByRole('option')
    .filter({ has: page.locator(`[data-select-value=${JSON.stringify(value)}]`) })
}
export async function selectUiValue(_page: Page, control: Locator, value: string) {
  await chooseUiValue(control, value)
}

export async function confirmPluginAction(page: Page) {
  const confirmation = page
    .getByRole('dialog')
    .filter({ has: page.locator('[data-plugin-confirm]') })
  await confirmation.locator('[data-plugin-confirm]').click()
  await expect(confirmation).toHaveCount(0)
}

export async function isMobileShell(page: Page) {
  return page
    .locator('.app-layout')
    .evaluate((element) => element.classList.contains('mobile-shell'))
}

/** Open the Direction B mobile Page Grid sheet when on <= 720px non-desktop web, returning #primary-navigation. */
export async function openMobilePageGrid(page: Page) {
  if (!(await isMobileShell(page))) return page.locator('.main-nav')
  const sheet = page.locator('#mobile-page-grid-sheet')
  if (!(await sheet.isVisible())) {
    const readerBack = page.locator('.sources-page.source-mobile-reader-active .source-mobile-back')
    if (await readerBack.isVisible()) {
      await readerBack.click()
      await expect(page.locator('.sources-page.source-mobile-reader-active')).toHaveCount(0)
    }
    const reviewClose = page.locator('.review-session .b-review-close')
    if (!(await page.locator('.mobile-cmdbar').isVisible()) && (await reviewClose.isVisible())) {
      await reviewClose.click()
      await expect(page.locator('.mobile-cmdbar')).toBeVisible()
    }
    const trigger = page.locator('.mobile-cmdbar__icon-btn[aria-controls="mobile-page-grid-sheet"]')
    if (await trigger.isVisible()) {
      await trigger.click()
    } else {
      await page.locator('.mobile-topbar__switcher').click()
    }
    await expect(sheet).toBeVisible()
  }
  return sheet.locator('#primary-navigation')
}

export async function closeMobilePageGrid(page: Page) {
  const sheet = page.locator('#mobile-page-grid-sheet')
  if (await sheet.isVisible()) {
    await sheet.locator('.mobile-sheet__close').click()
    await expect(sheet).toHaveCount(0)
  }
}

export async function clickMainNav(page: Page, name: string | RegExp) {
  const exact = typeof name === 'string'
  if (await isMobileShell(page)) {
    const navigation = await openMobilePageGrid(page)
    await navigation.getByRole('button', { name, exact }).click()
    await expect(page.locator('#mobile-page-grid-sheet')).toHaveCount(0)
    return
  }
  await page.locator('.main-nav').getByRole('button', { name, exact }).click()
}

export async function openSettings(page: Page, category = 'general') {
  // Wait for initial workspace boot before mounting SettingsPage (keyed by workspace.scope).
  await expect(page.locator('.empty-state[role="status"]')).toHaveCount(0)
  await clickMainNav(page, /^(设置|Settings)$/)
  await selectSettingsCategory(page, category)
}

export async function selectSettingsCategory(page: Page, category: string) {
  // Navigation mounts Settings asynchronously; inspect its responsive controls only
  // after that page exists, otherwise isVisible() can choose the wrong layout.
  await expect(page.locator('.settings-page')).toBeVisible()
  const mobileStack = page.locator('.settings-mobile-stack')
  if (await mobileStack.isVisible()) {
    const back = mobileStack.locator('.settings-mobile-back')
    if (await back.isVisible()) {
      await back.click()
      await expect(mobileStack.locator('.settings-mobile-root')).toBeVisible()
    }
    const exactRow = mobileStack.locator(`.settings-mobile-row[data-category-key="${category}"]`)
    if (await exactRow.count()) {
      await exactRow.first().click()
    } else {
      await mobileStack
        .locator(`.settings-mobile-row[data-category-key^="${category}."]`)
        .first()
        .click()
    }
    await expect(mobileStack.locator('.settings-mobile-detail')).toBeVisible()
    return
  }
  const compactCategory = page.locator('.settings-mobile-category').getByRole('combobox')
  if (await compactCategory.isVisible()) {
    await chooseUiValue(compactCategory, category)
    await expect(compactCategory).toHaveAttribute('value', category)
    return
  }
  const navigation = page.getByRole('tree', { name: /^(设置分类|Settings categories)$/ })
  const segments = category.split('.')
  for (let depth = 1; depth < segments.length; depth++) {
    const ancestor = navigation.locator(
      `[data-category-key="${segments.slice(0, depth).join('.')}"]`,
    )
    if ((await ancestor.getAttribute('aria-expanded')) === 'false') {
      await ancestor.focus()
      await ancestor.press('ArrowRight')
      await expect(ancestor).toHaveAttribute('aria-expanded', 'true')
    }
  }
  const target = navigation.locator(`[data-category-key="${category}"]`)
  await target.click()
  await expect(target).toHaveAttribute('aria-selected', 'true')
}

// Entering Settings follows the same navigation rules as any other sidebar item.
// Callers explicitly reopen the view or dialog they want to inspect afterwards.
export async function setInterfaceLanguage(page: Page, language: 'zh-CN' | 'en') {
  await openSettings(page, 'general.language')
  await selectUiOption(
    page,
    page.getByRole('combobox', { name: /^(界面语言|Interface language)$/ }),
    language === 'en' ? 'English' : '中文（简体）',
  )
  await expect(page.locator('html')).toHaveAttribute('lang', language)
}

export async function openPluginSettings(page: Page, pluginId = 'review-history') {
  await openPluginManager(page)
  await selectPlugin(page, pluginId)
  await page
    .locator(`.plugin-settings[data-plugin-id="${pluginId}"]`)
    .getByRole('button', { name: /^(配置插件|Configure plugin)$/ })
    .click()
}

export async function selectPlugin(page: Page, pluginId: string) {
  const item = page.locator(`.plugin-directory-item[data-plugin-select="${pluginId}"]`)
  await item.click()
  await expect(item).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator(`.plugin-settings[data-plugin-id="${pluginId}"]`)).toBeVisible()
}

export async function openPluginManager(page: Page) {
  await clickMainNav(page, /^(插件|Plugins)$/)
}

/** Install one catalog entry directly from the plugin browser, then wait for its installed details. */
export async function installOfficialPlugin(page: Page, pluginId: string) {
  const browser = page.locator('.plugins-page')
  await browser.getByRole('tab', { name: /^(全部插件|All plugins)$/ }).click()
  await browser.getByRole('textbox', { name: /^(搜索插件|Search plugins)$/ }).fill('')
  const row = browser.locator(`[data-official-plugin="${pluginId}"]`)
  const install = row.locator('.plugin-install-button')
  await expect(install).toBeEnabled()
  await install.click()
  await expect(row.locator('.plugin-version-state')).toHaveText(/^(已安装|Installed)$/)
  await expect(browser.locator(`.plugin-settings[data-plugin-id="${pluginId}"]`)).toBeVisible()
}

/** A new installation stays off until the user explicitly enables its code. */
export async function enableInstalledPlugin(page: Page, pluginId: string) {
  await selectPlugin(page, pluginId)
  const enabled = page.locator(`.plugin-settings[data-plugin-id="${pluginId}"]`).getByRole('switch')
  await expect(enabled).not.toBeChecked()
  await enabled.click()
  await expect(enabled).toBeChecked()
}
