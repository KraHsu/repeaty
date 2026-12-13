// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, shallowRef } from 'vue'
import { emptyLibrary, type CardView } from '../core/model'
import { fixture } from '../core/test-fixtures'
import { useEditorActions } from './useEditorActions'
import type { useAppNavigation } from './useAppNavigation'

it('redirects createFromExcerpt to deck creation when library has zero decks and clears editingId/confirmation in resetEditor', async () => {
  const scope = effectScope()
  const library = shallowRef(emptyLibrary())
  const notice = ref(null)
  const modal = ref<ReturnType<typeof useAppNavigation>['modal']['value']>(null)
  const activeReview = ref()
  const workspaceScope = ref('local:a')
  const workspace = {
    scope: workspaceScope,
    saveDeck: vi.fn(),
    saveNote: vi.fn(),
    deleteDeck: vi.fn(),
    deleteNotes: vi.fn(),
    resetCards: vi.fn(),
  } as never
  const run = vi.fn(async (action: () => Promise<unknown>) => {
    await action()
    return true
  })
  const navigate = vi.fn()
  const selectedDeck = ref('')
  const cards = computed<CardView[]>(() => [])

  const actions = scope.run(() =>
    useEditorActions({
      library,
      notice: notice as never,
      modal,
      activeReview,
      workspace,
      run: run as never,
      navigate,
      selectedDeck,
      cards,
    }),
  )!

  // 1) Creating a card from an excerpt when there are 0 decks opens the deck modal instead of a broken note modal.
  actions.createFromExcerpt(
    {
      sourceId: 'src-1',
      mediaId: 'm-1',
      start: 0,
      end: 5,
      quote: 'hello',
    },
    'plain',
  )
  expect(modal.value).toBe('deck')
  expect(actions.sourceDraft.value).toBeUndefined()

  // 2) resetEditor clears editingId and confirmation alongside modal/draft state.
  const populated = fixture()
  library.value = populated
  actions.editDeck(populated.decks[0]!)
  expect(actions.editingId.value).toBe(populated.decks[0]!.id)
  actions.confirmDeleteDeck(populated.decks[0]!)
  expect(actions.confirmation.value).toBeDefined()

  actions.resetEditor()
  expect(actions.editingId.value).toBeUndefined()
  expect(actions.confirmation.value).toBeUndefined()
  expect(actions.sourceDraft.value).toBeUndefined()

  // 3) Disposing scope before confirmResetCards's post-nextTick callback prevents opening stale confirmation.
  const reviewResume = vi.fn()
  const reviewHold = vi.fn(() => reviewResume)
  activeReview.value = { hold: reviewHold } as never
  const resetPromise = actions.confirmResetCards([populated.cards[0]!.id])
  scope.stop()
  await nextTick()
  await resetPromise
  expect(actions.confirmation.value).toBeUndefined()
})
