// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import NoteEditor from './NoteEditor.vue'
import { fixture } from '../core/test-fixtures'
import { setLocale } from '../i18n'

vi.mock('../plugins', async () => {
  const { ref } = await import('vue')
  return { usePlugins: () => ({ enabledEditorPlugins: ref([]), canReviewCard: () => true }) }
})
vi.mock('../plugins/manager', () => ({
  usePluginManager: () => ({
    holdPluginRuntime: () => () => {},
    pluginRuntime: { installations: [] },
  }),
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  setLocale('zh-CN')
  vi.restoreAllMocks()
})

function mountEditor(props: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(NoteEditor, props as never) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return host
}

describe('NoteEditor continuous creation UX and progressive disclosure', () => {
  it('shows the continuous counter bar from card #0, collapses desktop secondary metadata while keeping Deck visible, and orders footer actions', async () => {
    setLocale('zh-CN')
    const library = fixture()
    const submit = vi.fn(async () => 'new-note-id')
    const onClose = vi.fn()
    const host = mountEditor({
      library,
      busy: false,
      submit,
      getMedia: async () => undefined,
      onClose,
    })
    await nextTick()

    // Continuous counter bar is visible from card #0.
    const status = host.querySelector('.editor-session-status')!
    expect(status).not.toBeNull()
    expect(status.textContent?.trim()).toBe('新建卡片 · 本次已添加 0 张')

    // Deck selector is always visible upfront; secondary options are collapsed in 更多选项.
    expect(host.querySelector('#card-deck')).not.toBeNull()
    const moreTrigger = host.querySelector<HTMLButtonElement>('.note-desktop-more-trigger')!
    expect(moreTrigger).not.toBeNull()
    expect(moreTrigger.textContent).toContain('更多选项')
    expect(moreTrigger.getAttribute('aria-expanded')).toBe('false')

    moreTrigger.click()
    await nextTick()
    expect(moreTrigger.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('#note-type')).not.toBeNull()
    expect(host.querySelector('#note-format')).not.toBeNull()
    expect(host.querySelector('#note-study-priority')).not.toBeNull()

    // Footer order (macOS): 保存并继续 (secondary + kbd, left) ... 取消 (secondary) + 保存卡片 (primary + kbd).
    const footerButtons = [...host.querySelectorAll<HTMLButtonElement>('.editor-actions > button')]
    expect(footerButtons).toHaveLength(3)
    expect(footerButtons[0]!.textContent).toContain('保存并继续')
    expect(footerButtons[0]!.dataset.variant).toBe('secondary')
    expect(footerButtons[0]!.querySelector('kbd')?.textContent).toContain('Enter')
    expect(footerButtons[1]!.textContent?.trim()).toBe('取消')
    expect(footerButtons[1]!.classList.contains('editor-cancel')).toBe(true)
    expect(footerButtons[2]!.textContent).toContain('保存卡片')
    expect(footerButtons[2]!.dataset.variant).toBe('primary')
    expect(footerButtons[2]!.querySelector('kbd')?.textContent).toContain('Shift+Enter')

    // Ctrl+Shift+Enter saves and closes in continuous mode while Ctrl+Enter saves and continues.
    const front = host.querySelector<HTMLTextAreaElement>('#card-front')!
    const back = host.querySelector<HTMLTextAreaElement>('#card-back')!
    front.value = 'Q1'
    front.dispatchEvent(new Event('input', { bubbles: true }))
    back.value = 'A1'
    back.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const form = host.querySelector('form')!
    form.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    await nextTick()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('routes Cancel through the same unsaved-changes guard as Escape and the close button', async () => {
    setLocale('zh-CN')
    const library = fixture()
    const onClose = vi.fn()
    const host = mountEditor({
      library,
      note: library.notes[0],
      busy: false,
      submit: vi.fn(async () => true),
      getMedia: async () => undefined,
      onClose,
    })
    await nextTick()
    const cancel = host.querySelector<HTMLButtonElement>('.editor-cancel')!
    // A clean editor closes right away.
    cancel.click()
    await nextTick()
    expect(onClose).toHaveBeenCalledTimes(1)

    const front = host.querySelector<HTMLTextAreaElement>('#card-front')!
    front.value = 'Edited question'
    front.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    cancel.click()
    await nextTick()
    expect(onClose).toHaveBeenCalledTimes(1)
    const guard = host.querySelector<HTMLElement>('.editor-discard-guard')!
    expect(guard).not.toBeNull()
    const keep = [...guard.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '继续编辑',
    )!
    keep.click()
    await nextTick()
    expect(host.querySelector('.editor-discard-guard')).toBeNull()
    expect(front.value).toBe('Edited question')

    cancel.click()
    await nextTick()
    const discard = [...host.querySelectorAll('.editor-discard-guard button')].find(
      (button) => button.textContent?.trim() === '放弃并关闭',
    ) as HTMLButtonElement
    discard.click()
    await nextTick()
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
