// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createApp, nextTick, shallowRef } from 'vue'
import SyncSettings from './SyncSettings.vue'
import SyncSetupWizard from './SyncSetupWizard.vue'
import { setLocale } from '../i18n'
import { useLogs } from '../logs'
import { useNotifications } from '../notifications'
import { computeWordDiff, groupConflicts, parseInvitePreview } from './conflict-display'
import { isValidRelayUrl, syncUiKey, type SyncAction, type SyncUiState } from './ui'

let unmount: (() => void) | undefined
const clipboardWrite = vi.fn(async (_value: string) => {})
const clipboardRead = vi.fn(async () => '')

beforeEach(() => {
  setLocale('zh-CN')
  vi.clearAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: clipboardWrite,
      readText: clipboardRead,
    },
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
    stage: 'idle',
    progress: null,
    enabled: true,
    paused: false,
    deviceId: 'device-this-1234',
    groupId: 'group-this-5678',
    relayUrl: 'https://relay.example.com',
    hasAccessToken: false,
    invite: null,
    pending: 0,
    outgoingCount: 0,
    lastSyncedAt: null,
    devices: [
      { id: 'device-this-1234', current: true },
      { id: 'device-peer-abcd', current: false },
    ],
    conflicts: [],
    unresolvedConflictCount: 0,
    preview: null,
    previewSummary: null,
    autoApply: true,
    autoApplyPending: false,
    diagnostics: null,
    message: null,
    error: null,
    blockedReason: null,
    ...overrides,
  }
}

async function flush() {
  await nextTick()
  await Promise.resolve()
  await nextTick()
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
  await flush()
  return { host, state, run }
}

function button(label: string, root: ParentNode = document) {
  const result = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.textContent?.trim() === label,
  )
  expect(result, `Button: ${label}`).toBeDefined()
  return result!
}

function buttonContaining(snippet: string, root: ParentNode = document) {
  const result = [...root.querySelectorAll<HTMLButtonElement>('button')].find((entry) =>
    entry.textContent?.includes(snippet),
  )
  expect(result, `Button containing: ${snippet}`).toBeDefined()
  return result!
}

async function click(label: string, root: ParentNode = document) {
  button(label, root).click()
  await flush()
}

async function clickContaining(snippet: string, root: ParentNode = document) {
  buttonContaining(snippet, root).click()
  await flush()
}

async function input(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}

const VALID_INVITE = JSON.stringify({
  version: 2,
  groupId: 'group-secret-id',
  relayUrl: 'https://relay.example.com',
  groupKey: 'super-secret-group-key-never-expose',
  accessToken: 'super-secret-bearer-token',
})

describe('sync URL, invite preview, and conflict display helpers', () => {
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

  it('parses v2 invite host preview without exposing secrets and rejects malformed invites', () => {
    const preview = parseInvitePreview(VALID_INVITE)
    expect(preview).toEqual({
      valid: true,
      host: 'relay.example.com',
      hasAccessToken: true,
    })
    expect(JSON.stringify(preview)).not.toContain('super-secret-group-key')
    expect(JSON.stringify(preview)).not.toContain('super-secret-bearer-token')
    expect(JSON.stringify(preview)).not.toContain('group-secret-id')

    expect(parseInvitePreview('')).toEqual({ valid: false, reason: 'empty' })
    expect(parseInvitePreview('{broken')).toEqual({ valid: false, reason: 'invalid' })
    expect(
      parseInvitePreview(
        JSON.stringify({ version: 1, groupId: 'g', relayUrl: 'https://r.test', groupKey: 'k' }),
      ),
    ).toEqual({ valid: false, reason: 'invalid' })
    expect(
      parseInvitePreview(
        JSON.stringify({ version: 2, groupId: 'g', relayUrl: 'http://remote.test', groupKey: 'k' }),
      ),
    ).toEqual({ valid: false, reason: 'invalid' })
  })

  it('computes CJK and word-level diffs against base and groups conflicts by record', () => {
    const diff = computeWordDiff('葡萄糖和氧', '葡萄糖和 O₂')
    expect(diff.some((seg) => seg.type === 'del' && seg.text.includes('氧'))).toBe(true)
    expect(diff.some((seg) => seg.type === 'add' && seg.text.includes('O₂'))).toBe(true)

    const groups = groupConflicts([
      {
        id: 'c-struct',
        store: 'library',
        recordId: '',
        fields: [],
        kind: 'structure',
        resolvable: false,
        local: {},
        remote: {},
      },
      {
        id: 'c-1',
        store: 'notes',
        recordId: 'n1',
        label: '光合作用',
        fields: ['front'],
        local: 'A',
        remote: 'B',
        choice: 'local',
      },
      {
        id: 'c-2',
        store: 'notes',
        recordId: 'n1',
        label: '光合作用',
        fields: ['back'],
        local: 'C',
        remote: 'D',
        choice: null,
      },
    ])
    expect(groups).toHaveLength(2)
    expect(groups[0]!.isStructure).toBe(false)
    expect(groups[0]!.items).toHaveLength(2)
    expect(groups[0]!.resolvedCount).toBe(1)
    expect(groups[1]!.isStructure).toBe(true)
  })
})

