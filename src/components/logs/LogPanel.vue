<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { createExportFile } from '@repeaty-platform'
import { t } from '../../i18n'
import { useLogs, type LogChannel, type LogLevel } from '../../logs'
import { LOG_PANEL_MIN_HEIGHT } from '../../composables/useLogPanelLayout'
import LogPanelToolbar from './LogPanelToolbar.vue'
import LogEntryRow from './LogEntryRow.vue'

const props = withDefaults(
  defineProps<{
    height: number
    maxHeight: number
    resizing: boolean
    mobileSheet?: boolean
  }>(),
  {
    mobileSheet: false,
  },
)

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
const wrapLines = shallowRef(true)
const panelRef = shallowRef<HTMLElement>()
let feedbackTimer: ReturnType<typeof setTimeout> | undefined

function showFeedback(message: string) {
  feedback.value = message
  clearTimeout(feedbackTimer)
  feedbackTimer = setTimeout(() => {
    feedback.value = ''
  }, 2400)
}

const channelCounts = computed<Record<LogChannel | 'all', number>>(() => {
  const counts: Record<LogChannel | 'all', number> = {
    all: entries.value.length,
    notifications: 0,
    workspace: 0,
    sync: 0,
    plugins: 0,
    diagnostics: 0,
    system: 0,
  }
  for (const entry of entries.value) counts[entry.channel]++
  return counts
})

const channelErrorCounts = computed<Record<LogChannel, number>>(() => {
  const counts: Record<LogChannel, number> = {
    notifications: 0,
    workspace: 0,
    sync: 0,
    plugins: 0,
    diagnostics: 0,
    system: 0,
  }
  for (const entry of entries.value) {
    if (entry.level === 'error') counts[entry.channel]++
  }
  return counts
})

const levelCounts = computed<Record<LogLevel | 'all', number>>(() => {
  const counts: Record<LogLevel | 'all', number> = {
    all: 0,
    error: 0,
    warning: 0,
    info: 0,
    debug: 0,
  }
  for (const entry of entries.value) {
    if (activeChannel.value !== 'all' && entry.channel !== activeChannel.value) continue
    counts.all++
    counts[entry.level]++
  }
  return counts
})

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

let outsidePointer: number | undefined

function handleScrimPointerDown(event: PointerEvent) {
  outsidePointer =
    event.target === event.currentTarget && event.isPrimary && event.button === 0
      ? event.pointerId
      : undefined
}

function handleScrimPointerUp(event: PointerEvent) {
  const matched =
    outsidePointer !== undefined &&
    outsidePointer === event.pointerId &&
    event.target === event.currentTarget
  outsidePointer = undefined
  if (matched) closeLogPanel()
}

function handleScrimPointerCancel() {
  outsidePointer = undefined
}

function hasBlockingModal() {
  return [...document.querySelectorAll('[data-app-modal-content], dialog[open]')].some(
    (el) => el !== panelRef.value && !panelRef.value?.contains(el),
  )
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
    if (hasBlockingModal()) return
    event.preventDefault()
    closeLogPanel()
  }
}

watch(
  () => open.value && props.mobileSheet,
  (active, _previous, onCleanup) => {
    outsidePointer = undefined
    if (!active) return
    window.addEventListener('keydown', handleKeydown, true)
    onCleanup(() => {
      window.removeEventListener('keydown', handleKeydown, true)
    })
  },
  { immediate: true },
)

onUnmounted(() => {
  clearTimeout(feedbackTimer)
  window.removeEventListener('keydown', handleKeydown, true)
})
</script>

