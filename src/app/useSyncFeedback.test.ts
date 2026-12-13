import { describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowRef } from 'vue'
import { emptySyncUiState } from '../sync/controller'
import type { SyncUiState } from '../sync/ui'
import { useSyncFeedback } from './useSyncFeedback'

function makeState(overrides: Partial<SyncUiState> = {}): SyncUiState {
  return { ...emptySyncUiState(), available: true, ...overrides }
}

describe('useSyncFeedback', () => {
  it('suppresses toast notifications for quiet up-to-date messages', async () => {
    const state = shallowRef(makeState())
    const scope = ref('local:workspace:a')
    const notify = vi.fn()
    const openSyncSettings = vi.fn()

    const runner = effectScope()
    runner.run(() => useSyncFeedback({ state, scope, notify, openSyncSettings }))

    state.value = makeState({ message: '已是最新' })
    await nextTick()
    expect(notify).not.toHaveBeenCalled()

    runner.stop()
  })

  it('attaches a Review deep-link action for pending updates and invokes sync settings without opening conflicts', async () => {
    const state = shallowRef(makeState())
    const scope = ref('local:workspace:a')
    const notify = vi.fn()
    const openSyncSettings = vi.fn()

    const runner = effectScope()
    runner.run(() => useSyncFeedback({ state, scope, notify, openSyncSettings }))

    state.value = makeState({ pending: 4, message: '收到 4 项更新' })
    await nextTick()

    expect(notify).toHaveBeenCalledOnce()
    const [message, level, context, options] = notify.mock.calls[0]!
    expect(message).toBe('收到 4 项更新')
    expect(level).toBe('info')
    expect(context).toBe('sync')
    expect(options.action?.label).toBe('去处理')
    options.action.run()
    expect(openSyncSettings).toHaveBeenCalledExactlyOnceWith({ openConflicts: false })

    runner.stop()
  })

  it('notifies with warning and opens conflict review when unresolved or structural conflicts exist', async () => {
    const state = shallowRef(makeState())
    const scope = ref('local:workspace:a')
    const notify = vi.fn()
    const openSyncSettings = vi.fn()

    const runner = effectScope()
    runner.run(() => useSyncFeedback({ state, scope, notify, openSyncSettings }))

    state.value = makeState({
      pending: 2,
      unresolvedConflictCount: 1,
      conflicts: [
        {
          id: 'c-1',
          store: 'notes',
          recordId: 'n-1',
          fields: ['front'],
          kind: 'content',
          resolvable: true,
          local: 'a',
          remote: 'b',
          choice: null,
        },
      ],
      message: '发现 1 处冲突',
    })
    await nextTick()

    expect(notify).toHaveBeenCalledOnce()
    const [, level, context, options] = notify.mock.calls[0]!
    expect(level).toBe('warning')
    expect(context).toBe('sync')
    expect(options.title).toBe('同步冲突')
    expect(options.action?.label).toBe('去处理')
    options.action.run()
    expect(openSyncSettings).toHaveBeenCalledExactlyOnceWith({ openConflicts: true })

    runner.stop()
  })

  it('notifies errors with toast presentation and a Review deep-link action', async () => {
    const state = shallowRef(makeState())
    const scope = ref('local:workspace:a')
    const notify = vi.fn()
    const openSyncSettings = vi.fn()

    const runner = effectScope()
    runner.run(() => useSyncFeedback({ state, scope, notify, openSyncSettings }))

    state.value = makeState({ phase: 'error', error: '无法连接同步服务器。' })
    await nextTick()

    expect(notify).toHaveBeenCalledOnce()
    const [message, level, context, options] = notify.mock.calls[0]!
    expect(message).toBe('无法连接同步服务器。')
    expect(level).toBe('error')
    expect(context).toBe('sync')
    expect(options.presentation).toBe('toast')
    expect(options.action?.label).toBe('去处理')
    options.action.run()
    expect(openSyncSettings).toHaveBeenCalledExactlyOnceWith({ openConflicts: false })

    runner.stop()
  })

  it('ignores stale toast action clicks after switching workspaces and stops on dispose', async () => {
    const state = shallowRef(makeState())
    const scope = ref('local:workspace:a')
    const notify = vi.fn()
    const openSyncSettings = vi.fn()

    const runner = effectScope()
    runner.run(() => useSyncFeedback({ state, scope, notify, openSyncSettings }))

    state.value = makeState({ pending: 2, message: '收到 2 项更新' })
    await nextTick()
    const action = notify.mock.calls[0]![3].action

    scope.value = 'local:workspace:b'
    await nextTick()
    action.run()
    expect(openSyncSettings).not.toHaveBeenCalled()

    runner.stop()
    state.value = makeState({ error: '晚到的错误' })
    await nextTick()
    expect(notify).toHaveBeenCalledOnce()
  })
})
