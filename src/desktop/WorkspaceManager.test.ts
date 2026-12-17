// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, shallowRef } from 'vue'
import Manager from './WorkspaceManager.vue'
import { fixture } from '../core/test-fixtures'
import { createWorkspaceMarkdown } from '../workspace/markdown'
import { inspectPreview } from '../workspace/preview'
import { setLocale } from '../i18n'
import type { useLibrary } from '../composables/useLibrary'
import { provideApplication, type Application } from '../app/context'
import { resetDetachedBackupView, useBackupView } from '../app/views/backup/backup-view-store'
vi.mock('./workspace-inspector', () => ({
  createInspector: () => ({ inspect: inspectPreview, dispose() {} }),
}))
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
let dispose: () => void
const active = { id: crypto.randomUUID(), token: crypto.randomUUID(), path: '/my/学习库' }
afterEach(() => {
  dispose?.()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})
async function mount(
  changed: string,
  withArchive = false,
  options: {
    focusPendingToken?: number
    extraUnchanged?: boolean
    activeWorkspace?: boolean
    unchangedOnly?: boolean
    application?: Record<string, unknown>
    recent?: { id: string; token: string; path: string }[]
  } = {},
) {
  setLocale('zh-CN')
  const library = fixture({ format: 'markdown' }),
    note = library.notes[0]!
  const raw = createWorkspaceMarkdown(
    {
      repeaty: {
        version: 1,
        kind: 'note',
        id: note.id,
        type: 'basic',
        deckId: 'deck',
        format: 'markdown',
      },
    },
    { kind: 'note', front: note.front, back: note.back },
  )
  const unchangedNoteId = 'unchanged-note'
  const unchangedRaw = createWorkspaceMarkdown(
    {
      repeaty: {
        version: 1,
        kind: 'note',
        id: unchangedNoteId,
        type: 'basic',
        deckId: 'deck',
        format: 'markdown',
      },
    },
    { kind: 'note', front: 'Unchanged front', back: 'Unchanged back' },
  )
  const archivedNote = {
    ...note,
    id: 'archived-note',
    type: 'cloze' as const,
    front: '{{c1::Archived answer}}',
  }
  const archivedRaw = createWorkspaceMarkdown(
    {
      repeaty: {
        version: 1,
        kind: 'note',
        id: archivedNote.id,
        type: archivedNote.type,
        format: 'markdown',
        deckId: 'deck',
      },
    },
    { kind: 'note', front: archivedNote.front, back: archivedNote.back },
  )
  const isActive = options.activeWorkspace ?? true
  invoke.mockImplementation(async (command, args) =>
    command === 'workspace_status'
      ? {
          epoch: crypto.randomUUID(),
          active: isActive ? active : null,
          recent: options.recent ?? [],
          error: null,
        }
      : args.request.type === 'check-media'
        ? { changed: [] }
        : args.request.type === 'settings'
          ? {}
          : {
              accepted: [
                ...(options.extraUnchanged
                  ? [
                      {
                        kind: 'note',
                        id: unchangedNoteId,
                        path: 'notes/a-unchanged.md',
                        hash: 'e'.repeat(64),
                        raw: unchangedRaw,
                      },
                    ]
                  : []),
                { kind: 'note', id: note.id, path: 'notes/card.md', hash: 'a'.repeat(64), raw },
              ],
              working: [
                ...(options.extraUnchanged
                  ? [
                      {
                        path: 'notes/a-unchanged.md',
                        hash: 'e'.repeat(64),
                        raw: unchangedRaw,
                      },
                    ]
                  : []),
                {
                  path: 'notes/card.md',
                  hash: options.unchangedOnly ? 'a'.repeat(64) : 'b'.repeat(64),
                  raw: options.unchangedOnly
                    ? raw
                    : changed === 'managed'
                      ? raw.replace('Question', '外部编辑')
                      : changed,
                },
              ],
              attention: [],
              scanHash: 'c'.repeat(64),
              retired: withArchive
                ? [
                    {
                      id: archivedNote.id,
                      title: archivedNote.front,
                      path: 'notes/archived.md',
                      retiredAt: note.createdAt,
                      cards: 1,
                    },
                  ]
                : [],
              retiredCount: withArchive ? 1 : 0,
            },
  )
  const accepted = vi.fn().mockResolvedValue(undefined)
  const workspace = {
    busy: ref(false),
    library: shallowRef(library),
    acceptExternalNote: accepted,
    readRetiredNote: vi.fn(async (id: string) => ({
      revision: 0,
      note: withArchive && id === archivedNote.id ? archivedNote : null,
      document:
        withArchive && id === archivedNote.id
          ? { kind: 'note', id, path: 'notes/archived.md', hash: 'd'.repeat(64), raw: archivedRaw }
          : null,
      cards:
        withArchive && id === archivedNote.id
          ? [{ ...library.cards[0]!, id: 'archived-card', noteId: id, variant: 'cloze:1' }]
          : [],
      reviews: [],
      practices: [],
      attempts: [],
      media: [],
    })),
  } as unknown as ReturnType<typeof useLibrary>
  const focusPendingToken = ref(options.focusPendingToken ?? 0)
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    setup() {
      if (options.application) provideApplication(options.application as unknown as Application)
      return () =>
        h(Manager, {
          workspace,
          focusPendingToken: focusPendingToken.value,
        })
    },
  })
  app.mount(host)
  dispose = () => app.unmount()
  if (isActive) {
    if (options.unchangedOnly) {
      await vi.waitFor(() => expect(host.querySelector('.workspace-stats')).not.toBeNull())
      await vi.waitFor(() =>
        expect(host.querySelector('.workspace-manager')?.getAttribute('aria-busy')).toBe('false'),
      )
    } else {
      await vi.waitFor(() =>
        expect(
          host.querySelector('.workspace-rendered-preview, .workspace-raw, .workspace-diff'),
        ).not.toBeNull(),
      )
    }
  } else {
    await vi.waitFor(() => expect(host.querySelector('.workspace-welcome')).not.toBeNull())
  }
  return { host, accepted, note, focusPendingToken }
}
it('shows external bytes safely and keeps the accepted version available after identity removal', async () => {
  const { host } = await mount('<script>window.executed=true</script>')
  expect(host.querySelector('.workspace-raw')?.textContent).toContain('<script>')
  expect(host.querySelector('.workspace-raw script')).toBeNull()
  expect(host.textContent).toContain('磁盘上的新版本')
  expect(host.textContent).toContain('当前学习用的版本')
  expect(host.textContent).not.toContain('工作文件')
  expect(host.textContent).not.toContain('已接受版本')
  expect(host.textContent).toContain('文件里缺少 Repeaty 标记，无法与原卡片对应')
  expect(host.textContent).not.toContain('文件头')
  const accepted = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('当前学习用的版本'),
  )!
  accepted.click()
  await vi.waitFor(() =>
    expect(host.querySelector('.workspace-raw')?.textContent).toContain('Question'),
  )
  expect(host.textContent).toContain('存在冲突')
})
it('accepts a valid external edit against both the accepted and observed bytes', async () => {
  const { host, accepted, note } = await mount('managed')
  const button = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('接受修改'),
  )!
  expect(button).toBeDefined()
  button.click()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  expect(accepted).not.toHaveBeenCalled()
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (button) => button.textContent?.trim() === '确认接受',
      )?.disabled,
    ).toBe(false),
  )
  ;[...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find((button) => button.textContent?.trim() === '确认接受')!
    .click()
  await vi.waitFor(() => expect(accepted).toHaveBeenCalledOnce())
  expect(accepted.mock.calls[0]).toMatchObject([
    note.id,
    { front: '外部编辑' },
    { expectedHash: 'a'.repeat(64), workingHash: 'b'.repeat(64), path: 'notes/card.md' },
    'c'.repeat(64),
  ])
})

