import { test, expect, storedLibrary } from './fixture'
import type { Page } from '@playwright/test'
import { setInterfaceLanguage } from '../fixtures/settings-flow'

// Include visible scrollbar gutters when checking the native window's full width.
test.use({
  launchOptions: {
    ignoreDefaultArgs: ['--hide-scrollbars'],
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
  },
})

interface WindowFixture {
  calls: string[]
  failNext: string
  snapEpoch: number
  snapRequests: {
    epoch: number
    rect: {
      left: number
      top: number
      width: number
      height: number
      viewportWidth: number
      viewportHeight: number
    } | null
  }[]
  snapState(state: { epoch?: number; hovered: boolean; pressed: boolean }): void
  invalidateSnap(): void
  emit(event: string, payload: unknown): void
  update(state: { maximized?: boolean; focused?: boolean }): void
}
const windowFixture = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow.calls,
  )
/** The window frame and the app toolbar share one row. */
const TOOLBAR_HEIGHT = 48
async function openShortcuts(page: Page) {
  await page.locator('.sidebar-bottom .sidebar-help').click()
  await page
    .locator('.sidebar-help-panel')
    .getByRole('button', { name: '快捷键', exact: true })
    .click()
}

for (const [width, height] of [
  [1280, 720],
  [900, 600],
  [720, 560],
  [500, 400],
] as const) {
  test(`custom titlebar leaves the desktop workspace accessible at ${width}x${height}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height })
    const titlebar = page.locator('.desktop-titlebar')
    await expect(titlebar).toBeVisible()
    await expect(page.locator('.app-layout')).toHaveClass(/desktop-window/)
    const bar = (await titlebar.boundingBox())!
    expect(bar.y).toBe(0)
    expect(bar.height).toBe(TOOLBAR_HEIGHT)
    expect(bar.width).toBe(width)
    // No stacked titlebar + toolbar: the toolbar and the sidebar's first row are the frame.
    const toolbar = (await page.locator('.topbar').boundingBox())!
    const sidebar = (await page.locator('.sidebar').boundingBox())!
    const sidebarRow = (await page.locator('.sidebar-titlebar').boundingBox())!
    expect(toolbar).toMatchObject({ y: 0, height: TOOLBAR_HEIGHT })
    expect(sidebar.y).toBe(0)
    expect(sidebarRow).toMatchObject({ y: 0, height: TOOLBAR_HEIGHT })
    expect(toolbar.x).toBeCloseTo(sidebar.x + sidebar.width, 0)
    expect((await page.locator('.main-content').boundingBox())!.y).toBe(TOOLBAR_HEIGHT)
    await expect(page.locator('.topbar')).toHaveAttribute('data-tauri-drag-region', 'deep')
    await expect(page.locator('.sidebar-titlebar')).toHaveAttribute(
      'data-tauri-drag-region',
      'deep',
    )
    const minimizeBox = (await titlebar
      .getByRole('button', { name: '最小化窗口', exact: true })
      .boundingBox())!
    for (const tool of await page.locator('.topbar-tools > *').all()) {
      const box = await tool.boundingBox()
      if (box) expect(box.x + box.width).toBeLessThanOrEqual(minimizeBox.x)
    }
    for (const name of ['最小化窗口', '最大化窗口', '关闭窗口']) {
      const control = titlebar.getByRole('button', { name, exact: true })
      await expect(control).toBeVisible()
      const box = (await control.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(bar.height)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    }
    await expect(titlebar.locator('[data-tauri-drag-region]')).toBeVisible()
    expect(await titlebar.locator('button[data-tauri-drag-region]').count()).toBe(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    expect(
      await page.evaluate(() => {
        const page = document.documentElement
        return page.scrollWidth <= page.clientWidth
      }),
    ).toBe(true)
    await page.getByRole('button', { name: '学习库', exact: true }).click()
    await expect(page.locator('.workspace-manager')).toBeVisible()
    await page.screenshot({ path: info.outputPath(`titlebar-${width}.png`), fullPage: true })
  })
}

for (const [width, height] of [
  [1280, 720],
  [500, 400],
] as const) {
  test(`desktop scrolling stays below the window frame at ${width}x${height}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height })
    await page.getByRole('button', { name: '备份与恢复', exact: true }).click()
    await page.getByRole('tab', { name: '存储空间', exact: true }).click()
    await expect(page.locator('.recovery-storage')).toBeVisible()
    const main = page.locator('.main-content')
    const bar = page.locator('.desktop-titlebar')
    const bounds = (await main.boundingBox())!
    expect(bounds.y).toBe(TOOLBAR_HEIGHT)
    expect(bounds.y + bounds.height).toBe(height)
    expect(await main.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await main.focus()
    await main.press('Control+Home')
    await page.mouse.move(bounds.x + bounds.width / 2, height - 40)
    await page.mouse.wheel(0, 500)
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    await main.press('Control+End')
    await expect
      .poll(() =>
        main.evaluate((element) =>
          Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
        ),
      )
      .toBeLessThanOrEqual(1)
    expect(
      await page.evaluate(() => ({
        top: document.scrollingElement!.scrollTop,
        height: document.documentElement.scrollHeight,
        gutter: innerWidth - document.documentElement.clientWidth,
      })),
    ).toEqual({ top: 0, height, gutter: 0 })
    expect((await bar.boundingBox())!.y).toBe(0)
    expect(
      await page.evaluate(
        () => document.elementFromPoint(innerWidth - 2, 18)?.closest('.desktop-titlebar') !== null,
      ),
    ).toBe(true)
    await page.screenshot({ path: info.outputPath('content-scroll-below-titlebar.png') })

    const before = await main.evaluate((element) => element.scrollTop)
    await openShortcuts(page)
    const modal = page.locator('[data-app-modal-content]')
    await expect(modal.locator('.desktop-titlebar')).toBeVisible()
    expect((await modal.boundingBox())!.y).toBe(TOOLBAR_HEIGHT)
    const heading = modal.locator('.modal-header h2')
    expect(
      await heading.evaluate((element) => {
        const box = element.getBoundingClientRect()
        return element.contains(
          document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
        )
      }),
    ).toBe(true)
    const body = modal.locator('.app-modal-body')
    await body.evaluate((element) => element.scrollTo(0, element.scrollHeight))
    if (height === 400)
      expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await main.evaluate((element) => element.scrollTop)).toBe(before)
    expect((await bar.boundingBox())!.y).toBe(0)
    await page.screenshot({ path: info.outputPath('modal-scroll-below-titlebar.png') })
    await modal.getByRole('button', { name: '关闭弹窗', exact: true }).click()
    await expect(modal).toHaveCount(0)
    expect(await main.evaluate((element) => element.scrollTop)).toBe(before)
  })
}

