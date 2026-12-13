// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, shallowRef } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { fixture } from '../core/test-fixtures'
import { useOperationRunner } from './useOperationRunner'
import { useEditorActions } from './useEditorActions'
import { useSourceActions } from './useSourceActions'
import { useLibraryQueries } from './useLibraryQueries'
import type { useLibrary } from '../composables/useLibrary'
import type { useReadingProgress } from '../composables/useReadingProgress'
import type { useAppNavigation } from './useAppNavigation'
import type { useStudyViews } from './useStudyViews'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
})

describe('useOperationRunner modal error isolation', () => {
  it('prevents background toast errors and direct notices from leaking into modalError()', async () => {
    setActivePinia(createPinia())
    const scope = ref('local:one')
    const workspace = { scope } as unknown as ReturnType<typeof useLibrary>
    const owner = effectScope()
    const runner = owner.run(() => useOperationRunner({ workspace, refreshClock: vi.fn() }))!
    cleanups.push(() => owner.stop())

    // Unscoped background failure must not populate modalError for any modal
    await runner.run(async () => {
      throw new Error('background-sync-fail')
    })
    expect(runner.modalError('modal:deck')).toBeUndefined()
    expect(runner.modalError('modal:card')).toBeUndefined()

    // Direct notice error (e.g. backup export failure) must not leak into modalError
    runner.notice.value = { text: new Error('export-fail'), error: true }
    expect(runner.modalError('modal:deck')).toBeUndefined()

    // Modal-scoped failure appears ONLY for its own context
    await runner.run(
      async () => {
        throw new Error('deck-name-invalid')
      },
      '卡组已保存',
      { context: 'modal:deck' },
    )
    expect(runner.modalError('modal:deck')).toEqual(new Error('deck-name-invalid'))
    expect(runner.modalError('modal:card')).toBeUndefined()

    // Clearing notice resets modal errors too
    runner.notice.value = null
    expect(runner.modalError('modal:deck')).toBeUndefined()

    // Scope switch clears modal errors
    await runner.run(
      async () => {
        throw new Error('card-fail')
      },
      undefined,
      { context: 'modal:card' },
    )
    expect(runner.modalError('modal:card')).toEqual(new Error('card-fail'))
    scope.value = 'local:two'
    expect(runner.modalError('modal:card')).toBeUndefined()
  })
})

describe('useEditorActions safety guards', () => {
  it('redirects createFromExcerpt to editDeck when no decks exist, resets editingId/confirmation, and skips stale restart after nextTick', async () => {
    const base = fixture()
    const library = shallowRef<typeof base>({ ...base, decks: [] })
    const scope = ref('local:one')
    const modal = ref<ReturnType<typeof useAppNavigation>['modal']['value']>(null)
    const selectedDeck = ref('')
    const notice = ref<ReturnType<typeof useOperationRunner>['notice']['value']>(null)
    const restart = vi.fn()
    const activeReview = ref({ restart } as unknown as ReturnType<
      typeof useStudyViews
    >['activeReview']['value'])
    const workspace = {
      scope,
      saveNote: vi.fn(async () => {}),
      saveExcerptNote: vi.fn(async () => {}),
      changeCards: vi.fn(async () => {}),
    } as unknown as ReturnType<typeof useLibrary>
    const run = vi.fn(async (action: () => Promise<void>) => {
      await action()
      return true
    }) as unknown as ReturnType<typeof useOperationRunner>['run']

    const owner = effectScope()
    const editor = owner.run(() =>
      useEditorActions({
        library,
        notice,
        modal,
        activeReview,
        workspace,
        run,
        navigate: vi.fn(),
        selectedDeck,
        cards: ref([]) as unknown as ReturnType<typeof useLibraryQueries>['cards'],
      }),
    )!
    cleanups.push(() => owner.stop())

    editor.createFromExcerpt(
      { sourceId: 's1', mediaId: 'm1', start: 0, end: 5, quote: 'hello' },
      'plain',
    )
    expect(modal.value).toBe('deck')

    // Restore deck and test resetEditor clears editingId and confirmation
    library.value = base
    editor.editCard({ id: 'c1', noteId: base.notes[0]!.id } as never)
    editor.confirmDeleteNotes([base.notes[0]!.id])
    expect(editor.editingId.value).toBe(base.notes[0]!.id)
    expect(editor.confirmation.value).toBeDefined()
    editor.resetEditor()
    expect(editor.editingId.value).toBeUndefined()
    expect(editor.confirmation.value).toBeUndefined()

    // editReviewCard + saveCard must NOT call restart if scope switches before nextTick resolves
    editor.editReviewCard({ id: 'c1', noteId: base.notes[0]!.id } as never)
    const saving = editor.saveCard(
      {
        deckId: base.decks[0]!.id,
        type: 'basic',
        front: 'F',
        back: 'B',
        tags: [],
        frontMedia: [],
        backMedia: [],
      },
      [],
      false,
    )
    scope.value = 'local:two'
    await saving
    expect(restart).not.toHaveBeenCalled()
  })
})

describe('useSourceActions workbench stability', () => {
  it('keeps workbench and readProperties references stable when now ticks', () => {
    const library = shallowRef(fixture())
    const scope = ref('local:one')
    const busy = ref(false)
    const now = ref(new Date('2026-12-11T10:00:00.000Z'))
    const actionNotice = ref<ReturnType<typeof useOperationRunner>['actionNotice']['value']>(null)
    const workspace = {
      scope,
      canUndoReading: ref(false),
      readingUndo: ref(undefined),
      getSource: vi.fn(),
      readSourceProperties: vi.fn(),
    } as unknown as ReturnType<typeof useLibrary>
    const owner = effectScope()
    const actions = owner.run(() =>
      useSourceActions({
        library,
        busy,
        workspace,
        readingProgress: {} as ReturnType<typeof useReadingProgress>,
        now,
        actionNotice,
        run: vi.fn() as unknown as ReturnType<typeof useOperationRunner>['run'],
      }),
    )!
    cleanups.push(() => owner.stop())

    const initialWorkbench = actions.sourceBindings.value.workbench
    const initialReadProps = actions.sourceBindings.value.readProperties
    now.value = new Date('2026-12-11T10:00:10.000Z')
    expect(actions.sourceBindings.value.workbench).toBe(initialWorkbench)
    expect(actions.sourceBindings.value.readProperties).toBe(initialReadProps)

    // Unrelated modal errors must not leak into sourceBindings.actionError
    actionNotice.value = { text: new Error('deck-error'), error: true, context: 'modal:deck' }
    expect(actions.sourceBindings.value.actionError).toBeUndefined()
    actionNotice.value = {
      text: new Error('details-error'),
      error: true,
      context: 'source-details',
    }
    expect(actions.sourceBindings.value.actionError).toBeDefined()
  })
})
