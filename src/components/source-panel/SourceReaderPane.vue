<script setup lang="ts">
import { computed, ref } from 'vue'
import { UiButton } from '../ui'
import SourceReader from '../SourceReader.vue'
import SourceContentEditor from '../SourceContentEditor.vue'
import SourceReaderControls from './SourceReaderControls.vue'
import type { MaterialWorkbenchActions } from '../material-workbench-actions'
import { t, type DisplayMessage } from '../../i18n'
import type { Library } from '../../core/model'
import type { MaterialLocator } from '../../core/material-data'
import type {
  ReadingUpdate,
  Source,
  SourceExcerpt,
  SourceQueueAction,
} from '../../core/source-data'
import type { SourceQueueState } from '../../core/source-queue'
import type { ReadingProgress } from '../../composables/useReadingProgress'
import type { MenuAction } from '../../input/menus'
import type { ReaderHandle } from './useReadingRoundActions'

const props = defineProps<{
  source: Source
  library: Library
  scope: string
  reading: ReadingProgress
  text: string
  loading: boolean
  error: DisplayMessage
  navigationError: DisplayMessage
  readingError?: DisplayMessage
  pendingReading: boolean
  ancestry: readonly { source: Source }[]
  queueState?: SourceQueueState
  mobileReaderActive: boolean
  mobileListHidden: boolean
  contextOpen: boolean
  mobileActionsOpen: boolean
  inRound: boolean
  hasSession: boolean
  canShare?: boolean
  workbench?: MaterialWorkbenchActions
  editingContent: boolean
  editableText: boolean
  busy: boolean
  moving: boolean
  arranging: boolean
  exporting: boolean
  savingDetails: boolean
  canMove: boolean
  hasOriginal: boolean
  duplicatesCount: number
  excerpt?: SourceExcerpt
  readerActions: MenuAction[]
  getMedia?: (id: string) => Promise<Blob | undefined>
}>()

const emit = defineEmits<{
  closeMobileReader: []
  openMobileContext: []
  openMobileActions: []
  toggleContext: []
  selectAncestry: [source: Source]
  beginEdit: []
  closeEdit: []
  savedEdit: []
  openDetails: []
  openVersions: []
  download: []
  openDelete: []
  changeStudyPriority: [value: number | undefined]
  changePriority: [value: string]
  openReadSchedule: []
  openDefer: []
  openIntervalReset: []
  arrange: [action: SourceQueueAction]
  reload: []
  remember: []
  select: [sourceId: string, start: number, end: number, locator?: MaterialLocator]
  position: [update: ReadingUpdate]
  wiki: [target: string]
  openDocument: [id: string, locator?: MaterialLocator]
  openOrigin: []
  createFromWholeExcerpt: []
  showExcerptMatches: []
  openExcerpt: []
  createFromExcerpt: [type?: 'cloze']
  shareExcerpt: []
  addAnnotation: []
}>()

const contentEditor = ref<InstanceType<typeof SourceContentEditor>>()
const reader = ref<InstanceType<typeof SourceReader>>()

const initialReaderSelection = computed(() => {
  const current = props.source
  if (
    current.origin?.locator?.kind === 'image' &&
    current.document?.format === 'image' &&
    !current.derived
  ) {
    return {
      locator: {
        ...current.origin.locator,
        sourceId: current.id,
        versionId: current.mediaId,
      },
      text: props.text,
      projection: { start: 0, end: props.text.length },
    }
  }
  return undefined
})

const originalMediaName = computed(
  () =>
    props.library.media.find((item) => item.id === props.source.document?.originalMediaId)?.name,
)

const readerReady = computed(() => Boolean(reader.value?.ready))

defineExpose({
  readerReady,
  getReader: () => reader.value as unknown as ReaderHandle | undefined,
  flushContentEditor: () => contentEditor.value?.flush() ?? Promise.resolve(true),
  restartReader: () => reader.value?.restart(),
})
</script>

