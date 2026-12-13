// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import ProxySettings from './ProxySettings.vue'
import * as service from './proxy'
import { setLocale } from '../i18n'

vi.mock('./proxy', async () => {
  const actual = await vi.importActual<typeof service>('./proxy')
  return {
    ...actual,
    proxyStatus: vi.fn(),
    configureProxy: vi.fn(),
    testProxy: vi.fn(),
  }
})

let unmount: (() => void) | undefined

const baseStatus: service.ProxyStatus = {
  configuration: {
    mode: 'system',
    url: '',
    username: '',
    hasPassword: false,
    noProxy: service.DEFAULT_NO_PROXY,
  },
  detectedEnvProxy: 'http://127.0.0.1:7890',
  configurationError: false,
}

beforeEach(() => {
  vi.resetAllMocks()
  setLocale('zh-CN')
  vi.mocked(service.proxyStatus).mockResolvedValue(baseStatus)
})

afterEach(() => {
  unmount?.()
  unmount = undefined
  document.body.innerHTML = ''
})

async function mount() {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(ProxySettings)
  app.mount(host)
  unmount = () => app.unmount()
  await vi.waitFor(() => expect(service.proxyStatus).toHaveBeenCalledOnce())
  await nextTick()
  return host
}

function button(host: Element, label: string) {
  return [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!
}

function radio(host: Element, value: string) {
  return host.querySelector<HTMLButtonElement>(`button[role="radio"][value="${value}"]`)!
}

it('displays system proxy status, validates custom proxy input, and saves custom socks5h config', async () => {
  const host = await mount()
  expect(host.textContent).toContain('http://127.0.0.1:7890')

  radio(host, 'custom').click()
  await nextTick()

  const urlInput = host.querySelector<HTMLInputElement>('#proxy-url')!
  urlInput.value = 'http://alice:secret@127.0.0.1:7890'
  urlInput.dispatchEvent(new Event('input'))
  await nextTick()

  button(host, '保存代理设置').click()
  await nextTick()
  expect(host.textContent).toContain('请勿在代理地址中内嵌用户名或密码')
  expect(service.configureProxy).not.toHaveBeenCalled()

  vi.mocked(service.configureProxy).mockResolvedValue({
    configuration: {
      mode: 'custom',
      url: 'socks5h://127.0.0.1:7891',
      username: 'alice',
      hasPassword: true,
      noProxy: 'localhost, 127.0.0.1',
    },
    detectedEnvProxy: null,
    configurationError: false,
  })

  urlInput.value = 'socks5h://127.0.0.1:7891'
  urlInput.dispatchEvent(new Event('input'))
  const userInput = host.querySelector<HTMLInputElement>('#proxy-username')!
  userInput.value = 'alice'
  userInput.dispatchEvent(new Event('input'))
  const passInput = host.querySelector<HTMLInputElement>('#proxy-password')!
  passInput.value = 'secret'
  passInput.dispatchEvent(new Event('input'))
  const noProxyInput = host.querySelector<HTMLTextAreaElement>('#proxy-no-proxy')!
  noProxyInput.value = 'localhost, 127.0.0.1'
  noProxyInput.dispatchEvent(new Event('input'))
  await nextTick()

  button(host, '保存代理设置').click()
  await vi.waitFor(() => expect(service.configureProxy).toHaveBeenCalledOnce())
  expect(service.configureProxy).toHaveBeenCalledWith({
    mode: 'custom',
    url: 'socks5h://127.0.0.1:7891',
    username: 'alice',
    password: 'secret',
    noProxy: 'localhost, 127.0.0.1',
  })
  await vi.waitFor(() => expect(host.textContent).toContain('网络代理设置已保存并立即生效。'))
  expect(host.textContent).toContain('清除已保存的代理密码')
})

it('runs proxy connection test and displays latency or authentication errors', async () => {
  vi.mocked(service.testProxy)
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      latencyMs: 142,
      targetUrl: 'https://github.com',
      mode: 'system',
    })
    .mockRejectedValueOnce('desktop-proxy-auth-required')

  const host = await mount()
  button(host, '测试代理连接').click()
  await vi.waitFor(() => expect(host.textContent).toContain('HTTP 200 · 142 ms'))

  button(host, '测试代理连接').click()
  await vi.waitFor(() => expect(host.textContent).toContain('代理身份验证失败（HTTP 407）'))
})

it('renders complete English translations without leftover Chinese characters', async () => {
  setLocale('en')
  vi.mocked(service.proxyStatus).mockResolvedValue({
    configuration: {
      mode: 'custom',
      url: 'http://127.0.0.1:7890',
      username: 'user',
      hasPassword: true,
      noProxy: 'localhost',
    },
    detectedEnvProxy: null,
    configurationError: false,
  })
  const host = await mount()
  expect(host.textContent).toContain('Network proxy')
  expect(host.textContent).toContain('Use system proxy')
  expect(host.textContent).toContain('Use custom proxy')
  expect(host.textContent).toContain('No proxy (direct)')
  expect(host.textContent).toContain('Save proxy settings')
  expect(host.textContent).toContain('Test proxy connection')
  expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
})

it('only hints saved-password reuse while proxy URL and username still match saved values', async () => {
  vi.mocked(service.proxyStatus).mockResolvedValue({
    configuration: {
      mode: 'custom',
      url: 'http://127.0.0.1:7890',
      username: 'alice',
      hasPassword: true,
      noProxy: 'localhost',
    },
    detectedEnvProxy: null,
    configurationError: false,
  })
  const host = await mount()
  expect(host.textContent).toContain('清除已保存的代理密码')
  const urlInput = host.querySelector<HTMLInputElement>('#proxy-url')!
  urlInput.value = 'http://127.0.0.1:8888'
  urlInput.dispatchEvent(new Event('input'))
  await nextTick()
  expect(host.textContent).not.toContain('清除已保存的代理密码')
  urlInput.value = 'http://127.0.0.1:7890'
  urlInput.dispatchEvent(new Event('input'))
  await nextTick()
  expect(host.textContent).toContain('清除已保存的代理密码')
  const userInput = host.querySelector<HTMLInputElement>('#proxy-username')!
  userInput.value = 'bob'
  userInput.dispatchEvent(new Event('input'))
  await nextTick()
  expect(host.textContent).not.toContain('清除已保存的代理密码')
})
