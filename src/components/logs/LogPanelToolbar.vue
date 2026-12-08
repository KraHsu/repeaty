<script setup lang="ts">
import { computed } from 'vue'
import { Copy, Download, Terminal, Trash2, X } from '@lucide/vue'
import { UiButton, UiInput, UiSelect } from '../ui'
import { t } from '../../i18n'
import type { LogChannel, LogLevel } from '../../logs'

const props = defineProps<{
  channel: LogChannel | 'all'
  level: LogLevel | 'all'
  searchQuery: string
  totalCount: number
  filteredCount: number
  feedback?: string
}>()

const emit = defineEmits<{
  'update:channel': [value: LogChannel | 'all']
  'update:level': [value: LogLevel | 'all']
  'update:searchQuery': [value: string]
  copy: []
  export: []
  clear: []
  close: []
}>()

const channelItems = computed(() => [
  { value: 'all' as const, label: t('全部频道') },
  { value: 'notifications' as const, label: t('通知') },
  { value: 'workspace' as const, label: t('工作目录') },
  { value: 'sync' as const, label: t('同步') },
  { value: 'plugins' as const, label: t('插件') },
  { value: 'diagnostics' as const, label: t('诊断') },
  { value: 'system' as const, label: t('系统') },
])

const levelItems = computed(() => [
  { value: 'all' as const, label: t('全部级别') },
  { value: 'error' as const, label: t('错误') },
  { value: 'warning' as const, label: t('警告') },
  { value: 'info' as const, label: t('信息') },
  { value: 'debug' as const, label: t('调试') },
])

const countLabel = computed(() =>
  props.filteredCount === props.totalCount
    ? String(props.totalCount)
    : `${props.filteredCount}/${props.totalCount}`,
)
</script>

<template>
  <header class="log-toolbar">
    <div class="log-toolbar-heading">
      <Terminal :size="16" class="log-toolbar-icon" aria-hidden="true" />
      <h2 class="log-toolbar-title">{{ t('输出日志') }}</h2>
      <span class="log-toolbar-count" :title="t('共 {count} 条日志', { count: totalCount })">{{
        countLabel
      }}</span>
      <span v-if="feedback" class="log-toolbar-feedback" role="status">{{ t(feedback) }}</span>
    </div>
    <div class="log-toolbar-controls">
      <UiSelect
        class="log-filter-select"
        :items="channelItems"
        :model-value="channel"
        :aria-label="t('频道')"
        @update:model-value="emit('update:channel', $event as LogChannel | 'all')"
      />
      <UiSelect
        class="log-filter-select"
        :items="levelItems"
        :model-value="level"
        :aria-label="t('日志级别')"
        @update:model-value="emit('update:level', $event as LogLevel | 'all')"
      />
      <UiInput
        class="log-search-input"
        type="search"
        :model-value="searchQuery"
        :placeholder="t('搜索日志摘要、错误码或原始数据…')"
        :aria-label="t('搜索日志摘要、错误码或原始数据…')"
        @update:model-value="emit('update:searchQuery', String($event ?? ''))"
      />
      <div class="log-toolbar-actions">
        <UiButton
          variant="ghost"
          icon
          :disabled="!totalCount"
          :aria-label="t('复制日志')"
          :title="t('复制日志')"
          @click="emit('copy')"
        >
          <Copy :size="16" aria-hidden="true" />
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :disabled="!totalCount"
          :aria-label="t('导出日志')"
          :title="t('导出日志')"
          @click="emit('export')"
        >
          <Download :size="16" aria-hidden="true" />
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :disabled="!totalCount"
          :aria-label="t('清空日志')"
          :title="t('清空日志')"
          @click="emit('clear')"
        >
          <Trash2 :size="16" aria-hidden="true" />
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :aria-label="t('关闭日志面板')"
          :title="t('关闭日志面板')"
          @click="emit('close')"
        >
          <X :size="16" aria-hidden="true" />
        </UiButton>
      </div>
    </div>
  </header>
</template>

<style scoped>
.log-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--ui-border-muted);
  background: var(--app-panel-mid);
  flex-shrink: 0;
}
.log-toolbar-heading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.log-toolbar-icon {
  color: var(--ui-text-muted);
  flex-shrink: 0;
}
.log-toolbar-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--font-size-meta);
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
  white-space: nowrap;
}
.log-toolbar-count {
  padding: 1px 7px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--ui-border-muted);
  background: var(--app-fill-subtle);
  color: var(--ui-text-muted);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
.log-toolbar-feedback {
  font-size: var(--font-size-caption);
  color: var(--ui-primary);
  white-space: nowrap;
}
.log-toolbar-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
}
.log-filter-select {
  min-width: 112px;
}
.log-search-input {
  width: min(220px, 42vw);
}
.log-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
@media (max-width: 720px) {
  .log-toolbar {
    padding: 6px 10px;
  }
  .log-toolbar-controls {
    width: 100%;
    margin-left: 0;
  }
  .log-search-input {
    flex: 1 1 140px;
    width: auto;
  }
}
</style>