describe('unavailable and web read-only trial mode', () => {
  it('renders only a single neutral notice with no forms or disabled groups when unavailable', async () => {
    const { host } = await mount({ available: false, enabled: false, groupId: null })
    expect(host.querySelectorAll('.ui-notice')).toHaveLength(1)
    expect(host.querySelectorAll('form')).toHaveLength(0)
    expect(host.querySelectorAll('input, textarea')).toHaveLength(0)
    expect(host.querySelectorAll('button')).toHaveLength(0)
    expect(host.textContent).toContain('浏览器只读试用模式不支持设备同步')
  })

  it('renders only a single notice without an injected sync controller', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(SyncSettings)
    app.mount(host)
    unmount = () => app.unmount()
    await flush()
    expect(host.querySelectorAll('.ui-notice')).toHaveLength(1)
    expect(host.querySelectorAll('button')).toHaveLength(0)
    expect(host.textContent).toContain('请先打开桌面工作目录。')
  })
})

describe('SyncSetupWizard (unconfigured state)', () => {
  it('presents two equal-weight choice cards with E2EE copy and no create trap', async () => {
    const { host } = await mount({ groupId: null, enabled: false, relayUrl: '' })
    expect(host.textContent).toContain('在多台设备间同步学习库')
    expect(host.textContent).toContain('端到端加密')
    expect(host.textContent).toContain('这是我的第一台设备')
    expect(host.textContent).toContain('加入我的其他设备')
    expect(host.textContent).not.toContain('创建同步组')
    expect(host.querySelector('#sync-relay-url')).toBeNull()
  })

  it('explains how sync works below the two choices before any step begins', async () => {
    const { host } = await mount({ groupId: null, enabled: false, relayUrl: '' })
    const explainer = host.querySelector('.sync-explainer')!
    expect(explainer).not.toBeNull()
    expect(explainer.textContent).toContain('同步如何工作')
    const items = [...explainer.querySelectorAll('.sync-explainer-item')].map(
      (item) => item.textContent,
    )
    expect(items).toHaveLength(3)
    expect(items[0]).toContain('端到端加密')
    expect(items[1]).toContain('需要自建 HTTPS 中继服务器')
    expect(items[2]).toContain('设备凭据和插件信任')
    // Placed after the choice cards, so the onboarding decision stays first.
    const choice = host.querySelector('.sync-choice-grid')!
    expect(
      choice.compareDocumentPosition(explainer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('runs Route A 3-step linear flow: check then configure, start, then open invite dialog', async () => {
    const calls: SyncAction[] = []
    let failCheck = true
    const { host, state, run } = await mount(
      { groupId: null, enabled: false, relayUrl: '' },
      async (action) => {
        calls.push(action)
        if (action.type === 'check' && failCheck) {
          state.value = {
            ...state.value,
            phase: 'error',
            error: '无法连接公网中继，请检查中继地址和网络连接。',
          }
          return
        }
        state.value = { ...state.value, phase: 'idle', error: null }
        if (action.type === 'configure') {
          state.value = {
            ...state.value,
            relayUrl: action.relayUrl,
            hasAccessToken: Boolean(action.accessToken),
          }
        } else if (action.type === 'start') {
          state.value = { ...state.value, groupId: 'new-group-1', enabled: true }
        } else if (action.type === 'invite') {
          state.value = { ...state.value, invite: VALID_INVITE }
        }
      },
    )

    await clickContaining('这是我的第一台设备')
    expect(host.textContent).toContain('1 连接')
    expect(host.textContent).toContain('2 加密')
    expect(host.textContent).toContain('3 邀请')
    // Step 2 button is unreachable on step 1
    expect(host.textContent).not.toContain('开始同步')

    // Rejects invalid non-HTTPS URL inline without calling controller
    const urlInput = host.querySelector<HTMLInputElement>('#sync-relay-url')!
    await input(urlInput, 'http://relay.example.com')
    await click('检查并继续')
    expect(run).not.toHaveBeenCalled()
    expect(host.textContent).toContain('请输入有效的 HTTPS 服务器地址')

    // Failed check keeps user on step 1 with inline error and never calls configure
    await input(urlInput, 'https://relay.example.com')
    await clickContaining('服务器需要访问令牌')
    const tokenInput = host.querySelector<HTMLInputElement>('#sync-access-token')!
    await input(tokenInput, 'tok-123')
    await click('检查并继续')
    expect(calls).toEqual([
      { type: 'check', relayUrl: 'https://relay.example.com', accessToken: 'tok-123' },
    ])
    expect(host.textContent).toContain('无法连接同步服务器')
    expect(host.textContent).not.toContain('开始同步')

    // Successful check runs configure automatically and advances to step 2
    failCheck = false
    await click('检查并继续')
    expect(calls.slice(1)).toEqual([
      { type: 'check', relayUrl: 'https://relay.example.com', accessToken: 'tok-123' },
      { type: 'configure', relayUrl: 'https://relay.example.com', accessToken: 'tok-123' },
    ])
    expect(host.textContent).toContain('已连接服务器：relay.example.com')

    // Step 2: start advances to step 3 even though groupId/enabled became truthy
    await click('开始同步')
    expect(calls.at(-1)).toEqual({ type: 'start' })
    expect(host.textContent).toContain('已在这台设备开启加密同步')

    // Step 3: opens SyncInviteDialog and generates masked invite
    await click('添加另一台设备')
    expect(calls.at(-1)).toEqual({ type: 'invite' })
    expect(document.body.innerHTML).not.toContain('super-secret-group-key-never-expose')
    expect(document.body.textContent).toContain('邀请等同于你的同步钥匙')
  })

  it('runs Route B join flow with K7 masked input, clipboard paste, host-only preview, and auto-exchange', async () => {
    const calls: SyncAction[] = []
    clipboardRead.mockResolvedValueOnce(VALID_INVITE)
    const { host, state } = await mount(
      { groupId: null, enabled: false, relayUrl: '' },
      async (action) => {
        calls.push(action)
        if (action.type === 'join') {
          state.value = {
            ...state.value,
            groupId: 'group-secret-id',
            enabled: true,
            relayUrl: 'https://relay.example.com',
          }
        }
      },
    )

    await clickContaining('加入我的其他设备')
    // Never renders create or relay config fields in join route
    expect(host.querySelector('#sync-relay-url')).toBeNull()
    expect(host.textContent).not.toContain('开始同步')
    expect(host.textContent).not.toContain('创建同步组')

    // Masked by default (K7)
    const maskedInput = host.querySelector<HTMLInputElement>('#sync-join-invite')!
    expect(maskedInput.tagName).toBe('INPUT')
    expect(maskedInput.type).toBe('password')

    // Paste from clipboard populates masked input and renders ONLY server host preview
    await click('从剪贴板粘贴')
    expect(host.textContent).toContain('将连接到 relay.example.com')
    expect(host.textContent).not.toContain('super-secret-group-key-never-expose')
    expect(host.textContent).not.toContain('super-secret-bearer-token')

    // Toggle reveal / hide
    await click('显示')
    expect(host.querySelector<HTMLTextAreaElement>('#sync-join-invite')?.tagName).toBe('TEXTAREA')
    await click('隐藏')
    expect(host.querySelector<HTMLInputElement>('#sync-join-invite')?.type).toBe('password')

    // Join automatically runs exchange after join succeeds
    await click('加入并同步')
    expect(calls).toEqual([{ type: 'join', invite: VALID_INVITE }, { type: 'exchange' }])
  })

  it('guards joining in SyncSetupWizard when the library is already in a sync group', async () => {
    const runAction = vi.fn(async () => true)
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(SyncSetupWizard, {
      state: initial({ groupId: 'existing-group', enabled: true }),
      busy: false,
      unavailable: false,
      runAction,
    })
    app.mount(host)
    unmount = () => app.unmount()
    await flush()

    await clickContaining('加入我的其他设备', host)
    expect(host.textContent).toContain('高级 → 退出同步')
    expect(button('加入并同步', host).disabled).toBe(true)
    expect(host.querySelector<HTMLInputElement>('#sync-join-invite')?.disabled).toBe(true)
  })
})

describe('SyncSettings configured 5-section IA and actions', () => {
  it('renders 5-section IA, single state-driven CTA, auto-apply toggle, and no duplicate toasts', async () => {
    const pinia = createPinia()
    const notifications = useNotifications(pinia)
    const state = shallowRef(
      initial({
        outgoingCount: 2,
        lastSyncedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        autoApply: true,
      }),
    )
    const run = vi.fn(async (action: SyncAction) => {
      if (action.type === 'setAutoApply') {
        state.value = { ...state.value, autoApply: action.enabled }
      }
    })
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(SyncSettings).use(pinia)
    app.provide(syncUiKey, { state, run })
    app.mount(host)
    unmount = () => {
      app.unmount()
      disposePinia(pinia)
      setActivePinia(undefined)
    }
    await flush()

    // Status, outgoing, devices, server summary, advanced collapsed; no pending section or refresh button
    expect(host.textContent).toContain('已是最新')
    expect(host.textContent).toContain('2 项本地改动待上传')
    expect(host.textContent).toContain('这台设备（本机）')
    expect(host.textContent).toContain('另一台设备 · device-p')
    expect(host.textContent).toContain('relay.example.com · 未配置访问令牌')
    // Honest copy: auto-apply merges after a manual exchange; there is no background sync.
    expect(host.querySelector('.sync-auto-apply-caption')?.textContent).toContain(
      '同步仍需手动点击「立即同步」',
    )
    // Configured pages do not repeat the onboarding explainer.
    expect(host.querySelector('.sync-explainer')).toBeNull()
    expect(host.textContent).not.toContain('刷新状态')
    expect(host.textContent).not.toContain('待处理')
    // No permanent blocked helper text when unblocked
    expect(host.textContent).not.toContain('复习、阅读或编辑进行中时不能合入')
    expect(button('立即同步').disabled).toBe(false)

    // Message / error changes must NOT double-fire component-local toasts (moved to useSyncFeedback)
    state.value = { ...state.value, message: '收到 3 项更新' }
    await flush()
    state.value = {
      ...state.value,
      phase: 'error',
      error: '连接中继超时，请检查网络或中继状态后重试。',
    }
    await flush()
    expect(notifications.notifications.value).toHaveLength(0)
    // Error state switches primary CTA to 重试 and shows friendly inline notice
    expect(button('重试').disabled).toBe(false)
    expect(host.textContent).toContain('连接同步服务器超时')

    // Clear error and test auto-apply switch
    state.value = { ...state.value, phase: 'idle', error: null }
    await flush()
    const autoApplySwitch = host.querySelector<HTMLButtonElement>('#sync-auto-apply')!
    expect(autoApplySwitch).not.toBeNull()
    autoApplySwitch.click()
    await flush()
    expect(run).toHaveBeenLastCalledWith({ type: 'setAutoApply', enabled: false })
    expect(state.value.autoApply).toBe(false)

    // Paused state switches CTA to 恢复同步
    state.value = { ...state.value, paused: true }
    await flush()
    await click('恢复同步')
    expect(run).toHaveBeenLastCalledWith({ type: 'resume' })

    // Pending conflict-free updates with previewSummary
    state.value = {
      ...state.value,
      paused: false,
      pending: 3,
      previewSummary: {
        total: 13,
        cards: 3,
        notes: 0,
        reviews: 9,
        sources: 1,
        decks: 0,
        plugins: 0,
        other: 0,
      },
    }
    await flush()
    expect(host.textContent).toContain('待处理')
    expect(host.textContent).toContain('3 张卡片 · 9 次评分 · 1 份材料')
    await click('合入 13 项更新')
    expect(run).toHaveBeenLastCalledWith({ type: 'apply' })

    // Blocked state shows warning notice ONLY when blockedReason is set, with disabled CTA
    state.value = {
      ...state.value,
      blockedReason: '请先结束当前复习，再合入同步更新。',
      autoApplyPending: true,
    }
    await flush()
    expect(host.textContent).toContain('请先结束当前复习，再合入同步更新。')
    expect(host.textContent).toContain('已排队：当前活动结束后将自动合入。')
    expect(button('复习/编辑结束后可合入').disabled).toBe(true)

    // Busy stage progress + cancellation
    state.value = {
      ...state.value,
      blockedReason: null,
      phase: 'busy',
      stage: 'uploading-attachments',
      progress: { done: 3, total: 12 },
    }
    await flush()
    expect(host.textContent).toContain('正在上传附件 (3/12)')
    await click('取消')
    expect(run).toHaveBeenLastCalledWith({ type: 'cancel' })
  })

  it('never starts a network action or exposes an invitation on mount, and clears invite on close and unmount', async () => {
    const { host, run } = await mount({ invite: VALID_INVITE })
    expect(run).not.toHaveBeenCalled()
    expect(clipboardWrite).not.toHaveBeenCalled()
    expect(host.innerHTML).not.toContain('super-secret-group-key-never-expose')

    await clickContaining('添加另一台设备')
    expect(document.body.innerHTML).not.toContain('super-secret-group-key-never-expose')
    await click('显示邀请')
    expect(document.querySelector<HTMLTextAreaElement>('#sync-invite-preview')?.value).toBe(
      VALID_INVITE,
    )
    await click('隐藏邀请')
    expect(document.querySelector('#sync-invite-preview')).toBeNull()
    await click('复制邀请')
    expect(clipboardWrite).toHaveBeenCalledExactlyOnceWith(VALID_INVITE)
    expect(document.body.textContent).toContain('邀请已复制。')

    await click('关闭')
    expect(run).toHaveBeenCalledWith({ type: 'clearInvite' })

    unmount?.()
    unmount = undefined
    expect(run).toHaveBeenCalledWith({ type: 'clearInvite' })
  })

  it('updates server configuration via modal with check-then-configure and supports clearing access token', async () => {
    const calls: SyncAction[] = []
    const { run } = await mount({ hasAccessToken: true }, async (action) => {
      calls.push(action)
    })

    await click('更改')
    const urlInput = document.querySelector<HTMLInputElement>('#sync-relay-url')!
    await input(urlInput, 'http://relay.example.com')
    await click('检查并保存')
    expect(run).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请输入有效的 HTTPS 服务器地址')

    await input(urlInput, 'https://sync.example.org')
    const clearCheckbox = document.querySelector<HTMLButtonElement>('#sync-clear-token')!
    clearCheckbox.click()
    await flush()
    await click('检查并保存')
    expect(calls).toEqual([
      { type: 'check', relayUrl: 'https://sync.example.org', clearAccessToken: true },
      { type: 'configure', relayUrl: 'https://sync.example.org', clearAccessToken: true },
    ])
  })

  it('logs diagnostics to sync channel inside Advanced and opens log panel cleanly', async () => {
    const pinia = createPinia()
    const logs = useLogs(pinia)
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
        if (action.type === 'diagnostics') {
          state.value = {
            ...state.value,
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
    await flush()

    await click('高级')
    expect(host.textContent).toContain('诊断仅包含协议版本、配置状态与错误分类')
    expect(host.textContent).toContain('device-this-1234')
    expect(host.textContent).toContain('group-this-5678')
    await click('运行诊断')
    expect(host.textContent).toContain('同步服务器')
    expect(host.textContent).not.toContain('"relayConfigured"')
    expect(logs.entries.value).toHaveLength(1)
    expect(logs.entries.value[0]!.channel).toBe('sync')
    expect(logs.entries.value[0]!.raw).toContain('"relayConfigured": true')

    await click('在日志面板查看')
    expect(logs.open.value).toBe(true)
    expect(logs.selectedId.value).toBe(logs.entries.value[0]!.id)
  })

  it('places Leave Sync in Advanced danger zone and warns prominently when pending > 0', async () => {
    const { run } = await mount({ pending: 5 })
    await click('高级')
    const leaveBtn = button('退出同步')
    expect(leaveBtn.dataset.variant).toBe('danger')
    leaveBtn.click()
    await flush()

    expect(run).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(
      '保留：本地卡片、笔记、学习材料、评分历史与插件数据',
    )
    expect(document.body.textContent).toContain(
      '还有 5 项来自其他设备的更新尚未合入，退出后将不再合入。',
    )
    expect(button('先查看并合入').disabled).toBe(false)

    await click('确认退出同步')
    expect(run).toHaveBeenLastCalledWith({ type: 'leave' })
  })

  it('ignores late rejected promises and resets state on workspace change without leaking error text', async () => {
    let reject!: (reason: Error) => void
    const { host, state } = await mount(
      {},
      () =>
        new Promise((_resolve, fail) => {
          reject = fail
        }),
    )
    await click('立即同步')
    state.value = initial({ groupId: 'next-group', deviceId: 'next-device' })
    await flush()
    reject(new Error('private-bearer-token-leak'))
    await flush()
    expect(host.textContent).not.toContain('private-bearer-token-leak')
    expect(host.textContent).not.toContain('同步操作未完成')
  })
})

describe('SyncConflictReview (record-grouped, editable, safe rendering, structural conflicts)', () => {
  it('groups fields by record, keeps resolved items visible & editable, renders safe diffs, and opens on global event', async () => {
    const { state, run } = await mount(
      {
        pending: 2,
        conflicts: [
          {
            id: 'c-front',
            store: 'notes',
            recordId: 'note-bio-1',
            label: '光合作用的产物是？',
            fields: ['front'],
            kind: 'content',
            resolvable: true,
            base: '葡萄糖和氧',
            local: '葡萄糖和氧气',
            remote: '葡萄糖和 O₂',
            choice: null,
            remoteDeviceId: 'peer-ab129999',
            localUpdatedAt: new Date(Date.now() - 3600_000).toISOString(),
            remoteUpdatedAt: new Date(Date.now() - 1800_000).toISOString(),
          },
          {
            id: 'c-back',
            store: 'notes',
            recordId: 'note-bio-1',
            label: '光合作用的产物是？',
            fields: ['back'],
            kind: 'content',
            resolvable: true,
            local: '**安全答案** <script>window.__xss=1</script>',
            remote: '另一台答案',
            choice: null,
            remoteDeviceId: 'peer-ab129999',
          },
        ],
        unresolvedConflictCount: 2,
      },
      async (action) => {
        if (action.type === 'resolve') {
          const next = state.value.conflicts.map((item) =>
            item.id === action.id ? { ...item, choice: action.choice } : item,
          )
          const unresolved = next.filter((item) => !item.choice).length
          state.value = {
            ...state.value,
            conflicts: next,
            unresolvedConflictCount: unresolved,
            preview: unresolved === 0 ? { changes: 2, events: 2 } : null,
          }
        } else if (action.type === 'resetChoices') {
          const next = state.value.conflicts.map((item) => ({ ...item, choice: null }))
          state.value = {
            ...state.value,
            conflicts: next,
            unresolvedConflictCount: next.length,
            preview: null,
          }
        }
      },
    )

    // Opens via topbar attention event
    window.dispatchEvent(new CustomEvent('repeaty:open-sync-conflicts'))
    await flush()

    expect(document.body.textContent).toContain('处理同步冲突 · 已选 0/2')
    // Grouped into 1 record entry in sidebar
    const navItems = document.querySelectorAll('.sync-conflict-nav-item')
    expect(navItems).toHaveLength(1)
    expect(document.body.textContent).toContain('另一台设备 · peer-ab1')
    // Diff against base uses ins/del markers
    expect(document.querySelectorAll('.sync-diff-add').length).toBeGreaterThan(0)
    // Unsafe script tag sanitized out of markdown preview
    expect(document.querySelector('script')).toBeNull()
    expect(document.body.textContent).toContain('安全答案')
    // Raw JSON hidden inside collapsed Technical Details
    expect(document.body.textContent).not.toContain('"remoteDeviceId"')

    // Apply button disabled until all resolved
    expect(button('合入 2 项更新').disabled).toBe(true)

    // Per-record quick batch action resolves both fields
    await click('整条用另一台')
    expect(run).toHaveBeenCalledWith({ type: 'resolve', id: 'c-front', choice: 'remote' })
    expect(run).toHaveBeenCalledWith({ type: 'resolve', id: 'c-back', choice: 'remote' })

    // Resolved record stays visible in sidebar with ✓ and 已选：另一台设备 (P0-S3)
    expect(document.body.textContent).toContain('处理同步冲突 · 已选 2/2')
    expect(document.body.textContent).toContain('已选：另一台设备')
    expect(button('合入 2 项更新').disabled).toBe(false)

    // User can change choice on an already-resolved field at any time
    const localRadios = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].filter(
      (el) => el.textContent?.includes('这台设备'),
    )
    localRadios[0]!.click()
    await flush()
    expect(run).toHaveBeenLastCalledWith({ type: 'resolve', id: 'c-front', choice: 'local' })

    // Persistent Reset All Choices in footer
    await click('重置所有选择')
    expect(run).toHaveBeenLastCalledWith({ type: 'resetChoices' })
    expect(document.body.textContent).toContain('处理同步冲突 · 已选 0/2')
  })

  it('humanizes schedule conflicts and delete-edit conflicts while hiding raw JSON', async () => {
    await mount({
      pending: 2,
      conflicts: [
        {
          id: 'c-sched',
          store: 'cards',
          recordId: 'card-1',
          label: 'FSRS 调度卡片',
          fields: ['schedule'],
          kind: 'schedule',
          resolvable: true,
          local: {
            due: new Date(Date.now() + 3 * 86_400_000).toISOString(),
            scheduled_days: 7,
            reps: 5,
            lapses: 1,
          },
          remote: {
            due: new Date(Date.now() + 86_400_000).toISOString(),
            scheduled_days: 2,
            reps: 6,
            lapses: 2,
          },
          choice: null,
        },
        {
          id: 'c-del',
          store: 'notes',
          recordId: 'note-2',
          label: '已删除笔记',
          fields: [],
          kind: 'delete-edit',
          resolvable: true,
          local: { front: '保留的笔记问题', back: '答案' },
          remote: null,
          choice: null,
        },
      ],
      unresolvedConflictCount: 2,
    })

    await click('处理 2 处冲突')
    expect(document.body.textContent).toContain('两边的评分历史都会保留，这里只决定之后的安排。')
    expect(document.body.textContent).toContain('复习间隔')
    expect(document.body.textContent).toContain('复习次数')
    expect(document.body.textContent).toContain('遗忘次数')
    expect(document.body.textContent).not.toContain('"scheduled_days"')

    // Switch to delete-edit conflict record in sidebar
    const navItems = document.querySelectorAll<HTMLButtonElement>('.sync-conflict-nav-item')
    navItems[1]!.click()
    await flush()
    expect(document.body.textContent).toContain('另一台设备删除了这条记录')
    expect(document.body.textContent).toContain('保留的笔记问题')
  })

  it('renders structural conflicts in plain language with affected records, 3 steps, log entry, and hidden fingerprints', async () => {
    const pinia = createPinia()
    const logs = useLogs(pinia)
    const state = shallowRef(
      initial({
        pending: 1,
        conflicts: [
          {
            id: 'struct-1',
            store: 'library',
            recordId: '',
            label: '关联记录存在冲突',
            fields: [],
            kind: 'structure',
            resolvable: false,
            local: { eventIds: ['other:1'], state: 'sha256-deadbeef123456' },
            remote: { state: 'sha256-cafebabe654321' },
            affectedRecords: [
              { store: 'cards', recordId: 'card-orphan-1', reason: '练习对应的卡片不存在' },
            ],
          },
        ],
        unresolvedConflictCount: 1,
      }),
    )
    const run = vi.fn(async () => {})
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp(SyncSettings).use(pinia)
    app.provide(syncUiKey, { state, run })
    app.mount(host)
    unmount = () => {
      app.unmount()
      disposePinia(pinia)
      setActivePinia(undefined)
    }
    await flush()

    await click('处理 1 处冲突')
    expect(document.body.textContent).toContain('这批更新暂时无法合入')
    expect(document.body.textContent).toContain('受影响的记录（1）')
    expect(document.body.textContent).toContain('练习对应的卡片不存在')
    expect(document.body.textContent).toContain('先在另一台设备上同步一次')
    expect(document.body.textContent).toContain('导出诊断到日志')
    // Fingerprints must NOT be dumped by default
    expect(document.body.textContent).not.toContain('sha256-deadbeef123456')
    // Structural details logged to sync log channel
    expect(logs.entries.value.some((entry) => entry.channel === 'sync')).toBe(true)
    // Apply disabled on structural conflict; Reset All Choices works
    expect(button('合入 1 项更新').disabled).toBe(true)
    await click('重置所有选择')
    expect(run).toHaveBeenLastCalledWith({ type: 'resetChoices' })
  })

  it('keeps SyncConflictReview open with inline notice on K4 drift and closes only after apply clears preview and conflicts', async () => {
    let applyCount = 0
    const { state } = await mount(
      {
        pending: 1,
        preview: { changes: 1, events: 1 },
        previewSummary: {
          total: 1,
          cards: 0,
          notes: 1,
          reviews: 0,
          sources: 0,
          decks: 0,
          plugins: 0,
          other: 0,
        },
        conflicts: [
          {
            id: 'c-k4',
            store: 'notes',
            recordId: 'note-k4',
            label: 'K4 漂移测试卡片',
            fields: ['front'],
            kind: 'content',
            resolvable: true,
            base: '原题干',
            local: '本机题干',
            remote: '另一台题干',
            choice: 'remote',
          },
        ],
        unresolvedConflictCount: 0,
      },
      async (action) => {
        if (action.type !== 'apply') return
        applyCount++
        if (applyCount === 1) {
          // Simulate controller K4 drift: rebuilds preview preserving choices without setting phase: 'error'.
          state.value = {
            ...state.value,
            phase: 'idle',
            message: '学习库刚有变化，已重新核对',
          }
          return
        }
        state.value = {
          ...state.value,
          phase: 'idle',
          pending: 0,
          preview: null,
          previewSummary: null,
          conflicts: [],
          unresolvedConflictCount: 0,
          message: '已合入 1 项更新',
        }
      },
    )

    // Open conflict modal from pending section
    await click('处理')
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('处理同步冲突 · 已选 1/1')

    // First apply hits K4 drift: modal stays open, preserves choice, and shows inline re-check notice
    await click('合入 1 项更新', dialog)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      '学习库刚有变化，已重新核对',
    )
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('已选：另一台设备')

    // Second apply succeeds and clears preview/conflicts: modal closes
    await click('合入 1 项更新', document.querySelector('[role="dialog"]')!)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('renders full un-truncated card preview for schedule conflicts and supports toggling diff/rendered preview for text conflicts', async () => {
    const longAnswer = `完整答案开头：${'线性系统最小实现步骤说明。'.repeat(25)}完整答案结尾标记`
    const { state } = await mount({
      pending: 2,
      preview: { changes: 2, events: 1 },
      conflicts: [
        {
          id: 'c-sched-preview',
          store: 'cards',
          recordId: 'card-math-1',
          label: 'LTI 系统的传递函数矩阵 $G(s)$ 公式是什么？…',
          fields: ['schedule'],
          kind: 'schedule',
          resolvable: true,
          base: { due: '2026-12-10T08:00:00.000Z', reps: 1, lapses: 0 },
          local: { due: '2026-12-15T08:00:00.000Z', reps: 2, lapses: 0, scheduled_days: 5 },
          remote: { due: '2026-12-20T08:00:00.000Z', reps: 3, lapses: 0, scheduled_days: 10 },
          choice: null,
          contextPreview: {
            kind: 'card',
            front: 'LTI 系统的传递函数矩阵 $G(s)$ 公式是什么？',
            back: longAnswer,
            format: 'markdown',
            type: 'basic',
            deckName: '线性系统理论',
            tags: ['控制'],
          },
        },
        {
          id: 'c-front-toggle',
          store: 'notes',
          recordId: 'note-md-1',
          label: '重点概念',
          fields: ['front'],
          kind: 'content',
          resolvable: true,
          format: 'markdown',
          base: '原始内容',
          local: '**本地加粗** 完整题目内容',
          remote: '**远端加粗** 完整题目内容',
          choice: null,
          localPreview: {
            kind: 'note',
            front: '**本地加粗** 完整题目内容',
            back: '本地背面答案',
            format: 'markdown',
            type: 'basic',
          },
          remotePreview: {
            kind: 'note',
            front: '**远端加粗** 完整题目内容',
            back: '远端背面答案',
            format: 'markdown',
            type: 'basic',
          },
        },
      ],
      unresolvedConflictCount: 2,
    })

    await click('处理')
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog).not.toBeNull()

    // Schedule conflict shows full rendered card preview (front + un-truncated back + deck name) open by default
    expect(dialog.textContent).toContain('卡片预览')
    expect(dialog.textContent).toContain('线性系统理论')
    expect(dialog.textContent).toContain('完整答案结尾标记')
    expect(dialog.querySelector('.sync-card-preview .katex')).not.toBeNull()

    // Switch to text conflict record and toggle between diff and rendered Markdown preview
    const noteNav = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>('.sync-conflict-nav-item'),
    ).find((btn) => btn.textContent?.includes('重点概念'))!
    noteNav.click()
    await flush()

    expect(dialog.querySelectorAll('.sync-diff-add').length).toBeGreaterThan(0)
    await click('渲染预览', dialog)
    expect(dialog.querySelectorAll('.sync-conflict-markdown strong').length).toBeGreaterThanOrEqual(
      2,
    )
    expect(dialog.textContent).toContain('本地加粗')
    expect(dialog.textContent).toContain('远端加粗')

    // Whole-record delete-edit preview must not truncate at 240 characters
    state.value = {
      ...state.value,
      conflicts: [
        {
          id: 'c-delete-long',
          store: 'notes',
          recordId: 'note-del-1',
          label: '删除冲突长卡',
          fields: [],
          kind: 'delete-edit',
          resolvable: true,
          base: { front: '旧题面', back: '旧答案' },
          local: null,
          remote: { front: '新题面', back: longAnswer, format: 'markdown', type: 'basic' },
          remotePreview: {
            kind: 'note',
            front: '新题面',
            back: longAnswer,
            format: 'markdown',
            type: 'basic',
          },
          choice: null,
        },
      ],
      unresolvedConflictCount: 1,
    }
    await flush()
    expect(dialog.textContent).toContain('完整答案结尾标记')
  })
})

describe('English catalog coverage for Sync UI', () => {
  it('renders both unconfigured wizard and configured dashboard in English with zero Chinese characters', async () => {
    setLocale('en')
    const { host, state } = await mount({
      groupId: null,
      enabled: false,
      relayUrl: '',
    })
    expect(host.textContent).toContain('Sync your library across devices')
    expect(host.textContent).toContain('This is my first device')
    expect(host.textContent).toContain('Join my other devices')
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    state.value = initial({ hasAccessToken: true })
    await flush()
    expect(host.textContent).toContain('Device sync')
    expect(host.textContent).toContain('Sync now')
    expect(host.textContent).toContain('Auto-apply when conflict-free')
    expect(host.textContent).toContain('Devices in this sync')
    expect(host.textContent).toContain('Sync server')
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
