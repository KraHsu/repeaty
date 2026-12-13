// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import CardsPage from './CardsPage.vue'
import { fixture } from '../../core/test-fixtures'
import { setLocale } from '../../i18n'

const context = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
}))

vi.mock('../context', () => ({ useApplication: () => context.application }))
vi.mock('../../components/CollectionPanel.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-collection' }) }) }
})
vi.mock('../../components/DeckStatus.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-status' }) }) }
})
vi.mock('../../components/NewCardBalanceDialog.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ setup: () => () => null }) }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  setLocale('zh-CN')
  vi.restoreAllMocks()
})

describe('CardsPage deck header danger styling', () => {
  it('renders Delete Deck with explicit danger variant, visible label, and accessible name', async () => {
    setLocale('zh-CN')
    const library = fixture()
    const deck = library.decks[0]!
    const confirmDeleteDeck = vi.fn()
    const editDeck = vi.fn()
    context.application = {
      workspace: {
        scope: ref('local:test'),
        queryCards: vi.fn(),
        previewNewCardBalance: vi.fn(),
        balanceNewCards: vi.fn(),
      },
      library: ref(library),
      busy: ref(false),
      coarseNow: ref(new Date('2026-12-11T10:00:00Z')),
      selectedDeck: ref(deck.id),
      searchQuery: ref(''),
      filterState: ref('all'),
      openHistory: vi.fn(),
      currentDeck: ref(deck),
      deckStates: ref(
        new Map([
          [
            deck.id,
            {
              total: 1,
              newTotal: 1,
              newReady: 1,
              learningReady: 0,
              reviewReady: 0,
              ready: 1,
              future: 0,
              limited: 0,
              suspended: 0,
              buried: 0,
            },
          ],
        ]),
      ),
      editDeck,
      editCard: vi.fn(),
      openImport: vi.fn(),
      confirmDeleteDeck,
      confirmDeleteNotes: vi.fn(),
      confirmResetCards: vi.fn(),
      startStudy: vi.fn(),
      saveSearch: vi.fn(),
      deleteSearch: vi.fn(),
      changeCards: vi.fn(),
      batchEdit: vi.fn(),
      startReview: vi.fn(),
    }

    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({ render: () => h(CardsPage) })
    app.mount(host)
    cleanups.push(() => {
      app.unmount()
      host.remove()
    })
    await nextTick()

    const deleteBtn = host.querySelector<HTMLButtonElement>('button[aria-label="删除当前卡组"]')!
    expect(deleteBtn).not.toBeNull()
    expect(deleteBtn.dataset.variant).toBe('danger')
    expect(deleteBtn.textContent?.trim()).toBe('删除卡组')

    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="编辑当前卡组"]')!
    expect(editBtn).not.toBeNull()
    expect(editBtn.dataset.variant).toBe('ghost')

    deleteBtn.click()
    await nextTick()
    expect(confirmDeleteDeck).toHaveBeenCalledWith(deck)
  })
})
