import { test, expect } from '@playwright/test'
import { isMobileShell } from './fixtures/settings-flow'

test('card previews use stacked sections and consistent icon actions while toolbar labels stay intact', async ({
  page,
}, info) => {
  await page.goto('./')
  await page.locator('.main-nav').getByRole('button', { name: '全部卡片', exact: true }).click()
  const first = page.locator('.card-table tbody tr').first()
  await expect(first).toBeVisible()
  const question = first.locator('.card-row-title')
  const title = (await question.textContent())!.trim()
  const row = page
    .locator('.card-table tbody tr')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) })

  for (const [width, scale] of [
    [1440, 1],
    [1024, 1],
    [390, 1],
    [1440, 2],
  ] as const) {
    await page.setViewportSize({ width, height: 1000 })
    await page.evaluate((value) => {
      document.documentElement.style.fontSize = `${value * 100}%`
    }, scale)
    if (width <= 720) {
      await expect(page.locator('.app-layout')).toHaveClass(/mobile-shell/)
    }
    if (await isMobileShell(page)) {
      const mobileList = page.locator('.mobile-card-list')
      await expect(mobileList).toBeVisible()
      await expect(page.locator('.card-table')).toHaveCount(0)
      const mobileRow = mobileList
        .locator('.mobile-card-row')
        .filter({ has: page.locator('.mobile-card-row__front', { hasText: title }) })
        .first()
      await expect(mobileRow).toBeVisible()
      const mobileLayout = await mobileRow.evaluate((element) => {
        const front = element.querySelector('.mobile-card-row__front')!.getBoundingClientRect()
        const back = element.querySelector('.mobile-card-row__back')!.getBoundingClientRect()
        const badge = element.querySelector('.mobile-card-badge')!.getBoundingClientRect()
        const trigger = element.querySelector('.mobile-card-row__trigger')!.getBoundingClientRect()
        return {
          frontBottom: front.bottom,
          backTop: back.top,
          triggerHeight: trigger.height,
          badgeWidth: badge.width,
          fits: trigger.right <= innerWidth + 1,
        }
      })
      expect(mobileLayout.backTop).toBeGreaterThanOrEqual(mobileLayout.frontBottom - 1)
      expect(mobileLayout.triggerHeight).toBeGreaterThanOrEqual(44)
      expect(mobileLayout.badgeWidth).toBeGreaterThan(0)
      expect(mobileLayout.fits).toBe(true)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true)
      await page.screenshot({
        path: info.outputPath(`collection-${width}-${scale}.png`),
        fullPage: false,
        animations: 'disabled',
      })
      await mobileRow.locator('.mobile-card-row__trigger').click()
      const inspectorSheet = page.getByRole('dialog', { name: '卡片检查器', exact: true })
      await expect(inspectorSheet).toBeVisible()
      await expect(inspectorSheet).toContainText(title)
      await expect(inspectorSheet.getByRole('button', { name: '编辑', exact: true })).toBeVisible()
      await expect(inspectorSheet.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
      await expect(inspectorSheet.getByRole('button', { name: '删除', exact: true })).toBeVisible()
      await inspectorSheet.getByRole('button', { name: '关闭弹窗', exact: true }).click()
      await expect(inspectorSheet).toHaveCount(0)
      continue
    }
    const layout = await row.evaluate((element) => {
      const question = element.querySelector('.card-row-title')!.getBoundingClientRect()
      const answer = element.querySelector('.card-row-answer')!.getBoundingClientRect()
      const actions = [...element.querySelectorAll<HTMLButtonElement>('.row-actions button')].map(
        (button) => {
          const box = button.getBoundingClientRect()
          const icon = button.querySelector('svg')!.getBoundingClientRect()
          return {
            width: box.width,
            height: box.height,
            y: box.y,
            text: button.textContent!.trim(),
            label: button.getAttribute('aria-label'),
            title: button.title,
            dx: Math.abs(box.x + box.width / 2 - icon.x - icon.width / 2),
            dy: Math.abs(box.y + box.height / 2 - icon.y - icon.height / 2),
          }
        },
      )
      return {
        questionBottom: question.bottom,
        questionWidth: question.width,
        table: [...element.closest('table')!.querySelectorAll('th')].map((th) => ({
          width: th.getBoundingClientRect().width,
          sizing: getComputedStyle(th).boxSizing,
        })),
        answerTop: answer.top,
        questionBorder: getComputedStyle(element.querySelector('.card-row-title')!).borderWidth,
        actions,
      }
    })
    expect(layout.answerTop).toBeGreaterThanOrEqual(layout.questionBottom)
    expect(layout.questionBorder).toBe('0px')
    expect(layout.questionWidth, JSON.stringify({ width, scale, layout })).toBeGreaterThanOrEqual(
      12 * 16 * scale,
    )
    if (width === 1440 && scale === 1) {
      await expect(page.locator('.card-inspector')).toBeVisible()
      await expect(page.locator('.card-inspector')).toContainText(title)
    }
    expect(layout.actions).toHaveLength(3)
    for (const action of layout.actions) {
      expect(action.width).toBe(32 * scale)
      expect(action.height).toBe(32 * scale)
      expect(action.y).toBe(layout.actions[0]!.y)
      expect(action.text).toBe('')
      expect(action.label).toBeTruthy()
      expect(action.title).toBe(action.label)
      expect(action.dx).toBeLessThanOrEqual(1)
      expect(action.dy).toBeLessThanOrEqual(1)
    }
    const toolbar = await page.locator('.library-toolbar').evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      const button = element.querySelector('.library-review')!
      const text = [...button.childNodes].find(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
      )!
      const range = document.createRange()
      range.selectNodeContents(text)
      return {
        textLines: range.getClientRects().length,
        fits: [...element.children].every((child) => {
          const box = child.getBoundingClientRect()
          return box.left >= bounds.left - 1 && box.right <= bounds.right + 1
        }),
      }
    })
    expect(toolbar.textLines).toBe(1)
    expect(toolbar.fits).toBe(true)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: info.outputPath(`collection-${width}-${scale}.png`),
      fullPage: false,
      animations: 'disabled',
    })
  }

  await page.evaluate(() => {
    document.documentElement.style.fontSize = ''
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await row.getByRole('button', { name: '暂停', exact: true }).click()
  await expect(row.getByRole('button', { name: '恢复', exact: true })).toBeVisible()
  await row.getByRole('button', { name: '恢复', exact: true }).click()
  await expect(row.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
  await row.getByRole('button', { name: title, exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑卡片', exact: true })
  await expect(editor.getByLabel('正面 · 问题', { exact: true })).toHaveValue(title)
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await row.getByRole('button', { name: `删除卡片 ${title}`, exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  await expect(row).toBeVisible()
})

test('resets reviewed cards to new from card management and review menu, with undo support', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto('./')

  // Review the first two sample cards so they have scheduling progress
  await page.getByRole('button', { name: '开始复习', exact: true }).click()
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: '显示答案', exact: true }).click()
    await page.getByRole('button', { name: /简单/ }).click()
  }
  await page.getByRole('button', { name: '结束复习', exact: true }).click()

  // Open All Cards and verify the reviewed cards can be reset via Inspector and Batch bar
  await page.locator('.main-nav').getByRole('button', { name: '全部卡片', exact: true }).click()
  const rows = page.locator('.card-table tbody tr')
  const firstRow = rows.first()
  await expect(firstRow).toContainText('复习中')

  // Reset first card via Card Inspector button
  await firstRow.click()
  const inspector = page.locator('.card-inspector')
  await expect(inspector).toContainText('1 次复习')
  await inspector.getByRole('button', { name: '恢复为新卡', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '恢复为新卡', exact: true })
  await expect(dialog).toBeVisible()
  await page.screenshot({ path: info.outputPath('reset-confirm-dialog.png') })
  await dialog.getByRole('button', { name: '恢复为新卡', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(firstRow).toContainText('新卡片')
  await expect(inspector).toContainText('0 次复习 · 0 次遗忘')

  // Undo restores reviewed status
  await page.keyboard.press('Control+z')
  await expect(firstRow).toContainText('复习中')
  await expect(inspector).toContainText('1 次复习')

  // Batch reset both reviewed cards
  await firstRow.getByRole('checkbox').click()
  await rows.nth(1).getByRole('checkbox').click()
  await page
    .locator('.batch-panel')
    .getByRole('button', { name: '恢复为新卡', exact: true })
    .click()
  const batchDialog = page.getByRole('dialog', { name: '恢复为新卡', exact: true })
  await expect(batchDialog).toContainText('2 张卡片')
  await batchDialog.getByRole('button', { name: '恢复为新卡', exact: true }).click()
  await expect(firstRow).toContainText('新卡片')
  await expect(rows.nth(1)).toContainText('新卡片')

  // Review one card so it enters Review state, then reset it from the Review Menu
  await page.locator('.main-nav').getByRole('button', { name: '学习概览', exact: true }).click()
  await page.getByRole('button', { name: '开始复习', exact: true }).click()
  await page.getByRole('button', { name: '显示答案', exact: true }).click()
  await page.getByRole('button', { name: /简单/ }).click()
  await page.getByRole('button', { name: '结束复习', exact: true }).click()

  await page.locator('.main-nav').getByRole('button', { name: '全部卡片', exact: true }).click()
  await page.getByLabel('筛选状态').click()
  await page.getByRole('option', { name: '复习中', exact: true }).click()
  await expect(rows).toHaveCount(1)
  await page.getByRole('button', { name: '专项练习', exact: true }).click()
  await page.getByLabel('练习模式').click()
  await page.getByRole('option', { name: '评分并更新进度', exact: true }).click()
  await page.getByRole('button', { name: '开始专项练习', exact: true }).click()

  await page.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: /恢复为新卡/ }).click()
  const reviewDialog = page.getByRole('dialog', { name: '恢复为新卡', exact: true })
  await expect(reviewDialog).toBeVisible()
  await reviewDialog.getByRole('button', { name: '恢复为新卡', exact: true }).click()
  await expect(page.locator('.review-context')).toContainText('新卡片')
})
