import { expect, type Page } from '@playwright/test'

export async function sidebarDragFlow(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.getByRole('button', { name: '创建卡组', exact: true }).first()).toBeEnabled()
  const separator = page.getByRole('separator', { name: '调整侧栏宽度', exact: true })
  await expect(separator).toHaveAttribute('aria-orientation', 'vertical')
  // Windows of at least 1100px open with a labelled sidebar until a width is saved.
  await expect(separator).toHaveAttribute('aria-valuenow', '216')
  const box = (await separator.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 90)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 84, box.y + 130, { steps: 5 })
  await page.mouse.up()
  await expect(separator).toHaveAttribute('aria-valuenow', '300')
  await expect(page.locator('.app-layout')).not.toHaveClass(/sidebar-resizing/)
  await page.reload()
  await expect(separator).toHaveAttribute('aria-valuenow', '300')
  await separator.dblclick()
  await expect(separator).toHaveAttribute('aria-valuenow', '216')
  await page.reload()
  await expect(separator).toHaveAttribute('aria-valuenow', '216')
}

export async function sidebarKeyboardFlow(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.getByRole('button', { name: '创建卡组', exact: true }).first()).toBeEnabled()
  const separator = page.getByRole('separator', { name: '调整侧栏宽度', exact: true })
  await separator.focus()
  await separator.press('End')
  await expect(separator).toHaveAttribute('aria-valuenow', '360')
  await separator.press('Home')
  await expect(separator).toHaveAttribute('aria-valuenow', '56')
  await expect(page.locator('.app-layout')).toHaveClass(/sidebar-collapsed/)
  await expect(page.locator('.topbar select')).toHaveCount(0)
  const createDeck = page.getByRole('button', { name: '创建卡组', exact: true }).first()
  await createDeck.click()
  await page.getByRole('dialog').getByLabel('卡组名称', { exact: true }).fill('Sidebar icon deck')
  await page.getByRole('dialog').getByRole('button', { name: '保存卡组', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.locator('.main-nav').getByRole('button', { name: '学习概览', exact: true }).click()
  await page.getByRole('button', { name: '选择卡组 Sidebar icon deck', exact: true }).click()
  await expect(
    page.locator('.b-focus-card').getByRole('heading', { name: 'Sidebar icon deck', exact: true }),
  ).toBeVisible()
  const overview = page.locator('.main-nav').getByRole('button', { name: '学习概览', exact: true })
  await expect(overview).toHaveAttribute('title', '学习概览')
  await expect(overview.locator('.nav-label')).toBeHidden()
  await expect(overview.locator('svg')).toBeVisible()
  // One Help entry replaces the old shortcut item and repository icon in the footer.
  const footer = page.locator('.sidebar-bottom').getByRole('button', { name: '帮助', exact: true })
  await expect(footer).toHaveAttribute('title', '帮助')
  await expect(footer.locator('svg')).toBeVisible()
  await expect(footer.locator('.sidebar-help-label')).toBeHidden()
  await expect(page.locator('.main-nav').getByRole('button', { name: '快捷键' })).toHaveCount(0)
  await expect(page.locator('.sidebar a[href*="github.com"]')).toHaveCount(0)
  const settings = page.locator('.main-nav').getByRole('button', { name: '设置', exact: true })
  await expect(settings).toHaveAttribute('title', '设置')
  await expect(settings.locator('.nav-label')).toBeHidden()
  await expect(settings.locator('svg')).toBeVisible()
  const plugins = page.locator('.main-nav').getByRole('button', { name: '插件', exact: true })
  await expect(plugins).toHaveAttribute('title', '插件')
  await expect(plugins.locator('.nav-label')).toBeHidden()
  await expect(plugins.locator('svg')).toBeVisible()
  await footer.click()
  const helpPanel = page.locator('.sidebar-help-panel')
  await expect(helpPanel.getByRole('link', { name: 'GitHub 仓库', exact: true })).toHaveAttribute(
    'href',
    'https://github.com/KraHsu/repeaty',
  )
  await helpPanel.getByRole('button', { name: '快捷键', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '快捷键', exact: true })).toBeVisible()
  await page.getByRole('dialog').locator('.modal-header button').click()
  await settings.click()
  await expect(settings).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '界面语言', exact: true })).toBeVisible()
  await plugins.click()
  await expect(plugins).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: '插件', exact: true, level: 1 })).toBeVisible()
  await expect(page.locator('.settings-categories')).toHaveCount(0)
  await separator.focus()
  await separator.press('ArrowRight')
  await expect(separator).toHaveAttribute('aria-valuenow', '64')
  await separator.press('ArrowLeft')
  await expect(separator).toHaveAttribute('aria-valuenow', '56')
  await separator.press('End')
  await expect(page.locator('.app-layout')).not.toHaveClass(/sidebar-collapsed/)
  await expect(settings.locator('.nav-label')).toBeVisible()
  await expect(plugins.locator('.nav-label')).toBeVisible()
  await expect(footer.locator('.sidebar-help-label')).toHaveText('帮助')
  await expect(footer.locator('.sidebar-help-label')).toBeVisible()
}

