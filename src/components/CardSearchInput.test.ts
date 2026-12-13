// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import CardSearchInput from './CardSearchInput.vue'
import { fixture } from '../core/test-fixtures'
import { setLocale } from '../i18n'

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  setLocale('zh-CN')
})

describe('CardSearchInput', () => {
  it('uses a plain-language placeholder without exposing query syntax jargon', async () => {
    setLocale('zh-CN')
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({
      render: () => h(CardSearchInput, { library: fixture(), modelValue: '' }),
    })
    app.mount(host)
    cleanups.push(() => {
      app.unmount()
      host.remove()
    })
    await nextTick()

    const input = host.querySelector<HTMLInputElement>('input')!
    expect(input).not.toBeNull()
    expect(input.placeholder).toBe('搜索卡片、标签或卡组')
    expect(input.placeholder).not.toContain('is:due')
    expect(input.placeholder).not.toContain('lapses:')

    setLocale('en')
    await nextTick()
    expect(input.placeholder).toBe('Search cards, tags, or decks')
  })
})
