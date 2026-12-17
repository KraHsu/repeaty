<script setup lang="ts">
import { computed } from 'vue'
import ReviewSession from '../../components/ReviewSession.vue'
import { useApplication } from '../context'
import { SourcePanel, MixedSession } from '../view-components'
const {
  tab,
  workspace,
  library,
  busy,
  now,
  mcpSelection,
  review,
  mixed,
  cards,
  notice,
  mixedReader,
  mixedController,
  activeReview,
  editCard,
  editReviewCard,
  createFromExcerpt,
  addReviewCard,
  confirmDeleteNotes,
  confirmResetCards,
  sourceBindings,
  undoReading,
  reviewBindings,
  leaveMixedReading,
  undoReview,
} = useApplication()

function bindMixedReader(instance: unknown) {
  mixedReader.value = instance as typeof mixedReader.value
}
function bindMixedController(instance: unknown) {
  mixedController.value = instance as typeof mixedController.value
}
function bindActiveReview(instance: unknown) {
  activeReview.value = instance as typeof activeReview.value
}
// Sessions overlay the page they started from; the finish button names that page.
const returnLabel = computed(() =>
  tab?.value === 'cards'
    ? '返回全部卡片'
    : tab?.value === 'sources'
      ? '返回学习材料'
      : '返回学习概览',
)
function requestMixedClose() {
  if (mixedController.value) mixedController.value.requestClose()
  else mixed.value = null
}
const reviewKey = computed(() => {
  const active = review.value
  if (!active) return ''
  const mode = active.study
    ? `${active.study.reschedule ? 'reschedule' : 'practice'}:${active.study.ids.join(',')}`
    : 'due'
  return `${workspace.scope.value}:${active.deckId ?? ''}:${mode}`
})
</script>
<template>
  <MixedSession
    v-if="mixed"
    :ref="bindMixedController"
    :key="workspace.scope.value"
    :library="library"
    :scope="workspace.scope.value"
    :now="now"
    :busy="busy"
    :cards-per-reading="mixed.cardsPerReading"
    :leave-reading="leaveMixedReading"
    :undo-card="undoReview"
    :undo-reading="undoReading"
    :can-undo-reading="workspace.canUndoReading.value"
    :reading-undo-id="workspace.readingUndo.value?.id"
    :return-label="returnLabel"
    @close="mixed = null"
    @clear-notice="notice = null"
  >
    <template #card="{ item, done, activity }">
      <ReviewSession
        :key="item.key"
        :ref="bindActiveReview"
        v-bind="reviewBindings"
        :mixed-card-id="item.id"
        @step="done"
        @activity="activity"
        @edit="editReviewCard"
        @add="addReviewCard"
        @delete="(card) => confirmDeleteNotes([card.noteId])"
        @reset="(card) => confirmResetCards([card.id], card)"
        @close="requestMixedClose"
      />
    </template>
    <template #reading="{ item, done, activity }">
      <SourcePanel
        :get-media="workspace.getMedia"
        :key="item.key"
        :ref="bindMixedReader"
        v-bind="sourceBindings"
        :session="{ sourceId: item.id, mediaId: item.mediaId }"
        @session-done="done"
        @activity="activity"
        @create="createFromExcerpt"
        @share="mcpSelection = $event"
        @edit="(id) => editCard(cards.find((card) => card.noteId === id))"
        @clear-notice="notice = null"
      />
    </template>
  </MixedSession>
  <ReviewSession
    v-else-if="review"
    :key="reviewKey"
    :ref="bindActiveReview"
    v-bind="reviewBindings"
    :deck-id="review.deckId"
    :study="review.study"
    :return-label="returnLabel"
    @close="review = null"
    @edit="editReviewCard"
    @add="addReviewCard"
    @delete="(card) => confirmDeleteNotes([card.noteId])"
    @reset="(card) => confirmResetCards([card.id], card)"
  />
</template>
