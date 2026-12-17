// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia } from 'pinia'
import { createApp, h, nextTick, ref } from 'vue'
import OverviewPage from './OverviewPage.vue'
import { fixture } from '../../core/test-fixtures'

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

function mountOverview(
  options: {
    withSources?: boolean
    state?: {
      total: number
      ready: number
      learningReady: number
      reviewReady: number
      newReady: number
      limited: number
      future: number
    }
    nextDueMs?: number
  } = {},
) {
  const modal = ref<string | null>(null)
  const selectedDeck = ref('deck-1')
  const startReview = vi.fn()
  const openDeck = vi.fn()
  const startReading = vi.fn()
  const now = new Date('2026-12-11T10:00:00Z')
  const baseLibrary = fixture()
  const deck = { ...baseLibrary.decks[0]!, id: 'deck-1', name: '线性代数', description: '' }
  baseLibrary.decks = [deck]
  baseLibrary.notes[0]!.deckId = 'deck-1'
  if (options.nextDueMs !== undefined) {
    baseLibrary.cards[0]!.schedule = {
      ...baseLibrary.cards[0]!.schedule,
      state: 2,
      due: new Date(now.getTime() + options.nextDueMs).toISOString(),
    }
  }
  const deckState = options.state ?? {
    total: 5,
    ready: 3,
    learningReady: 1,
    reviewReady: 1,
    newReady: 1,
    limited: 0,
    future: 0,
  }
  context.application = {
    workspace: { addSample: vi.fn() },
    library: ref({
      ...baseLibrary,
      sources: options.withSources ? [{ id: 'src-1', title: '矩阵分解' }] : [],
    }),
    busy: ref(false),
    now: ref(now),
    modal,
    selectedDeck,
    navigate: vi.fn(),
    startReading,
    openDeck,
    due: ref(deckState.ready ? [{ id: 'card-1' }] : []),
    readyReading: ref(options.withSources ? [{ id: 'src-1' }] : []),
    readyExcerpts: ref(0),
    todayReviews: ref([]),
    activity: ref([{ key: '2026-12-11', label: '今天', count: 0 }]),
    maxActivity: ref(1),
    deckCards: () => deckState.total,
    deckStates: ref(new Map([['deck-1', deckState]])),
    pluginWidgets: ref([]),
    run: vi.fn(),
    editDeck: vi.fn(),
    editCard: vi.fn(),
    confirmDeleteDeck: vi.fn(),
    reorderDecks: vi.fn(),
    startReview,
  }
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(OverviewPage) })
  app.use(createPinia()).mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return { host, modal, startReview, openDeck, deck }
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

  it('replaces the dead-end schedule CTA with secondary Browse deck and inline next-due status when due is zero', async () => {
    const { host, startReview, openDeck, deck } = mountOverview({
      state: {
        total: 5,
        ready: 0,
        learningReady: 0,
        reviewReady: 0,
        newReady: 0,
        limited: 0,
        future: 5,
      },
      nextDueMs: 3 * 3_600_000,
    })
    const focusCard = host.querySelector('.b-focus-card')!
    expect(focusCard.textContent).not.toContain('查看复习安排')
    expect(focusCard.querySelector('.ui-status')?.textContent).toContain('下一张约 3小时 后到期')
    expect(focusCard.textContent).toContain('稍后到期 5 张')

    const browseBtn = focusCard.querySelector<HTMLButtonElement>('.b-start-review')!
    expect(browseBtn.textContent?.trim()).toBe('浏览卡组')
    expect(browseBtn.dataset.variant).toBe('secondary')
    expect(focusCard.querySelector('.b-focus-secondary-row')).toBeNull()

    browseBtn.click()
    await nextTick()
    expect(openDeck).toHaveBeenCalledWith(deck)
    expect(startReview).not.toHaveBeenCalled()
  })

  it('shows daily limit reached status and avoids duplicate Add card CTA on empty deck', () => {
    const limited = mountOverview({
      state: {
        total: 4,
        ready: 0,
        learningReady: 0,
        reviewReady: 0,
        newReady: 0,
        limited: 4,
        future: 0,
      },
    })
    expect(limited.host.querySelector('.ui-status')?.textContent).toContain('已达到今日上限')
    expect(limited.host.querySelector('.b-start-review')?.getAttribute('data-variant')).toBe(
      'secondary',
    )

    const empty = mountOverview({
      state: {
        total: 0,
        ready: 0,
        learningReady: 0,
        reviewReady: 0,
        newReady: 0,
        limited: 0,
        future: 0,
      },
    })
    const addButtons = [...empty.host.querySelectorAll('button')].filter(
      (btn) => btn.textContent?.trim() === '添加卡片',
    )
    expect(addButtons).toHaveLength(1)
  })

  it('supports deck management mode with move up/down reordering, edit, and direct delete actions', async () => {
    const { host } = mountOverview()
    const baseLibrary = context.application.library as ReturnType<
      typeof ref<ReturnType<typeof fixture>>
    >
    const deck1 = baseLibrary.value!.decks[0]!
    const deck2 = { ...deck1, id: 'deck-2', name: '概率论', color: 'blue' as const }
    const deck3 = { ...deck1, id: 'deck-3', name: '数字信号处理', color: 'sand' as const }
    baseLibrary.value = { ...baseLibrary.value!, decks: [deck1, deck2, deck3] }
    await nextTick()

    const manageBtn = [...host.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === '管理卡组',
    )!
    expect(manageBtn).toBeTruthy()
    manageBtn.click()
    await nextTick()

    const rows = host.querySelectorAll('.deck-manage-row')
    expect(rows).toHaveLength(3)

    const moveUpSecond = host.querySelector<HTMLButtonElement>('button[aria-label="上移 概率论"]')!
    expect(moveUpSecond.disabled).toBe(false)
    moveUpSecond.click()
    await nextTick()
    expect(context.application.reorderDecks).toHaveBeenCalledWith(['deck-2', 'deck-1', 'deck-3'])

    const moveDownFirst = host.querySelector<HTMLButtonElement>(
      'button[aria-label="下移 线性代数"]',
    )!
    moveDownFirst.click()
    await nextTick()
    expect(context.application.reorderDecks).toHaveBeenCalledWith(['deck-2', 'deck-1', 'deck-3'])

    const deleteThird = host.querySelector<HTMLButtonElement>(
      'button[aria-label="删除卡组 数字信号处理"]',
    )!
    deleteThird.click()
    await nextTick()
    expect(context.application.confirmDeleteDeck).toHaveBeenCalledWith(deck3)

    const doneBtn = [...host.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === '完成',
    )!
    doneBtn.click()
    await nextTick()
    expect(host.querySelector('.deck-manage-list')).toBeNull()
  })

  it('shows the deck color dot, emphasises only non-zero counts and keeps a quiet materials prompt', async () => {
    const { host } = mountOverview({
      withSources: false,
      state: {
        total: 4,
        ready: 2,
        learningReady: 0,
        reviewReady: 0,
        newReady: 2,
        limited: 0,
        future: 0,
      },
    })
    const dot = host.querySelector('.b-focus-card h2 .deck-dot')!
    expect(dot.getAttribute('data-deck-color')).toBe('sage')
    expect(host.querySelector('.b-focus-card h2')?.textContent?.trim()).toBe('线性代数')
    expect(host.querySelector('.b-focus-count-due')?.getAttribute('data-zero')).toBe('true')
    expect(host.querySelector('.b-focus-count-new')?.hasAttribute('data-zero')).toBe(false)
    expect(host.querySelector('.b-deck-tile')?.getAttribute('data-deck-color')).toBe('sage')

    const prompt = host.querySelector<HTMLButtonElement>('.b-reading-prompt')!
    expect(prompt.textContent).toContain('添加学习材料，开启渐进阅读与混合学习')
    prompt.click()
    await nextTick()
    expect(context.application.navigate).toHaveBeenCalledWith('sources')
  })

  it('replaces the zero stat pair with a calm completion state when nothing is ready', () => {
    const { host } = mountOverview({
      state: {
        total: 3,
        ready: 0,
        learningReady: 0,
        reviewReady: 0,
        newReady: 0,
        limited: 0,
        future: 3,
      },
    })
    expect(host.querySelector('.b-focus-counts')).toBeNull()
    expect(host.querySelector('.b-focus-done')?.textContent).toContain('今日已完成')
  })
})
