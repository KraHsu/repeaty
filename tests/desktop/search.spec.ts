import { test } from './fixture'
import {
  searchCompletionFlow,
  searchCompletionCompositionFlow,
} from '../fixtures/search-completion-flow'
import { searchToolsLayoutFlow } from '../fixtures/search-tools-flow'

test('desktop card search completes actual tags, decks and syntax without changing data', async ({
  page,
}, info) => {
  await searchCompletionFlow(page, info)
})

test('desktop card search preserves IME input and fits suggestions in a narrow window', async ({
  page,
}, info) => {
  await searchCompletionCompositionFlow(page, info, 500)
})

test('desktop search tools separate saving, syntax and practice without overflowing narrow windows', async ({
  page,
}, info) => {
  await searchToolsLayoutFlow(page, info, true)
})
