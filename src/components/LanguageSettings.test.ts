// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import LanguageSettings from './LanguageSettings.vue'
import * as languagePacksModule from '../i18n/language-packs'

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

it('ignores superseded file reads and late apply completions after unmount or scope change', async () => {
  let current = true
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () => h(LanguageSettings, { isCurrent: () => current }),
  })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  await settle()

  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!
  let resolveFirstText!: (value: string) => void
  const firstFile = {
    size: 100,
    text: () =>
      new Promise<string>((resolve) => {
        resolveFirstText = resolve
      }),
  } as unknown as File
  const secondFile = {
    size: 100,
    text: async () =>
      JSON.stringify({ version: 1, locale: 'fr', messages: { 保存: 'Enregistrer' } }),
  } as unknown as File

  Object.defineProperty(input, 'files', { configurable: true, value: [firstFile] })
  input.dispatchEvent(new Event('change'))
  await settle()

  // Trigger a second file selection before the first resolves.
  Object.defineProperty(input, 'files', { configurable: true, value: [secondFile] })
  input.dispatchEvent(new Event('change'))
  await settle()
  expect(host.textContent).toContain('fr')

  // First file resolves late with a different locale; it must NOT overwrite the second selection.
  resolveFirstText(JSON.stringify({ version: 1, locale: 'de', messages: { 保存: 'Speichern' } }))
  await settle()
  expect(host.textContent).toContain('fr')
  expect(host.textContent).not.toContain('de')

  // Unmounting while saveLanguagePack is in-flight must not throw or leave stale state errors.
  let rejectSave!: (err: Error) => void
  vi.spyOn(languagePacksModule, 'saveLanguagePack').mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectSave = reject
      }),
  )
  const applyBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.textContent?.trim() === '应用译文',
  )!
  applyBtn.click()
  await settle()
  app.unmount()
  host.remove()
  current = false
  rejectSave(new Error('late failure'))
  await settle()
})
