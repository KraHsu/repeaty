// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type ComponentPublicInstance } from 'vue'
import WorkspaceRecovery from './WorkspaceRecovery.vue'
import { currentWorkspace, recentWorkspace, workspaceStatus } from './workspaces'
import { createWorkspaceBackups } from './workspace-backups'
import { setLocale } from '../i18n'
import type { BackupEntry, BackupPolicy } from './workspace-backups'

const bridge = vi.hoisted(() => ({
  configuration: vi.fn(),
  list: vi.fn(),
  target: vi.fn(),
  policy: vi.fn(),
  run: vi.fn(),
  inspect: vi.fn(),
  search: vi.fn(),
  restore: vi.fn(),
  maintenance: vi.fn(),
  cancel: vi.fn(),
  delete: vi.fn(),
  reveal: vi.fn(),
  label: vi.fn(),
  pin: vi.fn(),
}))
const progress = vi.hoisted(() => ({
  listener: undefined as undefined | ((event: Record<string, unknown>) => void),
}))
vi.mock('./workspace-backups', async () => {
  const { shallowRef } = await import('vue')
  return {
    createWorkspaceBackups: vi.fn(() => bridge),
    automaticBackupReport: shallowRef(),
    activeBackupJob: shallowRef(),
    listenBackupProgress: vi.fn(async (listener: (event: Record<string, unknown>) => void) => {
      progress.listener = listener
      return () => {
        progress.listener = undefined
      }
    }),
  }
})
vi.mock('./workspaces', async () => {
  const { shallowRef } = await import('vue')
  return {
    workspaceStatus: shallowRef(),
    currentWorkspace: vi.fn(),
    recentWorkspace: vi.fn(),
    nativeError: (value: unknown) => new Error(String(value)),
  }
})
vi.mock('./WorkspaceAttachments.vue', () => ({
  default: { template: '<div data-attachment-fixture />' },
}))
vi.mock('../app/views/backup/RetiredNotesPanel.vue', () => ({
  default: { template: '<div data-retired-fixture />' },
}))

const policy: BackupPolicy = {
  enabled: false,
  intervalMinutes: 60,
  hourly: 24,
  daily: 7,
  weekly: 4,
  monthly: 12,
}
const configuration = () => ({ policy: { ...policy }, targets: ['D:/backup'] })
const entry = (overrides: Partial<BackupEntry> = {}): BackupEntry => ({
  key: crypto.randomUUID(),
  summary: {
    id: crypto.randomUUID(),
    sourceWorkspaceId: crypto.randomUUID(),
    archivePath: 'D:/backup/full.repeaty-workspace',
    createdAt: '2026-10-29T08:00:00Z',
    revision: 7,
    fileCount: 20,
    totalBytes: 10240,
    sha256: 'a'.repeat(64),
    manifestSha256: 'b'.repeat(64),
    verified: true,
    counts: { notes: 3, cards: 4, values_store: 2 },
  },
  ...overrides,
})
let unmount: () => void
beforeEach(() => {
  setLocale('zh-CN')
  workspaceStatus.value = {
    epoch: crypto.randomUUID(),
    active: { id: crypto.randomUUID(), token: crypto.randomUUID(), path: 'D:/fixture' },
    recent: [],
    error: null,
  }
  vi.mocked(currentWorkspace).mockResolvedValue(workspaceStatus.value.active!)
  bridge.configuration.mockResolvedValue(configuration())
  bridge.list.mockResolvedValue({ entries: [], errors: [] })
  bridge.target.mockResolvedValue({ ...configuration(), targets: ['D:/another'] })
  bridge.policy.mockImplementation(async (value: BackupPolicy) => ({
    ...configuration(),
    policy: { ...value },
  }))
  bridge.run.mockResolvedValue([])
  bridge.inspect.mockResolvedValue(entry())
  bridge.search.mockResolvedValue([])
  bridge.cancel.mockResolvedValue(undefined)
  vi.mocked(recentWorkspace).mockResolvedValue(undefined)
})
afterEach(() => {
  unmount?.()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})
