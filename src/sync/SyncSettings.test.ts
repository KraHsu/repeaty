// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createApp, nextTick, shallowRef } from 'vue'
import SyncSettings from './SyncSettings.vue'
import { setLocale } from '../i18n'
import { useLogs } from '../logs'
import { useNotifications } from '../notifications'
import { isValidRelayUrl, syncUiKey, type SyncAction, type SyncUiState } from './ui'

let unmount: (() => void) | undefined
const clipboard = vi.fn(async (_value: string) => {})

beforeEach(() => {
  setLocale('zh-CN')
  vi.clearAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboard },
  })
})

afterEach(() => {
  unmount?.()
  unmount = undefined
  document.body.innerHTML = ''
})

function initial(overrides: Partial<SyncUiState> = {}): SyncUiState {
  return {
    available: true,
    phase: 'idle',
    enabled: true,
    paused: false,
    deviceId: 'device-this',
    groupId: 'group-this',
    relayUrl: 'https://relay.example.com',
    hasAccessToken: false,
    invite: null,
    pending: 0,
    conflicts: [],
    preview: null,
    message: null,
    error: null,
    blockedReason: null,
    ...overrides,
  }
}

async function mount(
  overrides: Partial<SyncUiState> = {},
  implementation?: (action: SyncAction) => Promise<void>,
) {
  const state = shallowRef(initial(overrides))
  const run = vi.fn(implementation ?? (async (_action: SyncAction) => {}))
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(SyncSettings)
  app.provide(syncUiKey, { state, run })
  app.mount(host)
  unmount = () => app.unmount()
  await nextTick()
  return { host, state, run }
}

function button(label: string, root: ParentNode = document) {
  const result = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.textContent?.trim() === label,
  )
  expect(result, `Button: ${label}`).toBeDefined()
  return result!
}

