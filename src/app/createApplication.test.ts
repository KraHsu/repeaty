// @vitest-environment happy-dom
import { createPinia, disposePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, shallowRef, type ShallowRef } from 'vue'
import { useNotifications } from '../notifications'
import { useLibraryStore } from '../stores/library'
import { emptySyncUiState, type DeviceSyncController } from '../sync/controller'
import SyncSettings from '../sync/SyncSettings.vue'
import type { SyncUiState } from '../sync/ui'
import {
  createApplication,
  resolveSyncBlockedReason,
  useOptionalShellBridge,
  type ShellBridge,
} from './createApplication'

interface MockSyncController extends DeviceSyncController {
  state: ShallowRef<SyncUiState>
}

const mocks = vi.hoisted(() => ({
  workspacePendingCount: { value: 0 },
  workspaceDetectionError: { value: false },
  syncController: undefined as MockSyncController | undefined,
}))

vi.mock('../edition', () => ({ desktopEdition: true }))
vi.mock('@repeaty-platform', async () => {
  const { ref } = await import('vue')
  mocks.workspacePendingCount = ref(0)
  mocks.workspaceDetectionError = ref(false)
  return {
    workspacePendingCount: mocks.workspacePendingCount,
    workspaceDetectionError: mocks.workspaceDetectionError,
    createDeviceSync: vi.fn(async () => {
      const controller: MockSyncController = {
        state: shallowRef({ ...emptySyncUiState(), available: true, enabled: true }),
        run: vi.fn(async () => {}),
        refresh: vi.fn(async () => {}),
        dispose: vi.fn(async () => {}),
        setAutoApply: vi.fn(),
        flushAutoApplyIfReady: vi.fn(async () => true),
      }
      mocks.syncController = controller
      return controller
    }),
    connectLearningReader: vi.fn(async () => () => {}),
    connectWorkspaceMonitor: vi.fn(async () => () => {}),
    connectAutomaticBackups: vi.fn(async () => () => {}),
    connectWindowCloseGuard: vi.fn(async () => () => {}),
    connectWorkspaceLeaveGuard: vi.fn(() => () => {}),
    createExportFile: undefined,
    WorkspaceBrowser: {},
    createWorkspaceRepository: vi.fn(),
  }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  mocks.workspacePendingCount.value = 0
  mocks.workspaceDetectionError.value = false
  mocks.syncController = undefined
  vi.restoreAllMocks()
})

describe('resolveSyncBlockedReason (K6)', () => {
  const idle = {
    ready: true,
    busy: false,
    desktopEdition: true,
    inReview: false,
    inMixed: false,
    hasModal: false,
    sourceLocked: false,
    sourceStudying: false,
    hasMixedReader: false,
  }

  it('allows sync apply while browsing Sources when neither locked nor studying', () => {
    expect(resolveSyncBlockedReason(idle)).toBeNull()
  })

  it('blocks sync apply when Sources has unsaved editing (locked) or an active reading session (studying)', () => {
    expect(resolveSyncBlockedReason({ ...idle, sourceLocked: true })).toBe(
      '请先结束阅读或编辑，再合入同步更新。',
    )
    expect(resolveSyncBlockedReason({ ...idle, sourceStudying: true })).toBe(
      '请先结束阅读或编辑，再合入同步更新。',
    )
  })

  it('keeps review, mixed, modal, busy, and unready sync guards intact', () => {
    expect(resolveSyncBlockedReason({ ...idle, ready: false })).toBe('请先打开桌面工作目录。')
    expect(resolveSyncBlockedReason({ ...idle, ready: false, desktopEdition: false })).toBe(
      '学习库尚未准备好。',
    )
    expect(resolveSyncBlockedReason({ ...idle, busy: true })).toBe('学习库正在保存，请稍后再合入。')
    expect(resolveSyncBlockedReason({ ...idle, inReview: true })).toBe(
      '请先结束当前复习，再合入同步更新。',
    )
    expect(resolveSyncBlockedReason({ ...idle, inMixed: true })).toBe(
      '请先结束当前复习，再合入同步更新。',
    )
    expect(resolveSyncBlockedReason({ ...idle, hasModal: true })).toBe(
      '请先结束阅读或编辑，再合入同步更新。',
    )
    expect(resolveSyncBlockedReason({ ...idle, hasMixedReader: true })).toBe(
      '请先结束阅读或编辑，再合入同步更新。',
    )
  })
})