it('disposes startup before a late status response can launch a scan', async () => {
  const read = vi.fn()
  let release!: (value: unknown) => void
  invoke.mockImplementation((command) => {
    if (command === 'workspace_status')
      return new Promise((resolve) => {
        release = resolve
      })
    read(command)
    return {}
  })
  const workspace = {
    busy: ref(false),
    library: shallowRef(fixture()),
    acceptExternalNote: vi.fn(),
  } as unknown as ReturnType<typeof useLibrary>
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(Manager, { workspace })
  app.mount(host)
  expect(host.querySelector('.workspace-manager')?.getAttribute('aria-busy')).toBe('true')
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  app.unmount()
  release({ epoch: crypto.randomUUID(), active, recent: [], error: null })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(read).not.toHaveBeenCalled()
})

it('links removed notes to 备份与恢复 › 存储空间 instead of listing them in place', async () => {
  resetDetachedBackupView()
  const navigate = vi.fn()
  const { host } = await mount('managed', true, { application: { navigate } })
  expect(host.querySelector('.workspace-retired-entry')).toBeNull()
  expect(host.querySelector('.workspace-management-toggle')).toBeNull()
  const link = host.querySelector<HTMLButtonElement>('.workspace-retired-link button')!
  expect(link.textContent).toContain('已移除的笔记')
  expect(link.textContent).toContain('1 条')
  link.click()
  expect(useBackupView().tab).toBe('storage')
  expect(navigate).toHaveBeenCalledWith('data')
})