async function click(label: string) {
  button(label).click()
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

async function input(element: HTMLInputElement, value: string) {
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

it('only accepts valid HTTPS relay URLs and explicit HTTP loopback addresses', () => {
  for (const url of [
    'https://relay.example.com',
    'https://relay.example.com:8443/repeaty',
    'https://relay.example.com/',
    'http://localhost:8787',
    'http://localhost',
    'http://127.0.0.1:8787',
    'http://[::1]:8787',
    'http://[::1]/sync',
  ]) {
    expect(isValidRelayUrl(url), url).toBe(true)
  }
  for (const url of [
    '',
    '   ',
    'http://relay.example.com',
    'http://192.168.1.8:8787',
    'http://127.0.0.2:8787',
    'ftp://relay.example.com',
    'https://user:pass@relay.example.com',
    'https://user@relay.example.com',
    'https://:@relay.example.com',
    'https://relay.example.com?token=1',
    'https://relay.example.com?',
    'https://relay.example.com#section',
    'https://relay.example.com#',
    'https:relay.example.com',
    'https://relay.example.com/with space',
    `https://relay.example.com/${'a'.repeat(2048)}`,
  ]) {
    expect(isValidRelayUrl(url), url).toBe(false)
  }
})

it('clearly explains that no default official relay node is deployed and content is E2EE', async () => {
  const { host } = await mount()
  expect(host.textContent).toContain('公网中继同步')
  expect(host.textContent).toContain('当前尚未提供默认官方公网中继节点')
  expect(host.textContent).toContain('本机端到端加密')
})

it('never starts a network action or exposes an invitation on mount', async () => {
  const secret =
    '{"version":2,"groupId":"group-this","relayUrl":"https://relay.example.com","groupKey":"secret-key"}'
  const { host, run, state } = await mount({ invite: secret })
  expect(run).not.toHaveBeenCalled()
  expect(clipboard).not.toHaveBeenCalled()
  expect(host.innerHTML).not.toContain(secret)
  await click('配置中继或添加设备')
  await click('显示邀请')
  expect(host.querySelector('textarea')?.value).toBe(secret)
  await click('隐藏邀请')
  expect(host.querySelector('textarea')).toBeNull()
  await click('复制邀请')
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(secret)
  await click('显示邀请')
  state.value = { ...state.value, groupId: 'different-group', invite: 'new-secret' }
  await nextTick()
  expect(host.querySelector('textarea')).toBeNull()
  expect(host.textContent).not.toContain('邀请已复制。')
})

it('keeps setup collapsed for a configured group and opens it when no group or relay URL is set', async () => {
  const { host, state } = await mount()
  expect(host.querySelector('#sync-relay-url')).toBeNull()
  expect(button('配置中继或添加设备').getAttribute('aria-expanded')).toBe('false')
  state.value = initial({ groupId: null, enabled: false, relayUrl: '' })
  await nextTick()
  await vi.waitFor(() => expect(host.querySelector('#sync-relay-url')).not.toBeNull())
  expect(button('配置中继或添加设备').getAttribute('aria-expanded')).toBe('true')
})

it('rejects non-HTTPS remote relay URLs, supports saving/testing config, and redacts failed action errors', async () => {
  const { host, run } = await mount({}, async () => {
    throw new Error('secret-token-in-error')
  })
  await click('配置中继或添加设备')
  const urlInput = host.querySelector<HTMLInputElement>('#sync-relay-url')!
  const tokenInput = host.querySelector<HTMLInputElement>('#sync-access-token')!

  await input(urlInput, 'http://relay.example.com')
  await click('保存中继配置')
  expect(run).not.toHaveBeenCalled()
  expect(host.textContent).toContain('请输入有效的 HTTPS 中继地址')

  await input(urlInput, 'https://sync.example.org')
  await input(tokenInput, 'my-secret-token')
  await click('测试中继连接')
  expect(run).toHaveBeenCalledWith({
    type: 'check',
    relayUrl: 'https://sync.example.org',
    accessToken: 'my-secret-token',
  })

  await click('保存中继配置')
  expect(run).toHaveBeenLastCalledWith({
    type: 'configure',
    relayUrl: 'https://sync.example.org',
    accessToken: 'my-secret-token',
  })
  expect(urlInput.value).toBe('https://sync.example.org')
  expect(host.textContent).toContain('同步操作未完成，请重试。')
  expect(host.textContent).not.toContain('secret-token-in-error')
})

it('allows clearing a saved access token when hasAccessToken is true', async () => {
  const { host, run } = await mount({ hasAccessToken: true })
  await click('配置中继或添加设备')
  const checkbox = host.querySelector<HTMLButtonElement>('#sync-clear-token')!
  expect(checkbox).not.toBeNull()
  checkbox.click()
  await nextTick()
  await click('保存中继配置')
  expect(run).toHaveBeenLastCalledWith({
    type: 'configure',
    relayUrl: 'https://relay.example.com',
    clearAccessToken: true,
  })
})

it('forwards clearAccessToken on relay connection test and clears invite on unmount', async () => {
  const secret =
    '{"version":2,"groupId":"group-this","relayUrl":"https://relay.example.com","groupKey":"secret-key"}'
  const { host, run } = await mount({ hasAccessToken: true, invite: secret })
  await click('配置中继或添加设备')
  const checkbox = host.querySelector<HTMLButtonElement>('#sync-clear-token')!
  checkbox.click()
  await nextTick()
  await click('测试中继连接')
  expect(run).toHaveBeenLastCalledWith({
    type: 'check',
    relayUrl: 'https://relay.example.com',
    clearAccessToken: true,
  })

  unmount?.()
  unmount = undefined
  expect(run).toHaveBeenCalledWith({ type: 'clearInvite' })
})

it('blocks applying during study and requires a preview with no unresolved conflict', async () => {
  const { state, run } = await mount({ pending: 2, blockedReason: '请先结束当前复习。' })
  expect(button('确认合入学习库').disabled).toBe(true)
  await click('预览合入')
  expect(run).toHaveBeenLastCalledWith({ type: 'preview' })
  state.value = { ...state.value, preview: { changes: 1, events: 1 } }
  await nextTick()
  expect(button('确认合入学习库').disabled).toBe(true)
  state.value = { ...state.value, blockedReason: null }
  await nextTick()
  await click('确认合入学习库')
  expect(run).toHaveBeenLastCalledWith({ type: 'apply' })
  state.value = {
    ...state.value,
    conflicts: [
      {
        id: 'c1',
        store: 'notes',
        recordId: 'note-one',
        label: 'Visible question',
        fields: ['front'],
        local: 'Local text',
        remote: 'Remote text',
      },
    ],
  }
  await nextTick()
  expect(button('确认合入学习库').disabled).toBe(true)
  expect(document.body.textContent).toContain('Visible question')
  expect(document.body.textContent).toContain('笔记 · 问题')
  expect(document.body.textContent).not.toContain('notes · front')
  await click('查看并处理')
  await vi.waitFor(() => expect(document.body.textContent).toContain('Remote text'))
  await click('使用远端版本')
  expect(run).toHaveBeenLastCalledWith({ type: 'resolve', id: 'c1', choice: 'remote' })
  expect(run.mock.calls.filter(([action]) => action.type === 'apply')).toHaveLength(1)
})

it('summarizes a schedule choice while keeping both review histories and hiding technical details', async () => {
  const { run } = await mount({
    conflicts: [
      {
        id: 'schedule-choice',
        store: 'cards',
        recordId: 'card-one',
        label: 'A question',
        fields: ['schedule'],
        local: { due: '2026-11-01T10:00:00Z', reps: 5, lapses: 1 },
        remote: { due: '2026-11-02T10:00:00Z', reps: 6, lapses: 2 },
      },
    ],
  })
  await click('查看并处理')
  await vi.waitFor(() => expect(document.body.textContent).toContain('两边的评分历史都会保留'))
  expect(document.body.textContent).toContain('下次复习时间')
  expect(document.body.textContent).toContain('复习次数')
  expect(document.body.textContent).toContain('遗忘次数')
  expect(document.body.textContent).not.toContain('"due"')
  await click('使用本机版本')
  expect(run).toHaveBeenLastCalledWith({ type: 'resolve', id: 'schedule-choice', choice: 'local' })
})

it('clears invitation and token inputs on a workspace change and ignores late failures', async () => {
  let reject!: (reason: Error) => void
  const { host, state } = await mount(
    {},
    () =>
      new Promise((_resolve, fail) => {
        reject = fail
      }),
  )
  await click('配置中继或添加设备')
  await input(host.querySelector<HTMLInputElement>('#sync-access-token')!, 'private-token')
  await input(host.querySelector<HTMLInputElement>('#sync-join-invite')!, 'private-invite')
  await click('加入同步组')
  state.value = initial({ groupId: 'next-group', deviceId: 'next-device' })
  await nextTick()
  reject(new Error('private-invite'))
  await Promise.resolve()
  await nextTick()
  await click('配置中继或添加设备')
  expect(host.querySelector<HTMLInputElement>('#sync-access-token')!.value).toBe('')
  expect(host.querySelector<HTMLInputElement>('#sync-join-invite')!.value).toBe('')
  expect(host.textContent).not.toContain('同步操作未完成')
  expect(host.textContent).not.toContain('private-invite')
})

it('requires confirmation to leave while explaining that learning data is kept', async () => {
  const { run } = await mount()
  await click('退出同步组')
  expect(run).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(document.body.textContent).toContain('学习内容和插件数据保留'))
  await click('确认退出同步组')
  expect(run).toHaveBeenLastCalledWith({ type: 'leave' })
})

it('allows cancellation while a command is pending and ignores completion after unmount', async () => {
  let finish!: () => void
  const { run } = await mount({}, async (action) => {
    if (action.type === 'exchange')
      await new Promise<void>((resolve) => {
        finish = resolve
      })
  })
  await click('立即同步')
  expect(button('取消当前操作').disabled).toBe(false)
  await click('取消当前操作')
  expect(run).toHaveBeenLastCalledWith({ type: 'cancel' })
  unmount?.()
  unmount = undefined
  finish()
  await Promise.resolve()
  expect(document.body.textContent).toBe('')
})

it('renders a usable unavailable state without an injected desktop service', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(SyncSettings)
  app.mount(host)
  unmount = () => app.unmount()
  await nextTick()
  expect(host.textContent).toContain('请先打开桌面工作目录。')
  expect(button('创建同步组').disabled).toBe(true)
})