describe('createApplication shell integration', () => {
  function mountApplication() {
    const pinia = createPinia()
    let application!: ReturnType<typeof createApplication>
    let bridge: ShellBridge | undefined
    const Child = {
      setup() {
        bridge = useOptionalShellBridge()
        return () => h('div')
      },
    }
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({
      setup() {
        application = createApplication()
        return () => h(Child)
      },
    }).use(pinia)
    app.mount(host)
    cleanups.push(() => {
      app.unmount()
      disposePinia(pinia)
      host.remove()
    })
    return { application, bridge: bridge!, libraryStore: useLibraryStore(pinia) }
  }

  it('checks activeSource.locked / studying instead of activeSource presence and builds unified attention items', async () => {
    const { application, bridge, libraryStore } = mountApplication()
    // Simulate a mounted Sources panel that is simply browsing (not locked, not studying).
    libraryStore.ready = true
    libraryStore.scope = 'local:ws:1'
    await nextTick()
    for (let i = 0; i < 6; i++) await Promise.resolve()

    const sourceRef = { locked: ref(false), studying: ref(false) }
    ;(application.activeSource as { value: unknown }).value = {
      get locked() {
        return sourceRef.locked.value
      },
      get studying() {
        return sourceRef.studying.value
      },
      leaveSession: vi.fn(async () => true),
    }
    await nextTick()
    expect(application.syncBlockedReason.value).toBeNull()

    sourceRef.locked.value = true
    await nextTick()
    expect(application.syncBlockedReason.value).toBe('请先结束阅读或编辑，再合入同步更新。')

    sourceRef.locked.value = false
    sourceRef.studying.value = true
    await nextTick()
    expect(application.syncBlockedReason.value).toBe('请先结束阅读或编辑，再合入同步更新。')

    sourceRef.studying.value = false
    await nextTick()
    expect(application.syncBlockedReason.value).toBeNull()

    // Idle with 0 issues: attention is hidden.
    expect(application.attention.value.visible).toBe(false)

    // Combine external file changes, pending sync updates, and automatic backup failure.
    mocks.workspacePendingCount.value = 3
    mocks.syncController!.state.value = {
      ...mocks.syncController!.state.value,
      pending: 5,
    }
    bridge.updateDesktopShell({
      workspace: { id: 'ws-1', name: '日语复习库', path: '/notes/jp' },
      recent: [],
      autoBackupError: '磁盘空间不足',
    })
    await nextTick()

    expect(application.activeLibraryName.value).toBe('日语复习库')
    expect(application.attention.value.visible).toBe(true)
    expect(application.attention.value.count).toBe(3)
    expect(application.attention.value.tone).toBe('warning')
    expect(application.attention.value.items.map((item) => item.kind)).toEqual([
      'workspace',
      'sync-pending',
      'backup-error',
    ])
    expect(application.attention.value.mobileBadgeCount).toBe(9)

    // Clicking the workspace item increments focusPendingToken and navigates to workspace.
    const workspaceItem = application.attention.value.items[0]!
    expect(application.workspaceFocusPendingToken.value).toBe(0)
    await workspaceItem.action()
    expect(application.tab.value).toBe('workspace')
    expect(application.workspaceFocusPendingToken.value).toBe(1)
    expect(application.pageTitle.value).toBe('学习库')

    // Conflict deep-link navigates to workspace.sync and dispatches repeaty:open-sync-conflicts after nextTick.
    const conflictListener = vi.fn()
    window.addEventListener('repeaty:open-sync-conflicts', conflictListener)
    cleanups.push(() => window.removeEventListener('repeaty:open-sync-conflicts', conflictListener))

    await application.openSyncSettings({ openConflicts: true })
    expect(application.tab.value).toBe('settings')
    expect(application.settingsCategory.value).toBe('workspace.sync')
    await nextTick()
    expect(application.workspaceFocusPendingToken.value).toBe(0)
    expect(conflictListener).toHaveBeenCalledOnce()

    // Backup item navigates to Backup & recovery.
    await application.attention.value.items[2]!.action()
    expect(application.tab.value).toBe('data')
    expect(application.pageTitle.value).toBe('备份与恢复')
  })

  it('opens SyncConflictReview when SyncSettings mounts asynchronously after attention or toast handoff, and cancels stale intents', async () => {
    const pinia = createPinia()
    let application!: ReturnType<typeof createApplication>
    let bridge: ShellBridge | undefined
    const syncSettingsMounted = ref(false)

    const Host = {
      setup() {
        bridge = useOptionalShellBridge()
        return () => (syncSettingsMounted.value ? h(SyncSettings) : h('div'))
      },
    }

    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({
      setup() {
        application = createApplication()
        return () => h(Host)
      },
    }).use(pinia)
    app.mount(host)
    cleanups.push(() => {
      app.unmount()
      disposePinia(pinia)
      host.remove()
    })

    const libraryStore = useLibraryStore(pinia)
    const notifications = useNotifications(pinia)
    libraryStore.ready = true
    libraryStore.scope = 'local:ws:sync-e2e'
    await nextTick()
    for (let i = 0; i < 6; i++) await Promise.resolve()

    mocks.syncController!.state.value = {
      ...mocks.syncController!.state.value,
      available: true,
      enabled: true,
      deviceId: 'dev-local-1',
      groupId: 'grp-sync-1',
      relayUrl: 'https://relay.example.com',
      pending: 1,
      conflicts: [
        {
          id: 'conflict-1',
          store: 'notes',
          recordId: 'note-1',
          label: '同步冲突卡片',
          fields: ['front'],
          kind: 'content',
          resolvable: true,
          base: '原题干',
          local: '本机题干',
          remote: '另一台题干',
          choice: null,
          remoteDeviceId: 'peer-223344',
        },
      ],
      unresolvedConflictCount: 1,
      message: '发现 1 处冲突',
    }
    await nextTick()

    // 1. Attention Center conflict item navigates to workspace.sync and fires event BEFORE SyncSettings mounts.
    const conflictItem = application.attention.value.items.find(
      (item) => item.kind === 'sync-conflict',
    )
    expect(conflictItem).toBeDefined()
    await conflictItem!.action()
    expect(application.tab.value).toBe('settings')
    expect(application.settingsCategory.value).toBe('workspace.sync')
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // 2. Async SyncSettings chunk now finishes loading & mounts after the window event already fired.
    syncSettingsMounted.value = true
    await nextTick()
    await nextTick()
    expect(document.body.textContent).toContain('处理同步冲突 · 已选 0/1')

    // 3. Close the modal, then verify toast action re-opens it when SyncSettings is already mounted.
    const closeBtn = document.querySelector<HTMLButtonElement>('[aria-label="关闭弹窗"]')
    expect(closeBtn).not.toBeNull()
    closeBtn!.click()
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    const conflictToast = notifications.notifications.value.find(
      (entry) => entry.title === '同步冲突',
    )
    expect(conflictToast?.action?.label).toBe('去处理')
    conflictToast!.action!.run()
    await nextTick()
    await nextTick()
    expect(document.body.textContent).toContain('处理同步冲突 · 已选 0/1')

    // 4. Stale handoff cancelled when leaving settings tab or clearing category before mount.
    syncSettingsMounted.value = false
    await nextTick()
    await application.openSyncSettings({ openConflicts: true })
    await application.navigate('overview')
    await nextTick()
    expect(bridge!.consumePendingSyncConflicts?.()).toBe(false)

    await application.openSyncSettings({ openConflicts: true })
    bridge!.clearPendingSyncConflicts?.()
    syncSettingsMounted.value = true
    await nextTick()
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // 5. Stale handoff cancelled on workspace scope change before mount.
    syncSettingsMounted.value = false
    await nextTick()
    await application.openSyncSettings({ openConflicts: true })
    libraryStore.scope = 'local:ws:other'
    await nextTick()
    expect(bridge!.consumePendingSyncConflicts?.()).toBe(false)
  })
})
