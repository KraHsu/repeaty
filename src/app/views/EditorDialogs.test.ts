// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, shallowRef, type VNode } from 'vue'
import EditorDialogs from './EditorDialogs.vue'
import { fixture } from '../../core/test-fixtures'
import { setLocale } from '../../i18n'

const context = vi.hoisted(() => ({ application: {} as Record<string, unknown> }))
vi.mock('../context', () => ({ useApplication: () => context.application }))
vi.mock('../../components/AppModal.vue', () => ({
  default: {
    props: ['title'],
    setup:
      (props: { title: string }, { slots }: { slots: { default?: () => VNode[] } }) =>
      () =>
        h('section', { role: 'dialog', 'aria-label': props.title }, slots.default?.()),
  },
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  setLocale('zh-CN')
  vi.restoreAllMocks()
})

function mountDialogs(editingDeckId: string | null = null) {
  const library = fixture()
  const deckForm = reactive({
    ...library.decks[0]!,
    name: editingDeckId ? library.decks[0]!.name : '',
    newLimit: 20,
    reviewLimit: 200,
    color: 'sage',
  })
  const retentionPercent = ref(90)
  context.application = {
    library: shallowRef(library),
    deckForm,
    modal: ref('deck'),
    editingId: ref(editingDeckId),
    editingDeck: ref(editingDeckId ? library.decks[0] : undefined),
    busy: ref(false),
    retentionPercent,
    workspace: { scope: ref('local:test'), getMedia: vi.fn() },
    saveDeck: vi.fn(),
    saveCard: vi.fn(),
    confirmDeleteDeck: vi.fn(),
    confirmAction: vi.fn(),
    importNotes: vi.fn(),
    importAnki: vi.fn(),
  }
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(EditorDialogs) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return { host, deckForm, retentionPercent }
}

describe('EditorDialogs progressive disclosure for New Deck modal', () => {
  it('shows Deck Name and Color upfront and collapses Study Rules with a live summary line on creation', async () => {
    setLocale('zh-CN')
    const { host, deckForm, retentionPercent } = mountDialogs(null)
    await nextTick()

    expect(host.querySelector('#deck-name')).not.toBeNull()
    expect(host.querySelector('[role="radio"][value="sage"]')).not.toBeNull()

    const trigger = host.querySelector<HTMLButtonElement>('.deck-rules-trigger')!
    expect(trigger).not.toBeNull()
    expect(trigger.textContent).toContain('学习规则（可稍后修改）')
    expect(trigger.textContent).toContain('每日 20 新卡 · 200 复习 · 保留率 90%')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    // Expanding shows limits, retention, leech threshold, priority, and bury-siblings.
    trigger.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('#new-limit')).not.toBeNull()
    expect(host.querySelector('#review-limit')).not.toBeNull()
    expect(host.querySelector('#leech-threshold')).not.toBeNull()
    expect(host.querySelector('#retention')).not.toBeNull()
    expect(host.querySelector('#deck-study-priority')).not.toBeNull()

    // Live summary updates reactively when rules change.
    deckForm.newLimit = 15
    deckForm.reviewLimit = 120
    retentionPercent.value = 92
    await nextTick()
    expect(trigger.textContent).toContain('每日 15 新卡 · 120 复习 · 保留率 92%')
  })

  it('opens Study Rules automatically and exposes Delete Deck when editing an existing deck', async () => {
    const createView = mountDialogs(null)
    await nextTick()
    expect(createView.host.querySelector('.deck-delete-action')).toBeNull()

    const { host } = mountDialogs('deck')
    await nextTick()
    const trigger = host.querySelector<HTMLButtonElement>('.deck-rules-trigger')!
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const deleteBtn = host.querySelector<HTMLButtonElement>('.deck-delete-action')!
    expect(deleteBtn).not.toBeNull()
    expect(deleteBtn.textContent?.trim()).toBe('删除卡组')
    deleteBtn.click()
    await nextTick()
    expect(context.application.confirmDeleteDeck).toHaveBeenCalledWith(
      (context.application.editingDeck as ReturnType<typeof ref>).value,
    )
  })
})
