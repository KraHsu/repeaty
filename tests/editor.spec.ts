import { expect, test } from './fixtures/empty-workspace'
import { readFile } from 'node:fs/promises'

for (const english of [false, true]) {
  for (const width of [390, 768, 1440]) {
    test(`card editor keeps actions visible with long text and attachments at ${width}px (${english ? 'en' : 'zh'})`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      await page.addInitScript(
        (value) => localStorage.setItem('repeaty.locale', value),
        english ? 'en' : 'zh-CN',
      )
      await page.goto('./')
      await page
        .getByRole('button', { name: english ? 'Create deck' : '创建卡组', exact: true })
        .last()
        .click()
      await page.getByLabel(english ? 'Deck name' : '卡组名称', { exact: true }).fill('Learning')
      await page
        .getByRole('button', { name: english ? 'Save deck' : '保存卡组', exact: true })
        .click()
      await page
        .getByRole('button', { name: english ? 'Add card' : '添加卡片', exact: true })
        .first()
        .click()
      const dialog = page.getByRole('dialog')
      const front = page.getByLabel(english ? 'Front · Question' : '正面 · 问题')
      const back = page.getByLabel(english ? 'Back · Answer' : '背面 · 答案')
      const frontBox = (await front.boundingBox())!
      const backBox = (await back.boundingBox())!
      if (width >= 768) {
        expect(Math.abs(frontBox.y - backBox.y)).toBeLessThan(2)
        expect(backBox.x).toBeGreaterThan(frontBox.x + frontBox.width)
      } else {
        expect(backBox.y).toBeGreaterThan(frontBox.y + frontBox.height)
      }
      if (width === 1440) expect((await dialog.boundingBox())!.width).toBeGreaterThan(950)
      await page.screenshot({ path: testInfo.outputPath('editor.png') })
      const longText = 'Spaced repetition · 长文本\n'.repeat(300)
      await front.fill(longText)
      await back.fill(longText)
      const fileChooser = page.waitForEvent('filechooser')
      await dialog
        .getByRole('button', {
          name: english ? 'Add image / audio' : '添加图片 / 音频',
          exact: true,
        })
        .first()
        .click()
      await (
        await fileChooser
      ).setFiles({
        name: `${'长文件名'.repeat(24)}.png`,
        mimeType: 'image/png',
        buffer: await readFile('public/icon-192.png'),
      })
      await expect(dialog.locator('.media-attachments img')).toHaveCount(1)
      await page
        .getByText(english ? 'Cards to generate: 1 · Preview' : '将生成 1 张卡片 · 预览', {
          exact: true,
        })
        .click()
      await expect(dialog.locator('.note-preview article')).toContainText('Spaced repetition')
      const footer = page.getByRole('button', {
        name: english ? 'Save card' : '保存卡片',
        exact: true,
      })
      await expect(footer).toBeInViewport({ ratio: 1 })
      await expect(
        page.getByRole('button', { name: english ? 'Close dialog' : '关闭弹窗' }),
      ).toBeInViewport({ ratio: 1 })
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      expect(
        await page.locator('.editor-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true)
      await page.screenshot({ path: testInfo.outputPath('editor-with-media.png') })
      await footer.click()
      await expect(dialog).toHaveCount(0)
      await page.reload()
      await page
        .getByRole('button', { name: english ? 'Start review' : '开始复习', exact: true })
        .click()
      await expect(page.locator('.card-question')).toContainText('Spaced repetition')
      await expect(page.locator('.flashcard img')).toHaveCount(1)
    })
  }
}

test('editor supports CJK comma bold, textarea undo/redo, continuous add navigation, and image-only answers', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.addInitScript(() => localStorage.setItem('repeaty.locale', 'zh-CN'))
  await page.goto('./')
  await page.getByRole('button', { name: '创建卡组', exact: true }).last().click()
  await page.getByLabel('卡组名称', { exact: true }).fill('编辑验证')
  await page.getByRole('button', { name: '保存卡组', exact: true }).click()

  await page.getByRole('button', { name: '添加卡片', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  const front = dialog.getByLabel('正面 · 问题')
  const back = dialog.getByLabel('背面 · 答案')

  // 1. CJK punctuation + bold preview
  await front.click()
  await front.fill('**甲**，**123**')
  await back.fill('答案一')
  await dialog.getByText('将生成 1 张卡片 · 预览', { exact: true }).click()
  await expect(dialog.locator('.note-preview article strong')).toHaveText(['甲', '123'])

  // 2. Textarea undo/redo for block deletion and Ctrl+B formatting
  await front.click()
  await front.evaluate((el: HTMLTextAreaElement) => {
    el.focus()
    el.setSelectionRange(6, 13)
  })
  await page.keyboard.press('Backspace')
  await expect(front).toHaveValue('**甲**，')
  await page.keyboard.press('Control+z')
  await expect(front).toHaveValue('**甲**，**123**')
  await page.keyboard.press('Control+Shift+z')
  await expect(front).toHaveValue('**甲**，')
  await page.keyboard.press('Control+z')
  await expect(front).toHaveValue('**甲**，**123**')

  await back.click()
  await back.evaluate((el: HTMLTextAreaElement) => {
    el.focus()
    el.setSelectionRange(0, el.value.length)
  })
  await page.keyboard.press('Control+b')
  await expect(back).toHaveValue('**答案一**')
  await page.keyboard.press('Control+z')
  await expect(back).toHaveValue('答案一')

  // 3. Continuous add Previous / Next navigation + draft preservation
  await dialog.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(dialog.locator('.editor-session-bar')).toContainText('新建卡片 · 本次已添加 1 张')

  await front.fill('问题二')
  await back.fill('答案二')
  await dialog.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect(dialog.locator('.editor-session-bar')).toContainText('新建卡片 · 本次已添加 2 张')

  // Start typing a draft on card #3, then step back to fix card #1
  await front.fill('未保存草稿问题')
  await dialog.getByRole('button', { name: '上一张', exact: true }).click()
  await expect(dialog.locator('.editor-session-bar')).toContainText('本次第 2 / 2 张')
  await expect(front).toHaveValue('问题二')
  await dialog.getByRole('button', { name: '上一张', exact: true }).click()
  await expect(dialog.locator('.editor-session-bar')).toContainText('本次第 1 / 2 张')
  await expect(front).toHaveValue('**甲**，**123**')
  await expect(dialog.getByRole('button', { name: '上一张', exact: true })).toBeDisabled()

  await page.screenshot({ path: testInfo.outputPath('editor-session-revisit.png') })

  // Guard against losing edits before switching
  await front.fill('**甲**，**123**（已修正）')
  await dialog.getByRole('button', { name: '下一张', exact: true }).click()
  await expect(dialog.locator('.editor-session-bar')).toContainText('本次第 1 / 2 张')

  // Save in-place edit, then step forward back to preserved card #3 draft
  await dialog.getByRole('button', { name: '保存修改', exact: true }).click()
  await dialog.getByRole('button', { name: '下一张', exact: true }).click()
  await expect(dialog.locator('.editor-session-bar')).toContainText('本次第 2 / 2 张')
  await dialog.getByRole('button', { name: '下一张', exact: true }).click()
  await expect(dialog.locator('.editor-session-bar')).toContainText('新建卡片 · 本次已添加 2 张')
  await expect(front).toHaveValue('未保存草稿问题')

  // 4. Image-only answer (empty Back text + attached image) saves cleanly
  await front.fill('看图回答')
  await back.fill('')
  const fileChooser = page.waitForEvent('filechooser')
  await dialog.getByRole('button', { name: '添加图片 / 音频', exact: true }).last().click()
  await (
    await fileChooser
  ).setFiles({
    name: 'answer-diagram.png',
    mimeType: 'image/png',
    buffer: await readFile('public/icon-192.png'),
  })
  await expect(dialog.locator('.media-attachments img')).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('editor-image-only-answer.png') })

  await dialog.getByRole('button', { name: '保存卡片', exact: true }).click()
  await expect(dialog).toHaveCount(0)

  // Verify all 3 cards exist cleanly in All Cards & Review
  await page.getByRole('button', { name: '全部卡片', exact: true }).click()
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await expect(page.locator('tbody')).toContainText('甲，123（已修正）')
  await page.locator('tbody tr').first().click()
  await expect(page.locator('.card-inspector strong')).toHaveText(['甲', '123'])
  await expect(page.locator('tbody')).toContainText('看图回答')
  await expect(page.locator('tbody')).toContainText('1 个媒体')
})
