// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, shallowRef, type VNode } from 'vue'
import EditorDialogs from './EditorDialogs.vue'
import { fixture } from '../../core/test-fixtures'
import { setLocale } from '../../i18n'

const context = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
  requestClose: [] as string[],
}))
vi.mock('../context', () => ({ useApplication: () => context.application }))
type Slot = (props?: Record<string, unknown>) => VNode[]
vi.mock('../../components/AppModal.vue', () => ({
  default: {
    props: ['title', 'dirty', 'size', 'role', 'busy'],
    setup:
      (
        props: { title: string; dirty?: boolean; size?: string; role?: string },
        { slots }: { slots: Record<string, Slot | undefined> },
      ) =>
      () => {
        const requestClose = (source: string) => context.requestClose.push(source)
        return h(
          'section',
          {
            role: props.role ?? 'dialog',
            'aria-label': props.title,
            'data-dirty': String(Boolean(props.dirty)),
            'data-size': props.size,
          },
          [
            slots.default?.(),
            h('footer', { class: 'mock-footer-start' }, slots['footer-start']?.({ requestClose })),
            h('footer', { class: 'mock-footer' }, slots.footer?.({ requestClose })),
          ],
        )
      },
  },
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  context.requestClose.length = 0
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
  const deleteEditingDeck = vi.fn(async () => true)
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
    deckDeleteMessage: vi.fn(() => '确定删除吗？'),
    deleteEditingDeck,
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
  return { host, deckForm, retentionPercent, deleteEditingDeck }
}

describe('EditorDialogs macOS deck sheet', () => {
  it('lays out a 560px grouped inset sheet and collapses study rules with a live summary on creation', async () => {
    setLocale('zh-CN')
    const { host, deckForm, retentionPercent } = mountDialogs(null)
    await nextTick()

    const dialog = host.querySelector<HTMLElement>('[aria-label="创建卡组"]')!
    expect(dialog.dataset.size).toBe('md')
    expect(host.querySelector('form.sheet-form')).not.toBeNull()
    expect(host.querySelector('.sheet-group .sheet-row #deck-name')).not.toBeNull()
    expect(host.querySelector('#deck-description')).not.toBeNull()
    const group = host.querySelector<HTMLElement>('[role="radiogroup"]')!
    expect(group.getAttribute('aria-labelledby')).toBeTruthy()
    expect(group.querySelectorAll('[role="radio"]')).toHaveLength(5)
    const sage = group.querySelector<HTMLElement>('[role="radio"][value="sage"]')!
    expect(sage.getAttribute('aria-label')).toBe('鼠尾草绿')
    expect(sage.getAttribute('title')).toBe('鼠尾草绿')
    expect(sage.dataset.deckColor).toBe('sage')

    const trigger = host.querySelector<HTMLButtonElement>('.deck-rules-trigger')!
    expect(trigger.textContent).toContain('学习规则')
    expect(trigger.textContent).not.toContain('可稍后修改')
    expect(trigger.textContent).toContain('每日 20 新卡 · 200 复习 · 保留率 90%')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    deckForm.newLimit = 15
    deckForm.reviewLimit = 120
    retentionPercent.value = 92
    await nextTick()
    expect(trigger.textContent).toContain('每日 15 新卡 · 120 复习 · 保留率 92%')

    trigger.click()
    await nextTick()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // Expanded rules hide the redundant summary.
    expect(host.querySelector('.deck-rules-summary')).toBeNull()
    const titles = [...host.querySelectorAll('.sheet-group-title')].map((el) => el.textContent)
    expect(titles).toEqual(['每日上限', '复习行为'])
    for (const id of [
      '#new-limit',
      '#review-limit',
      '#leech-threshold',
      '#deck-study-priority',
      '#deck-bury-siblings',
    ]) {
      expect(host.querySelector(id), id).not.toBeNull()
    }
    expect(host.querySelector('[role="slider"]')).not.toBeNull()
    expect(host.querySelector('output.sheet-value')?.textContent).toBe('92%')
    // Create mode has no destructive action.
    expect(host.querySelector('.deck-delete-action')).toBeNull()
  })

  it('pins Cancel and Save in the footer, submits the outside form and routes Cancel through the guard', async () => {
    const { host, deckForm } = mountDialogs('deck')
    await nextTick()
    const form = host.querySelector<HTMLFormElement>('form.sheet-form')!
    const save = host.querySelector<HTMLButtonElement>('.mock-footer .deck-save-action')!
    expect(save.type).toBe('submit')
    expect(save.getAttribute('form')).toBe(form.id)
    expect(save.textContent?.trim()).toBe('保存')
    expect(host.querySelector('.mock-footer .deck-cancel-action')).not.toBeNull()

    const dialog = host.querySelector<HTMLElement>('[aria-label="编辑卡组"]')!
    expect(dialog.dataset.dirty).toBe('false')
    deckForm.name = 'Renamed deck'
    await nextTick()
    expect(dialog.dataset.dirty).toBe('true')

    host.querySelector<HTMLButtonElement>('.deck-cancel-action')!.click()
    expect(context.requestClose).toEqual(['cancel'])
  })

  it('opens rules on edit and stacks a delete confirmation that preserves unsaved edits when cancelled', async () => {
    const { host, deckForm, deleteEditingDeck } = mountDialogs('deck')
    await nextTick()
    const trigger = host.querySelector<HTMLButtonElement>('.deck-rules-trigger')!
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('.deck-rules-summary')).toBeNull()

    deckForm.name = 'Unsaved name'
    await nextTick()
    const deleteButton = host.querySelector<HTMLButtonElement>(
      '.mock-footer-start .deck-delete-action',
    )!
    expect(deleteButton.textContent?.trim()).toBe('删除卡组…')
    deleteButton.click()
    await nextTick()

    const confirm = host.querySelector<HTMLElement>('[role="alertdialog"]')!
    expect(confirm).not.toBeNull()
    expect(confirm.getAttribute('aria-label')).toContain('删除卡组')
    // The deck sheet stays mounted underneath the confirmation.
    expect(host.querySelector('[aria-label="编辑卡组"] form.sheet-form')).not.toBeNull()
    const cancel = confirm.querySelector<HTMLButtonElement>('[data-modal-initial-focus]')!
    expect(cancel.textContent?.trim()).toBe('取消')
    cancel.click()
    await nextTick()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(deckForm.name).toBe('Unsaved name')
    expect(host.querySelector<HTMLInputElement>('#deck-name')!.value).toBe('Unsaved name')
    expect(deleteEditingDeck).not.toHaveBeenCalled()

    deleteButton.click()
    await nextTick()
    host.querySelector<HTMLButtonElement>('[role="alertdialog"] .deck-delete-confirm')!.click()
    await vi.waitFor(() => expect(deleteEditingDeck).toHaveBeenCalledOnce())
  })

  it('moves deck color with arrow keys as a single-tab-stop radio group', async () => {
    const { host, deckForm } = mountDialogs(null)
    await nextTick()
    const radio = (value: string) =>
      host.querySelector<HTMLButtonElement>(`[role="radio"][value="${value}"]`)!
    expect(radio('sage').tabIndex).toBe(0)
    expect(radio('sand').tabIndex).toBe(-1)
    radio('sage').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    )
    await nextTick()
    expect(deckForm.color).toBe('sand')
    expect(radio('sand').getAttribute('aria-checked')).toBe('true')
    radio('sand').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
    )
    radio('sage').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
    )
    await nextTick()
    expect(deckForm.color).toBe('rose')
  })
})
