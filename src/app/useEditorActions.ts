import { msg, type DisplayMessage } from '../i18n'
import { computed, nextTick, onScopeDispose, reactive, ref, watch } from 'vue'
import ReviewSession from '../components/ReviewSession.vue'
import type { SourceExcerpt } from '../core/source-data'
import { desktopEdition } from '../edition'
import { canResetCard } from '../core/scheduler'
import { studySettings } from '../core/study-settings'
import {
  type CardView,
  type NoteInput,
  type MediaUpload,
  type Deck,
  type DeckInput,
} from '../core/model'
import type { useLibrary } from '../composables/useLibrary'
import type { useOperationRunner } from './useOperationRunner'
import type { useAppNavigation } from './useAppNavigation'
import type { useStudyViews } from './useStudyViews'
import type { useLibraryQueries } from './useLibraryQueries'
export function useEditorActions({
  library,
  notice,
  modal,
  activeReview,
  workspace,
  run,
  navigate,
  selectedDeck,
  cards,
}: {
  library: ReturnType<typeof useLibrary>['library']
  notice: ReturnType<typeof useOperationRunner>['notice']
  modal: ReturnType<typeof useAppNavigation>['modal']
  activeReview: ReturnType<typeof useStudyViews>['activeReview']
  workspace: ReturnType<typeof useLibrary>
  run: ReturnType<typeof useOperationRunner>['run']
  navigate: ReturnType<typeof useAppNavigation>['navigate']
  selectedDeck: ReturnType<typeof useAppNavigation>['selectedDeck']
  cards: ReturnType<typeof useLibraryQueries>['cards']
}) {
  let alive = true
  onScopeDispose(() => {
    alive = false
  })
  const reviewEditTarget = ref<{ id: string; noteId: string; scope: string }>()
  let reviewEditorOwner: InstanceType<typeof ReviewSession> | undefined
  const editingId = ref<string>()
  const sourceDraft = ref<Partial<NoteInput>>()
  const deckForm = reactive<DeckInput>({
    name: '',
    description: '',
    color: 'sage',
    newLimit: 20,
    reviewLimit: 200,
    burySiblings: true,
    leechThreshold: 8,
    desiredRetention: 0.9,
  })
  const retentionPercent = computed({
    get: () => Math.round(deckForm.desiredRetention * 100),
    set: (value: number) => {
      deckForm.desiredRetention = value / 100
    },
  })
  const editingNote = computed(() =>
    library.value.notes.find((note) => note.id === editingId.value),
  )
  const editingDeck = computed(() =>
    library.value.decks.find((deck) => deck.id === editingId.value),
  )
  const confirmation = ref<{
    title: string
    message: DisplayMessage
    confirmLabel?: string
    confirmVariant?: 'danger' | 'primary'
    successMessage?: DisplayMessage
    action: () => Promise<void>
  }>()
  function editDeck(deck?: Deck) {
    notice.value = null
    editingId.value = deck?.id
    Object.assign(deckForm, {
      name: deck?.name ?? '',
      description: deck?.description ?? '',
      color: deck?.color ?? 'sage',
      newLimit: deck?.newLimit ?? 20,
      reviewLimit: deck?.reviewLimit ?? 200,
      burySiblings: deck?.burySiblings ?? true,
      leechThreshold: deck?.leechThreshold ?? 8,
      desiredRetention: deck?.desiredRetention ?? 0.9,
      studyPriority: deck?.studyPriority,
    })
    modal.value = 'deck'
  }
  function editCard(card?: CardView) {
    reviewEditTarget.value = undefined
    sourceDraft.value = undefined
    notice.value = null
    if (!library.value.decks.length) {
      editDeck()
      return
    }
    editingId.value = card?.noteId
    modal.value = 'card'
  }
  function editReviewCard(card: CardView) {
    editCard(card)
    reviewEditorOwner = activeReview.value
    reviewEditTarget.value = { id: card.id, noteId: card.noteId, scope: workspace.scope.value }
  }
  function openImport() {
    notice.value = null
    if (!library.value.decks.length) {
      editDeck()
      return
    }
    modal.value = 'bulkImport'
  }
  async function saveDeck() {
    const isNew = !editingId.value
    if (
      await run(() => workspace.saveDeck({ ...deckForm }, editingId.value), '卡组已保存', {
        context: 'modal:deck',
      })
    ) {
      if (!alive) return
      modal.value = null
      if (isNew) {
        navigate('cards', () => {
          selectedDeck.value = library.value.decks.at(-1)?.id ?? ''
        })
      }
    }
  }
  async function saveCard(
    input: NoteInput,
    assets: MediaUpload[],
    allowRemove: boolean,
    targetNoteId?: string,
  ): Promise<boolean | string> {
    const target = reviewEditTarget.value
    const owner = reviewEditorOwner
    const resolvedNoteId = targetNoteId ?? editingId.value
    const knownNoteIds = resolvedNoteId
      ? null
      : new Set(library.value.notes.map((entry) => entry.id))
    const saved = await run(
      () =>
        sourceDraft.value?.excerpt
          ? workspace.saveExcerptNote(
              input,
              sourceDraft.value.excerpt,
              workspace.scope.value,
              assets,
              allowRemove,
            )
          : workspace.saveNote(input, resolvedNoteId, assets, allowRemove),
      '笔记与卡片已保存',
      { context: 'modal:card' },
    )
    if (!saved) return false
    if (
      alive &&
      target?.scope === workspace.scope.value &&
      reviewEditTarget.value === target &&
      owner === activeReview.value
    ) {
      await nextTick()
      if (
        alive &&
        target.scope === workspace.scope.value &&
        reviewEditTarget.value === target &&
        owner === activeReview.value
      ) {
        owner?.restart(target.id, target.noteId)
      }
    }
    if (resolvedNoteId) return resolvedNoteId
    return library.value.notes.find((entry) => !knownNoteIds?.has(entry.id))?.id ?? true
  }
  function createFromExcerpt(excerpt: SourceExcerpt, format: 'plain' | 'markdown', type?: 'cloze') {
    notice.value = null
    if (!library.value.decks.length) {
      editDeck()
      return
    }
    editingId.value = undefined
    sourceDraft.value =
      type === 'cloze'
        ? { excerpt, front: `{{c1::${excerpt.quote}}}`, back: '', format, type: 'cloze' }
        : { excerpt, back: excerpt.quote, format }
    modal.value = 'card'
  }
  function addReviewCard(card: CardView) {
    editCard()
    sourceDraft.value = { deckId: card.deckId, format: card.format }
  }
  function deckDeleteMessage(deck: Deck) {
    const count = cards.value.filter((card) => card.deckId === deck.id).length
    return msg(
      desktopEdition
        ? '确定删除「{name}」吗？其中的 {count} 张卡片将退出学习队列，笔记与记录仍可在工作目录中恢复。'
        : '确定删除「{name}」吗？其中的 {count} 张卡片及对应复习记录也会被删除。会先自动保存快照。',
      { name: deck.name, count },
    )
  }
  async function removeDeck(deck: Deck) {
    await workspace.deleteDeck(deck.id)
    if (selectedDeck.value === deck.id) selectedDeck.value = ''
  }
  function confirmDeleteDeck(deck: Deck) {
    notice.value = null
    confirmation.value = {
      title: '删除卡组',
      message: deckDeleteMessage(deck),
      action: () => removeDeck(deck),
    }
    modal.value = 'confirm'
  }
  /** Deletes the deck being edited from the stacked confirmation above the deck
   *  sheet. Failure keeps the sheet and its unsaved edits open. */
  async function deleteEditingDeck() {
    const deck = editingDeck.value
    if (!deck) return false
    const deleted = await run(() => removeDeck(deck), '已删除', { context: 'modal:deckDelete' })
    if (deleted && alive && modal.value === 'deck' && editingId.value === deck.id) {
      modal.value = null
    }
    return Boolean(deleted)
  }
  async function reorderDecks(ids: string[]) {
    if (
      ids.length === library.value.decks.length &&
      ids.every((id, index) => id === library.value.decks[index]?.id)
    )
      return true
    return run(() => workspace.reorderDecks(ids), '卡组顺序已更新')
  }
  function confirmDeleteNotes(ids: string[]) {
    notice.value = null
    const selected = new Set(ids)
    const count = library.value.cards.filter((card) => selected.has(card.noteId)).length
    confirmation.value = {
      title: '删除笔记',
      message: msg(
        desktopEdition
          ? '确定移除 {notes} 条笔记及其 {cards} 张关联卡片吗？笔记与学习记录仍可在工作目录中恢复。'
          : '确定删除 {notes} 条笔记及其 {cards} 张关联卡片和复习记录吗？会先自动保存快照。',
        {
          notes: selected.size,
          cards: count,
        },
      ),
      action: () => workspace.deleteNotes(selected),
    }
    modal.value = 'confirm'
  }
  function confirmResetCards(ids: string[], reviewTarget?: CardView) {
    notice.value = null
    const settings = studySettings(library.value)
    const now = new Date()
    const resettable = new Set(
      ids.filter((id) => {
        const card = library.value.cards.find((entry) => entry.id === id)
        return Boolean(card && canResetCard(card, now, settings))
      }),
    )
    if (!resettable.size) return
    const owner = reviewTarget ? activeReview.value : undefined
    const expectedScope = workspace.scope.value
    confirmation.value = {
      title: '恢复为新卡',
      message:
        resettable.size === 1
          ? '确定将这张卡片恢复为新卡吗？复习进度、记忆稳定性和顽固标记将被重置，历史复习记录会保留，操作支持撤销。'
          : msg(
              '确定将所选的 {count} 张卡片恢复为新卡吗？复习进度、记忆稳定性和顽固标记将被重置，历史复习记录会保留，操作支持撤销。',
              { count: resettable.size },
            ),
      confirmLabel: '恢复为新卡',
      confirmVariant: 'primary',
      successMessage:
        resettable.size === 1
          ? '卡片已恢复为新卡'
          : msg('已将 {count} 张卡片恢复为新卡', { count: resettable.size }),
      action: async () => {
        await workspace.changeCards(resettable, 'reset')
        if (
          alive &&
          reviewTarget &&
          owner === activeReview.value &&
          expectedScope === workspace.scope.value
        ) {
          await nextTick()
          if (alive && owner === activeReview.value && expectedScope === workspace.scope.value) {
            owner?.restart(reviewTarget.id, reviewTarget.noteId)
          }
        }
      },
    }
    modal.value = 'confirm'
  }
  async function confirmAction() {
    const current = confirmation.value
    if (
      current &&
      (await run(current.action, current.successMessage ?? '已删除', { context: 'modal:confirm' }))
    )
      modal.value = null
  }
  watch(modal, (value) => {
    if (value !== 'card') reviewEditTarget.value = undefined
  })
  function resetEditor() {
    editingId.value = undefined
    confirmation.value = undefined
    sourceDraft.value = undefined
    reviewEditTarget.value = undefined
    reviewEditorOwner = undefined
  }

  return {
    reviewEditTarget,
    editingId,
    sourceDraft,
    deckForm,
    retentionPercent,
    editingNote,
    editingDeck,
    confirmation,
    editDeck,
    editCard,
    editReviewCard,
    openImport,
    saveDeck,
    saveCard,
    createFromExcerpt,
    addReviewCard,
    confirmDeleteDeck,
    deckDeleteMessage,
    deleteEditingDeck,
    reorderDecks,
    confirmDeleteNotes,
    confirmResetCards,
    confirmAction,
    resetEditor,
  }
}
