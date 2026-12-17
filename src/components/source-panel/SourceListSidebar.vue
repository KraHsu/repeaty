<script setup lang="ts">
import { BookOpenText, ChevronRight } from '@lucide/vue'
import { UiButton, UiCheckbox, UiIconButton } from '../ui'
import MaterialTree from '../MaterialTree.vue'
import type { MaterialWorkbenchActions } from '../material-workbench-actions'
import { t, locale } from '../../i18n'
import type { Library } from '../../core/model'
import type { Source } from '../../core/source-data'
import { materialLocked } from '../../core/material-sequence'
import { formatFullDateTime, formatSmartDateTime } from '../../core/format-time'
import { sourceQueueState } from '../../core/source-queue'
import {
  formatReadingDate,
  PRIORITY_BADGES,
  sourceProgressPercent,
  type SourceSelection,
} from './constants'

const props = defineProps<{
  library: Library
  scope: string
  today: string
  selectedId: string
  organizationView: 'list' | 'tree'
  visibleSources: readonly Source[]
  filteredSourceIds: ReadonlySet<string>
  effectivePriorityGroups: ReadonlyMap<string, 'high' | 'normal' | 'low'>
  selection: ReadonlyMap<string, SourceSelection>
  bulkOpen: boolean
  isMobile: boolean
  busy: boolean
  moving: boolean
  arranging: boolean
  inRound: boolean
  page: number
  pages: number
  workbench?: MaterialWorkbenchActions
}>()

const emit = defineEmits<{
  'update:organizationView': [value: 'list' | 'tree']
  'update:page': [value: number]
  open: [id: string]
  resume: [id: string]
  toggleSelection: [entry: Source]
}>()

function queueStatusText(entry: Source): string {
  if (entry.document?.container) return t('文档目录')
  if (entry.studySequence?.completed) return t('本章已完成')
  if (materialLocked(entry, props.library.sources)) return t('待前章完成')
  if (sourceQueueState(entry, props.today, props.library.sources) === 'archived') return t('已归档')
  if (entry.queue)
    return t('安排于 {date}', { date: formatReadingDate(entry.queue.availableOn, locale.value) })
  return t('待阅读')
}
</script>

<template>
  <aside class="source-list">
    <div v-if="workbench" class="source-list-switch" :aria-label="t('材料浏览方式')">
      <UiButton
        variant="ghost"
        :aria-pressed="organizationView === 'list'"
        @click="emit('update:organizationView', 'list')"
        >{{ t('列表') }}</UiButton
      >
      <UiButton
        variant="ghost"
        :aria-pressed="organizationView === 'tree'"
        @click="emit('update:organizationView', 'tree')"
        >{{ t('目录') }}</UiButton
      >
    </div>
    <MaterialTree
      v-if="organizationView === 'tree' && workbench"
      :visible-source-ids="filteredSourceIds"
      :scope="scope"
      :library="library"
      :selected-id="selectedId"
      :busy="busy || moving"
      :actions="workbench"
      @open="emit('open', $event)"
    />
    <template v-else>
      <p v-if="!visibleSources.length" class="form-note">{{ t('没有找到材料。') }}</p>
      <div
        v-for="entry in visibleSources"
        :key="entry.id"
        class="source-list-item"
        :class="{ selected: entry.id === selectedId }"
      >
        <label v-if="bulkOpen || selection.size" class="source-selection">
          <UiCheckbox
            :model-value="selection.has(entry.id)"
            :disabled="busy || moving || arranging"
            :aria-label="t('选择材料「{title}」', { title: entry.title })"
            @update:model-value="emit('toggleSelection', entry)"
          />
          <span>{{ t('选择') }}</span>
        </label>
        <div class="source-item-head">
          <UiButton
            variant="ghost"
            class="source-list-title"
            :aria-pressed="entry.id === selectedId"
            :disabled="busy || moving || inRound"
            @click="emit('open', entry.id)"
            @dblclick="entry.reading && emit('resume', entry.id)"
          >
            <strong>{{ entry.title }}</strong></UiButton
          >
          <span v-if="entry.kind === 'excerpt'" class="source-kind-badge">{{ t('摘录') }}</span>
          <ChevronRight
            v-if="isMobile && !(bulkOpen || selection.size)"
            :size="16"
            class="source-list-chev"
            aria-hidden="true"
          />
        </div>
        <div class="source-item-meta">
          <span class="source-format-chip">{{
            entry.document?.format.toUpperCase() ??
            (entry.format === 'markdown' ? 'MD' : t('纯文本'))
          }}</span>
          <time
            class="source-meta-date"
            :datetime="entry.createdAt"
            :title="formatFullDateTime(entry.createdAt)"
            >{{ formatSmartDateTime(entry.createdAt) }}</time
          >
          <span class="source-queue-state">{{ queueStatusText(entry) }}</span>
          <span
            v-if="effectivePriorityGroups.get(entry.id) !== 'normal'"
            class="source-priority-badge"
            :data-priority="effectivePriorityGroups.get(entry.id)"
          >
            {{ t(PRIORITY_BADGES[effectivePriorityGroups.get(entry.id) ?? 'normal']) }}
          </span>
        </div>
        <div v-if="isMobile && entry.reading" class="source-mobile-progress">
          <span class="source-mobile-progress-track" aria-hidden="true">
            <span
              class="source-mobile-progress-fill"
              :style="{ width: `${sourceProgressPercent(entry)}%` }"
            />
          </span>
          <span class="source-mobile-progress-pct">{{ sourceProgressPercent(entry) }}%</span>
        </div>
        <div v-if="entry.reading" class="source-item-reading">
          <time
            :datetime="entry.reading.updatedAt"
            :title="formatFullDateTime(entry.reading.updatedAt)"
            >{{
              t('上次阅读 {date}', { date: formatSmartDateTime(entry.reading.updatedAt) })
            }}</time
          >
          <UiIconButton
            class="source-continue"
            :label="t('继续阅读')"
            :disabled="busy || moving || inRound"
            @click="emit('resume', entry.id)"
          >
            <BookOpenText :size="15" aria-hidden="true" />
          </UiIconButton>
        </div>
      </div>
      <nav v-if="pages > 1" class="source-list-pages" :aria-label="t('材料列表分页')">
        <UiButton
          variant="ghost"
          type="button"
          :disabled="page === 0"
          @click="emit('update:page', page - 1)"
        >
          {{ t('上一页') }}</UiButton
        ><span>{{ page + 1 }} / {{ pages }}</span
        ><UiButton
          variant="ghost"
          type="button"
          :disabled="page + 1 >= pages"
          @click="emit('update:page', page + 1)"
        >
          {{ t('下一页') }}
        </UiButton>
      </nav>
    </template>
  </aside>
