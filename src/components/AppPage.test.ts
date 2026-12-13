// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import AppPage from './AppPage.vue'

const styles = readFileSync(resolve(process.cwd(), 'src/style.css'), 'utf8')
const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((stop) => stop()))

function mount(state: { tab: string; count: number }) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      state.tab === 'overview'
        ? h(AppPage, { key: 'overview', title: 'Overview' }, () => h('p', `count ${state.count}`))
        : h(AppPage, { key: 'cards', title: 'Cards' }, () => h('p', 'cards')),
  })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return host
}

it('replays the enter fade only when the page itself changes', async () => {
  const state = reactive({ tab: 'overview', count: 0 })
  const host = mount(state)
  const first = host.querySelector<HTMLElement>('.app-page')!
  expect(first.hasAttribute('data-page-enter')).toBe(true)

  // Local updates keep the same element, so the CSS animation does not restart.
  state.count = 3
  await nextTick()
  expect(host.querySelector('.app-page')).toBe(first)
  expect(first.textContent).toContain('count 3')

  // Switching pages mounts a fresh container, which starts the fade again.
  state.tab = 'cards'
  await nextTick()
  const second = host.querySelector<HTMLElement>('.app-page')!
  expect(second).not.toBe(first)
  expect(second.hasAttribute('data-page-enter')).toBe(true)
})

it('defines a 220ms ease-out opacity fade that hosts plugin pages and honours reduced motion', () => {
  expect(tokens).toMatch(/--motion-page:\s*calc\(220ms \* var\(--motion-scale\)\)/)
  expect(styles).toMatch(/@keyframes app-page-enter\s*\{\s*from\s*\{\s*opacity: 0;/)
  expect(styles).toMatch(
    /\.app-page\[data-page-enter\],\s*\.plugin-page-host\s*\{\s*animation: app-page-enter var\(--motion-page, 220ms\) ease-out;/,
  )
  // Nested containers (an SDK AppPage inside the plugin host) never fade twice.
  expect(styles).toMatch(
    /:is\(\.app-page, \.plugin-page-host\) \.app-page\[data-page-enter\]\s*\{\s*animation: none;/,
  )
  expect(styles).toMatch(
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.app-page\[data-page-enter\]/,
  )
  expect(styles).toMatch(
    /:root\[data-reduce-motion\]:not\(\[data-reduce-motion='false'\]\)\s*:is\(\.app-page\[data-page-enter\], \.plugin-page-host\)/,
  )
})
