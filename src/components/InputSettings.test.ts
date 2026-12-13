// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type VNode } from 'vue'
import InputSettings from './InputSettings.vue'
import { createInputController, INPUT_COMMANDS } from '../input/controller'

vi.mock('./AppModal.vue', () => ({
  default: {
    props: ['title', 'error', 'busy'],
    emits: ['close'],
    setup:
      (
        props: { title: string; error?: string },
        { slots }: { slots: { default?: () => VNode[]; footer?: () => VNode[] } },
      ) =>
      () =>
        h('section', { 'data-testid': 'modal' }, [
          h('h1', props.title),
          props.error && h('p', { role: 'alert' }, props.error),
          slots.default?.(),
          slots.footer?.(),
        ]),
  },
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

it('cancels shortcut recording on Escape without propagating to parent modals and respects isCurrent', async () => {
  const controller = createInputController(ref('local:test'))
  let current = true
  let resolveSave!: () => void
  const saveSpy = vi.spyOn(controller, 'saveShortcuts').mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        resolveSave = resolve
      }),
  )

  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () => h(InputSettings, { isCurrent: () => current }),
  })
  app.provide(INPUT_COMMANDS, controller)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  await settle()

  // Open the first shortcut editor modal.
  const editButtons = [...host.querySelectorAll<HTMLButtonElement>('button.input-binding')]
  expect(editButtons.length).toBeGreaterThan(0)
  editButtons[0]!.click()
  await settle()

  const modal = host.querySelector('[data-testid="modal"]')!
  expect(modal).not.toBeNull()

  // Start recording, then press Escape: recording cancels and Escape is intercepted.
  const recordBtn = [...modal.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
    btn.textContent?.includes('录制快捷键'),
  )!
  recordBtn.click()
  await settle()
  expect(modal.textContent).toContain('请按下快捷键')

  const bubbleEscape = vi.fn()
  window.addEventListener('keydown', bubbleEscape)
  cleanups.push(() => window.removeEventListener('keydown', bubbleEscape))

  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  await settle()
  expect(modal.textContent).not.toContain('请按下快捷键')
  expect(bubbleEscape).not.toHaveBeenCalled()

  // Start saving, then become non-current before save resolves: modal stays untouched and no feedback leaks.
  const saveBtn = [...modal.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.textContent?.trim() === '保存',
  )!
  saveBtn.click()
  await settle()
  expect(saveSpy).toHaveBeenCalledOnce()

  current = false
  resolveSave()
  await settle()
  expect(host.textContent).not.toContain('设置已保存')

  // Further save attempts while non-current must be ignored.
  const resetAllBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.textContent?.trim() === '重置快捷键',
  )!
  const resetSpy = vi.spyOn(controller, 'resetShortcuts')
  resetAllBtn.click()
  await settle()
  expect(resetSpy).not.toHaveBeenCalled()
})
