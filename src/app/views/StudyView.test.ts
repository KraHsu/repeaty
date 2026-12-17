// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import StudyView from './StudyView.vue'

const state = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
  mounts: 0,
}))

vi.mock('../context', () => ({ useApplication: () => state.application }))
vi.mock('../../components/ReviewSession.vue', async () => {
  const { defineComponent, h, onMounted } = await import('vue')
  return {
    default: defineComponent({
      props: ['deckId', 'study', 'returnLabel'],
      setup(props) {
        onMounted(() => {
          state.mounts++
        })
        return () =>
          h('div', {
            'data-review-deck': props.deckId ?? '',
            'data-return-label': props.returnLabel ?? '',
          })
      },
    }),
  }
})
vi.mock('../view-components', () => ({
  SourcePanel: { template: '<div />' },
  MixedSession: { template: '<div />' },
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  state.mounts = 0
})

it('remounts ReviewSession cleanly when switching deck, study mode, or workspace scope', async () => {
  const scope = ref('local:one')
  const review = ref<{
    deckId?: string
    study?: { ids: string[]; reschedule: boolean }
  } | null>({ deckId: 'deck-a' })

  state.application = {
    tab: ref('overview'),
    workspace: {
      scope,
      canUndoReading: ref(false),
      readingUndo: ref(undefined),
      getMedia: vi.fn(),
    },
    library: ref({}),
    busy: ref(false),
    now: ref(new Date()),
    mcpSelection: ref(undefined),
    review,
    mixed: ref(null),
    cards: ref([]),
    notice: ref(null),
    mixedReader: ref(undefined),
    mixedController: ref(undefined),
    activeReview: ref(undefined),
    editCard: vi.fn(),
    editReviewCard: vi.fn(),
    createFromExcerpt: vi.fn(),
    addReviewCard: vi.fn(),
    confirmDeleteNotes: vi.fn(),
    confirmResetCards: vi.fn(),
    sourceBindings: ref({}),
    undoReading: vi.fn(),
    reviewBindings: ref({}),
    leaveMixedReading: vi.fn(),
    undoReview: vi.fn(),
  }

  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(StudyView) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  await nextTick()
  expect(state.mounts).toBe(1)

  review.value = { deckId: 'deck-b' }
  await nextTick()
  expect(state.mounts).toBe(2)

  review.value = { deckId: 'deck-b', study: { ids: ['c1'], reschedule: false } }
  await nextTick()
  expect(state.mounts).toBe(3)

  scope.value = 'local:two'
  await nextTick()
  expect(state.mounts).toBe(4)
})

it('names the page a finished session returns to', async () => {
  const tab = ref('cards')
  state.application = {
    tab,
    workspace: { scope: ref('local:one'), canUndoReading: ref(false), readingUndo: ref() },
    library: ref({}),
    busy: ref(false),
    now: ref(new Date()),
    review: ref({ deckId: 'deck-a' }),
    mixed: ref(null),
    cards: ref([]),
    notice: ref(null),
    mixedReader: ref(undefined),
    mixedController: ref(undefined),
    activeReview: ref(undefined),
    reviewBindings: ref({}),
  }
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(StudyView) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  await nextTick()
  const review = () => host.querySelector('[data-review-deck]')!
  expect(review().getAttribute('data-return-label')).toBe('返回全部卡片')
  tab.value = 'overview'
  await nextTick()
  expect(review().getAttribute('data-return-label')).toBe('返回学习概览')
  tab.value = 'sources'
  await nextTick()
  expect(review().getAttribute('data-return-label')).toBe('返回学习材料')
})
