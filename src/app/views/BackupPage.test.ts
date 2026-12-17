// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, shallowRef } from 'vue'
import BackupPage from './BackupPage.vue'
import BackupDialogs from './BackupDialogs.vue'
import { setLocale } from '../../i18n'
import { en } from '../../i18n/en'
import { recoveryMessages } from '../../i18n/recovery'
import { attachmentMessages } from '../../i18n/attachments'
import { DEFAULT_CHECKPOINT_POLICY, type BackupSummary } from '../../core/checkpoints'
import { resetDetachedBackupView, useBackupView } from './backup/backup-view-store'

const state = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
  desktopEdition: false,
  withWorkspaceTools: false,
}))

vi.mock('../context', () => ({ useApplication: () => state.application }))
vi.mock('../../edition', () => ({
  get desktopEdition() {
    return state.desktopEdition
  },
}))
vi.mock('@repeaty-platform', () => {
  // Stands in for the desktop WorkspaceRecovery, which renders one part per `view`.
  const MockWorkspaceBackupTools = defineComponent({
    name: 'MockWorkspaceBackupTools',
    props: { view: { type: String, default: 'full' } },
    setup(props) {
      return () =>
        props.view === 'overview'
          ? h('li', { class: 'bk-row mock-full-row' }, [
              h('span', '完整备份'),
              h('button', { type: 'button', 'data-variant': 'primary' }, '立即备份'),
            ])
          : h('div', { class: `mock-recovery-${props.view}` }, props.view)
    },
  })
  return {
    get WorkspaceBackupTools() {
      return state.withWorkspaceTools ? MockWorkspaceBackupTools : undefined
    },
  }
})

const cleanups: (() => void)[] = []
beforeEach(() => {
  setLocale('zh-CN')
  resetDetachedBackupView()
})
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function snapshot(overrides: Partial<BackupSummary> = {}): BackupSummary {
  return {
    id: 'snap-1',
    createdAt: '2026-10-29T08:00:00Z',
    revision: 3,
    reason: '手动快照',
    cards: 1,
    notes: 1,
    sources: 0,
    kind: 'manual',
    label: null,
    note: null,
    pinned: false,
    estimatedPinnedBytes: 0,
    ...overrides,
  }
}

function createMockApp(options: { snapshots?: BackupSummary[]; updateReady?: boolean } = {}) {
  const exportData = vi.fn()
  const openSnapshot = vi.fn()
  const importData = vi.fn()
  const restoreSnapshot = vi.fn()
  const restoreBackup = vi.fn()
  const applyUpdate = vi.fn()
  const createSnapshot = vi.fn(async () => true)
  const modal = ref<string | null>(null)
  const snapshots = options.snapshots ?? []
  const workspace = {
    scope: shallowRef('scope-a'),
    backupNow: vi.fn(),
    listCheckpoints: vi.fn(async () => ({
      checkpoints: snapshots,
      totalHistoryBytes: 2048,
      policy: DEFAULT_CHECKPOINT_POLICY,
    })),
    diffCheckpoint: vi.fn(async () => ({
      snapshotCounts: { decks: 1, notes: 1, cards: 1, sources: 0, reviews: 0 },
      currentCounts: { decks: 1, notes: 2, cards: 2, sources: 0, reviews: 1 },
      addedNotes: [],
      removedNotes: [],
      modifiedNotes: [],
      totalChanged: 1,
      addedCount: 1,
      removedCount: 0,
      modifiedCount: 0,
    })),
    updateCheckpoint: vi.fn(),
    deleteCheckpoints: vi.fn(),
    pruneCheckpoints: vi.fn(async () => ({ ids: [], deleted: 0, freedBytes: 0, dryRun: true })),
    setCheckpointPolicy: vi.fn(async (policy: unknown) => policy),
    getStorageBreakdown: vi.fn(async () => ({
      dbBytes: 4096,
      historyBytes: 1024,
      retiredBytes: 0,
      attachmentsBytes: 512,
      trashBytes: 0,
    })),
  }
  state.application = {
    workspace,
    library: ref({
      decks: [{ id: 'd1', name: 'Deck 1' }],
      notes: [{ id: 'n1' }, { id: 'n2' }],
      cards: [{ id: 'c1' }, { id: 'c2' }],
      reviews: [{ id: 'r1' }],
      sources: [],
    }),
    busy: ref(false),
    backups: ref(snapshots),
    backupError: ref(''),
    now: ref(new Date('2026-10-29T12:00:00Z')),
    notice: ref(),
    offline: {
      updateReady: ref(Boolean(options.updateReady)),
      applyUpdate,
    },
    run: vi.fn(),
    upload: ref<HTMLInputElement>(),
    transfer: ref(undefined),
    filePicker: undefined,
    cancelTransfer: vi.fn(),
    exportData,
    exportSnapshot: vi.fn(),
    createSnapshot,
    openSnapshot,
    importData,
    modal,
    modalError: () => undefined,
    pendingBackup: ref({
      library: {
        decks: [{ id: 'd1' }],
        cards: [{ id: 'c1' }],
        reviews: [{ id: 'r1' }],
        sources: [],
      },
    }),
    pendingSnapshot: ref({
      notes: [{ id: 'n1' }],
      cards: [{ id: 'c1' }],
      sources: [],
    }),
    pendingSnapshotSummary: ref(snapshot({ label: '考前整理完' })),
    pendingSnapshotDiff: ref({
      snapshotCounts: { decks: 1, notes: 1, cards: 1, sources: 0, reviews: 0 },
      currentCounts: { decks: 1, notes: 2, cards: 2, sources: 0, reviews: 1 },
      addedNotes: [],
      removedNotes: [],
      modifiedNotes: [],
      totalChanged: 1,
      addedCount: 1,
      removedCount: 0,
      modifiedCount: 0,
    }),
    restoreSnapshot,
    restoreBackup,
  }
  return {
    exportData,
    openSnapshot,
    restoreSnapshot,
    restoreBackup,
    applyUpdate,
    createSnapshot,
    modal,
    workspace,
  }
}