</template>

<style scoped>
.source-list {
  display: grid;
  gap: 0.25rem;
  max-height: 75vh;
  overflow: auto;
  padding: 0.375rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
  box-shadow: none;
}
.source-list-switch {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.125rem;
  padding: 0.1875rem;
  margin-bottom: 0.375rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-code-bg);
}
.source-list-switch :deep(button.ui-button) {
  justify-content: center;
  min-height: 1.75rem;
  border: 0;
  border-radius: var(--radius-sm);
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
  transition:
    background-color var(--motion-base) ease-out,
    color var(--motion-base) ease-out;
}
.source-list-switch :deep(button.ui-button[aria-pressed='true']) {
  background: var(--ui-bg);
  color: var(--ui-text);
  box-shadow: var(--shadow-card);
}
.source-list-pages {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
  padding-top: 0.375rem;
  border-top: 1px solid var(--ui-border-muted);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-muted);
}
.source-list-item {
  text-align: left;
  display: grid;
  gap: 0.25rem;
  padding: 0.5rem 0.625rem;
  color: inherit;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  overflow-wrap: anywhere;
  transition:
    background-color var(--motion-base) ease-out,
    border-color var(--motion-base) ease-out;
}
.source-list-item:hover {
  background: var(--app-fill-subtle);
}
.source-list-item.selected {
  background: var(--app-accent-tint);
}
.source-list-item:has(.source-list-title:focus-visible) {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
.source-selection {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-height: var(--ui-control-height);
  cursor: pointer;
  font-size: var(--font-size-meta);
}
.source-item-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.375rem;
}
.source-list-title {
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 0;
  cursor: pointer;
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  line-height: 1.4;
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
.source-list-chev {
  color: var(--ui-text-muted);
  flex-shrink: 0;
  margin-top: 0.15rem;
}
.source-item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.5rem;
}
.source-list-item .source-format-chip {
  padding: 0 0.3rem;
  border-radius: var(--radius-xs);
  background: var(--app-fill-subtle);
  font-size: 0.6875rem;
  letter-spacing: 0.02em;
  color: var(--ui-text-muted);
}
.source-meta-date {
  font-variant-numeric: tabular-nums;
}
.source-item-meta,
.source-item-reading {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.source-item-reading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.25rem 0.5rem;
  min-height: 1.5rem;
  font-variant-numeric: tabular-nums;
}
.source-item-reading :deep(.source-continue) {
  min-width: 1.75rem;
  min-height: 1.75rem;
  margin: -0.25rem -0.25rem -0.25rem 0;
  color: var(--ui-text-muted);
}
.source-item-reading :deep(.source-continue:hover) {
  color: var(--ui-primary);
}
.source-list-item span {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.source-list-item .source-priority-badge {
  justify-self: start;
  padding: 0.05rem 0.4rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-xs);
  color: var(--green);
  background: var(--app-selected);
}
.source-mobile-progress {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.25rem;
}
.source-mobile-progress-track {
  flex: 1;
  min-width: 2.5rem;
  height: 3px;
  border-radius: 2px;
  background: var(--app-fill-hover);
  overflow: hidden;
  display: block;
}
.source-mobile-progress-fill {
  display: block;
  height: 100%;
  background: var(--ui-primary);
}
.source-mobile-progress-pct {
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-muted);
  white-space: nowrap;
}
@media (max-width: 1100px) {
  .source-list {
    max-height: min(22rem, 45vh);
  }
}
</style>
