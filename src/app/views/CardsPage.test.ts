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
vi.mock('@nuxt/ui/components/DropdownMenu.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['items', 'content'],
      setup:
        (
          props: { items: { label: string; color?: string; onSelect: () => void }[][] },
          { slots },
        ) =>
        () =>
          h('div', { class: 'mock-menu' }, [
            slots.default?.(),
            ...props.items
              .flat()
              .map((item) =>
                h(
                  'button',
                  {
                    'data-menu-item': item.label,
                    'data-color': item.color,
                    onClick: item.onSelect,
                  },
                  item.label,
                ),
              ),
          ]),
    }),
  }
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

describe('CardsPage deck header actions', () => {
  it('keeps deck deletion in the quiet deck menu and puts Review in the header', async () => {
    setLocale('zh-CN')
    const library = fixture()
    const deck = library.decks[0]!
    const confirmDeleteDeck = vi.fn()
    const editDeck = vi.fn()
    const startReview = vi.fn()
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
      startReview,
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

    // P0-6: no solid red header button.
    expect(host.querySelector('button[data-variant="danger"]')).toBeNull()
    expect(host.querySelector('button[aria-label="删除当前卡组"]')).toBeNull()

    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="编辑当前卡组"]')!
    expect(editBtn).not.toBeNull()
    expect(editBtn.dataset.variant).toBe('ghost')
    const menuBtn = host.querySelector<HTMLButtonElement>('button[aria-label="更多卡组操作 Test"]')!
    expect(menuBtn.dataset.variant).toBe('ghost')

    const deleteItem = host.querySelector<HTMLButtonElement>('[data-menu-item="删除卡组…"]')!
    expect(deleteItem.dataset.color).toBe('error')
    deleteItem.click()
    await nextTick()
    expect(confirmDeleteDeck).toHaveBeenCalledWith(deck)

    const review = [
      ...host.querySelectorAll<HTMLButtonElement>('.app-page-header button, button'),
    ].find((button) => button.textContent?.trim() === '复习')!
    review.click()
    await nextTick()
    expect(startReview).toHaveBeenCalledWith(deck.id)
  })
})
