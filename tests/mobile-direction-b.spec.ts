import { expect, test, type Page } from '@playwright/test'
import {
  commitCollection,
  fillCollectionText,
  openCollection,
  previewCollection,
} from './fixtures/collection-controls'
import { clickMainNav, openMobilePageGrid } from './fixtures/settings-flow'

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true)
}

for (const scheme of ['dark', 'light'] as const) {
  test(`Direction B mobile shell flows cleanly at 390x844 (${scheme})`, async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.goto('./')

    await expect(page.locator('.app-layout')).toHaveClass(/mobile-shell/)
    await expect(page.locator('html')).toHaveCSS('color-scheme', scheme)
    await expect(page.locator('.b-deck-tile').first()).toBeVisible()
    await expect(page.locator('.sidebar')).toHaveCount(0)
    await expectNoHorizontalOverflow(page)

    // 1. Mobile TopBar keeps original Repeaty .brand-mark and floating bottom command bar
    const topbar = page.locator('.mobile-topbar')
    await expect(topbar).toBeVisible()
    await expect(topbar.getByRole('button', { name: 'Repeaty 首页', exact: true })).toBeVisible()
    await expect(topbar.locator('.brand-mark svg')).toBeVisible()
    await expect(topbar.locator('.mobile-topbar__title')).toHaveText('学习概览')

    const cmdbar = page.locator('.mobile-cmdbar')
    await expect(cmdbar).toBeVisible()
    const cmdbarBox = (await cmdbar.boundingBox())!
    expect(cmdbarBox.y).toBeGreaterThan(700)
    expect(cmdbarBox.y + cmdbarBox.height).toBeLessThanOrEqual(844)
    expect(cmdbarBox.x).toBeGreaterThanOrEqual(0)
    expect(cmdbarBox.x + cmdbarBox.width).toBeLessThanOrEqual(390)

    // 2. Add Card bottom sheet: textarea visible above fold, 0 horizontal overflow
    await cmdbar.getByRole('button', { name: '添加卡片', exact: true }).click()
    const editorDialog = page.getByRole('dialog', { name: '添加卡片', exact: true })
    await expect(editorDialog).toBeVisible()
    const frontTextarea = editorDialog.getByLabel('正面 · 问题', { exact: true })
    await expect(frontTextarea).toBeVisible()
    const frontBox = (await frontTextarea.boundingBox())!
    expect(frontBox.y).toBeGreaterThanOrEqual(0)
    expect(frontBox.y + frontBox.height).toBeLessThanOrEqual(844)
    const saveCardButton = editorDialog.getByRole('button', { name: '保存卡片', exact: true })
    await expect(saveCardButton).toBeInViewport({ ratio: 1 })
    expect(
      await editorDialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true)
    await expectNoHorizontalOverflow(page)
    await editorDialog.getByRole('button', { name: '关闭弹窗', exact: true }).click()
    await expect(editorDialog).toHaveCount(0)

    // 3. Review full-screen mode + same-container morphing rating dock (0px jump, answer visible)
    await cmdbar.locator('.mobile-cmdbar__cta').click()
    await expect(page.locator('.review-session')).toBeVisible()
    await expect(topbar).toBeHidden()
    await expect(cmdbar).toBeHidden()
    const dock = page.locator('.b-review-dock')
    await expect(dock).toBeVisible()
    const dockBefore = (await dock.boundingBox())!
    await dock.getByRole('button', { name: '显示答案', exact: true }).click()
    await expect(dock).toHaveClass(/is-revealed/)
    const answer = page.locator('.card-answer')
    await expect(answer).toBeVisible()
    const dockAfter = (await dock.boundingBox())!
    expect(Math.abs(dockAfter.y - dockBefore.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(dockAfter.height - dockBefore.height)).toBeLessThanOrEqual(1)
    const answerBox = (await answer.boundingBox())!
    expect(answerBox.y).toBeLessThan(dockAfter.y)
    for (const tone of ['again', 'hard', 'good', 'easy']) {
      await expect(dock.locator(`.grade-button.${tone}`)).toBeVisible()
    }
    await expectNoHorizontalOverflow(page)
    await page.locator('.review-session .b-review-close').click()
    await expect(page.locator('.review-session')).toHaveCount(0)
    await expect(topbar).toBeVisible()
    await expect(cmdbar).toBeVisible()

    // 4. Page Grid sheet switching -> Mobile Cards 2-line list + inspector sheet
    const gridNav = await openMobilePageGrid(page)
    await expect(page.locator('#mobile-page-grid-sheet .brand-mark svg')).toBeVisible()
    await expect(gridNav.getByRole('button', { name: '学习概览', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await gridNav.getByRole('button', { name: '全部卡片', exact: true }).click()
    await expect(page.locator('#mobile-page-grid-sheet')).toHaveCount(0)
    await expect(topbar.locator('.mobile-topbar__title')).toHaveText('全部卡片')
    await expect(page.locator('.mobile-card-list')).toBeVisible()
    await expect(page.locator('.card-table')).toHaveCount(0)
    const firstCardRow = page.locator('.mobile-card-row').first()
    await expect(firstCardRow.locator('.mobile-card-row__front')).toBeVisible()
    await expect(firstCardRow.locator('.mobile-card-row__back')).toBeVisible()
    await expect(firstCardRow.locator('.mobile-card-badge')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await firstCardRow.locator('.mobile-card-row__trigger').click()
    const inspector = page.getByRole('dialog', { name: '卡片检查器', exact: true })
    await expect(inspector).toBeVisible()
    await expect(inspector.locator('.mobile-grouped-facts').first()).toBeVisible()
    await expect(inspector.getByRole('button', { name: '编辑', exact: true })).toBeVisible()
    await expect(inspector.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
    await expect(inspector.getByRole('button', { name: '删除', exact: true })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await inspector.getByRole('button', { name: '关闭弹窗', exact: true }).click()
    await expect(inspector).toHaveCount(0)

    // 5. Sources reader drill-down + floating reader bar + actions sheet
    await clickMainNav(page, '学习材料')
    await expect(topbar.locator('.mobile-topbar__title')).toHaveText('学习材料')
    const importDialog = await openCollection(page)
    await fillCollectionText(importDialog, {
      title: '移动端阅读测试',
      format: 'markdown',
      text: '# 移动端阅读\n\n第一段用于验证 Direction B 移动阅读器与底部浮动栏。\n\n第二段验证零横向溢出。',
    })
    await previewCollection(importDialog)
    await commitCollection(importDialog)
    await expect(page.locator('.sources-page')).toHaveClass(/source-mobile-reader-active/)
    await expect(topbar).toBeHidden()
    await expect(cmdbar).toBeHidden()
    const readerHeader = page.locator('.source-mobile-reader-header')
    const readerDock = page.locator('.source-mobile-reader-dock')
    await expect(readerHeader).toBeVisible()
    await expect(readerDock).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await readerHeader.getByRole('button', { name: '更多操作', exact: true }).click()
    const actionsSheet = page.locator('.source-mobile-actions-sheet')
    await expect(actionsSheet).toBeVisible()
    await expect(actionsSheet.getByRole('button', { name: '稍后阅读', exact: true })).toBeVisible()
    await expect(actionsSheet.getByRole('button', { name: '从头阅读', exact: true })).toBeVisible()
    await page
      .getByRole('dialog', { name: '更多操作', exact: true })
      .getByRole('button', { name: '关闭弹窗', exact: true })
      .click()
    await expect(actionsSheet).toHaveCount(0)
    await readerHeader.locator('.source-mobile-back').click()
    await expect(page.locator('.sources-page')).toHaveClass(/source-mobile-list-active/)
    await expect(topbar).toBeVisible()
    await expect(cmdbar).toBeVisible()
    await page.locator('.source-list-title').filter({ hasText: '移动端阅读测试' }).click()
    await expect(page.locator('.sources-page')).toHaveClass(/source-mobile-reader-active/)
    await readerHeader.locator('.source-mobile-back').click()
    await expect(page.locator('.sources-page')).toHaveClass(/source-mobile-list-active/)

    // 6. Settings grouped drill-down + back button
    await clickMainNav(page, '设置')
    await expect(topbar.locator('.mobile-topbar__title')).toHaveText('设置')
    await expect(page.locator('.settings-mobile-root')).toBeVisible()
    await expect(page.locator('.settings-categories')).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    await page.locator('.settings-mobile-row[data-category-key="general.appearance"]').click()
    await expect(page.locator('.settings-mobile-detail')).toBeVisible()
    await expect(page.locator('.settings-mobile-detail-title')).toHaveText('界面')
    await expect(page.getByRole('combobox', { name: '界面语言', exact: true })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await page.locator('.settings-mobile-back').click()
    await expect(page.locator('.settings-mobile-root')).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })
}
