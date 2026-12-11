<script setup lang="ts">
import { computed } from 'vue'
import { Copy, Download, Terminal, Trash2, WrapText, X } from '@lucide/vue'
import { UiButton, UiInput } from '../ui'
import { t } from '../../i18n'
import type { LogChannel, LogLevel } from '../../logs'

const props = defineProps<{
  channel: LogChannel | 'all'
  level: LogLevel | 'all'
  searchQuery: string
  totalCount: number
  filteredCount: number
  channelCounts: Record<LogChannel | 'all', number>
  channelErrorCounts: Record<LogChannel, number>
  levelCounts: Record<LogLevel | 'all', number>
  wrapLines: boolean
}>()

const emit = defineEmits<{
  'update:channel': [value: LogChannel | 'all']
  'update:level': [value: LogLevel | 'all']
  'update:searchQuery': [value: string]
  'update:wrapLines': [value: boolean]
  copy: []
  export: []
  clear: []
  close: []
}>()

const channels = computed<Array<{ value: LogChannel | 'all'; label: string }>>(() => [
  { value: 'all', label: t('全部') },
  { value: 'notifications', label: t('通知') },
  { value: 'workspace', label: t('工作目录') },
  { value: 'sync', label: t('同步') },
  { value: 'plugins', label: t('插件') },
  { value: 'diagnostics', label: t('诊断') },
  { value: 'system', label: t('系统') },
])

const levels = computed<Array<{ value: LogLevel | 'all'; label: string }>>(() => [
  { value: 'all', label: t('全部级别') },
  { value: 'error', label: t('错误') },
  { value: 'warning', label: t('警告') },
  { value: 'info', label: t('信息') },
  { value: 'debug', label: t('调试') },
])
</script>

<template>
  <header class="log-toolbar">
    <div class="log-header-bar">
      <div class="log-toolbar-heading">
        <Terminal :size="15" class="log-toolbar-icon" aria-hidden="true" />
        <h2 class="log-toolbar-title">{{ t('输出日志') }}</h2>
      </div>

      <div class="log-channel-tabs" role="tablist" :aria-label="t('频道')">
        <button
          v-for="item in channels"
          :key="item.value"
          type="button"
          role="tab"
          class="log-channel-tab"
          :class="{ 'is-active': channel === item.value }"
          :aria-selected="channel === item.value"
          @click="emit('update:channel', item.value)"
        >
          <span
            v-if="item.value !== 'all' && channelErrorCounts[item.value] > 0"
            class="log-channel-dot"
            aria-hidden="true"
          />
          <span>{{ item.label }}</span>
          <span v-if="channelCounts[item.value] > 0" class="log-tab-count">{{
            channelCounts[item.value]
          }}</span>
        </button>
      </div>

      <div class="log-toolbar-actions">
        <UiButton
          variant="ghost"
          icon
          class="log-action-toggle"
          :class="{ 'is-active': wrapLines }"
          :aria-pressed="wrapLines"
          :aria-label="t('自动换行')"
          :title="t('自动换行')"
          @click="emit('update:wrapLines', !wrapLines)"
        >
          <WrapText :size="15" aria-hidden="true" />
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :disabled="!totalCount"
          :aria-label="t('复制日志')"
          :title="t('复制日志')"
          @click="emit('copy')"
        >
          <Copy :size="15" aria-hidden="true" />
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :disabled="!totalCount"
          :aria-label="t('导出日志')"
          :title="t('导出日志')"
          @click="emit('export')"
        >
          <Download :size="15" aria-hidden="true" />
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :disabled="!totalCount"
          :aria-label="t('清空日志')"
          :title="t('清空日志')"
          @click="emit('clear')"
        >
          <Trash2 :size="15" aria-hidden="true" />
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :aria-label="t('关闭日志面板')"
          :title="t('关闭日志面板')"
          @click="emit('close')"
        >
          <X :size="15" aria-hidden="true" />
        </UiButton>
      </div>
    </div>

    <div class="log-filter-bar">
      <div class="log-level-pills" role="group" :aria-label="t('日志级别')">
        <button
          v-for="item in levels"
          :key="item.value"
          type="button"
          class="log-level-pill"
          :class="[`is-${item.value}`, { 'is-active': level === item.value }]"
          :aria-pressed="level === item.value"
          @click="emit('update:level', item.value)"
        >
          <span>{{ item.label }}</span>
          <span v-if="item.value !== 'all' && levelCounts[item.value] > 0" class="log-pill-count">{{
            levelCounts[item.value]
          }}</span>
        </button>
      </div>

      <UiInput
        class="log-search-input"
        icon="i-lucide-search"
        type="search"
        :model-value="searchQuery"
        :placeholder="t('搜索日志摘要、错误码或原始数据…')"
        :aria-label="t('搜索日志摘要、错误码或原始数据…')"
        @update:model-value="emit('update:searchQuery', String($event ?? ''))"
      />
    </div>
  </header>
</template>

<style scoped>
.log-toolbar {
  display: grid;
  flex-shrink: 0;
}
.log-header-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 12px;
  background: var(--app-code-bg);
  border-bottom: 1px solid var(--ui-border-muted);
  min-width: 0;
}
.log-toolbar-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding-right: 6px;
  border-right: 1px solid var(--ui-border-muted);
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
.log-channel-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  flex: 1;
  overflow-x: auto;
  scrollbar-width: none;
}
.log-channel-tabs::-webkit-scrollbar {
  display: none;
}
.log-channel-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--ui-text-muted);
  font-family: var(--font-ui);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--motion-base) ease-out,
    border-color var(--motion-base) ease-out,
    color var(--motion-base) ease-out;
}
.log-channel-tab:hover:not(.is-active) {
  background: var(--app-fill-hover);
  color: var(--ui-text);
}
.log-channel-tab.is-active {
  background: var(--ui-bg);
  border-color: var(--ui-border-muted);
  color: var(--ui-text);
}
.log-channel-dot {
  width: 6px;
  height: 6px;
  border-radius: 2px;
  background: var(--ui-error);
  flex-shrink: 0;
}
.log-tab-count {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}
.log-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.log-action-toggle.is-active {
  background: var(--app-selected);
  color: var(--app-nav-ink);
}
.log-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 5px 12px;
  background: var(--app-panel-mid);
  border-bottom: 1px solid var(--ui-border-muted);
}
.log-level-pills {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-sm);
  background: var(--app-code-bg);
}
.log-level-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--ui-text-muted);
  font-family: var(--font-ui);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--motion-base) ease-out,
    color var(--motion-base) ease-out;
}
.log-level-pill:hover:not(.is-active) {
  background: var(--app-fill-hover);
  color: var(--ui-text);
}
.log-level-pill.is-active {
  background: var(--ui-bg);
  color: var(--ui-text);
}
.log-level-pill.is-error.is-active {
  color: var(--ui-error);
}
.log-level-pill.is-warning.is-active {
  color: var(--ui-warning);
}
.log-level-pill.is-info.is-active {
  color: var(--ui-info);
}
.log-pill-count {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-variant-numeric: tabular-nums;
}
.log-search-input {
  width: min(260px, 44vw);
}
@media (max-width: 720px) {
  .log-header-bar {
    flex-wrap: wrap;
    padding: 5px 10px;
  }
  .log-toolbar-heading {
    border-right: 0;
    padding-right: 0;
  }
  .log-channel-tabs {
    order: 3;
    flex-basis: 100%;
  }
  .log-toolbar-actions {
    margin-left: auto;
  }
  .log-filter-bar {
    padding: 5px 10px;
  }
  .log-search-input {
    width: 100%;
  }
}
</style>