function mountComponent(component: typeof BackupPage | typeof BackupDialogs) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(component)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return host
}

const buttons = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>('button')]
const button = (root: ParentNode, text: string) =>
  buttons(root).find((item) => item.textContent?.trim() === text)
const tabNames = (host: HTMLElement) =>
  [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim())
async function openTab(host: HTMLElement, name: string) {
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (item) => item.textContent?.trim() === name,
  )!
  tab.click()
  await nextTick()
  await nextTick()
}

describe('BackupPage tabs', () => {
  it('shows five tabs on desktop with the full-backup status row and one primary action', async () => {
    state.desktopEdition = true
    state.withWorkspaceTools = true
    const { createSnapshot } = createMockApp({ snapshots: [snapshot()] })
    const host = mountComponent(BackupPage)

    expect(tabNames(host)).toEqual(['概览', '快照', '完整备份', '导入与导出', '存储空间'])
    const selected = host.querySelector('[role="tab"][aria-selected="true"]')
    expect(selected?.textContent?.trim()).toBe('概览')
    expect(host.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(
      selected?.id,
    )
    expect(host.textContent).toContain('完整备份在另一块磁盘上保护整个文件夹')

    // Overview: snapshot row + desktop full-backup row; only 立即备份 is primary.
    expect(host.querySelector('.mock-full-row')).not.toBeNull()
    const primaries = host.querySelectorAll('button[data-variant="primary"]')
    expect(primaries).toHaveLength(1)
    expect(primaries[0]?.textContent?.trim()).toBe('立即备份')
    const quick = button(host, '立即创建快照')!
    expect(quick.getAttribute('data-variant')).toBe('secondary')
    quick.click()
    expect(createSnapshot).toHaveBeenCalledWith({})

    // Roving tab focus with arrow keys.
    selected!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await nextTick()
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe(
      '快照',
    )
    await openTab(host, '完整备份')
    expect(host.querySelector('.mock-recovery-full')).not.toBeNull()
    await openTab(host, '存储空间')
    expect(host.querySelector('.mock-recovery-storage')).not.toBeNull()
  })

  it('keeps the hidden importer at the page root and gates it while busy or transferring', async () => {
    state.desktopEdition = true
    state.withWorkspaceTools = true
    const { exportData } = createMockApp()
    const host = mountComponent(BackupPage)

    const input = host.querySelector<HTMLInputElement>('input[aria-label="导入备份文件"]')!
    expect(input).not.toBeNull()
    expect(input.type).toBe('file')
    expect(input.disabled).toBe(false)
    ;(state.application.busy as { value: boolean }).value = true
    await nextTick()
    expect(input.disabled).toBe(true)
    ;(state.application.busy as { value: boolean }).value = false
    ;(state.application.transfer as { value: unknown }).value = { label: '正在备份', percent: 40 }
    await nextTick()
    expect(input.disabled).toBe(true)
    expect(host.querySelector('.transfer-status')).not.toBeNull()
    ;(state.application.transfer as { value: unknown }).value = undefined
    await nextTick()
    expect(input.disabled).toBe(false)

    await openTab(host, '导入与导出')
    // The import button stays mounted on its tab while the input survives every switch.
    expect(host.querySelector('input[aria-label="导入备份文件"]')).toBe(input)
    expect(button(host, '替换当前学习库')).toBeDefined()
    const exportButton = button(host, '导出数据包')!
    expect(exportButton.getAttribute('data-variant')).toBe('secondary')
    exportButton.click()
    expect(exportData).toHaveBeenCalledWith()

    const other = buttons(host).find((item) => item.textContent?.includes('其他格式'))!
    expect(other.getAttribute('aria-expanded')).toBe('false')
    other.click()
    await nextTick()
    expect(host.textContent).toContain('兼容格式（旧版 JSON）')
    expect(host.textContent).toContain('图片和音频以内嵌方式保存')
    button(host, '导出兼容格式')!.click()
    expect(exportData).toHaveBeenCalledWith('json')
  })

  it('omits the full-backup tab on web and promotes data export to the only primary action', async () => {
    state.desktopEdition = false
    state.withWorkspaceTools = false
    const { applyUpdate, exportData } = createMockApp({ updateReady: true })
    const host = mountComponent(BackupPage)

    expect(tabNames(host)).toEqual(['概览', '快照', '导入与导出', '存储空间'])
    expect(host.textContent).toContain('数据只保存在此浏览器')
    const primaries = host.querySelectorAll('button[data-variant="primary"]')
    expect(primaries).toHaveLength(1)
    expect(primaries[0]?.textContent?.trim()).toBe('导出数据包')
    ;(primaries[0] as HTMLButtonElement).click()
    expect(exportData).toHaveBeenCalledWith()

    buttons(host)
      .find((item) => item.textContent?.includes('刷新以更新版本'))!
      .click()
    expect(applyUpdate).toHaveBeenCalledOnce()

    // A stale request for the desktop-only tab falls back to the overview.
    useBackupView().open('full')
    await nextTick()
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe(
      '概览',
    )
  })

  it('lists snapshots by date with a quiet row menu and restores from the inspector', async () => {
    state.desktopEdition = false
    state.withWorkspaceTools = false
    const { openSnapshot } = createMockApp({
      snapshots: [
        snapshot({ id: 'today', createdAt: '2026-10-29T09:00:00Z', label: '考前整理完' }),
        snapshot({
          id: 'legacy',
          createdAt: '2026-10-20T09:00:00Z',
          kind: 'scheduled',
          reason: '自动备份',
          revision: 1,
        }),
      ],
    })
    const host = mountComponent(BackupPage)
    await openTab(host, '快照')

    const rows = [...host.querySelectorAll('.bk-snap')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('考前整理完')
    // Legacy reason text is shown with the current naming.
    expect(rows[1]!.textContent).toContain('定时快照')
    expect(rows[1]!.textContent).not.toContain('自动备份')
    expect(host.textContent).toContain('今天')
    expect(host.textContent).toContain('更早')
    // Rows carry no inline destructive buttons.
    expect(host.querySelector('.bk-timeline button[data-variant="danger"]')).toBeNull()

    // The first snapshot is selected and the inspector offers the primary restore.
    await vi.waitFor(() => expect(button(host, '恢复到此快照…')).toBeDefined())
    const restore = button(host, '恢复到此快照…')!
    expect(restore.getAttribute('data-variant')).toBe('primary')
    restore.click()
    expect(openSnapshot).toHaveBeenCalledWith('today')
    expect(button(host, '删除快照')?.getAttribute('data-variant')).not.toBe('danger')
  })
})

describe('BackupDialogs', () => {
  it('confirms snapshot restore and import replacement as alert dialogs with danger buttons', async () => {
    state.desktopEdition = false
    state.withWorkspaceTools = false
    const { modal, restoreSnapshot, restoreBackup } = createMockApp()
    modal.value = 'snapshot'
    mountComponent(BackupDialogs)

    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull())
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('恢复到「考前整理完」？')
    expect(dialog.textContent).toContain('移除此后新增的 1 条笔记')
    expect(dialog.textContent).not.toContain('找回 0 条')
    expect(dialog.textContent).toContain('恢复前会自动创建一份当前状态的快照')
    const snapshotConfirm = button(dialog, '恢复')!
    expect(snapshotConfirm.getAttribute('data-variant')).toBe('danger')
    snapshotConfirm.click()
    expect(restoreSnapshot).toHaveBeenCalledOnce()

    modal.value = 'import'
    await nextTick()
    await vi.waitFor(() => expect(button(document.body, '替换并恢复')).toBeDefined())
    const importConfirm = button(document.body, '替换并恢复')!
    expect(importConfirm.getAttribute('data-variant')).toBe('danger')
    importConfirm.click()
    expect(restoreBackup).toHaveBeenCalledOnce()
  })
})

describe('BackupPage English', () => {
  it('translates the backup, recovery, and workspace copy without shadowing', async () => {
    for (const [key, value] of Object.entries(recoveryMessages)) {
      expect(en[key as keyof typeof en], key).toBe(value)
    }
    for (const [key, value] of Object.entries(attachmentMessages)) {
      expect(en[key as keyof typeof en], key).toBe(value)
    }
    setLocale('en')
    state.desktopEdition = false
    state.withWorkspaceTools = false
    createMockApp({ snapshots: [snapshot()] })
    const host = mountComponent(BackupPage)
    expect(tabNames(host)).toEqual(['Overview', 'Snapshots', 'Import & Export', 'Storage'])
    expect(host.textContent).toContain('Data protection')
    await openTab(host, 'Snapshots')
    await vi.waitFor(() => expect(host.textContent).toContain('Restore to This Snapshot…'))
    expect(host.textContent).toContain('Create Snapshot…')
  })
})
