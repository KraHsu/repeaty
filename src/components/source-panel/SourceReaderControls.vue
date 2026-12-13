<script setup lang="ts">
import { computed } from 'vue'
import { ChevronLeft, Ellipsis, PanelRight } from '@lucide/vue'
import { UiButton, UiSelect } from '../ui'
import StudyPriorityField from '../StudyPriorityField.vue'
import { studyPriorityOrigin } from '../study-priority-label'
import { duration, locale, t } from '../../i18n'
import type { Library } from '../../core/model'
import type { Source, SourceQueueAction } from '../../core/source-data'
import type { SourceQueueState } from '../../core/source-queue'
import { effectiveSourcePriority } from '../../core/study-priority'
import { formatReadingDate, PRIORITY_LABELS } from './constants'

const props = defineProps<{
  source: Source
  library: Library
  ancestry: readonly { source: Source }[]
  queueState?: SourceQueueState
  mobileReaderActive: boolean
  contextOpen: boolean
  mobileActionsOpen: boolean
  inRound: boolean
  hasSession: boolean
  hasWorkbench: boolean
  canSetStudyPriority: boolean
  editingContent: boolean
  editableText: boolean
  busy: boolean
  savingReading: boolean
  moving: boolean
  arranging: boolean
  loading: boolean
  hasError: boolean
  exporting: boolean
  savingDetails: boolean
  canMove: boolean
}>()

const emit = defineEmits<{
  closeMobileReader: []
  openMobileContext: []
  openMobileActions: []
  toggleContext: []
  selectAncestry: [source: Source]
  beginEdit: []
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
}>()

const priorityItems = computed(() =>
  Object.entries(PRIORITY_LABELS).map(([value, label]) => ({
    label: t(label),
    value,
  })),
)

const inheritedPriority = computed(() =>
  effectiveSourcePriority(
    { ...props.source, studyPriority: undefined, priority: undefined },
    props.library,
  ),
)

const inheritedPriorityOrigin = computed(() =>
  studyPriorityOrigin(props.library, inheritedPriority.value),
)

const studyPriorityModelValue = computed(
  () =>
    props.source.studyPriority ??
    (props.source.priority
      ? ({ high: 1, normal: 5, low: 9 } as const)[props.source.priority]
      : undefined),
)

const queueStateLabel = computed(() => {
  if (props.queueState === 'archived') return t('已归档')
  if (props.source.queue)
    return t('安排于 {date}', {
      date: formatReadingDate(props.source.queue.availableOn, locale.value),
    })
  return t('待阅读')
})
</script>