export async function sidebarToggleFlow(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(page.getByRole('button', { name: '创建卡组', exact: true }).first()).toBeEnabled()
  const toggle = page.locator('.sidebar-toggle')
  const separator = page.getByRole('separator', { name: '调整侧栏宽度', exact: true })
  const help = page.locator('.sidebar-bottom .sidebar-help')
  // At 1280px the sidebar opens expanded until the library saves a width.
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle).toHaveAttribute('aria-controls', 'primary-navigation')
  const origin = (await toggle.boundingBox())!
  const center = { x: origin.x + origin.width / 2, y: origin.y + origin.height / 2 }
  // Click the same physical point repeatedly: the affordance must never chase the rail edge.
  for (const expanded of [false, true, false, true]) {
    await page.mouse.click(center.x, center.y)
    await expect(toggle).toHaveAttribute('aria-expanded', String(expanded))
    await expect(toggle).toHaveAccessibleName(expanded ? '收起侧栏' : '展开侧栏')
    await expect(separator).toHaveAttribute('aria-valuenow', expanded ? '216' : '56')
    const box = (await toggle.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - center.x)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(box.y + box.height / 2 - center.y)).toBeLessThanOrEqual(0.5)
    if (expanded) await expect(help.locator('.sidebar-help-label')).toBeVisible()
    else await expect(help.locator('.sidebar-help-label')).toBeHidden()
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const libraryHeading = page.locator('.sidebar-group-heading[data-group="library"]')
  const systemHeading = page.locator('.sidebar-group-heading[data-group="system"]')
  await expect(libraryHeading).toBeVisible()
  await expect(libraryHeading).toHaveText('资料库')
  await expect(systemHeading).toBeVisible()
  await expect(systemHeading).toHaveText('系统')
  const materials = (await page
    .locator('.main-nav')
    .getByRole('button', { name: '学习材料', exact: true })
    .boundingBox())!
  const library = (await page
    .locator('.main-nav')
    .getByRole('button', { name: '学习库', exact: true })
    .boundingBox())!
  const backup = (await page
    .locator('.main-nav')
    .getByRole('button', { name: '备份与恢复', exact: true })
    .boundingBox())!
  const libraryHeadingBox = (await libraryHeading.boundingBox())!
  const systemHeadingBox = (await systemHeading.boundingBox())!
  expect(libraryHeadingBox.y).toBeGreaterThanOrEqual(materials.y + materials.height)
  expect(libraryHeadingBox.y + libraryHeadingBox.height).toBeLessThanOrEqual(library.y)
  expect(systemHeadingBox.y).toBeGreaterThanOrEqual(library.y + library.height)
  expect(systemHeadingBox.y + systemHeadingBox.height).toBeLessThanOrEqual(backup.y)
}
