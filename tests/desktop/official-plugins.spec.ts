import { test } from './fixture'
import { formatCleanupFlow } from '../fixtures/format-cleanup-flow'
import { fsrsOptimizerFlow } from '../fixtures/fsrs-optimizer-flow'
import { studyStatisticsFlow } from '../fixtures/study-statistics-flow'
import { pluginPagesFlow } from '../fixtures/plugin-pages-flow'
import { reviewHeatmapFlow } from '../fixtures/review-heatmap-flow'

test('desktop official formatting cleanup preserves source versions and study data through undo and uninstall', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await formatCleanupFlow(page, 'desktop')
})

test('desktop plugin pages and widgets clean up across navigation, disable, uninstall and workspace changes', async ({
  page,
}, info) => {
  test.setTimeout(90_000)
  await pluginPagesFlow(page, info, 'desktop')
})

test.describe('Asia/Shanghai desktop study plugins', () => {
  test.use({ timezoneId: 'Asia/Shanghai' })

  test('official optimizer trains real WASM, validates, applies and restores parameters across library lifecycle', async ({
    page,
  }, info) => {
    test.setTimeout(150_000)
    await fsrsOptimizerFlow(page, info)
  })

  test('official study statistics distinguishes records and plans and preserves library isolation', async ({
    page,
  }, info) => {
    test.setTimeout(120_000)
    await studyStatisticsFlow(page, info)
  })

  test('desktop official heatmap preserves learning records through management and workspace changes', async ({
    page,
  }, info) => {
    test.setTimeout(90_000)
    await reviewHeatmapFlow(page, info, 'desktop')
  })
})
