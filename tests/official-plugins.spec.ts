import { test } from '@playwright/test'
import { test as emptyTest } from './fixtures/empty-workspace'
import { formatCleanupFlow } from './fixtures/format-cleanup-flow'
import { fsrsOptimizerFlow } from './fixtures/fsrs-optimizer-flow'
import { studyStatisticsFlow } from './fixtures/study-statistics-flow'
import { pluginPagesFlow } from './fixtures/plugin-pages-flow'
import { reviewHeatmapFlow, yearlyHeatmapFlow } from './fixtures/review-heatmap-flow'

emptyTest(
  'official formatting cleanup previews, applies and undoes without losing versions on uninstall',
  async ({ page }) => {
    emptyTest.setTimeout(90_000)
    await formatCleanupFlow(page, 'web')
  },
)

emptyTest.describe('Asia/Shanghai study plugins', () => {
  emptyTest.use({ timezoneId: 'Asia/Shanghai' })

  emptyTest(
    'official optimizer trains and applies real WASM parameters in the browser library',
    async ({ page }, info) => {
      emptyTest.setTimeout(150_000)
      await fsrsOptimizerFlow(page, info, false)
    },
  )

  emptyTest(
    'official study statistics uses the same scoped SDK and records in the browser library',
    async ({ page }, info) => {
      emptyTest.setTimeout(120_000)
      await studyStatisticsFlow(page, info, false)
    },
  )
})

test('external plugin pages and overview widgets share the host UI without owning learning data', async ({
  page,
}, info) => {
  test.setTimeout(90_000)
  await page.goto('./')
  await pluginPagesFlow(page, info, 'web')
})

test.describe('UTC review heatmap', () => {
  test.use({ timezoneId: 'UTC' })

  test('official heatmap installs independently and follows ratings, undo and plugin lifecycle', async ({
    page,
  }, info) => {
    test.setTimeout(90_000)
    await page.goto('./')
    await reviewHeatmapFlow(page, info, 'web')
  })

  test('yearly heatmap aligns dates and makes every intensity readable across themes and viewports', async ({
    page,
  }, info) => {
    test.setTimeout(90_000)
    await page.goto('./')
    await yearlyHeatmapFlow(page, info)
  })
})
