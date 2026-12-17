import { test } from './fixture'
import {
  sourceExcerptFlow,
  excerptDuringRound,
  localLibrary,
} from '../fixtures/source-excerpt-flow'
import { readingFilterFlow } from '../fixtures/reading-filter-flow'
import { readingIntervalFlow } from '../fixtures/reading-interval-flow'
import { sourceDetailsFlow } from '../fixtures/source-details-flow'
import { navigationFlow } from '../fixtures/source-navigation-flow'
import { adaptiveFlow, mixedFlow, readBrowserLibrary } from '../fixtures/adaptive-mixed-flow'
import { batchReadingFlow, nestedDailyFlow } from '../fixtures/incremental-core-flow'

test('desktop source filters and scoped rounds preserve local excerpts, positions and learning records', async ({
  page,
}, info) => {
  await readingFilterFlow(page, () => localLibrary(page), info)
})

test('desktop reading intervals retain independent steps, dates and backups through restart', async ({
  page,
}, info) => {
  await readingIntervalFlow(page, () => localLibrary(page), info)
})

test('desktop edits source details without changing snapshots, learning or backup references', async ({
  page,
}, info) => {
  await sourceDetailsFlow(page, () => localLibrary(page), info)
})

test('desktop source navigation preserves exact selections, independent queues and native backups', async ({
  page,
}, info) => {
  await navigationFlow(page, () => localLibrary(page), info)
})

test('desktop excerpts retain bodies, provenance and learning progress through restart and native backups', async ({
  page,
}, info) => {
  await sourceExcerptFlow(page, () => localLibrary(page), info)
})

test('desktop excerpts enter the next reading round and have their own schedule', async ({
  page,
}) => {
  await excerptDuringRound(page, () => localLibrary(page))
})

test('desktop adaptive reading persists feedback, undo and backups', async ({ page }, info) => {
  await adaptiveFlow(page, () => readBrowserLibrary(page), info)
})

test('desktop mixed study keeps reading and card scheduling independent', async ({
  page,
}, info) => {
  await mixedFlow(page, () => readBrowserLibrary(page), info)
})

test('desktop arranges cross-page selections and preserves card work when undoing', async ({
  page,
}, info) => {
  await batchReadingFlow(page, () => localLibrary(page), info)
})

test('desktop connects nested excerpts and ancestry to daily reading and card review', async ({
  page,
}, info) => {
  test.setTimeout(60_000)
  await nestedDailyFlow(page, () => localLibrary(page), info)
})