<template>
  <header v-if="mobileReaderActive" class="source-mobile-reader-header">
    <UiButton
      variant="ghost"
      type="button"
      class="source-mobile-back"
      :disabled="busy || moving || arranging"
      :aria-label="t('返回材料')"
      @click="emit('closeMobileReader')"
    >
      <ChevronLeft :size="20" aria-hidden="true" />
      <span>{{ t('返回材料') }}</span>
    </UiButton>
    <span class="source-mobile-reader-title">{{ source.title }}</span>
    <div class="source-mobile-header-tools">
      <UiButton
        variant="ghost"
        type="button"
        class="source-mobile-icon-btn"
        :aria-expanded="contextOpen"
        :aria-label="t('上下文')"
        @click="emit('openMobileContext')"
      >
        <PanelRight :size="19" aria-hidden="true" />
      </UiButton>
      <UiButton
        variant="ghost"
        type="button"
        class="source-mobile-icon-btn"
        :aria-expanded="mobileActionsOpen"
        :aria-label="t('更多操作')"
        @click="emit('openMobileActions')"
      >
        <Ellipsis :size="20" aria-hidden="true" />
      </UiButton>
    </div>
  </header>
  <div class="source-reader-heading">
    <div>
      <span v-if="source.kind === 'excerpt'" class="source-kind-badge">{{ t('摘录') }}</span>
      <nav v-if="ancestry.length > 1" class="source-ancestry" :aria-label="t('出处路径')">
        <template v-for="entry in ancestry" :key="entry.source.id">
          <span v-if="entry.source.id === source.id" aria-current="page">{{
            entry.source.title
          }}</span>
          <UiButton
            v-else
            variant="ghost"
            type="button"
            :disabled="busy || moving"
            @click="emit('selectAncestry', entry.source)"
          >
            {{ entry.source.title }}
          </UiButton>
        </template>
      </nav>
      <h2>{{ source.title }}</h2>
      <a v-if="source.url" :href="source.url" target="_blank" rel="noopener noreferrer">{{
        source.url
      }}</a>
      <p class="form-note">
        {{ t('保存于 {date}', { date: new Date(source.createdAt).toLocaleString(locale) }) }}
      </p>
    </div>
    <div class="source-actions source-header-actions">
      <UiButton
        v-if="inRound"
        variant="ghost"
        :aria-expanded="contextOpen"
        @click="emit('toggleContext')"
        >{{ t('上下文') }}</UiButton
      >
      <UiButton
        v-if="hasWorkbench && !hasSession && !editingContent && editableText"
        variant="secondary"
        :disabled="busy || moving || loading || hasError"
        @click="emit('beginEdit')"
        >{{ t('编辑正文') }}</UiButton
      >
      <UiButton
        variant="ghost"
        type="button"
        :disabled="busy || moving || arranging || exporting || savingDetails || editingContent"
        @click="emit('openDetails')"
      >
        {{ t('编辑材料信息') }}
      </UiButton>
      <UiButton
        v-if="source.versions?.length"
        variant="ghost"
        type="button"
        :disabled="busy || moving"
        @click="emit('openVersions')"
      >
        {{ t('历史版本') }}
      </UiButton>
      <UiButton
        variant="ghost"
        type="button"
        :disabled="loading || hasError || exporting"
        @click="emit('download')"
      >
        {{ t('导出原文') }}</UiButton
      ><UiButton
        variant="ghost"
        class="source-danger-action"
        type="button"
        :disabled="(busy && !savingReading) || exporting || moving"
        @click="emit('openDelete')"
      >
        {{ t('删除材料') }}
      </UiButton>
    </div>
  </div>
  <div class="source-control-strip">
    <div class="source-reading-actions">
      <span class="source-state-chip">{{ queueStateLabel }}</span>
      <StudyPriorityField
        v-if="canSetStudyPriority"
        id="source-study-priority"
        :model-value="studyPriorityModelValue"
        :inherited-value="inheritedPriority.value"
        :inherited-from="inheritedPriorityOrigin"
        :disabled="busy || arranging"
        @update:model-value="emit('changeStudyPriority', $event)"
      />
      <div v-else class="source-priority-control">
        <label for="source-reading-priority">{{ t('阅读优先级') }}</label>
        <UiSelect
          id="source-reading-priority"
          :items="priorityItems"
          :model-value="source.priority ?? 'normal'"
          :disabled="busy || arranging || moving"
          aria-describedby="source-priority-help"
          @update:model-value="emit('changePriority', String($event ?? ''))"
        />
      </div>
      <div class="source-actions">
        <UiButton
          v-if="queueState !== 'archived'"
          variant="primary"
          type="button"
          :disabled="!canMove"
          @click="emit('openReadSchedule')"
        >
          {{ t('读过，安排下次') }}
        </UiButton>
        <UiButton
          v-if="queueState !== 'ready'"
          variant="secondary"
          type="button"
          :disabled="busy || arranging || moving"
          @click="emit('arrange', { type: 'restore' })"
        >
          {{ t('加入待阅读') }}
        </UiButton>
        <UiButton
          v-if="queueState !== 'archived'"
          variant="secondary"
          type="button"
          :disabled="busy || arranging || moving"
          @click="emit('openDefer')"
        >
          {{ t('稍后阅读') }}
        </UiButton>
        <UiButton
          v-if="queueState !== 'archived'"
          variant="ghost"
          type="button"
          :disabled="busy || arranging || moving"
          @click="emit('arrange', { type: 'archive' })"
        >
          {{ t('归档材料') }}
        </UiButton>
      </div>
    </div>
    <div class="source-control-subrow">
      <p id="source-priority-help" class="form-note source-priority-help">
        {{ t('待阅读先按优先级、再按日期排序。') }}
      </p>
      <div
        v-if="source.readingIntervalDays || source.adaptiveReading"
        class="source-interval-control"
      >
        <p class="form-note">
          {{
            t('上次间隔：{interval}', {
              interval: duration(
                (source.adaptiveReading?.intervalDays ?? source.readingIntervalDays)!,
                'day',
              ),
            })
          }}
        </p>
        <UiButton
          variant="ghost"
          type="button"
          :disabled="busy || arranging || moving"
          @click="emit('openIntervalReset')"
        >
          {{ t('重置间隔') }}
        </UiButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.source-mobile-reader-header {
  position: sticky;
  top: var(--safe-top, 0px);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: var(--mobile-topbar-h, 50px);
  margin: 0 0 0.5rem;
  padding: 0.25rem 0;
  background: var(--app-rail-vibrancy);
  -webkit-backdrop-filter: blur(24px);
  backdrop-filter: blur(24px);
  border-bottom: 1px solid var(--ui-border-muted);
}
.source-mobile-back {
  min-height: 44px;
  padding-inline: 0.5rem;
  gap: 0.125rem;
  color: var(--ui-primary);
  font-weight: var(--font-weight-medium);
  flex-shrink: 0;
}
.source-mobile-reader-title {
  flex: 1;
  min-width: 0;
  font-family: var(--font-heading);
  font-size: 1rem;
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source-mobile-header-tools {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  flex-shrink: 0;
}
.source-mobile-icon-btn {
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  justify-content: center;
  color: var(--ui-text-muted);
}
.source-reader-heading {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1.25rem;
  align-items: flex-start;
  justify-content: space-between;
}
.source-reader-heading > div {
  min-width: 0;
}
.source-reader-heading h2 {
  margin: 0 0 0.375rem;
  font-family: var(--font-heading);
  font-size: 1.5rem;
  font-weight: var(--font-weight-semibold);
  line-height: 1.35;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.source-reader-heading a {
  font-size: var(--font-size-caption);
  overflow-wrap: anywhere;
}
.source-kind-badge {
  display: inline-block;
  justify-self: start;
  margin-bottom: 0.4rem;
  padding: 0.15rem 0.45rem;
  border-radius: var(--radius-xs);
  color: var(--green);
  background: var(--sage);
  font-size: var(--font-size-caption);
}
.source-ancestry {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.75rem;
  margin-bottom: 0.6rem;
  font-size: var(--font-size-meta);
  overflow-wrap: anywhere;
}
.source-ancestry > * {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: left;
}
.source-ancestry > * + *::before {
  content: '/';
  color: var(--muted);
  padding-right: 0.75rem;
}
.source-actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}
.source-header-actions {
  gap: 0.25rem;
}
.source-control-strip {
  display: grid;
  gap: 0.5rem;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.source-reading-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.625rem;
}
.source-control-subrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--ui-border-muted);
}
.source-control-subrow p {
  margin: 0;
}
.source-state-chip {
  display: inline-flex;
  align-items: center;
  padding: 0.15rem 0.5rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-xs);
  background: var(--ui-bg);
  color: var(--ui-text-muted);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
.source-danger-action {
  color: var(--ui-error);
}
.source-priority-control {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  font-size: var(--font-size-body);
}
.source-priority-control :deep([role='combobox']) {
  min-width: 6rem;
  width: auto;
}
.source-interval-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}
.source-interval-control p {
  margin: 0;
}
</style>
