<script setup lang="ts">
import { computed, onUnmounted, shallowRef } from 'vue'
import { createExportFile } from '@repeaty-platform'
import { t } from '../../i18n'
import { useLogs, type LogChannel, type LogLevel } from '../../logs'
import { LOG_PANEL_MIN_HEIGHT } from '../../composables/useLogPanelLayout'
import LogPanelToolbar from './LogPanelToolbar.vue'
import LogEntryRow from './LogEntryRow.vue'

const props = defineProps<{
  height: number
  maxHeight: number
  resizing: boolean
}>()

const emit = defineEmits<{
  startResize: [event: PointerEvent]
  moveResize: [event: PointerEvent]
  endResize: [event: PointerEvent]
  cancelResize: [event: PointerEvent]
  resizeWithKeyboard: [event: KeyboardEvent]
  resetHeight: []
}>()

const {
  entries,
  open,
  activeChannel,
  activeLevel,
  searchQuery,
  selectedId,
  revealTick,
  closeLogPanel,
  setLogChannel,
  setLogLevel,
  setLogSearchQuery,
  selectLogEntry,
  clearLogs,
  formatLogOutput,
} = useLogs()

const feedback = shallowRef('')
let feedbackTimer: ReturnType<typeof setTimeout> | undefined

function showFeedback(message: string) {
  feedback.value = message
  clearTimeout(feedbackTimer)
  feedbackTimer = setTimeout(() => {
    feedback.value = ''
  }, 2400)
}

const filteredEntries = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return entries.value.filter((entry) => {
    if (activeChannel.value !== 'all' && entry.channel !== activeChannel.value) return false
    if (activeLevel.value !== 'all' && entry.level !== activeLevel.value) return false
    if (!query) return true
    const summary = t(entry.summary).toLowerCase()
    const raw = entry.raw?.toLowerCase() ?? ''
    const code = entry.code?.toLowerCase() ?? ''
    return summary.includes(query) || raw.includes(query) || code.includes(query)
  })
})

async function copyAll() {
  const text = formatLogOutput(activeChannel.value)
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    showFeedback('日志已复制。')
  } catch {
    showFeedback('未能复制日志，请尝试导出或手动选中复制。')
  }
}

async function exportAll() {
  const text = formatLogOutput(activeChannel.value)
  if (!text) return
  const filename = `repeaty-output-${new Date().toISOString().slice(0, 10)}.log`
  if (createExportFile) {
    let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
    try {
      const writable = await createExportFile(filename)
      writer = writable.getWriter()
      await writer.write(new TextEncoder().encode(text))
      await writer.close()
      showFeedback('日志已导出。')
    } catch (reason) {
      await writer?.abort().catch(() => {})
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) {
        showFeedback('未能复制日志，请尝试导出或手动选中复制。')
      }
    } finally {
      writer?.releaseLock()
    }
    return
  }
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  showFeedback('日志已导出。')
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.defaultPrevented) {
    event.preventDefault()
    closeLogPanel()
  }
}

onUnmounted(() => {
  clearTimeout(feedbackTimer)
})
</script>

<template>
  <section
    v-if="open"
    class="log-panel"
    :class="{ 'log-panel-resizing': resizing }"
    :style="{ height: `${props.height}px` }"
    :aria-label="t('输出日志')"
    @keydown="handleKeydown"
  >
    <div
      class="log-panel-resizer"
      role="separator"
      tabindex="0"
      aria-orientation="horizontal"
      :aria-label="t('调整日志面板高度')"
      :aria-valuemin="LOG_PANEL_MIN_HEIGHT"
      :aria-valuemax="props.maxHeight"
      :aria-valuenow="props.height"
      @pointerdown="emit('startResize', $event)"
      @pointermove="emit('moveResize', $event)"
      @pointerup="emit('endResize', $event)"
      @pointercancel="emit('cancelResize', $event)"
      @lostpointercapture="emit('cancelResize', $event)"
      @keydown="emit('resizeWithKeyboard', $event)"
      @dblclick="emit('resetHeight')"
    />
    <LogPanelToolbar
      :channel="activeChannel"
      :level="activeLevel"
      :search-query="searchQuery"
      :total-count="entries.length"
      :filtered-count="filteredEntries.length"
      :feedback="feedback"
      @update:channel="setLogChannel($event as LogChannel | 'all')"
      @update:level="setLogLevel($event as LogLevel | 'all')"
      @update:search-query="setLogSearchQuery"
      @copy="copyAll"
      @export="exportAll"
      @clear="clearLogs(activeChannel)"
      @close="closeLogPanel"
    />
    <div class="log-panel-body">
      <ul v-if="filteredEntries.length" class="log-entry-list">
        <LogEntryRow
          v-for="entry in filteredEntries"
          :key="entry.id"
          :entry="entry"
          :selected="selectedId === entry.id"
          :reveal-tick="revealTick"
          @select="selectLogEntry"
        />
      </ul>
      <div v-else class="log-panel-empty">
        <p class="log-empty-title">
          {{ t(entries.length ? '没有匹配的日志记录' : '暂无日志记录') }}
        </p>
        <p class="log-empty-hint">
          {{
            t(
              entries.length
                ? '尝试切换频道、放宽日志级别或清空搜索关键词。'
                : '操作通知、错误原始堆栈以及诊断报告都会自动记录在这里。',
            )
          }}
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.log-panel {
  position: fixed;
  left: var(--sidebar-width);
  right: 0;
  bottom: 0;
  z-index: 800;
  display: flex;
  flex-direction: column;
  background: var(--ui-bg);
  border-top: 1px solid var(--ui-border);
  box-shadow: 0 -6px 24px rgba(0, 0, 0, 0.08);
  transition: left var(--motion-slow) var(--ease-sheet);
}
.log-panel-resizing {
  user-select: none;
}
.log-panel-resizer {
  position: absolute;
  top: -4px;
  left: 0;
  right: 0;
  height: 8px;
  cursor: row-resize;
  z-index: 2;
}
.log-panel-resizer::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 3px;
  height: 2px;
  background: transparent;
  transition: background var(--motion-fast) var(--ease-standard);
}
.log-panel-resizer:hover::after,
.log-panel-resizer:focus-visible::after,
.log-panel-resizing .log-panel-resizer::after {
  background: var(--ui-primary);
}
.log-panel-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.log-entry-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.log-panel-empty {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 4px;
  height: 100%;
  padding: 20px;
  text-align: center;
}
.log-empty-title {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
}
.log-empty-hint {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
}
@media (max-width: 720px) {
  .log-panel {
    left: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .log-panel {
    transition: none;
  }
}
</style>