<template>
  <div
    v-if="open && mobileSheet"
    class="log-panel-scrim"
    aria-hidden="true"
    @pointerdown="handleScrimPointerDown"
    @pointerup="handleScrimPointerUp"
    @pointercancel="handleScrimPointerCancel"
  />
  <section
    v-if="open"
    ref="panelRef"
    class="log-panel"
    :class="{
      'log-panel-resizing': resizing && !mobileSheet,
      'log-panel-mobile-sheet': mobileSheet,
    }"
    :data-app-modal-content="mobileSheet ? '' : undefined"
    :style="mobileSheet ? undefined : { height: `${props.height}px` }"
    :role="mobileSheet ? 'dialog' : undefined"
    :aria-modal="mobileSheet ? true : undefined"
    :aria-label="t('输出日志')"
    @keydown="handleKeydown"
  >
    <div v-if="mobileSheet" class="log-panel-grabber" aria-hidden="true" />
    <div
      v-if="!mobileSheet"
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
      :channel-counts="channelCounts"
      :channel-error-counts="channelErrorCounts"
      :level-counts="levelCounts"
      :wrap-lines="wrapLines"
      @update:channel="setLogChannel($event as LogChannel | 'all')"
      @update:level="setLogLevel($event as LogLevel | 'all')"
      @update:search-query="setLogSearchQuery"
      @update:wrap-lines="wrapLines = $event"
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
          :wrap-lines="wrapLines"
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
    <footer class="log-status-bar">
      <div class="log-status-left">
        <span class="log-status-metric">{{
          t('显示 {shown} / {total} 条', { shown: filteredEntries.length, total: entries.length })
        }}</span>
        <span
          v-if="levelCounts.error || levelCounts.warning"
          class="log-status-metric log-status-issues"
          >{{
            t('{errors} 错误 · {warnings} 警告', {
              errors: levelCounts.error,
              warnings: levelCounts.warning,
            })
          }}</span
        >
        <span v-if="feedback" class="log-status-feedback" role="status">{{ t(feedback) }}</span>
      </div>
      <div class="log-status-shortcuts" aria-hidden="true">
        <kbd>⌘J / Ctrl+J</kbd>
        <kbd>Esc</kbd>
      </div>
    </footer>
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
  background: var(--app-panel-mid);
  border-top: 1px solid var(--ui-border);
  box-shadow: none;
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
  height: 1px;
  background: transparent;
  transition: background-color var(--motion-base) ease-out;
}
.log-panel-resizer:hover::after {
  background: var(--app-focus-border);
}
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
  font-family: var(--font-heading);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
  color: var(--ui-text);
}
.log-empty-hint {
  margin: 0;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
}
.log-status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 12px;
  background: var(--app-code-bg);
  border-top: 1px solid var(--ui-border-muted);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  flex-shrink: 0;
}
.log-status-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}
.log-status-metric {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.log-status-issues {
  color: var(--ui-warning);
}
.log-status-feedback {
  color: var(--green);
}
.log-status-shortcuts {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.log-status-shortcuts kbd {
  padding: 0 5px;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-xs);
  background: var(--app-panel-mid);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  color: var(--ui-text-muted);
}
.log-panel-scrim {
  position: fixed;
  inset: 0;
  z-index: calc(var(--z-sheet, 1000) - 1);
  background: var(--scrim);
}
.log-panel-grabber {
  width: 36px;
  height: 4px;
  border-radius: 2px;
  background: var(--app-text-tertiary, var(--ui-text-muted));
  margin: 8px auto 4px;
  flex-shrink: 0;
}
.log-panel-mobile-sheet {
  left: 0;
  right: 0;
  top: calc(var(--safe-top, 0px) + 10px);
  bottom: 0;
  height: auto;
  z-index: var(--z-sheet, 1000);
  border-top: 1px solid var(--ui-border-accented);
  border-radius: var(--sheet-radius, 12px) var(--sheet-radius, 12px) 0 0;
  box-shadow: var(--shadow-modal);
  padding-bottom: var(--safe-bottom, 0px);
  overflow: hidden;
  overscroll-behavior: contain;
}
.log-panel-mobile-sheet .log-status-shortcuts {
  display: none;
}
@media (max-width: 720px) {
  .log-panel {
    left: 0;
  }
  .log-status-shortcuts {
    display: none;
  }
}
</style>
