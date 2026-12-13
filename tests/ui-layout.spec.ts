import { expect, test, type Locator } from '@playwright/test'
import { test as emptyTest } from './fixtures/empty-workspace'
import { fullUiFlow } from './fixtures/full-ui-flow'
import { pageHeaderFlow } from './fixtures/page-header-flow'
import {
  dashboardAndBackupAlignmentFlow,
  settingsAlignmentFlow,
} from './fixtures/layout-alignment-flow'
import {
  sidebarSelectionMotionFlow,
  sidebarSelectionReducedMotionFlow,
} from './fixtures/sidebar-motion-flow'

async function expectSteppersNonOverlapping(scope: Locator) {
  const steppers = scope.locator('.sheet-number')
  expect(await steppers.count()).toBeGreaterThan(0)
  const metrics = await steppers.evaluateAll((roots) =>
    roots.map((root) => {
      const box = root.getBoundingClientRect()
      const input = root.querySelector<HTMLInputElement>('input')
      const incBtn = root.querySelector<HTMLButtonElement>('[data-slot="increment"] button')
      const decBtn = root.querySelector<HTMLButtonElement>('[data-slot="decrement"] button')
      const incIcon = incBtn?.querySelector('[data-slot="leadingIcon"]')
      const decIcon = decBtn?.querySelector('[data-slot="leadingIcon"]')
      const rect = (el: Element | null | undefined) => el?.getBoundingClientRect() ?? null
      const incR = rect(incBtn)
      const decR = rect(decBtn)
      const incIconR = rect(incIcon)
      const decIconR = rect(decIcon)
      return {
        id: input?.id ?? '',
        rootHeight: box.height,
        rootTop: box.top,
        rootBottom: box.bottom,
        rootRight: box.right,
        incTop: incR?.top ?? -1,
        incBottom: incR?.bottom ?? -1,
        incRight: incR?.right ?? -1,
        decTop: decR?.top ?? -1,
        decBottom: decR?.bottom ?? -1,
        decRight: decR?.right ?? -1,
        incIconBottom: incIconR?.bottom ?? -1,
        decIconTop: decIconR?.top ?? -1,
      }
    }),
  )
  for (const item of metrics) {
    expect(item.incBottom, `${item.id} stepper buttons overlap`).toBeLessThanOrEqual(
      item.decTop + 0.5,
    )
    expect(item.incIconBottom, `${item.id} stepper icons overlap`).toBeLessThanOrEqual(
      item.decIconTop + 0.5,
    )
    expect(item.incTop, `${item.id} increment overflows top`).toBeGreaterThanOrEqual(
      item.rootTop - 0.5,
    )
    expect(item.decBottom, `${item.id} decrement overflows bottom`).toBeLessThanOrEqual(
      item.rootBottom + 0.5,
    )
    expect(item.incRight, `${item.id} increment overflows right`).toBeLessThanOrEqual(
      item.rootRight + 0.5,
    )
    expect(item.decRight, `${item.id} decrement overflows right`).toBeLessThanOrEqual(
      item.rootRight + 0.5,
    )
  }
}

emptyTest(
  'card editing, review, materials and dialogs share one GUI without changing drafts or scores',
  async ({ page }, info) => {
    emptyTest.setTimeout(90_000)
    await fullUiFlow(page, info)
  },
)

test('web pages share title and action geometry at wide, narrow and large font sizes', async ({
  page,
}, info) => {
  await page.goto('./')
  await pageHeaderFlow(page, info, 390, 'web')
})

test('settings branches and chevrons align with labels at normal, narrow and large font sizes', async ({
  page,
}, info) => {
  await page.goto('./')
  await settingsAlignmentFlow(page, info, 390)
})

test('dashboard icons are centered and backup sections share the page content width', async ({
  page,
}, info) => {
  await page.goto('./')
  await dashboardAndBackupAlignmentFlow(page, info, 390)
})

test('web sidebar selection slides in both rail modes and follows resizing and responsive navigation', async ({
  page,
}, info) => {
  await page.goto('./')
  await sidebarSelectionMotionFlow(page, info, false)
})

test('web sidebar selection moves immediately in both rail modes with reduced motion', async ({
  page,
}) => {
  await page.goto('./')
  await sidebarSelectionReducedMotionFlow(page)
})

test('deck sheet number steppers stay stacked without overlap at desktop and mobile sizes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('./')
  await page
    .getByRole('button', { name: /^编辑卡组/ })
    .first()
    .click()
  const dialog = page.getByRole('dialog', { name: '编辑卡组', exact: true })
  await expect(dialog.locator('#new-limit')).toBeVisible()
  await expectSteppersNonOverlapping(dialog)

  const newLimit = dialog.locator('#new-limit')
  const before = Number(await newLimit.inputValue())
  const newLimitRoot = newLimit.locator('..')
  await newLimitRoot.locator('[data-slot="increment"] button').click()
  await expect(newLimit).toHaveValue(String(before + 1))
  await newLimitRoot.locator('[data-slot="decrement"] button').click()
  await expect(newLimit).toHaveValue(String(before))

  await page.setViewportSize({ width: 390, height: 844 })
  await newLimit.scrollIntoViewIfNeeded()
  await expectSteppersNonOverlapping(dialog)
})