test('window controls follow native state events, support keyboard input and keep the learning library intact', async ({
  page,
}) => {
  const before = await storedLibrary(page)
  const titlebar = page.locator('.desktop-titlebar')
  const minimize = titlebar.getByRole('button', { name: '最小化窗口', exact: true })
  await minimize.focus()
  await expect(minimize).toBeFocused()
  await minimize.press('Enter')
  await expect.poll(() => windowFixture(page)).toEqual(['minimize'])
  const maximize = titlebar.getByRole('button', { name: '最大化窗口', exact: true })
  await maximize.focus()
  await maximize.press('Space')
  await expect(titlebar.getByRole('button', { name: '还原窗口', exact: true })).toBeVisible()
  await expect.poll(() => windowFixture(page)).toEqual(['minimize', 'toggle_maximize'])
  await page.evaluate(() =>
    (window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow.update({
      maximized: false,
      focused: false,
    }),
  )
  await expect(titlebar.getByRole('button', { name: '最大化窗口', exact: true })).toBeVisible()
  await expect(titlebar).toHaveClass(/is-unfocused/)
  await page.evaluate(() =>
    (window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow.update({
      focused: true,
    }),
  )
  await expect(titlebar).not.toHaveClass(/is-unfocused/)
  await setInterfaceLanguage(page, 'en')
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  await expect(titlebar.getByRole('button', { name: 'Minimize window', exact: true })).toBeVisible()
  await expect(titlebar.getByRole('button', { name: 'Maximize window', exact: true })).toBeVisible()
  await titlebar.getByRole('button', { name: 'Close window', exact: true }).click()
  await expect.poll(() => windowFixture(page)).toEqual(['minimize', 'toggle_maximize', 'close'])
  expect(await storedLibrary(page)).toEqual(before)
  await expect(page.locator('.main-content')).toBeVisible()
})

test('native Snap registration follows the maximize button and ignores previous registration events', async ({
  page,
}) => {
  const maximize = page
    .locator('.desktop-titlebar')
    .getByRole('button', { name: '最大化窗口', exact: true })
  await expect(maximize).toHaveAttribute('data-native-snap', 'true')
  const geometry = () =>
    page.evaluate(() => {
      const element = document.querySelector<HTMLButtonElement>('[data-native-snap]')!
      const { left, top, width, height } = element.getBoundingClientRect()
      const fixture = (window as unknown as { __repeatyTestWindow: WindowFixture })
        .__repeatyTestWindow
      return {
        expected: {
          left,
          top,
          width,
          height,
          viewportWidth: innerWidth,
          viewportHeight: innerHeight,
        },
        actual: fixture.snapRequests.at(-1)?.rect,
      }
    })
  await expect.poll(geometry).toEqual(
    expect.objectContaining({
      actual: expect.objectContaining({ width: 44, viewportWidth: 1280 }),
    }),
  )
  let value = await geometry()
  expect(value.actual).toEqual(value.expected)
  await page.setViewportSize({ width: 900, height: 600 })
  await expect.poll(async () => (await geometry()).actual?.viewportWidth).toBe(900)
  value = await geometry()
  expect(value.actual).toEqual(value.expected)
  await page.evaluate(() => {
    const fixture = (window as unknown as { __repeatyTestWindow: WindowFixture })
      .__repeatyTestWindow
    fixture.snapState({ epoch: fixture.snapEpoch - 1, hovered: true, pressed: true })
  })
  await expect(maximize).not.toHaveClass(/is-native-hovered/)
  await page.evaluate(() =>
    (window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow.snapState({
      hovered: true,
      pressed: true,
    }),
  )
  await expect(maximize).toHaveClass(/is-native-hovered/)
  await expect(maximize).toHaveClass(/is-native-pressed/)
  const count = await page.evaluate(
    () =>
      (window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow.snapRequests
        .length,
  )
  await page.evaluate(() =>
    (
      window as unknown as { __repeatyTestWindow: WindowFixture }
    ).__repeatyTestWindow.invalidateSnap(),
  )
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow
            .snapRequests.length,
      ),
    )
    .toBeGreaterThan(count)
  expect(await geometry()).toEqual({ expected: value.expected, actual: value.expected })
  expect(await windowFixture(page)).toEqual([])
})

test('a failed window request is visible and can be retried without leaving the workspace', async ({
  page,
}) => {
  await page.evaluate(() => {
    ;(window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow.failNext =
      'minimize'
  })
  const titlebar = page.locator('.desktop-titlebar')
  await titlebar.getByRole('button', { name: '最小化窗口', exact: true }).click()
  await expect(titlebar.getByRole('alert')).toHaveText('窗口操作失败，请重试。')
  await titlebar.getByRole('button', { name: '最小化窗口', exact: true }).click()
  await expect(titlebar.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => windowFixture(page)).toEqual(['minimize', 'minimize'])
  await expect(page.locator('.app-layout')).toBeVisible()
})

test('the same window controls remain accessible inside modal and nested dialogs', async ({
  page,
}) => {
  await openShortcuts(page)
  const modal = page.getByRole('dialog')
  await expect(modal).toBeVisible()
  const controls = page.locator('.desktop-titlebar')
  await expect(controls).toHaveCount(1)
  await expect(modal.locator('.desktop-titlebar')).toBeVisible()
  await controls.getByRole('button', { name: '最小化窗口', exact: true }).click()
  await controls.getByRole('button', { name: '最大化窗口', exact: true }).click()
  await expect(controls.getByRole('button', { name: '还原窗口', exact: true })).toBeVisible()
  await expect(modal).toBeVisible()
  await page.evaluate(() => {
    const nested = document.createElement('dialog')
    // Tailwind resets the UA's dialog margin/padding. An external native
    // dialog owns its layout and must leave space for the shared titlebar.
    nested.style.cssText = 'margin: auto; padding: 48px 24px 24px'
    nested.setAttribute('aria-label', 'Nested window controls check')
    const close = document.createElement('button')
    close.type = 'button'
    close.textContent = 'Close nested dialog'
    close.addEventListener('click', () => {
      nested.close()
      nested.remove()
    })
    nested.append(close)
    document.body.append(nested)
    nested.showModal()
  })
  const nested = page.getByRole('dialog', { name: 'Nested window controls check', exact: true })
  await expect(nested.locator('.desktop-titlebar')).toBeVisible()
  await expect(controls).toHaveCount(1)
  await controls.getByRole('button', { name: '还原窗口', exact: true }).click()
  await expect(controls.getByRole('button', { name: '最大化窗口', exact: true })).toBeVisible()
  await nested.getByRole('button', { name: 'Close nested dialog', exact: true }).click()
  await expect(nested).toHaveCount(0)
  await expect(modal.locator('.desktop-titlebar')).toBeVisible()
  await modal.getByRole('button', { name: '关闭弹窗', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(controls).toHaveCount(1)
  expect(await controls.evaluate((element) => Boolean(element.closest('dialog')))).toBe(false)
  await controls.getByRole('button', { name: '最小化窗口', exact: true }).click()
  await expect
    .poll(() => windowFixture(page))
    .toEqual(['minimize', 'toggle_maximize', 'toggle_maximize', 'minimize'])
})

test('native menu commands run the shared application commands', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const send = (command: string) =>
    page.evaluate(
      (command) =>
        (window as unknown as { __repeatyTestWindow: WindowFixture }).__repeatyTestWindow.emit(
          'desktop-menu-command',
          { command },
        ),
      command,
    )
  const toggle = page.locator('.sidebar-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await send('toggle-sidebar')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await send('toggle-sidebar')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await send('toggle-logs')
  await expect(page.locator('.topbar-log-action')).toHaveAttribute('aria-pressed', 'true')
  await send('toggle-logs')
  await expect(page.locator('.topbar-log-action')).toHaveAttribute('aria-pressed', 'false')
  await send('settings')
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible()
  await expect(page.locator('.topbar-title')).toHaveText('设置')
  await send('shortcuts')
  const shortcuts = page.getByRole('dialog', { name: '快捷键', exact: true })
  await expect(shortcuts).toBeVisible()
  // A dialog owns the window: menu navigation waits until it closes.
  await send('new-deck')
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await shortcuts.getByRole('button', { name: '关闭弹窗', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await send('unknown-command')
  await expect(page.locator('.app-layout')).toBeVisible()
  expect(await windowFixture(page)).toEqual([])
})

test.describe('macOS window chrome', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  })

  test('leaves the traffic lights to macOS and keeps one toolbar row', async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('html')).toHaveAttribute('data-window-controls', 'native')
    const titlebar = page.locator('.desktop-titlebar')
    await expect(titlebar).toHaveCount(1)
    await expect(titlebar.getByRole('button')).toHaveCount(0)
    // The first sidebar row stays empty for the native traffic lights.
    await expect(page.locator('.sidebar-titlebar .sidebar-toggle')).toHaveCount(0)
    const row = (await page.locator('.sidebar-titlebar').boundingBox())!
    expect(row).toMatchObject({ y: 0, height: TOOLBAR_HEIGHT })
    const toggle = page.locator('.sidebar-switcher-row .sidebar-toggle')
    await expect(toggle).toBeVisible()
    expect((await toggle.boundingBox())!.y).toBeGreaterThanOrEqual(TOOLBAR_HEIGHT)
    // Without Windows buttons the toolbar tools reach the right edge.
    const tools = (await page.locator('.topbar-tools').boundingBox())!
    expect(1280 - (tools.x + tools.width)).toBeLessThanOrEqual(24)
    await page.screenshot({ path: info.outputPath('macos-toolbar-expanded.png') })
    await toggle.click()
    await expect(page.locator('.app-layout')).toHaveClass(/sidebar-collapsed/)
    const separator = page.getByRole('separator', { name: '调整侧栏宽度', exact: true })
    await expect(separator).toHaveAttribute('aria-valuenow', '76')
    expect((await page.locator('.sidebar').boundingBox())!.width).toBe(76)
    await page.screenshot({ path: info.outputPath('macos-toolbar-rail.png') })
  })
})