it('uses the registered English catalog for sync controls and guidance', async () => {
  setLocale('en')
  const { host } = await mount({ hasAccessToken: true })
  await click('Configure relay or add a device')
  expect(host.textContent).toContain('Public relay sync')
  expect(host.textContent).toContain('No default official public relay node is currently deployed')
  expect(host.textContent).toContain('Sync now')
  expect(host.textContent).toContain('Save relay settings')
  expect(host.textContent).toContain('Test relay connection')
  expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
})

it('renders a semantic diagnostics summary and sends status notices as floating popups', async () => {
  const pinia = createPinia()
  const logs = useLogs(pinia)
  const notifications = useNotifications(pinia)
  const rawJson = JSON.stringify(
    {
      protocol: 2,
      mode: 'public-relay',
      enabled: true,
      paused: false,
      relayConfigured: true,
      hasAccessToken: true,
      issues: ['中继请求过于频繁，请稍后重试。'],
    },
    null,
    2,
  )
  const state = shallowRef(initial())
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(SyncSettings).use(pinia)
  app.provide(syncUiKey, {
    state,
    run: async (action) => {
      if (action.type === 'check') {
        state.value = {
          ...state.value,
          message: '中继连接正常，协议兼容。',
        }
      } else if (action.type === 'diagnostics') {
        state.value = {
          ...state.value,
          message: '同步诊断完成：协议 v2，记录了 1 项近期问题。',
          diagnostics: {
            protocol: 2,
            mode: 'public-relay',
            enabled: true,
            paused: false,
            relayConfigured: true,
            hasAccessToken: true,
            issues: ['中继请求过于频繁，请稍后重试。'],
            rawJson,
          },
        }
      }
    },
  })
  app.mount(host)
  unmount = () => {
    app.unmount()
    disposePinia(pinia)
    setActivePinia(undefined)
  }
  await nextTick()

  await click('配置中继或添加设备')
  await click('测试中继连接')
  await nextTick()
  // Status notice goes to the floating popup center rather than an inline banner at top of settings.
  expect(host.textContent).not.toContain('中继连接正常，协议兼容。')
  expect(
    notifications.notifications.value.some((entry) =>
      String(entry.text).includes('中继连接正常，协议兼容。'),
    ),
  ).toBe(true)

  await click('查看同步诊断')
  await nextTick()
  expect(
    notifications.notifications.value.some((entry) =>
      String(entry.text).includes('同步诊断完成：协议 v2'),
    ),
  ).toBe(true)
  expect(host.textContent).toContain('公网中继')
  expect(host.textContent).not.toContain('"relayConfigured"')
  expect(logs.entries.value).toHaveLength(1)
  expect(logs.entries.value[0]!.channel).toBe('sync')
  expect(logs.entries.value[0]!.raw).toContain('"relayConfigured": true')

  await click('在日志面板查看')
  expect(logs.open.value).toBe(true)
  expect(logs.selectedId.value).toBe(logs.entries.value[0]!.id)
})

it('renders non-resolvable structure conflicts as read-only diagnostics with resetChoices action', async () => {
  const { run } = await mount({
    conflicts: [
      {
        id: 'struct-1',
        store: 'library',
        recordId: '',
        label: '关联记录存在冲突',
        fields: [],
        kind: 'structure',
        resolvable: false,
        local: { eventIds: ['other:1'], state: 'aaa' },
        remote: { state: 'bbb' },
      },
    ],
  })
  expect(document.body.textContent).toContain('学习库结构')
  expect(document.body.textContent).toContain('关联记录存在冲突，当前无法合入；双方版本仍保留。')
  await click('查看详情')
  await vi.waitFor(() => expect(document.body.textContent).toContain('结构冲突详情'))
  // Read-only diagnostic modal hides local/remote choice buttons
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('button')].map((b) =>
    b.textContent?.trim(),
  )
  expect(buttons).not.toContain('使用本机版本')
  expect(buttons).not.toContain('使用远端版本')
  expect(buttons).toContain('重置冲突选择')

  await click('重置冲突选择')
  expect(run).toHaveBeenLastCalledWith({ type: 'resetChoices' })
})
