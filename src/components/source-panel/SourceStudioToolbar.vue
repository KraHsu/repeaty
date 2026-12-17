<script setup lang="ts">
import { computed } from 'vue'
import type { MaterialSearchHit } from '@repeaty/plugin-api'
import { ListChecks, ListFilter, PanelRight } from '@lucide/vue'
import { UiButton, UiIconButton, UiInput, UiSelect } from '../ui'
import MaterialSearch from '../MaterialSearch.vue'
import { t } from '../../i18n'
import type { MaterialKnowledge } from '../../composables/material-knowledge'
import type { SourceFilter, SourceQueueView } from '../../core/source-queue'
import { KIND_LABELS, PRIORITY_BADGES, QUEUE_LABELS, QUEUE_VIEWS } from './constants'

const props = defineProps<{
  scope: string
  busy: boolean
  moving: boolean
  arranging: boolean
  inRound: boolean
  knowledge: MaterialKnowledge
  view: SourceQueueView
  counts: Record<SourceQueueView, number>
  filtersOpen: boolean
  hasFilters: boolean
  bulkOpen: boolean
  selectionCount: number
  contextOpen: boolean
  query: string
  kind: NonNullable<SourceFilter['kind']>
  priority: NonNullable<SourceFilter['priority']>
  filteredCount: number
  filteredReadyCount: number
  hasSource: boolean
  canMove: boolean
}>()

const emit = defineEmits<{
  'update:view': [value: SourceQueueView]
  'update:filtersOpen': [value: boolean]
  'update:contextOpen': [value: boolean]
  'update:query': [value: string]
  'update:kind': [value: NonNullable<SourceFilter['kind']>]
  'update:priority': [value: NonNullable<SourceFilter['priority']>]
  openSearchResult: [hit: MaterialSearchHit]
  searchSettings: []
  toggleBulk: []
  beginFilteredRound: []
  resetFilters: []
  selectVisible: []
  selectFiltered: []
  clearBulk: []
  openBatch: []
}>()

const kindItems = computed(() =>
  Object.entries(KIND_LABELS).map(([value, label]) => ({
    label: t(label),
    value,
  })),
)

const priorityItems = computed(() => [
  { label: t('全部优先级'), value: 'all' },
  ...Object.entries(PRIORITY_BADGES).map(([value, label]) => ({
    label: t(label),
    value,
  })),
])

const controlsDisabled = computed(() => props.busy || props.moving || props.arranging)
</script>

