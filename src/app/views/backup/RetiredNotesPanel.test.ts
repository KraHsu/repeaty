// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, shallowRef } from 'vue'
import RetiredNotesPanel from './RetiredNotesPanel.vue'
import { fixture } from '../../../core/test-fixtures'
import { createWorkspaceMarkdown } from '../../../workspace/markdown'
import { setLocale } from '../../../i18n'

const state = vi.hoisted(() => ({ application: undefined as unknown }))
vi.mock('../../context', () => ({ useOptionalApplication: () => state.application }))
const native = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('../../../desktop/workspaces', async () => {
  const { shallowRef } = await import('vue')
  return {
    workspaceStatus: shallowRef({
      epoch: 'epoch',
      active: { id: 'workspace', token: 'token', path: '/library' },
      recent: [],
      error: null,
    }),
    workspaceApi: native.api,
    nativeError: (value: unknown) => new Error(String(value)),
  }
})

let dispose: (() => void) | undefined
beforeEach(() => setLocale('zh-CN'))
afterEach(() => {
  dispose?.()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

function setup() {
  const library = fixture({ format: 'markdown' })
  const note = library.notes[0]!
  const archived = { ...note, id: 'archived-note', type: 'cloze' as const, front: '{{c1::Answer}}' }
  const raw = createWorkspaceMarkdown(
    {
      repeaty: {
        version: 1,
        kind: 'note',
        id: archived.id,
        type: archived.type,
        format: 'markdown',
        deckId: 'deck',
      },
    },
    { kind: 'note', front: archived.front, back: archived.back },
  )
  native.api.mockResolvedValue({
    notes: [
      {
        id: archived.id,
        title: archived.front,
        path: 'notes/archived.md',
        retiredAt: note.createdAt,
        cards: 1,
      },
    ],
    total: 1,
  })
  const workspace = {
    busy: ref(false),
    library: shallowRef(library),
    acceptExternalNote: vi.fn().mockResolvedValue(undefined),
    purgeRetiredNotes: vi.fn().mockResolvedValue({ purged: 1, freedBytes: 2048 }),
    readRetiredNote: vi.fn(async () => ({
      revision: 0,
      note: archived,
      document: {
        kind: 'note',
        id: archived.id,
        path: 'notes/archived.md',
        hash: 'd'.repeat(64),
        raw,
      },
      cards: [
        { ...library.cards[0]!, id: 'archived-card', noteId: archived.id, variant: 'cloze:1' },
      ],
      reviews: [],
      practices: [],
      attempts: [],
      media: [],
    })),
  }
  const notice = ref()
  state.application = { workspace, notice }
  const changed = vi.fn()
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(RetiredNotesPanel, { onChanged: changed })
  app.mount(host)
  dispose = () => app.unmount()
  return { host, workspace, notice, changed }
}
const buttonIn = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.trim() === text,
  )

it('restores a removed note with its archived type through the shared lifecycle', async () => {
  const { host, workspace, changed } = await setup()
  await vi.waitFor(() => expect(host.querySelector('.workspace-retired-entry')).not.toBeNull())
  expect(native.api).toHaveBeenCalledWith('workspace_read', {
    token: 'token',
    request: { type: 'retired-list', query: '', offset: 0 },
  })
  expect(host.textContent).toContain('共 1 条')
  buttonIn(host, '恢复笔记')!.click()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  const dialog = document.querySelector('[role="dialog"]')!
  const type = dialog.querySelectorAll<HTMLElement>('[role="combobox"]')[1]!
  expect(type.textContent).toContain('挖空卡')
  expect(dialog.textContent).toContain('恢复 1 张')
  const confirm = buttonIn(dialog, '确认恢复')!
  expect(confirm.disabled).toBe(false)
  confirm.click()
  await vi.waitFor(() => expect(workspace.acceptExternalNote).toHaveBeenCalledOnce())
  expect(workspace.acceptExternalNote.mock.calls[0]![2]).toMatchObject({
    kind: 'note',
    id: 'archived-note',
    path: 'notes/archived.md',
    expectedHash: null,
    missing: true,
  })
  await vi.waitFor(() => expect(changed).toHaveBeenCalled())
})

it('permanently deletes selected removed notes only after an alert confirmation', async () => {
  const { host, workspace, notice } = await setup()
  await vi.waitFor(() => expect(host.querySelector('.workspace-retired-entry')).not.toBeNull())
  const purge = buttonIn(host, '永久删除所选…')!
  expect(purge.disabled).toBe(true)
  host.querySelector<HTMLButtonElement>('.workspace-retired-entry [role="checkbox"]')!.click()
  await nextTick()
  expect(purge.disabled).toBe(false)
  purge.click()
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull())
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('永久删除 1 条笔记？')
  expect(workspace.purgeRetiredNotes).not.toHaveBeenCalled()
  const confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button[data-variant="danger"]')]
  expect(confirm).toHaveLength(1)
  confirm[0]!.click()
  await vi.waitFor(() =>
    expect(workspace.purgeRetiredNotes).toHaveBeenCalledWith(['archived-note']),
  )
  await vi.waitFor(() => expect(notice.value?.text).toBe('已永久删除 1 条笔记，释放 2 KB'))
})