<template>
  <section class="source-reader app-section-stack">
    <SourceReaderControls
      :source="source"
      :library="library"
      :ancestry="ancestry"
      :queue-state="queueState"
      :mobile-reader-active="mobileReaderActive"
      :context-open="contextOpen"
      :mobile-actions-open="mobileActionsOpen"
      :in-round="inRound"
      :has-session="hasSession"
      :has-workbench="!!workbench"
      :can-set-study-priority="!!workbench?.setPriority"
      :editing-content="editingContent"
      :editable-text="editableText"
      :busy="busy"
      :saving-reading="Boolean(reading.savingId?.value)"
      :moving="moving"
      :arranging="arranging"
      :loading="loading"
      :has-error="!!error"
      :exporting="exporting"
      :saving-details="savingDetails"
      :can-move="canMove"
      @close-mobile-reader="emit('closeMobileReader')"
      @open-mobile-context="emit('openMobileContext')"
      @open-mobile-actions="emit('openMobileActions')"
      @toggle-context="emit('toggleContext')"
      @select-ancestry="emit('selectAncestry', $event)"
      @begin-edit="emit('beginEdit')"
      @open-details="emit('openDetails')"
      @open-versions="emit('openVersions')"
      @download="emit('download')"
      @open-delete="emit('openDelete')"
      @change-study-priority="emit('changeStudyPriority', $event)"
      @change-priority="emit('changePriority', $event)"
      @open-read-schedule="emit('openReadSchedule')"
      @open-defer="emit('openDefer')"
      @open-interval-reset="emit('openIntervalReset')"
      @arrange="emit('arrange', $event)"
    />
    <SourceContentEditor
      v-if="editingContent && workbench"
      ref="contentEditor"
      :source="source"
      :text="text"
      :scope="scope"
      :busy="busy"
      :prepare="workbench.prepareEditor"
      :write-draft="workbench.writeDraft"
      :discard-draft="workbench.discardDraft"
      :save="workbench.editContent"
      @close="emit('closeEdit')"
      @saved="emit('savedEdit')"
    />
    <p v-else-if="loading" role="status">{{ t('正在读取原文…') }}</p>
    <template v-else-if="error"
      ><p class="import-warning" role="alert">{{ t(error) }}</p>
      <UiButton variant="secondary" type="button" @click="emit('reload')">
        {{ t('重试') }}
      </UiButton></template
    >
    <template v-else>
      <div
        class="reading-progress"
        :data-reading-status="
          readingError ? 'error' : pendingReading ? 'pending' : source.reading ? 'saved' : 'empty'
        "
      >
        <p v-if="readingError" class="import-warning" role="alert">{{ t(readingError) }}</p>
        <p v-else class="form-note" role="status">
          {{
            t(
              pendingReading
                ? '正在保存阅读位置…'
                : source.reading
                  ? '阅读位置已保存'
                  : '阅读位置会自动保存。',
            )
          }}
        </p>
        <div class="source-actions">
          <UiButton
            v-if="readingError"
            variant="ghost"
            type="button"
            :disabled="busy"
            @click="reading.flush()"
          >
            {{ t('重试保存位置') }}
          </UiButton>
          <UiButton
            variant="ghost"
            type="button"
            :disabled="busy || !readerReady"
            @click="emit('remember')"
          >
            {{ t('保存阅读位置') }}
          </UiButton>
          <UiButton
            variant="ghost"
            type="button"
            :disabled="busy || !readerReady"
            @click="reader?.restart()"
          >
            {{ t('从头阅读') }}
          </UiButton>
        </div>
      </div>
      <div class="app-section-divider app-section-stack">
        <SourceReader
          v-if="!mobileListHidden"
          :key="source.id + ':' + source.mediaId"
          ref="reader"
          :actions="readerActions"
          :hold-reading="reading.holdForAction"
          :editable="!!workbench && !hasSession"
          :busy="busy"
          :get-media="getMedia"
          :source="source"
          :sources="library.sources"
          :initial-selection="initialReaderSelection"
          :text="text"
          :scope="scope"
          :original-name="originalMediaName"
          @change-text="workbench?.editContent($event)"
          @select="(id, start, end, locator) => emit('select', id, start, end, locator)"
          @position="emit('position', $event)"
          @wiki="emit('wiki', $event)"
          @wiki-preview="emit('wiki', $event)"
          @open="(id, locator) => emit('openDocument', id, locator)"
        />
      </div>
      <div v-if="source.kind === 'excerpt'" class="source-excerpt-tools">
        <p v-if="!hasOriginal" class="form-note">{{ t('原文已删除，摘录内容仍保留。') }}</p>
        <div class="source-actions">
          <UiButton
            v-if="hasOriginal"
            variant="secondary"
            type="button"
            :disabled="busy"
            @click="emit('openOrigin')"
          >
            {{ t('查看出处') }}
          </UiButton>
          <UiButton
            variant="primary"
            type="button"
            :disabled="busy || !library.decks.length"
            @click="emit('createFromWholeExcerpt')"
          >
            {{ t('用此摘录制卡') }}
          </UiButton>
        </div>
      </div>
      <p v-if="duplicatesCount" class="source-duplicate" role="status">
        <span>{{ t('这段原文已有 {count} 份摘录。', { count: duplicatesCount }) }}</span>
        <UiButton
          variant="ghost"
          type="button"
          :disabled="busy || moving"
          @click="emit('showExcerptMatches')"
        >
          {{ t('查看已有摘录') }}
        </UiButton>
      </p>
      <div class="source-excerpt-action">
        <span>{{
          excerpt ? t('已选 {count} 个字符', { count: excerpt.quote.length }) : t('尚未选取摘录')
        }}</span>
        <UiButton
          variant="secondary"
          type="button"
          :disabled="busy || !excerpt"
          @click="emit('openExcerpt')"
        >
          {{ t('保存为摘录') }}
        </UiButton>
        <UiButton
          variant="primary"
          type="button"
          :disabled="busy || !excerpt || !library.decks.length"
          @click="emit('createFromExcerpt')"
        >
          {{ t('用摘录制卡') }}
        </UiButton>
        <UiButton
          v-if="canShare"
          variant="secondary"
          type="button"
          :disabled="busy || !excerpt || !library.decks.length"
          @click="emit('shareExcerpt')"
        >
          {{ t('通过 MCP 制卡') }}
        </UiButton>
        <UiButton
          v-if="workbench"
          variant="secondary"
          :disabled="busy || !excerpt || !library.decks.length"
          @click="emit('createFromExcerpt', 'cloze')"
          >{{ t('制作挖空卡') }}</UiButton
        >
        <UiButton
          v-if="workbench"
          variant="ghost"
          :disabled="busy || !excerpt"
          @click="emit('addAnnotation')"
          >{{ t('添加批注') }}</UiButton
        >
      </div>
      <p v-if="!library.decks.length" class="form-note">
        {{ t('请先新建一个卡组，再用摘录制卡。') }}
      </p>
    </template>
    <p v-if="navigationError" class="import-warning" role="alert">{{ t(navigationError) }}</p>
  </section>
</template>

<style scoped>
.source-reader {
  min-width: 0;
  padding: 1.75rem 2rem;
  background: var(--ui-bg);
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
}
.source-actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}
.reading-progress {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.reading-progress p {
  margin: 0;
}
.source-excerpt-tools {
  display: grid;
  gap: 0.75rem;
}
.source-excerpt-tools p {
  margin: 0;
}
.source-duplicate {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--ui-bg-muted);
}
.source-excerpt-action {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  justify-content: space-between;
  align-items: center;
  padding: 0.625rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
@media (max-width: 1100px) {
  .source-reader {
    padding: 1.5rem;
  }
  .source-reader :deep(.source-text) {
    min-height: 20rem;
  }
}
@media (max-width: 720px) {
  .source-reader {
    padding: 1.25rem;
  }
}
</style>