it('abbreviates the folder path, keeps the full path as a tooltip, and hides a lone recent entry', async () => {
  const { host } = await mount('managed', false, { recent: [active] })
  const path = host.querySelector('.workspace-path')!
  expect(path.getAttribute('title')).toBe('/my/学习库')
  expect(host.querySelector('.workspace-recent')).toBeNull()
  expect(host.querySelectorAll('.workspace-stats .workspace-stat')).toHaveLength(4)
})

it('renders a safe line-by-line diff between accepted and working bytes', async () => {
  const { host } = await mount('managed')
  const diffButton = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('差异对比'),
  )!
  expect(diffButton).toBeDefined()
  expect(diffButton.textContent).toContain('+1')
  expect(diffButton.textContent).toContain('-1')

  diffButton.click()
  await vi.waitFor(() => expect(host.querySelector('.workspace-diff')).not.toBeNull())

  const removed = host.querySelector('.workspace-diff-line.is-remove .workspace-diff-text')
  const added = host.querySelector('.workspace-diff-line.is-add .workspace-diff-text')
  expect(removed?.textContent).toContain('Question')
  expect(added?.textContent).toContain('外部编辑')
  expect(host.querySelector('.workspace-diff script')).toBeNull()
})

it('opens directly in pending scope and diff view when focusPendingToken is set on mount', async () => {
  const { host } = await mount('managed', false, {
    focusPendingToken: 1,
    extraUnchanged: true,
  })
  const pendingButton = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('待处理'),
  )!
  expect(pendingButton.getAttribute('aria-pressed')).toBe('true')
  expect(host.querySelector('.workspace-diff')).not.toBeNull()
  expect(host.querySelector('.workspace-document-path')?.textContent).toBe('notes/card.md')
  expect(host.querySelector('.workspace-diff-line.is-add')?.textContent).toContain('外部编辑')
})

it('switches to pending scope and diff view when focusPendingToken increments after mount', async () => {
  const { host, focusPendingToken } = await mount('managed', false, {
    focusPendingToken: 0,
    extraUnchanged: true,
  })
  expect(host.querySelector('.workspace-rendered-preview')).not.toBeNull()
  expect(host.querySelector('.workspace-document-path')?.textContent).toBe('notes/a-unchanged.md')

  focusPendingToken.value = 1
  await nextTick()
  await vi.waitFor(() => expect(host.querySelector('.workspace-diff')).not.toBeNull())

  const pendingButton = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('待处理'),
  )!
  expect(pendingButton.getAttribute('aria-pressed')).toBe('true')
  expect(host.querySelector('.workspace-document-path')?.textContent).toBe('notes/card.md')

  // Switching to version on disk then selecting a modified file in pending scope returns to diff
  const diskButton = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('磁盘上的新版本'),
  )!
  diskButton.click()
  await vi.waitFor(() => expect(host.querySelector('.workspace-raw')).not.toBeNull())

  const fileButton = [...host.querySelectorAll<HTMLButtonElement>('button.workspace-file')].find(
    (button) => button.textContent?.includes('notes/card.md'),
  )!
  fileButton.click()
  await vi.waitFor(() => expect(host.querySelector('.workspace-diff')).not.toBeNull())
})

