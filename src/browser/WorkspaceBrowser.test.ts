// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { createApp, ref } from 'vue'
import { createPinia } from 'pinia'
import WorkspaceBrowser from './WorkspaceBrowser.vue'
import { setLocale } from '../i18n'
import type { useLibrary } from '../composables/useLibrary'

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  document.body.innerHTML = ''
})

it('uses plain language instead of workspace.json and avoids invalid submit button types outside forms', () => {
  setLocale('zh-CN')
  const pinia = createPinia()
  const workspace = {
    scope: ref('repeaty'),
    busy: ref(false),
  } as unknown as ReturnType<typeof useLibrary>
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(WorkspaceBrowser, { workspace }).use(pinia)
  app.mount(host)
  unmount = () => app.unmount()

  expect(host.textContent).toContain('之前用 Repeaty 创建过的学习库文件夹')
  expect(host.textContent).not.toContain('workspace.json')

  const invalidSubmits = [
    ...host.querySelectorAll<HTMLButtonElement>('button[type="submit"]'),
  ].filter((button) => !button.closest('form'))
  expect(invalidSubmits).toEqual([])
})
