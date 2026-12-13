// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

afterEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

it('ignores non-Element click targets and opens external http/https links safely', async () => {
  invoke.mockResolvedValue(undefined)
  const { handleExternalLinks } = await import('./native')
  handleExternalLinks()

  expect(() => document.dispatchEvent(new MouseEvent('click'))).not.toThrow()

  const text = document.createTextNode('plain text')
  document.body.appendChild(text)
  expect(() => text.dispatchEvent(new MouseEvent('click', { bubbles: true }))).not.toThrow()
  expect(invoke).not.toHaveBeenCalled()

  const nonHttp = document.createElement('a')
  nonHttp.setAttribute('href', 'mailto:test@example.com')
  document.body.appendChild(nonHttp)
  nonHttp.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  expect(invoke).not.toHaveBeenCalled()

  const external = document.createElement('a')
  external.href = 'https://example.com/docs'
  const label = document.createElement('span')
  label.textContent = 'Docs'
  external.appendChild(label)
  document.body.appendChild(external)
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  label.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(invoke).toHaveBeenCalledWith('open_external', { url: 'https://example.com/docs' })
})