it('uses button semantics outside forms and replaces retired jargon with plain deactivation copy', async () => {
  const { host } = await mount('managed', true)
  const invalidSubmits = [
    ...host.querySelectorAll<HTMLButtonElement>('button[type="submit"]'),
  ].filter((button) => !button.closest('form'))
  expect(invalidSubmits).toEqual([])

  const acceptBtn = [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('接受修改'),
  )!
  acceptBtn.click()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  const dialogText = document.querySelector('[role="dialog"]')?.textContent ?? ''
  expect(dialogText).toContain('停用（保留记录，可恢复）')
  expect(dialogText).not.toContain('退役')
})

it('replaces workspace.json with plain language and uses neutral icon when waiting for check', async () => {
  const { host } = await mount('managed', false, { activeWorkspace: false })
  expect(host.textContent).toContain('之前用 Repeaty 创建过的学习库文件夹')
  expect(host.textContent).not.toContain('workspace.json')

  dispose()
  let releaseScan!: (value: unknown) => void
  invoke.mockImplementation((command) => {
    if (command === 'workspace_status') {
      return Promise.resolve({ epoch: crypto.randomUUID(), active, recent: [], error: null })
    }
    return new Promise((resolve) => {
      releaseScan = resolve
    })
  })
  const workspace = {
    busy: ref(false),
    library: shallowRef(fixture()),
    acceptExternalNote: vi.fn(),
  } as unknown as ReturnType<typeof useLibrary>
  const waitingHost = document.createElement('div')
  document.body.append(waitingHost)
  const app = createApp(Manager, { workspace })
  app.mount(waitingHost)
  dispose = () => app.unmount()

  await vi.waitFor(() =>
    expect(waitingHost.querySelector('.workspace-empty.is-waiting')).not.toBeNull(),
  )
  const waiting = waitingHost.querySelector('.workspace-empty.is-waiting')!
  expect(waiting.textContent).toContain('等待检查')
  expect(waiting.querySelector('.lucide-circle-check')).toBeNull()
  releaseScan({
    accepted: [],
    working: [],
    attention: [],
    scanHash: 'c'.repeat(64),
    retired: [],
    retiredCount: 0,
  })
})

it('stays calm with stats and collapsed file list when zero pending changes exist, and reveals readable titles & rendered preview on demand', async () => {
  const { host } = await mount('managed', false, { unchangedOnly: true })
  expect(host.querySelector('h1')?.textContent).toBe('学习库')
  expect(host.querySelector('.workspace-stats')?.textContent).toContain('卡组')
  expect(host.querySelector('.workspace-stats')?.textContent).toContain('卡片')
  expect(host.querySelector('.workspace-inspector')).toBeNull()

  const openFolderBtn = [...host.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('在文件管理器中打开'),
  )!
  expect(openFolderBtn).toBeDefined()
  openFolderBtn.click()
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith('workspace_open_folder', { token: active.token }),
  )

  const browseBtn = [...host.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('浏览全部文件 (1)'),
  )!
  expect(browseBtn).toBeDefined()
  browseBtn.click()
  await vi.waitFor(() => expect(host.querySelector('.workspace-inspector')).not.toBeNull())
  expect(host.querySelector('.workspace-file-title')?.textContent).toContain('Question')
  expect(host.querySelector('.workspace-rendered-preview')?.textContent).toContain('Question')
  expect(host.querySelector('.workspace-rendered-preview')?.textContent).toContain('Answer')
})
