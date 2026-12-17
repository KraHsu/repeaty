<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { FileText, Plus } from '@lucide/vue'
import { UiButton } from './ui'
import '../styles/content-pages.css'
import { t } from '../i18n'
import type { Library } from '../core/model'
import type {
  SaveSourceExcerptInput,
  SourceInput,
  SourceDetailsUpdate,
  SourceExcerpt,
  SourceQueueUpdate,
  ReadingUpdate,
  SourceBatchUpdate,
} from '../core/source-data'
import type { ReadingProgress } from '../composables/useReadingProgress'
import AppPage from './AppPage.vue'
import type { MaterialWorkbenchActions } from './material-workbench-actions'
import MaterialImport from './MaterialImport.vue'
import CollectionImport from './CollectionImport.vue'
import InboxPanel from './InboxPanel.vue'
import MaterialSections from './MaterialSections.vue'
import type { CollectionHostApi } from '../application/collection-host'
import type { CollectionInput } from '../core/collection-input'
import { useSourcePanelState } from './source-panel/useSourcePanelState'
import SourceRoundBanner from './source-panel/SourceRoundBanner.vue'
import SourceStudioToolbar from './source-panel/SourceStudioToolbar.vue'
import SourceListSidebar from './source-panel/SourceListSidebar.vue'
import SourceReaderPane from './source-panel/SourceReaderPane.vue'
import SourceEmptyState from './source-panel/SourceEmptyState.vue'
import SourceContextSidebar from './source-panel/SourceContextSidebar.vue'
import SourceContextOverlays from './source-panel/SourceContextOverlays.vue'
import SourceScheduleModals from './source-panel/SourceScheduleModals.vue'
import SourceRecordModals from './source-panel/SourceRecordModals.vue'
import SourceMobileControls from './source-panel/SourceMobileControls.vue'

const props = defineProps<{
  library: Library
  busy: boolean
  scope: string
  reading: ReadingProgress
  now: Date
  canShare?: boolean
  autoStart?: boolean
  session?: { sourceId: string; mediaId: string }
  canUndoReading: boolean
  readingUndoId?: string
  arrangeBatch: (update: SourceBatchUpdate) => Promise<boolean>
  undoReading: () => Promise<boolean>
  actionError?: string
  getMedia?: (id: string) => Promise<Blob | undefined>
  read: (id: string, signal?: AbortSignal, mediaId?: string) => Promise<string>
  save: (input: SourceInput, scope: string) => Promise<boolean>
  updateDetails: (update: SourceDetailsUpdate) => Promise<boolean>
  saveExcerpt: (input: SaveSourceExcerptInput) => Promise<boolean>
  remove: (id: string, scope: string) => Promise<boolean>
  arrange: (update: SourceQueueUpdate) => Promise<boolean>
  saveReading: (update: ReadingUpdate) => Promise<boolean>
  workbench?: MaterialWorkbenchActions
  readProperties?: (id: string) => Promise<string>
  collection?: CollectionHostApi
  readClipboard?: () => Promise<CollectionInput>
}>()

const emit = defineEmits<{
  create: [excerpt: SourceExcerpt, format: 'plain' | 'markdown', type?: 'cloze']
  edit: [noteId: string]
  share: [excerpt: SourceExcerpt]
  clearNotice: []
  review: []
  startHandled: []
  sessionDone: [arranged: boolean]
  activity: [busy: boolean]
  settings: [category: string]
}>()

const collectionImport = ref<InstanceType<typeof CollectionImport>>()
const readerPane = ref<InstanceType<typeof SourceReaderPane>>()
const contextSidebar = ref<InstanceType<typeof SourceContextSidebar>>()

const {
  knowledge,
  wikiTarget,
  scheduling,
  today,
  section,
  collecting,
  editingContent,
  readerReady,
  inboxCount,
  panels,
  organizationView,
  contextOpen,
  queue,
  selectedId,
  source,
  readerState,
  mobile,
  rounds,
  canLocateExcerpt,
  records,
  importer,
  readingError,
  pendingReading,
  hasChildExcerpts,
  readerActions,
  studying,
  locked,
  changeSection,
  openCollection,
  collected,
  filed,
  openWiki,
  addAnnotation,
  beginEdit,
  searchSettings,
  remember,
  onReaderPosition,
  updateImportField,
  handleImported,
} = useSourcePanelState(
  props,
  {
    onCreate: (item, format, type) => emit('create', item, format, type),
    onShare: (item) => emit('share', item),
    onClearNotice: () => emit('clearNotice'),
    onStartHandled: () => emit('startHandled'),
    onSessionDone: (arranged) => emit('sessionDone', arranged),
    onActivity: (value) => emit('activity', value),
    onSettings: (category) => emit('settings', category),
  },
  { readerPane, contextSidebar, collectionImport },
)

