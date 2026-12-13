// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import BackupPage from './BackupPage.vue'
import BackupDialogs from './BackupDialogs.vue'
import { setLocale } from '../../i18n'
import { en } from '../../i18n/en'
import { recoveryMessages } from '../../i18n/recovery'
import { attachmentMessages } from '../../i18n/attachments'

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
  const MockWorkspaceBackupTools = defineComponent({
    name: 'MockWorkspaceBackupTools',
    setup(_, { slots }) {
      return () =>
        h('div', { class: 'mock-recovery-stack' }, [
          h('section', { class: 'mock-protect' }, [
            h('h2', '保护（备份）'),
            h('button', { type: 'button', 'data-variant': 'primary' }, '立即备份'),
          ]),
          h('section', { class: 'mock-restore' }, [
            h('h2', '恢复（备份与快照）'),
            h(
              'button',
              { type: 'button', 'data-variant': 'secondary' },
              '恢复为新学习库（不覆盖当前库）',
            ),
            slots.snapshots?.(),
          ]),
          slots.transfer?.(),
        ])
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
})
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function createMockApp(options: { withSnapshot?: boolean; updateReady?: boolean } = {}) {
  const exportData = vi.fn()
  const openSnapshot = vi.fn()
  const importData = vi.fn()
  const restoreSnapshot = vi.fn()
  const restoreBackup = vi.fn()
  const applyUpdate = vi.fn()
  const modal = ref<string | null>(null)
  state.application = {
    workspace: { backupNow: vi.fn(), addSample: vi.fn() },
    library: ref({
      decks: [{ id: 'd1', name: 'Deck 1' }],
      notes: [{ id: 'n1' }],
      cards: [{ id: 'c1' }],
      reviews: [{ id: 'r1' }],
      sources: [],
    }),
    busy: ref(false),
    backups: ref(
      options.withSnapshot
        ? [
            {
              id: 'snap-1',
              reason: '手动快照',
              createdAt: '2026-10-29T08:00:00Z',
              notes: 1,
              cards: 1,
            },
          ]
        : [],
    ),
    backupError: ref(''),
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
    restoreSnapshot,
    restoreBackup,
  }
  return { exportData, openSnapshot, restoreSnapshot, restoreBackup, applyUpdate, modal }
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

describe('BackupPage task-oriented structure', () => {
  it('shows a single primary CTA on desktop (立即备份) with purpose-named formats and danger destructive actions', async () => {
    state.desktopEdition = true
    state.withWorkspaceTools = true
    const { exportData, openSnapshot } = createMockApp({ withSnapshot: true })
    const host = mountComponent(BackupPage)

    expect(host.textContent).toContain('保护（备份）')
    expect(host.textContent).toContain('恢复（备份与快照）')
    expect(host.textContent).toContain('迁移与分享')
    expect(host.textContent).toContain('数据导出（用于迁移或分享）')
    expect(host.textContent).toContain('库内自动快照')
    expect(host.textContent).not.toContain('FSRS 与 Repeaty 入门')

    // Exactly one primary CTA on desktop (立即备份); export data package is secondary
    const primaries = host.querySelectorAll('button[data-variant="primary"]')
    expect(primaries).toHaveLength(1)
    expect(primaries[0]?.textContent?.trim()).toBe('立即备份')

    const exportBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('导出数据包'),
    )!
    expect(exportBtn.getAttribute('data-variant')).toBe('secondary')
    exportBtn.click()
    expect(exportData).toHaveBeenCalledWith()

    // Destructive restore/import actions use danger variant and warning notice
    const snapshotRestoreBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('恢复此快照（替换当前学习库）'),
    )!
    expect(snapshotRestoreBtn.getAttribute('data-variant')).toBe('danger')
    expect(host.textContent).toContain(
      '恢复库内快照会替换当前学习库的数据；操作前会先自动创建一份当前数据的安全快照',
    )
    snapshotRestoreBtn.click()
    expect(openSnapshot).toHaveBeenCalledWith('snap-1')

    const importBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('替换当前学习库'),
    )!
    expect(importBtn.getAttribute('data-variant')).toBe('danger')

    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!
    expect(fileInput.disabled).toBe(false)
    ;(state.application.busy as { value: boolean }).value = true
    await nextTick()
    expect(fileInput.disabled).toBe(true)
    ;(state.application.busy as { value: boolean }).value = false
    ;(state.application.transfer as { value: unknown }).value = { label: '正在备份', percent: 40 }
    await nextTick()
    expect(fileInput.disabled).toBe(true)
    ;(state.application.transfer as { value: unknown }).value = undefined
    await nextTick()
    expect(fileInput.disabled).toBe(false)

    // Legacy JSON export lives inside collapsed 其他格式
    const otherFormatsTrigger = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('其他格式'),
    )!
    expect(otherFormatsTrigger.getAttribute('aria-expanded')).toBe('false')
    otherFormatsTrigger.click()
    await nextTick()
    expect(otherFormatsTrigger.getAttribute('aria-expanded')).toBe('true')
    expect(host.textContent).toContain('兼容格式（旧版 JSON）')

    const legacyBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('导出兼容格式'),
    )!
    legacyBtn.click()
    expect(exportData).toHaveBeenCalledWith('json')
  })

  it('promotes data export to primary on web when full workspace backup is unavailable', () => {
    state.desktopEdition = false
    state.withWorkspaceTools = false
    const { applyUpdate } = createMockApp({ withSnapshot: true, updateReady: true })
    const host = mountComponent(BackupPage)

    const primaries = host.querySelectorAll('button[data-variant="primary"]')
    expect(primaries).toHaveLength(1)
    expect(primaries[0]?.textContent?.trim()).toBe('导出数据包')

    const updateBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('刷新以更新版本'),
    )!
    updateBtn.click()
    expect(applyUpdate).toHaveBeenCalledOnce()
  })

  it('uses danger confirmation buttons in BackupDialogs for destructive snapshot and import replacement', async () => {
    state.desktopEdition = false
    state.withWorkspaceTools = false
    const { modal, restoreSnapshot, restoreBackup } = createMockApp()
    modal.value = 'snapshot'
    mountComponent(BackupDialogs)

    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
    const snapshotConfirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((b) => b.textContent?.trim() === '确认恢复快照')!
    expect(snapshotConfirm.getAttribute('data-variant')).toBe('danger')
    snapshotConfirm.click()
    expect(restoreSnapshot).toHaveBeenCalledOnce()

    modal.value = 'import'
    await nextTick()
    const importConfirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((b) => b.textContent?.trim() === '替换并恢复')!
    expect(importConfirm.getAttribute('data-variant')).toBe('danger')
    importConfirm.click()
    expect(restoreBackup).toHaveBeenCalledOnce()
  })

  it('translates all new backup, recovery, and workspace copy cleanly in English without shadowing', () => {
    for (const [key, value] of Object.entries(recoveryMessages)) {
      expect(en[key as keyof typeof en], key).toBe(value)
    }
    for (const [key, value] of Object.entries(attachmentMessages)) {
      expect(en[key as keyof typeof en], key).toBe(value)
    }
    setLocale('en')
    state.desktopEdition = false
    state.withWorkspaceTools = false
    createMockApp({ withSnapshot: true })
    const host = mountComponent(BackupPage)
    expect(host.textContent).toContain('Backup & recovery')
    expect(host.textContent).toContain('Migrate & share')
    expect(host.textContent).toContain('Restore (Backups & snapshots)')
    expect(host.textContent).toContain('Data export (for migration or sharing)')
    expect(host.textContent).toContain('Restore this snapshot (replaces current library)')
  })
})
