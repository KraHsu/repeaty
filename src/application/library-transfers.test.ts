import { describe, expect, it, vi } from 'vitest'
import { fixture } from '../core/test-fixtures'
import { compareAnkiImport } from '../core/anki/changes'
import { ankiNoteId } from '../core/anki/types'
import { createTransfersCommands } from './library-transfers'
import type { LibraryContext } from './library-context'

function context() {
  const target = { retiredNotes: async () => [] },
    library = { value: fixture() },
    commit = vi.fn(async (update?: (current: ReturnType<typeof fixture>) => unknown) => {
      if (typeof update === 'function') await update(library.value)
    })
  const value = {
    repository: target,
    library,
    scope: { value: 'first-library' },
    revision: 7,
    commit,
    withExclusive: vi.fn(async (task: (tx: { commit: typeof commit }) => Promise<unknown>) =>
      task({ commit }),
    ),
    readingUndo: { value: {} },
  }
  return { value, commit, commands: createTransfersCommands(value as unknown as LibraryContext) }
}
describe('asynchronous portable restore preflight', () => {
  it('does not clear the new library reading undo when an earlier restore finishes late', async () => {
    for (const mode of ['portable', 'checkpoint']) {
      const env = context(),
        marker = { retained: true }
      env.commit.mockImplementationOnce(async () => {
        env.value.repository = { retiredNotes: async () => [] }
        env.value.scope.value = 'second-library'
        env.value.readingUndo.value = marker
      })
      if (mode === 'portable') await env.commands.restore({ library: fixture(), assets: [] })
      else await env.commands.restoreSnapshot(fixture())
      expect(env.value.readingUndo.value).toBe(marker)
    }
  })
  it('does not restore into a library switched while identities and documents are being prepared', async () => {
    const env = context(),
      pending = env.commands.restore({ library: fixture(), assets: [] })
    env.value.repository = { retiredNotes: async () => [] }
    env.value.scope.value = 'second-library'
    await expect(pending).rejects.toThrow('学习库已变化')
    expect(env.commit).not.toHaveBeenCalled()
  })
  it('requires the same revision after preflight and clears retired records on an explicit fresh restore', async () => {
    const changed = context(),
      pending = changed.commands.restore({ library: fixture(), assets: [] })
    changed.value.revision++
    await expect(pending).rejects.toThrow('学习库已变化')
    expect(changed.commit).not.toHaveBeenCalled()
    const env = context()
    await env.commands.restore({ library: fixture(), assets: [] })
    expect(env.commit).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ retired: [], undoBarrier: true }),
    )
    expect(env.value.readingUndo.value).toBeUndefined()
  })
  it('computes Anki import inside the exclusive lock and rejects stale snapshots or switched scopes', async () => {
    const env = context()
    const base = env.value.library.value
    const guid = 'anki-guid-1'
    const plan = await compareAnkiImport(
      base,
      {
        name: 'Default',
        format: 'modern',
        totalNotes: 1,
        reviewCount: 0,
        notes: [
          {
            id: ankiNoteId(guid),
            sourceId: '1',
            guid,
            model: 'Basic',
            input: {
              type: 'basic',
              front: 'Question',
              back: 'Answer',
              tags: [],
              frontMedia: [],
              backMedia: [],
            },
          },
        ],
        assets: [],
        issues: [],
      },
      async () => undefined,
    )
    const selection = { ids: plan.changes.map((c) => c.incoming.id), confirmCardChanges: true }

    // Mutate library right as the exclusive lock is acquired -> must reject stale preview!
    env.value.withExclusive.mockImplementationOnce(async (task) => {
      env.value.library.value = { ...base, decks: [...base.decks] }
      return task({ commit: env.commit })
    })
    await expect(
      env.commands.importAnki(plan, selection, base.decks[0]!.id, 'first-library'),
    ).rejects.toThrow()
    expect(env.commit).not.toHaveBeenCalled()

    // Scope changes right as lock is acquired -> must reject!
    env.value.library.value = base
    env.value.withExclusive.mockImplementationOnce(async (task) => {
      env.value.scope.value = 'second-library'
      return task({ commit: env.commit })
    })
    await expect(
      env.commands.importAnki(plan, selection, base.decks[0]!.id, 'first-library'),
    ).rejects.toThrow('学习库内容已变化')
    expect(env.commit).not.toHaveBeenCalled()
  })
})