function handleUnifiedImported(ids: readonly string[]) {
  importer.closeImport()
  handleImported(ids)
}

// The section switch joins the library toolbar row so the reader starts
// higher; inbox and connections keep it on its own line above their panels.
const sectionsVisible = computed(
  () =>
    !!props.collection &&
    !props.session &&
    !rounds.inRound.value &&
    !mobile.mobileReaderActive.value,
)
const sectionsInToolbar = computed(
  () => section.value === 'library' && (!!props.library.sources.length || !!props.workbench),
)
async function selectSection(value: 'library' | 'inbox' | 'connections') {
  const focused = document.activeElement?.closest('.material-sections')
  await changeSection(value)
  if (!focused) return
  await nextTick()
  document
    .querySelector<HTMLElement>('.sources-page .material-sections [aria-pressed="true"]')
    ?.focus()
}

function triggerEmptyImport() {
  if (props.collection) void openCollection()
  else void importer.openImport()
}

defineExpose({
  studying,
  leaveSession: rounds.leaveSession,
  undoArrangement: rounds.undoArrangement,
  openImport: importer.openImport,
  locked,
})
</script>

<template>
  <AppPage
    class="sources-page"
    :class="{
      'source-mobile-reader-active': mobile.mobileReaderActive.value,
      'source-mobile-list-active': mobile.isMobile.value && !mobile.mobileReaderActive.value,
    }"
    :title="session || mobile.mobileReaderActive.value ? undefined : t('学习材料')"
    :description="t('保存原文，选取摘录制作卡片。')"
  >
    <template #actions>
      <UiButton
        v-if="canUndoReading && !session"
        variant="secondary"
        type="button"
        :title="t('撤销最近一次阅读安排（刷新后清除）')"
        :disabled="busy || rounds.moving.value || rounds.arranging.value || rounds.undoing.value"
        @click="rounds.undoArrangement"
      >
        {{ t('撤销阅读安排') }}
      </UiButton>
      <UiButton
        v-if="!rounds.inRound.value && section === 'library'"
        variant="secondary"
        type="button"
        :disabled="
          busy ||
          rounds.moving.value ||
          rounds.arranging.value ||
          !queue.readyCount.value ||
          (!!source && !rounds.canMove.value)
        "
        @click="rounds.beginRound()"
      >
        {{ t('开始今日阅读') }}
      </UiButton>
      <UiButton
        v-if="collection && !session"
        variant="primary"
        :disabled="rounds.moving.value || rounds.inRound.value"
        @click="openCollection"
      >
        <Plus :size="18" aria-hidden="true" />{{ t('收集材料') }}
      </UiButton>
      <UiButton
        v-else
        variant="primary"
        type="button"
        :disabled="busy || rounds.moving.value || rounds.inRound.value"
        @click="importer.openImport"
      >
        <Plus :size="18" aria-hidden="true" />{{ t('导入材料') }}
      </UiButton>
    </template>
    <MaterialSections
      v-if="sectionsVisible && !sectionsInToolbar"
      :model-value="section"
      :inbox-count="inboxCount"
      :connections="!!$slots.connections"
      :disabled="busy || rounds.moving.value"
      @update:model-value="selectSection"
    />
    <InboxPanel
      v-if="collection && section === 'inbox' && !rounds.inRound.value"
      :api="collection"
      :scope="scope"
      :sources="library.sources"
      :busy="busy"
      :read="read"
      :get-media="getMedia"
      @collect="openCollection"
      @filed="filed"
      @create="(item, format) => emit('create', item, format)"
    />
    <slot v-else-if="section === 'connections' && !rounds.inRound.value" name="connections" />
    <div
      v-else-if="!library.sources.length && !workbench && !rounds.inRound.value"
      class="empty-state"
    >
      <FileText :size="36" aria-hidden="true" />
      <h2>{{ t('还没有学习材料') }}</h2>
      <p>{{ t('导入文本或 Markdown，也可以直接粘贴。原文会保存在当前学习库中。') }}</p>
      <UiButton
        v-if="!session"
        variant="primary"
        type="button"
        :disabled="
          collection
            ? rounds.moving.value || rounds.inRound.value
            : busy || rounds.moving.value || rounds.inRound.value
        "
        @click="triggerEmptyImport"
      >
        <Plus :size="16" aria-hidden="true" />{{ t('导入材料') }}
      </UiButton>
    </div>
    <template v-else>
      <SourceRoundBanner
        :session="session"
        :round="rounds.round.value"
        :round-ended="rounds.roundEnded.value"
        :round-filter-label="rounds.roundFilterLabel.value"
        :has-round-filter="!!rounds.roundFilter.value"
        :has-error="!!readerState.error.value"
        :busy="busy"
        :moving="rounds.moving.value"
        :arranging="rounds.arranging.value"
        :loading="readerState.loading.value"
        :can-move="rounds.canMove.value"
        @finish-session="rounds.finishSession"
        @next-source="rounds.nextSource"
        @stop-round="rounds.stopRound"
      />
      <SourceStudioToolbar
        v-if="!rounds.inRound.value"
        v-model:view="queue.view.value"
        v-model:filters-open="queue.filtersOpen.value"
        v-model:context-open="contextOpen"
        v-model:query="queue.query.value"
        v-model:kind="queue.kind.value"
        v-model:priority="queue.priority.value"
        :scope="scope"
        :busy="busy"
        :moving="rounds.moving.value"
        :arranging="rounds.arranging.value"
        :in-round="rounds.inRound.value"
        :knowledge="knowledge"
        :counts="queue.counts.value"
        :has-filters="queue.hasFilters.value"
        :bulk-open="queue.bulkOpen.value"
        :selection-count="queue.selection.value.size"
        :filtered-count="queue.filteredSources.value.length"
        :filtered-ready-count="queue.filteredReadyCount.value"
        :has-source="!!source"
        :can-move="rounds.canMove.value"
        @open-search-result="records.openSearchResult"
        @search-settings="searchSettings"
        @toggle-bulk="queue.toggleBulk"
        @begin-filtered-round="rounds.beginRound(queue.filters.value)"
        @reset-filters="queue.resetFilters"
        @select-visible="queue.selectSources(queue.visibleSources.value)"
        @select-filtered="queue.selectSources(queue.filteredSources.value)"
        @clear-bulk="queue.clearBulk"
        @open-batch="rounds.openBatch"
      >
        <template v-if="sectionsVisible && sectionsInToolbar" #leading>
          <MaterialSections
            :model-value="section"
            :inbox-count="inboxCount"
            :connections="!!$slots.connections"
            :disabled="busy || rounds.moving.value"
            @update:model-value="selectSection"
          />
        </template>
      </SourceStudioToolbar>
      <div
        class="sources-layout"
        :class="{
          'round-layout': rounds.inRound.value,
          'has-context': contextOpen && source && !rounds.roundEnded.value,
        }"
        :style="panels.style.value"
      >
        <SourceListSidebar
          v-if="!rounds.inRound.value"
          v-model:organization-view="organizationView"
          v-model:page="queue.page.value"
          :library="library"
          :scope="scope"
          :today="today"
          :selected-id="selectedId"
          :visible-sources="queue.visibleSources.value"
          :filtered-source-ids="queue.filteredSourceIds.value"
          :effective-priority-groups="queue.effectivePriorityGroups.value"
          :selection="queue.selection.value"
          :bulk-open="queue.bulkOpen.value"
          :is-mobile="mobile.isMobile.value"
          :busy="busy"
          :moving="rounds.moving.value"
          :arranging="rounds.arranging.value"
          :in-round="rounds.inRound.value"
          :pages="queue.pages.value"
          :workbench="workbench"
          @open="records.openSource"
          @resume="records.resume"
          @toggle-selection="queue.toggleSelection"
        />
        <div
          v-if="!rounds.inRound.value"
          class="reading-splitter reading-splitter-left"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-label="t('调整材料列表宽度')"
          :aria-valuenow="panels.left.value"
          aria-valuemin="180"
          aria-valuemax="320"
          @pointerdown="panels.start($event, 'left')"
          @pointermove="panels.move"
          @pointerup="panels.end"
          @pointercancel="panels.cancel"
          @lostpointercapture="panels.cancel"
          @keydown="panels.keyboard($event, 'left')"
        />
        <SourceEmptyState
          v-if="rounds.roundEnded.value"
          mode="round-ended"
          :has-sources="library.sources.length > 0"
          :has-filters="queue.hasFilters.value"
          :view="queue.view.value"
          :round-filter-label="rounds.roundFilterLabel.value"
          :has-round-filter="!!rounds.roundFilter.value"
          :can-restart-round="
            Boolean(
              rounds.roundFilter.value ? queue.filteredReadyCount.value : queue.readyCount.value,
            )
          "
          :busy="busy"
          :moving="rounds.moving.value"
          @restart-round="rounds.beginRound(rounds.roundFilter.value)"
          @stop-round="rounds.stopRound"
          @review="emit('review')"
        />
        <SourceReaderPane
          v-else-if="source"
          ref="readerPane"
          :source="source"
          :library="library"
          :scope="scope"
          :reading="reading"
          :text="readerState.text.value"
          :loading="readerState.loading.value"
          :error="readerState.error.value"
          :navigation-error="readerState.navigationError.value"
          :reading-error="readingError"
          :pending-reading="pendingReading"
          :ancestry="readerState.ancestry.value"
          :queue-state="rounds.queueState.value"
          :mobile-reader-active="mobile.mobileReaderActive.value"
          :mobile-list-hidden="mobile.mobileListHidden.value"
          :context-open="contextOpen"
          :mobile-actions-open="mobile.mobileActionsOpen.value"
          :in-round="rounds.inRound.value"
          :has-session="!!session"
          :can-share="canShare"
          :workbench="workbench"
          :editing-content="editingContent"
          :editable-text="readerState.editableText.value"
          :busy="busy"
          :moving="rounds.moving.value"
          :arranging="rounds.arranging.value"
          :exporting="readerState.exporting.value"
          :saving-details="records.savingDetails.value"
          :can-move="rounds.canMove.value"
          :has-original="!!readerState.original.value"
          :duplicates-count="readerState.duplicates.value.length"
          :excerpt="readerState.excerpt.value"
          :reader-actions="readerActions"
          :get-media="getMedia"
          @close-mobile-reader="mobile.closeMobileReader"
          @open-mobile-context="mobile.openMobileContext"
          @open-mobile-actions="mobile.mobileActionsOpen.value = true"
          @toggle-context="contextOpen = !contextOpen"
          @select-ancestry="readerState.ancestrySource.value = $event"
          @begin-edit="beginEdit"
          @close-edit="editingContent = false"
          @saved-edit="editingContent = false"
          @open-details="records.openDetails"
          @open-versions="readerState.versionsOpen.value = true"
          @download="readerState.download"
          @open-delete="records.openDelete"
          @open-read-schedule="rounds.openReadSchedule"
          @open-defer="rounds.openDefer"
          @open-interval-reset="rounds.openIntervalReset"
          @arrange="rounds.arrange"
          @reload="readerState.load"
          @select="readerState.select"
          @position="onReaderPosition"
          @wiki="openWiki"
          @open-document="records.openDocumentSource"
          @open-origin="readerState.originOpen.value = true"
          @create-from-whole-excerpt="records.createFromWholeExcerpt"
          @show-excerpt-matches="contextSidebar?.showExcerptMatches()"
          @open-excerpt="records.openExcerpt"
          @create-from-excerpt="
            (type) =>
              readerState.excerpt.value &&
              source &&
              emit('create', readerState.excerpt.value, source.format, type)
          "
          @share-excerpt="readerState.excerpt.value && emit('share', readerState.excerpt.value)"
          @add-annotation="addAnnotation"
        />
        <SourceEmptyState
          v-else
          mode="queue-empty"
          :has-sources="library.sources.length > 0"
          :has-filters="queue.hasFilters.value"
          :view="queue.view.value"
          :can-import="!session"
          :busy="busy"
          :moving="rounds.moving.value"
          @import="triggerEmptyImport"
        />
        <div
          v-if="source && !rounds.roundEnded.value"
          v-show="contextOpen"
          class="reading-splitter reading-splitter-right"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          :aria-label="t('调整上下文宽度')"
          :aria-valuenow="panels.right.value"
          aria-valuemin="180"
          aria-valuemax="380"
          @pointerdown="panels.start($event, 'right')"
          @pointermove="panels.move"
          @pointerup="panels.end"
          @pointercancel="panels.cancel"
          @lostpointercapture="panels.cancel"
          @keydown="panels.keyboard($event, 'right')"
        />
        <SourceContextSidebar
          v-if="source && !rounds.roundEnded.value"
          v-show="contextOpen"
          ref="contextSidebar"
          :source="source"
          :library="library"
          :scope="scope"
          :knowledge="knowledge"
          :wiki-target="wikiTarget"
          :busy="busy"
          :in-round="rounds.inRound.value"
          :moving="rounds.moving.value"
          :arranging="rounds.arranging.value"
          :today="today"
          :text="readerState.loading.value || readerState.error.value ? '' : readerState.text.value"
          :selection="readerState.excerpt.value"
          :can-locate="canLocateExcerpt"
          :can-set-study-priority="!!workbench?.setPriority"
          :linked="readerState.linked.value"
          :saved-excerpts="readerState.savedExcerpts.value"
          :workbench="workbench"
          :read-properties="readProperties"
          :read="read"
          :get-media="getMedia"
          @open-search-result="records.openSearchResult"
          @close-wiki-preview="wikiTarget = undefined"
          @edit-note="emit('edit', $event)"
          @locate-excerpt="records.locateExcerpt"
          @open-excerpt-source="records.openExcerptSource"
          @change-study-priority="rounds.changeStudyPriority"
          @change-priority="rounds.changePriority"
        />
      </div>
    </template>
    <MaterialImport
      v-if="!session"
      :open="importer.importing.value"
      :scope="scope"
      :busy="
        busy ||
        rounds.moving.value ||
        rounds.inRound.value ||
        editingContent ||
        Boolean(contextSidebar?.isAnnotationsDirty())
      "
      :reading-file="importer.readingFile.value"
      :import-error="importer.importError.value"
      :action-error="actionError"
      :import-form="importer.form"
      @close="importer.closeImport"
      @file-selected="importer.handleFileSelected"
      @update:import-field="updateImportField"
      @submit="importer.submitImport"
      @imported="handleUnifiedImported"
    />
    <CollectionImport
      v-if="collection && !session"
      ref="collectionImport"
      :api="collection"
      :scope="scope"
      :busy="busy || rounds.moving.value || rounds.inRound.value"
      :read-clipboard="readClipboard"
      @collected="collected"
      @activity="collecting = $event"
    />
    <SourceContextOverlays
      :sources="library.sources"
      :source="source"
      :text="readerState.text.value"
      :now="now"
      :scheduling="scheduling"
      :batch-draft="rounds.batchDraft.value"
      :saving-batch="rounds.savingBatch.value"
      :busy="busy"
      :action-error="actionError"
      :ancestry-source="readerState.ancestrySource.value"
      :viewed-excerpt="readerState.viewedExcerpt.value"
      :viewed-selection="readerState.viewedSelection.value"
      :origin-open="readerState.originOpen.value"
      :original="readerState.original.value"
      :save-batch="rounds.saveBatch"
      :read="read"
      :get-media="getMedia"
      @close-batch="rounds.batchDraft.value = undefined"
      @close-ancestry="readerState.ancestrySource.value = undefined"
      @close-viewed-excerpt="readerState.viewingExcerptId.value = ''"
      @close-origin="readerState.originOpen.value = false"
    />
    <SourceScheduleModals
      v-model:scheduling-read="rounds.schedulingRead.value"
      v-model:resetting-interval="rounds.resettingInterval.value"
      v-model:deferring="rounds.deferring.value"
      v-model:schedule-mode="rounds.scheduleMode.value"
      v-model:reading-feedback="rounds.readingFeedback.value"
      v-model:defer-date="rounds.deferDate.value"
      :source="source"
      :now="now"
      :scheduling="scheduling"
      :selected-plan="rounds.selectedPlan.value"
      :defer-options="rounds.deferOptions.value"
      :busy="busy"
      :arranging="rounds.arranging.value"
      :can-move="rounds.canMove.value"
      :action-error="actionError"
      @save-read-schedule="rounds.saveReadSchedule"
      @reset-interval="rounds.arrange({ type: 'reset-interval' })"
      @save-defer="rounds.arrange({ type: 'defer', date: $event })"
    />
    <SourceRecordModals
      :source="source"
      :versions-open="readerState.versionsOpen.value"
      :details-draft="records.detailsDraft.value"
      :saving-details="records.savingDetails.value"
      :excerpt-draft="records.excerptDraft.value"
      :excerpt-title="records.excerptTitle.value"
      :saving-excerpt="records.savingExcerpt.value"
      :deleting="records.deleting.value"
      :linked-count="readerState.linked.value.length"
      :has-child-excerpts="hasChildExcerpts"
      :busy="busy"
      :action-error="actionError"
      @close-versions="readerState.versionsOpen.value = false"
      @open-version="readerState.openVersion"
      @close-details="records.detailsDraft.value = undefined"
      @update:details-title="
        records.detailsDraft.value && (records.detailsDraft.value.details.title = $event)
      "
      @update:details-url="
        records.detailsDraft.value && (records.detailsDraft.value.details.url = $event)
      "
      @save-details="records.saveDetails"
      @close-excerpt="records.excerptDraft.value = undefined"
      @update:excerpt-title="records.excerptTitle.value = $event"
      @save-excerpt="records.saveExcerpt"
      @close-delete="records.deleting.value = false"
      @confirm-delete="records.remove"
    />
    <SourceMobileControls
      :source="source"
      :is-mobile="mobile.isMobile.value"
      :mobile-reader-active="mobile.mobileReaderActive.value"
      :mobile-actions-open="mobile.mobileActionsOpen.value"
      :editing-content="editingContent"
      :editable-text="readerState.editableText.value"
      :round-ended="rounds.roundEnded.value"
      :has-session="!!session"
      :has-workbench="!!workbench"
      :has-decks="library.decks.length > 0"
      :has-original="!!readerState.original.value"
      :reader-ready="readerReady"
      :reading-percent="readerState.readingPercent.value"
      :excerpt="readerState.excerpt.value"
      :saved-excerpts-count="readerState.savedExcerpts.value.length"
      :queue-state="rounds.queueState.value"
      :busy="busy"
      :saving-reading="Boolean(reading.savingId?.value)"
      :moving="rounds.moving.value"
      :arranging="rounds.arranging.value"
      :loading="readerState.loading.value"
      :has-error="!!readerState.error.value"
      :exporting="readerState.exporting.value"
      :saving-details="records.savingDetails.value"
      :can-move="rounds.canMove.value"
      @close-mobile-reader="mobile.closeMobileReader"
      @close-mobile-actions="mobile.mobileActionsOpen.value = false"
      @remember="remember"
      @handle-mobile-excerpt="mobile.handleMobileExcerpt"
      @open-read-schedule="rounds.openReadSchedule"
      @arrange="rounds.arrange"
      @open-excerpt="records.openExcerpt"
      @create-from-excerpt="
        readerState.excerpt.value &&
        source &&
        emit('create', readerState.excerpt.value, source.format)
      "
      @open-origin="readerState.originOpen.value = true"
      @create-from-whole-excerpt="records.createFromWholeExcerpt"
      @open-mobile-context="mobile.openMobileContext"
      @begin-edit="beginEdit"
      @open-details="records.openDetails"
      @open-defer="rounds.openDefer"
      @open-interval-reset="rounds.openIntervalReset"
      @restart-reader="readerPane?.restartReader()"
      @open-versions="readerState.versionsOpen.value = true"
      @download="readerState.download"
      @open-delete="records.openDelete"
    />
  </AppPage>
