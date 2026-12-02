import { test } from '@playwright/test'
import { test as emptyTest } from './fixtures/empty-workspace'
import { formulaOcclusionFlow, imageOcclusionFlow } from './fixtures/p4-readers-flow'
import { pdfReaderFlow, documentReaderFlow } from './fixtures/offline-readers-flow'
import {
  materialPluginFlow,
  materialPluginInvalidImportFlow,
  materialPluginWorkerFlow,
} from './fixtures/material-plugin-flow'
import {
  browserDirectoryChooser,
  collectionInboxFlow,
  sourceConnectionFlow,
} from './fixtures/p5-collection-flow'

test('official formula occlusion uses rendered leaves, independent cards, exact source return and lossless region restoration', async ({
  page,
}, info) => {
  test.setTimeout(120_000)
  await page.goto('./')
  await formulaOcclusionFlow(page, info)
})

test('official image reader preserves original bytes, region annotations, crops and independently reviewable masks', async ({
  page,
}, info) => {
  test.setTimeout(120_000)
  await page.goto('./')
  await imageOcclusionFlow(page, info)
})

test('packaged PDF imports offline, creates an exact multi-page card and restores the reader from review', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await pdfReaderFlow(page)
})

test('packaged EPUB preserves resources and ordered release; HTML keeps exact offline bytes', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await documentReaderFlow(page)
})

test('independent material importer and reader keep original bytes, source locators and study data across lifecycle changes', async ({
  page,
}, info) => {
  test.setTimeout(120_000)
  await page.goto('./')
  await materialPluginFlow(page, info)
})

test('invalid later candidates and cancelled previews leave the browser library unchanged', async ({
  page,
}, info) => {
  await page.goto('./')
  await materialPluginInvalidImportFlow(page, info)
})

test('real parser workers finish, fail and cancel with worker and blob URL cleanup', async ({
  page,
}, info) => {
  await materialPluginWorkerFlow(page, info)
})

emptyTest(
  'P5 batch collection preserves bytes, Inbox state and distinct recursive paths',
  async ({ page }, info) => {
    emptyTest.setTimeout(60_000)
    await collectionInboxFlow(page, info)
  },
)

emptyTest(
  'P5 official Obsidian connection discovers changes, resolves links and adopts updates explicitly',
  async ({ page }, info) => {
    emptyTest.setTimeout(90_000)
    await sourceConnectionFlow(page, info, browserDirectoryChooser)
  },
)
