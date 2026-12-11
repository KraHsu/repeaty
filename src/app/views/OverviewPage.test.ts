// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import OverviewPage from './OverviewPage.vue'

const context = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
}))

vi.mock('../context', () => ({ useApplication: () => context.application }))
vi.mock('@nuxt/ui/components/Button.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['color', 'variant', 'square', 'loading'],
      setup:
        (_, { attrs, slots }) =>
        () =>
          h('button', attrs, slots.default?.()),
    }),
  }
})
vi.mock('@nuxt/ui/components/Collapsible.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      setup:
        (_, { attrs, slots }) =>
        () =>
          h('div', attrs, [slots.default?.(), slots.content?.()]),
    }),
  }
})
vi.mock('../../components/PluginWidgetSlot.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ setup: () => () => null }) }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  vi.restoreAllMocks()
})

function mountOverview(options: { withSources?: boolean } = {}) {
  const modal = ref<string | null>(null)
  const selectedDeck = ref('deck-1')
  const startReview = vi.fn()
  const openDeck = vi.fn()
  const startReading = vi.fn()
  const deck = { id: 'deck-1', name: '线性代数', description: '' }
  context.application = {
    workspace: { addSample: vi.fn() },
    library: ref({
      decks: [deck],
      sources: options.withSources ? [{ id: 'src-1', title: '矩阵分解' }] : [],
    }),
    busy: ref(false),
    now: ref(new Date('2026-12-11T10:00:00Z')),
    modal,
    selectedDeck,
    navigate: vi.fn(),
    startReading,
    openDeck,
    due: ref([{ id: 'card-1' }]),
    readyReading: ref(options.withSources ? [{ id: 'src-1' }] : []),
    readyExcerpts: ref(0),
    todayReviews: ref([]),
    activity: ref([{ key: '2026-12-11', label: '今天', count: 0 }]),
    maxActivity: ref(1),
    deckCards: () => 5,
    deckStates: ref(
      new Map([
        [
          'deck-1',
          {
            total: 5,
            ready: 3,
            learningReady: 1,
            reviewReady: 1,
            newReady: 1,
            limited: 0,
            future: 0,
          },
        ],
      ]),
    ),
    pluginWidgets: ref([]),
    run: vi.fn(),
    editDeck: vi.fn(),
    editCard: vi.fn(),
    startReview,
  }
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(OverviewPage) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return { host, modal, startReview, openDeck }
}

describe('OverviewPage focused deck and mixed study scoping', () => {
  it('keeps the focused deck card scoped strictly to single-deck actions and hides mixed study when no reading materials exist', () => {
    const { host } = mountOverview({ withSources: false })
    const focusCard = host.querySelector('.b-focus-card')!
    const focusButtons = [...focusCard.querySelectorAll('button')].map((btn) =>
      btn.textContent?.trim(),
    )

    expect(focusButtons).toContain('开始复习')
    expect(focusButtons).toContain('浏览卡片')
    expect(focusButtons.some((label) => label?.includes('混合学习'))).toBe(false)
    expect(focusButtons.some((label) => label?.includes('阅读'))).toBe(false)
    expect(host.querySelector('.b-mobile-chip')).toBeNull()
    expect(host.querySelector('.b-reading-band')).toBeNull()
  })

  it('places global mixed study exclusively in the Today reading band with an explanatory tooltip when reading materials exist', async () => {
    const { host, modal } = mountOverview({ withSources: true })
    const focusCard = host.querySelector('.b-focus-card')!
    expect(focusCard.textContent).not.toContain('混合学习')
    expect(focusCard.textContent).not.toContain('待阅读')

    const readingBand = host.querySelector('.b-today-section .b-reading-band')!
    const mixedBtn = [...readingBand.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === '开始混合学习',
    )
    expect(mixedBtn).toBeTruthy()
    expect(mixedBtn?.getAttribute('title')).toBe('全库卡片与今日阅读材料交替学习')

    mixedBtn!.click()
    await nextTick()
    expect(modal.value).toBe('mixed')
  })
})
