import { test } from '@playwright/test'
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
