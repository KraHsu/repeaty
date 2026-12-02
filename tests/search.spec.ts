import { test } from './fixtures/empty-workspace'
import {
  searchCompletionFlow,
  searchCompletionCompositionFlow,
} from './fixtures/search-completion-flow'
import { searchToolsLayoutFlow, searchToolsSaveRetryFlow } from './fixtures/search-tools-flow'

test('card search completes actual tags, decks and syntax without changing data', async ({
  page,
}, info) => {
  await searchCompletionFlow(page, info)
})

test('card search preserves IME input and fits its suggestions on narrow screens', async ({
  page,
}, info) => {
  await searchCompletionCompositionFlow(page, info, 390)
})

test('search tools progressively disclose one task at a time across themes and widths', async ({
  page,
}, info) => {
  await searchToolsLayoutFlow(page, info, false)
})

test('saved search failures retain input, and retry, update, duplicate and delete persist', async ({
  page,
}) => {
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof original>) {
      if (
        this.name === 'savedSearches' &&
        (window as unknown as { rejectFilterSave: boolean }).rejectFilterSave
      )
        throw new DOMException('Synthetic full storage', 'QuotaExceededError')
      return original.apply(this, args)
    }
  })
  await searchToolsSaveRetryFlow(page, async (enabled) => {
    await page.evaluate((enabled) => {
      ;(window as unknown as { rejectFilterSave: boolean }).rejectFilterSave = enabled
    }, enabled)
  })
})
