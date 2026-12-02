import { test } from './fixture'
import { fullUiFlow } from '../fixtures/full-ui-flow'
import { pageHeaderFlow } from '../fixtures/page-header-flow'
import {
  dashboardAndBackupAlignmentFlow,
  settingsAlignmentFlow,
} from '../fixtures/layout-alignment-flow'
import {
  sidebarSelectionMotionFlow,
  sidebarSelectionReducedMotionFlow,
} from '../fixtures/sidebar-motion-flow'
import { reviewPolishFlow, skillSettingsFlow } from '../fixtures/polish-flow'
import { readBrowserLibrary } from '../fixtures/adaptive-mixed-flow'

test('desktop editing, review, materials and dialogs share one GUI without changing drafts or scores', async ({
  page,
}, info) => {
  test.setTimeout(90_000)
  await fullUiFlow(page, info)
})

test('desktop pages share title and action geometry at wide, narrow and large font sizes', async ({
  page,
}, info) => {
  await pageHeaderFlow(page, info, 500, 'desktop')
})

test('desktop settings branches and chevrons align at normal, narrow and large font sizes', async ({
  page,
}, info) => {
  await settingsAlignmentFlow(page, info, 500)
})

test('desktop dashboard icons are centered and backup sections share the page content width', async ({
  page,
}, info) => {
  await dashboardAndBackupAlignmentFlow(page, info, 500)
})

test('desktop sidebar selection slides in both rail modes and follows resizing and a scrolled narrow rail', async ({
  page,
}, info) => {
  await sidebarSelectionMotionFlow(page, info, true)
})

test('desktop sidebar selection moves immediately in both rail modes with reduced motion', async ({
  page,
}) => {
  await sidebarSelectionReducedMotionFlow(page)
})

test('desktop review editing and the frontend history plugin preserve progress', async ({
  page,
}, info) => {
  await reviewPolishFlow(page, () => readBrowserLibrary(page), info)
})

test('desktop settings and no-MCP skill use the native export path', async ({ page }, info) => {
  await skillSettingsFlow(page, () => readBrowserLibrary(page), info)
})