<template>
  <section class="source-studio-bar">
    <slot name="leading" />
    <nav class="source-queue-filters" :aria-label="t('阅读队列')">
      <UiButton
        v-for="value in QUEUE_VIEWS"
        :key="value"
        variant="ghost"
        type="button"
        :aria-pressed="view === value"
        :disabled="controlsDisabled || inRound"
        @click="emit('update:view', value)"
      >
        {{ t(QUEUE_LABELS[value]) }}
        <span class="source-queue-count" :data-zero="!counts[value] || undefined">{{
          counts[value]
        }}</span>
      </UiButton>
    </nav>
    <MaterialSearch
      class="source-studio-search"
      :scope="scope"
      :busy="busy"
      :knowledge="knowledge"
      @open="emit('openSearchResult', $event)"
      @settings="emit('searchSettings')"
    />
    <div class="source-tools">
      <UiIconButton
        :label="t('筛选材料')"
        :aria-expanded="filtersOpen"
        :aria-pressed="hasFilters"
        @click="emit('update:filtersOpen', !filtersOpen)"
        ><ListFilter :size="16" aria-hidden="true"
      /></UiIconButton>
      <UiIconButton
        :label="t('批量选择')"
        :aria-expanded="bulkOpen || !!selectionCount"
        @click="emit('toggleBulk')"
        ><ListChecks :size="16" aria-hidden="true"
      /></UiIconButton>
      <UiIconButton
        :label="t('上下文')"
        :aria-expanded="contextOpen"
        @click="emit('update:contextOpen', !contextOpen)"
        ><PanelRight :size="16" aria-hidden="true"
      /></UiIconButton>
    </div>
  </section>
  <section v-show="filtersOpen" class="source-filters" :aria-label="t('材料筛选')">
    <div class="source-filter-fields">
      <div class="source-filter-field source-search">
        <label for="source-search">{{ t('搜索材料') }}</label>
        <UiInput
          id="source-search"
          :model-value="query"
          type="search"
          :placeholder="t('搜索标题')"
          :disabled="controlsDisabled"
          @update:model-value="emit('update:query', String($event ?? ''))"
        />
      </div>
      <div class="source-filter-field">
        <label for="source-kind-filter">{{ t('材料类型') }}</label>
        <UiSelect
          id="source-kind-filter"
          :items="kindItems"
          :model-value="kind"
          :disabled="controlsDisabled"
          @update:model-value="emit('update:kind', $event as NonNullable<SourceFilter['kind']>)"
        />
      </div>
      <div class="source-filter-field">
        <label for="source-priority-filter">{{ t('优先级筛选') }}</label>
        <UiSelect
          id="source-priority-filter"
          :items="priorityItems"
          :model-value="priority"
          :disabled="controlsDisabled"
          @update:model-value="
            emit('update:priority', $event as NonNullable<SourceFilter['priority']>)
          "
        />
      </div>
    </div>
    <div class="source-filter-footer">
      <div class="source-actions">
        <UiButton
          variant="secondary"
          type="button"
          :disabled="controlsDisabled || !filteredReadyCount || (hasSource && !canMove)"
          aria-describedby="source-filter-count"
          @click="emit('beginFilteredRound')"
        >
          {{ t('阅读筛选结果') }}
        </UiButton>
        <UiButton
          v-if="hasFilters"
          variant="ghost"
          type="button"
          :disabled="controlsDisabled"
          @click="emit('resetFilters')"
        >
          {{ t('清除筛选') }}
        </UiButton>
      </div>
      <p id="source-filter-count" class="form-note" role="status">
        {{
          t('本列表 {count} 篇，其中 {ready} 篇待阅读。', {
            count: filteredCount,
            ready: filteredReadyCount,
          })
        }}
      </p>
    </div>
  </section>
  <section
    v-if="filteredCount && (bulkOpen || selectionCount)"
    class="source-selection-toolbar"
    :aria-label="t('批量选择材料')"
  >
    <p role="status">{{ t('已选 {count} 篇材料', { count: selectionCount }) }}</p>
    <div class="source-actions">
      <UiButton
        variant="ghost"
        type="button"
        :disabled="controlsDisabled"
        @click="emit('selectVisible')"
      >
        {{ t('选择本页') }}
      </UiButton>
      <UiButton
        variant="ghost"
        type="button"
        :disabled="controlsDisabled"
        @click="emit('selectFiltered')"
      >
        {{ t('选择全部筛选结果（{count}）', { count: filteredCount }) }}
      </UiButton>
      <UiButton
        v-if="selectionCount"
        variant="ghost"
        type="button"
        :disabled="controlsDisabled"
        @click="emit('clearBulk')"
      >
        {{ t('取消选择') }}
      </UiButton>
      <UiButton
        variant="secondary"
        type="button"
        :disabled="controlsDisabled || !selectionCount"
        @click="emit('openBatch')"
      >
        {{ t('批量安排') }}
      </UiButton>
    </div>
  </section>
</template>

<style scoped>
.source-studio-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  margin-bottom: 0.875rem;
}
.source-studio-bar > :slotted(.material-sections) {
  margin: 0;
}
.source-studio-search {
  flex: 1 1 12rem;
  min-width: 10rem;
}
.source-filters {
  padding: 0.875rem 1rem;
  margin-bottom: 1rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-panel-mid);
}
.source-filter-fields {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) repeat(2, minmax(0, 1fr));
  gap: 1rem;
}
.source-filter-field {
  display: grid;
  min-width: 0;
  gap: 0.375rem;
}
.source-filter-fields label {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.source-filter-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem 1rem;
  margin-top: 0.875rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--ui-border-muted);
}
.source-filter-footer p {
  margin: 0;
}
.source-tools {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  margin-left: auto;
}
.source-tools :deep(button.ui-button) {
  color: var(--ui-text-muted);
}
.source-queue-filters {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.125rem;
}
.source-queue-filters :deep(button.ui-button) {
  min-height: 1.75rem;
  gap: 0.3125rem;
  padding-inline: 0.5rem;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  transition:
    background-color var(--motion-base) ease-out,
    color var(--motion-base) ease-out;
}
.source-queue-filters :deep(button.ui-button:hover:not([aria-pressed='true'])) {
  background: var(--app-fill-hover);
  color: var(--ui-text);
}
.source-queue-filters :deep(button.ui-button[aria-pressed='true']) {
  background: var(--app-accent-tint);
  color: var(--app-nav-ink);
  font-weight: var(--font-weight-medium);
}
.source-queue-count {
  color: inherit;
  font-variant-numeric: tabular-nums;
}
.source-queue-count[data-zero] {
  color: var(--ui-text-dimmed);
}
.source-tools :deep(button.ui-button[aria-expanded='true']),
.source-tools :deep(button.ui-button[aria-pressed='true']) {
  background: var(--app-selected);
  color: var(--app-nav-ink);
}
.source-selection-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem 1rem;
  padding: 1rem 1.25rem;
  margin-bottom: 1.25rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--paper);
  box-shadow: var(--shadow-card);
}
.source-selection-toolbar p {
  margin: 0;
}
.source-actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}
@media (max-width: 720px) {
  .source-filters {
    padding: 1.25rem;
  }
  .source-filter-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