function button(text: string, root: ParentNode = document) {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text,
  )!
}
async function mount(
  standalone = false,
  view: 'full' | 'overview' | 'storage' = 'full',
  listeners: Record<string, (...args: unknown[]) => void> = {},
) {
  const host = document.createElement(view === 'overview' ? 'ul' : 'div')
  document.body.append(host)
  const app = createApp(WorkspaceRecovery, { standalone, view, ...listeners })
  app.mount(host) as ComponentPublicInstance
  unmount = () => app.unmount()
  await nextTick()
  if (!standalone && view === 'full')
    await vi.waitFor(() => expect(host.querySelector('.recovery-policy')).not.toBeNull())
  return host
}
async function openPreview(host: HTMLElement) {
  button('打开完整备份', host).click()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

it('restores a backup without first opening or creating a learning library', async () => {
  workspaceStatus.value = { ...workspaceStatus.value!, active: null, error: 'workspace-missing' }
  const restoredId = crypto.randomUUID()
  bridge.restore.mockResolvedValue({
    path: 'D:/restore-parent',
    result: { newWorkspaceId: restoredId, restoredPath: 'D:/restore-parent/Recovered' },
  })
  const host = await mount(true)
  expect(createWorkspaceBackups).toHaveBeenCalledWith('')
  expect(currentWorkspace).not.toHaveBeenCalled()
  expect(bridge.configuration).not.toHaveBeenCalled()
  expect(bridge.list).not.toHaveBeenCalled()
  expect(host.querySelector('[data-attachment-fixture]')).toBeNull()
  expect(host.textContent).not.toContain('立即备份')
  expect(host.textContent).not.toContain('高级维护')
  expect(host.textContent).not.toContain('学习库检查与空间释放')
  const dialog = await openPreview(host)
  button('恢复为新学习库（不覆盖当前库）', dialog).click()
  await vi.waitFor(() => expect(dialog.textContent).toContain('D:/restore-parent/Recovered'))
  expect(bridge.restore).toHaveBeenCalledWith(expect.any(String), expect.any(String), undefined)
  button('打开恢复的学习库', dialog).click()
  await vi.waitFor(() =>
    expect(recentWorkspace).toHaveBeenCalledWith('D:/restore-parent/Recovered', restoredId),
  )
})

it('shows an explicit empty search result and cancelled restore never invents success', async () => {
  bridge.restore.mockResolvedValue(null)
  const host = await mount()
  const dialog = await openPreview(host)
  dialog
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(dialog.textContent).toContain('此备份中没有匹配的内容。'))
  button('恢复为新学习库（不覆盖当前库）', dialog).click()
  await vi.waitFor(() => expect(bridge.restore).toHaveBeenCalledOnce())
  expect(dialog.querySelector('.recovery-result')).toBeNull()
})

it('requires verified preview bytes and restores the selected version key instead of its path', async () => {
  const unverified = entry()
  unverified.summary.verified = false
  unverified.summary.sha256 = ''
  bridge.inspect.mockResolvedValueOnce(unverified)
  const host = await mount()
  button('打开完整备份', host).click()
  await vi.waitFor(() => expect(host.textContent).toContain('备份损坏或校验不一致'))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  const dialog = await openPreview(host)
  bridge.search.mockResolvedValueOnce([
    {
      store: 'history.notes',
      id: 'note',
      title: 'Archived version',
      excerpt: 'old body',
      path: 'notes/note.md',
      restoreKey: 'snapshot:7:note',
      retired: false,
    },
  ])
  dialog
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(dialog.textContent).toContain('Archived version'))
  dialog.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click()
  await nextTick()
  bridge.restore.mockResolvedValue(null)
  button('恢复所选文件副本', dialog).click()
  await vi.waitFor(() =>
    expect(bridge.restore).toHaveBeenCalledWith(expect.any(String), expect.any(String), [
      'snapshot:7:note',
    ]),
  )
})

it('saves the automatic backup switch at once and numeric policy fields when committed', async () => {
  const host = await mount()
  expect(host.textContent).not.toContain('保存规则')
  host.querySelector<HTMLButtonElement>('#recovery-auto')!.click()
  await vi.waitFor(() => expect(bridge.policy).toHaveBeenCalledWith({ ...policy, enabled: true }))
  await vi.waitFor(() => expect(host.textContent).toContain('自动备份已开启。'))

  bridge.policy.mockClear()
  const input = host.querySelector<HTMLInputElement>('#recovery-interval')!
  input.value = '90'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  input.dispatchEvent(new FocusEvent('blur'))
  await vi.waitFor(() =>
    expect(bridge.policy).toHaveBeenCalledWith(expect.objectContaining({ intervalMinutes: 90 })),
  )
})

it('groups full backups by location with counts, opens a preview on double-click, and reports pruning', async () => {
  const first = entry({
    targetIndex: 0,
    label: '期末前',
    counts: { notes: 3, cards: 4, sources: 1, reviews: 9 },
  })
  const second = entry({ targetIndex: 1, pinned: true })
  bridge.configuration.mockResolvedValue({
    ...configuration(),
    targets: ['D:/backup', 'E:/copy'],
    runs: { 'D:/backup': { attemptedAt: 1_793_000_000, succeededAt: 1_793_000_000 } },
  })
  bridge.list.mockResolvedValue({ entries: [first, second], errors: [] })
  const host = await mount()

  const sections = [...host.querySelectorAll('section[aria-label]')]
  expect(sections.map((section) => section.getAttribute('aria-label'))).toEqual([
    '备份目录',
    '额外副本',
  ])
  expect(sections[0]!.textContent).toContain('期末前')
  expect(sections[0]!.textContent).toContain('3 条笔记 · 4 张卡片 · 1 份材料 · 9 次复习')
  expect(sections[0]!.textContent).toContain('最近成功')
  expect(sections[1]!.querySelector('.bk-snap-icon.is-pinned')).not.toBeNull()
  // Rows carry no inline destructive buttons and only 立即备份 is primary.
  expect(host.querySelector('.recovery-list button[data-variant="danger"]')).toBeNull()
  const primaries = host.querySelectorAll('button[data-variant="primary"]')
  expect(primaries).toHaveLength(1)
  expect(primaries[0]?.textContent?.trim()).toBe('立即备份')

  host
    .querySelector('.recovery-entry')!
    .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  await vi.waitFor(() => expect(bridge.inspect).toHaveBeenCalledWith(first.key, expect.any(String)))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
    '恢复为新学习库（不覆盖当前库）',
  )
  unmount()
  document.body.innerHTML = ''

  bridge.run.mockResolvedValue([
    { target: 'D:/backup', backup: first.summary, error: null, pruned: 2 },
  ])
  const again = await mount()
  button('立即备份', again).click()
  await vi.waitFor(() =>
    expect(again.textContent).toContain('完整备份已写入并校验，已按保留规则清理 2 份旧备份。'),
  )
})

