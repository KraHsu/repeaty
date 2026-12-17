import { test as base, expect } from '@playwright/test'
import { clickDeleteCurrentDeck } from './ui-flow'

/** Existing-library scenarios start after the user has removed the welcome deck. */
export const test = base.extend<{ emptyWorkspace: void }>({
  emptyWorkspace: [
    async ({ page }, use) => {
      await page.goto('./')
      await page.locator('.b-browse-deck').click()
      await clickDeleteCurrentDeck(page)
      await page.getByRole('button', { name: /^(确认删除|Confirm delete)$/ }).click()
      await expect(page.locator('[role="dialog"], [role="alertdialog"]')).toHaveCount(0)
      await use()
    },
    { auto: true },
  ],
})
export { expect }
