import { expect, it, vi } from 'vitest'
import { createWorkspaceBackups } from './workspace-backups'
import type { NativeApi } from './workspaces'

it('uses opaque preview keys and the captured workspace token for search and restore', async () => {
  const invoke = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(null)
  const client = createWorkspaceBackups('original-token', invoke as NativeApi)
  await client.search('verified-preview', '短语', 'search-job')
  await client.restore('verified-preview', 'job-id', ['notes/chapter.md'])
  expect(invoke.mock.calls).toEqual([
    [
      'workspace_backups',
      {
        token: 'original-token',
        request: { type: 'search', key: 'verified-preview', query: '短语', job: 'search-job' },
      },
    ],
    [
      'workspace_backups',
      {
        token: 'original-token',
        request: {
          type: 'restore',
          key: 'verified-preview',
          job: 'job-id',
          paths: ['notes/chapter.md'],
        },
      },
    ],
  ])
})
it('validates policy before invoking native code and preserves cancelled native dialogs', async () => {
  const invoke = vi.fn().mockResolvedValue(null)
  const client = createWorkspaceBackups('scope', invoke as NativeApi)
  await expect(
    client.policy({
      enabled: true,
      intervalMinutes: 0,
      hourly: 24,
      daily: 7,
      weekly: 4,
      monthly: 12,
    }),
  ).rejects.toThrow()
  expect(invoke).not.toHaveBeenCalled()
  expect(await client.target(0)).toBeNull()
  expect(await client.inspect()).toBeNull()
})
it('cancel does not enqueue behind a running workspace backup request', async () => {
  const invoke = vi
    .fn()
    .mockImplementation((name) =>
      name === 'workspace_backups' ? new Promise(() => {}) : Promise.resolve(),
    )
  const client = createWorkspaceBackups('scope', invoke as NativeApi)
  void client.run('job-id')
  await client.cancel('job-id')
  expect(invoke).toHaveBeenLastCalledWith('workspace_backup_cancel', { job: 'job-id' })
})

it('invokes delete, prune, reveal, label, pin and parses enriched backup list metadata', async () => {
  const key = '11111111-1111-4111-8111-111111111111'
  const backupId = '22222222-2222-4222-8222-222222222222'
  const sourceWorkspaceId = '33333333-3333-4333-8333-333333333333'
  const sha = 'a'.repeat(64)
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      entries: [
        {
          key,
          summary: {
            id: backupId,
            archivePath: '/backups/2026-01-01.repeaty-workspace',
            sourceWorkspaceId,
            createdAt: '2026-01-01T00:00:00Z',
            revision: 7,
            fileCount: 12,
            totalBytes: 4096,
            verified: true,
            manifestSha256: sha,
            sha256: sha,
            counts: { notes: 3, cards: 6, sources: 2, reviews: 9 },
          },
          targetIndex: 0,
          target: '/backups',
          pinned: true,
          label: '考前完整备份',
          counts: { notes: 3, cards: 6, sources: 2, reviews: 9 },
        },
      ],
      errors: [],
    })
    .mockResolvedValueOnce({ id: backupId, label: '已重命名', pinned: true })
    .mockResolvedValueOnce({ id: backupId, label: '已重命名', pinned: false })
    .mockResolvedValueOnce({ revealed: true, directory: '/backups' })
    .mockResolvedValueOnce({ keys: [key], deleted: 1, freedBytes: 4096, dryRun: true })
    .mockResolvedValueOnce({ keys: [key], deleted: 1, freedBytes: 4096, dryRun: false })
    .mockResolvedValueOnce({ deleted: true, freedBytes: 4096 })

  const client = createWorkspaceBackups('scope-token', invoke as NativeApi)
  const listed = await client.list()
  expect(listed.entries).toHaveLength(1)
  expect(listed.entries[0]).toMatchObject({
    key,
    targetIndex: 0,
    pinned: true,
    label: '考前完整备份',
    counts: { notes: 3, cards: 6, sources: 2, reviews: 9 },
  })
  expect(await client.label(key, '已重命名')).toEqual({
    id: backupId,
    label: '已重命名',
    pinned: true,
  })
  expect(await client.pin(key, false)).toEqual({
    id: backupId,
    label: '已重命名',
    pinned: false,
  })
  expect(await client.reveal(key)).toEqual({ revealed: true, directory: '/backups' })
  expect(await client.prune({ targetIndex: 0, dryRun: true })).toEqual({
    keys: [key],
    deleted: 1,
    freedBytes: 4096,
    dryRun: true,
  })
  expect(await client.prune({ targetIndex: 0, dryRun: false, job: 'prune-job' })).toEqual({
    keys: [key],
    deleted: 1,
    freedBytes: 4096,
    dryRun: false,
  })
  expect(await client.delete(key)).toEqual({ deleted: true, freedBytes: 4096 })
  expect(invoke.mock.calls.slice(1)).toEqual([
    [
      'workspace_backups',
      { token: 'scope-token', request: { type: 'label', key, label: '已重命名' } },
    ],
    ['workspace_backups', { token: 'scope-token', request: { type: 'pin', key, pinned: false } }],
    ['workspace_backups', { token: 'scope-token', request: { type: 'reveal', key } }],
    [
      'workspace_backups',
      { token: 'scope-token', request: { type: 'prune', targetIndex: 0, dryRun: true } },
    ],
    [
      'workspace_backups',
      {
        token: 'scope-token',
        request: { type: 'prune', targetIndex: 0, dryRun: false, job: 'prune-job' },
      },
    ],
    ['workspace_backups', { token: 'scope-token', request: { type: 'delete', key } }],
  ])
})