it('shows determinate progress for the running backup job', async () => {
  let finish!: (value: unknown[]) => void
  bridge.run.mockImplementation(
    (job: string) =>
      new Promise((resolve) => {
        finish = resolve
        progress.listener?.({
          job,
          operation: 'run',
          stage: 'streaming',
          completedBytes: 40,
          totalBytes: 100,
          percent: 40,
        })
      }),
  )
  const host = await mount()
  button('立即备份', host).click()
  await vi.waitFor(() => expect(host.textContent).toContain('正在写入备份…'))
  expect(host.querySelector('.recovery-progress')?.textContent).toContain('40%')
  finish([])
  await vi.waitFor(() => expect(host.querySelector('.recovery-progress')).toBeNull())
})

it('renders overview rows and raises attention only when the full backup needs it', async () => {
  const attention = vi.fn()
  const openTab = vi.fn()
  bridge.configuration.mockResolvedValue({ ...configuration(), targets: [] })
  const host = await mount(false, 'overview', { onAttention: attention, onOpenTab: openTab })
  await vi.waitFor(() => expect(button('选择备份目录…', host)).toBeDefined())
  expect(host.querySelectorAll('li.bk-row')).toHaveLength(2)
  expect(host.textContent).toContain('未设置备份目录')
  expect(attention).toHaveBeenLastCalledWith([
    '还没有设置完整备份目录，硬盘故障时快照无法保护学习库。',
  ])
  button('管理', host).click()
  expect(openTab).toHaveBeenCalledWith('full')
})

it('keeps the overview quiet for a recent backup', async () => {
  const attention = vi.fn()
  bridge.list.mockResolvedValue({
    entries: [entry({ summary: { ...entry().summary, createdAt: new Date().toISOString() } })],
    errors: [],
  })
  const host = await mount(false, 'overview', { onAttention: attention })
  await vi.waitFor(() => expect(button('立即备份', host)).toBeDefined())
  await vi.waitFor(() => expect(host.textContent).toContain('自动备份未开启'))
  expect(attention).toHaveBeenLastCalledWith([])
  expect(host.querySelector('.bk-dot.is-ok')).not.toBeNull()
})

it('hosts attachments, removed notes and maintenance on the storage view', async () => {
  bridge.maintenance.mockImplementation(async (vacuum: boolean) => ({
    integrity: 'ok',
    pages: 10,
    freePages: vacuum ? 0 : 2,
    pageSize: 4096,
    databaseBytes: vacuum ? 2 * 1024 * 1024 : 2.5 * 1024 * 1024,
    reclaimableBytes: vacuum ? 0 : 512 * 1024,
    compacted: vacuum,
  }))
  const changed = vi.fn()
  const host = await mount(false, 'storage', { onChanged: changed })
  expect(bridge.list).not.toHaveBeenCalled()
  expect(host.querySelector('[data-attachment-fixture]')).not.toBeNull()
  expect(host.querySelector('[data-retired-fixture]')).not.toBeNull()
  expect(host.textContent).not.toContain('立即备份')

  // 释放磁盘空间 runs the integrity check first when nothing was checked yet.
  button('释放磁盘空间', host).click()
  await vi.waitFor(() => expect(bridge.maintenance).toHaveBeenCalledTimes(2))
  expect(bridge.maintenance.mock.calls.map((call) => call[0])).toEqual([false, true])
  await vi.waitFor(() => expect(host.textContent).toContain('已释放 512 KB 磁盘空间。'))
  expect(host.textContent).toContain('学习库完好')
  expect(changed).toHaveBeenCalled()
})

it('ignores a late standalone inspection when session epoch changes', async () => {
  workspaceStatus.value = { ...workspaceStatus.value!, active: null }
  let release!: (value: BackupEntry) => void
  bridge.inspect.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  const host = await mount(true)
  button('打开完整备份', host).click()
  workspaceStatus.value = { ...workspaceStatus.value!, epoch: crypto.randomUUID() }
  release(entry())
  await nextTick()
  await nextTick()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(button('打开完整备份', host).disabled).toBe(true)
  expect(host.textContent).toContain('stale-workspace-session')
})