</template>

<style scoped>
.sources-layout {
  display: grid;
  grid-template-columns: var(--reading-list-width) 12px minmax(0, 1fr);
  gap: 0;
  align-items: start;
}
.sources-layout.has-context {
  grid-template-columns: var(--reading-list-width) 12px minmax(0, 1fr) 12px var(
      --reading-context-width
    );
}
.sources-layout.round-layout {
  grid-template-columns: minmax(0, 1fr);
}
.sources-layout.round-layout.has-context {
  grid-template-columns: minmax(0, 1fr) 12px var(--reading-context-width);
}
.reading-splitter {
  align-self: stretch;
  min-height: 10rem;
  position: relative;
  touch-action: none;
  cursor: col-resize;
}
.reading-splitter::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--ui-border-muted);
  border-radius: 2px;
  transition:
    background-color var(--motion-base) ease-out,
    width var(--motion-base) ease-out;
}
.reading-splitter:hover::after,
.reading-splitter:focus-visible::after {
  width: 2px;
  background: var(--green);
}
.reading-splitter:focus-visible {
  outline: 2px solid var(--green);
  outline-offset: -2px;
}
@media (max-width: 1100px) {
  .sources-layout,
  .sources-layout.has-context,
  .sources-layout.round-layout.has-context {
    grid-template-columns: minmax(0, 1fr);
    gap: 1.25rem;
  }
  .reading-splitter {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .reading-splitter::after {
    transition: none;
  }
}
@media (max-width: 720px) {
  .sources-page.source-mobile-list-active :deep(.source-reader),
  .sources-page.source-mobile-list-active :deep(.source-queue-empty),
  .sources-page.source-mobile-list-active :deep(.source-context-panel),
  .sources-page.source-mobile-list-active .reading-splitter {
    display: none;
  }
  .sources-page.source-mobile-list-active :deep(.source-list) {
    max-height: none;
    overflow: visible;
    padding: 0;
    border: 0;
    border-top: 1px solid var(--app-soft-line);
    border-bottom: 1px solid var(--app-soft-line);
    border-radius: 0;
    background: transparent;
    gap: 0;
  }
  .sources-page.source-mobile-list-active :deep(.source-list-item) {
    padding: 0.75rem 0.25rem;
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  .sources-page.source-mobile-list-active :deep(.source-list-item + .source-list-item) {
    border-top: 1px solid var(--app-soft-line);
  }
  .sources-page.source-mobile-list-active :deep(.source-list-item.selected) {
    background: transparent;
  }
  .sources-page.source-mobile-list-active :deep(.source-list-title) {
    min-height: 44px;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
  }
  .sources-page.source-mobile-list-active :deep(.source-item-reading) {
    display: none;
  }
  .sources-page.source-mobile-list-active :deep(.source-list-switch button.ui-button),
  .sources-page.source-mobile-list-active :deep(.source-queue-filters button.ui-button),
  .sources-page.source-mobile-list-active :deep(.source-tools button.ui-button),
  .sources-page.source-mobile-list-active :deep(.source-list-pages button.ui-button) {
    min-height: var(--touch-min, 44px);
    white-space: nowrap;
  }
  .sources-page.source-mobile-reader-active {
    padding-top: 0;
    padding-bottom: calc(var(--mobile-cmdbar-h, 62px) + var(--safe-bottom, 0px) + 48px);
  }
  .sources-page.source-mobile-reader-active :deep(.source-list),
  .sources-page.source-mobile-reader-active :deep(.source-studio-bar),
  .sources-page.source-mobile-reader-active :deep(.source-filters),
  .sources-page.source-mobile-reader-active :deep(.source-selection-toolbar),
  .sources-page.source-mobile-reader-active .reading-splitter,
  .sources-page.source-mobile-reader-active :deep(.source-header-actions),
  .sources-page.source-mobile-reader-active :deep(.source-control-strip),
  .sources-page.source-mobile-reader-active :deep(.reading-progress) {
    display: none;
  }
  .sources-page.source-mobile-reader-active :deep(.source-reader) {
    padding: 0.75rem 0 1.5rem;
    background: transparent;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .sources-page.source-mobile-reader-active :deep(.source-reader h2) {
    font-size: 1.375rem;
    line-height: 1.3;
  }
  .sources-page.source-mobile-reader-active :deep(.source-markdown-preview) {
    max-height: max(
      16rem,
      calc(
        100dvh - var(--mobile-topbar-h, 50px) - var(--mobile-cmdbar-h, 62px) -
          var(--safe-top, 0px) - var(--safe-bottom, 0px) - 110px
      )
    );
    overflow: auto;
    -webkit-overflow-scrolling: touch;
    font-size: var(--font-size-reading, 1.0625rem);
    line-height: var(--line-height-reading, 1.75);
  }
  .sources-page.source-mobile-reader-active :deep(.source-markdown-preview blockquote) {
    border-left-width: 1px;
  }
  .sources-page.source-mobile-reader-active :deep(.source-text) {
    font-size: var(--font-size-reading, 1.0625rem);
    line-height: var(--line-height-reading, 1.75);
  }
}
</style>
