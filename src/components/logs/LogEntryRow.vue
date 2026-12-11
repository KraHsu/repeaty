<script setup lang="ts">
import { computed, nextTick, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue'
import { Check, ChevronDown, ChevronRight, Copy } from '@lucide/vue'
import { UiButton } from '../ui'
import { t } from '../../i18n'
import type { LogChannel, LogEntry } from '../../logs'
import { tokenizeJsonPayload } from './json-tokens'

const props = withDefaults(
  defineProps<{
    entry: LogEntry
    selected: boolean
    revealTick: number
    wrapLines?: boolean
  }>(),
  { wrapLines: true },
)

const emit = defineEmits<{ select: [id: number] }>()

const row = useTemplateRef<HTMLLIElement>('row')
const expanded = shallowRef(props.selected && !!props.entry.raw)
const copied = shallowRef(false)
let copyTimer: ReturnType<typeof setTimeout> | undefined

const channelLabelMap: Record<LogChannel, string> = {
  notifications: '通知',
  workspace: '工作目录',
  sync: '同步',
  plugins: '插件',
  diagnostics: '诊断',
  system: '系统',
}

const channelLabel = computed(() => t(channelLabelMap[props.entry.channel]))

const levelLabel = computed(() =>
  props.entry.level === 'error'
    ? 'ERR'
    : props.entry.level === 'warning'
      ? 'WARN'
      : props.entry.level === 'debug'
        ? 'DBG'
        : 'INFO',
)

const timeText = computed(() => {
  const date = new Date(props.entry.timestamp)
  if (Number.isNaN(date.getTime())) return props.entry.timestamp
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
})

const jsonTokens = computed(() => (props.entry.raw ? tokenizeJsonPayload(props.entry.raw) : null))
const payloadKind = computed(() => (jsonTokens.value ? 'JSON' : props.entry.raw ? 'RAW' : ''))

watch(
  () => [props.selected, props.revealTick] as const,
  async ([isSelected]) => {
    if (!isSelected) return
    if (props.entry.raw) expanded.value = true
    await nextTick()
    row.value?.scrollIntoView({ block: 'nearest' })
  },
  { immediate: true },
)

function toggleRaw() {
  emit('select', props.entry.id)
  if (props.entry.raw) expanded.value = !expanded.value
}

async function copyRaw() {
  if (!props.entry.raw) return
  try {
    await navigator.clipboard.writeText(props.entry.raw)
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1800)
  } catch {
    // Clipboard availability is handled gracefully by leaving button clickable.
  }
}

onUnmounted(() => {
  clearTimeout(copyTimer)
})
</script>

<template>
  <li
    ref="row"
    class="log-entry"
    :class="[`log-level-${entry.level}`, { 'log-entry-selected': selected }]"
    :data-log-id="entry.id"
  >
    <div class="log-entry-header" @click="toggleRaw">
      <button
        v-if="entry.raw"
        type="button"
        class="log-entry-chevron"
        :aria-expanded="expanded"
        :aria-label="t(expanded ? '收起原始数据' : '展开原始数据')"
        @click.stop="toggleRaw"
      >
        <ChevronDown v-if="expanded" :size="14" class="log-chevron-icon" aria-hidden="true" />
        <ChevronRight v-else :size="14" class="log-chevron-icon" aria-hidden="true" />
      </button>
      <span v-else class="log-entry-spacer" aria-hidden="true" />
      <time class="log-entry-time" :datetime="entry.timestamp">{{ timeText }}</time>
      <span class="log-entry-level">{{ levelLabel }}</span>
      <span class="log-entry-channel">{{ channelLabel }}</span>
      <span class="log-entry-summary">{{ t(entry.summary) }}</span>
      <span v-if="payloadKind" class="log-entry-kind">{{ payloadKind }}</span>
      <code v-if="entry.code" class="log-entry-code">{{ entry.code }}</code>
    </div>
    <div v-if="entry.raw && expanded" class="log-entry-detail">
      <div class="log-entry-detail-bar">
        <span class="log-entry-detail-label">{{ t('原始日志') }}</span>
        <UiButton variant="ghost" class="log-entry-copy" @click="copyRaw">
          <Check v-if="copied" :size="14" aria-hidden="true" />
          <Copy v-else :size="14" aria-hidden="true" />
          {{ t(copied ? '已复制' : '复制原始数据') }}
        </UiButton>
      </div>
      <pre class="log-entry-raw" :class="{ 'is-nowrap': !wrapLines }"><code v-if="jsonTokens"><span
        v-for="(token, index) in jsonTokens"
        :key="index"
        :class="`tok-${token.kind}`"
      >{{ token.text }}</span></code><code v-else>{{ entry.raw }}</code></pre>
    </div>
  </li>
</template>

<style scoped>
.log-entry {
  border-bottom: 1px solid var(--ui-border-muted);
  border-left: 2px solid transparent;
}
.log-level-error {
  border-left-color: var(--ui-error);
}
.log-level-warning {
  border-left-color: var(--ui-warning);
}
.log-entry-selected {
  background: var(--app-selected);
}
.log-entry-header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 12px;
  cursor: pointer;
  font-size: var(--font-size-meta);
  line-height: 1.5;
  transition: background-color var(--motion-base) ease-out;
}
.log-entry-header:hover {
  background: var(--app-fill-subtle);
}
.log-entry-chevron,
.log-entry-spacer {
  width: 18px;
  height: 18px;
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  align-self: center;
}
.log-entry-chevron {
  padding: 0;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ui-text-muted);
  cursor: pointer;
  border-radius: var(--radius-xs);
  transition:
    background-color var(--motion-base) ease-out,
    border-color var(--motion-base) ease-out,
    color var(--motion-base) ease-out;
}
.log-entry-chevron:hover {
  color: var(--ui-text);
  background: var(--app-fill-hover);
}
.log-entry-chevron:focus-visible {
  outline: none;
  border-color: var(--app-focus-border);
  color: var(--ui-text);
}
.log-entry-time {
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.log-entry-level {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: var(--font-weight-semibold);
  padding: 0 5px;
  border-radius: var(--radius-xs);
  flex-shrink: 0;
  background: color-mix(in srgb, var(--ui-info) 14%, transparent);
  color: var(--ui-info);
}
.log-level-warning .log-entry-level {
  background: color-mix(in srgb, var(--ui-warning) 16%, transparent);
  color: var(--ui-warning);
}
.log-level-error .log-entry-level {
  background: color-mix(in srgb, var(--ui-error) 15%, transparent);
  color: var(--ui-error);
}
.log-level-debug .log-entry-level {
  background: var(--app-fill-subtle);
  color: var(--ui-text-muted);
}
.log-entry-channel {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  background: var(--app-fill-subtle);
  border: 1px solid var(--ui-border-muted);
  padding: 0 6px;
  border-radius: var(--radius-xs);
  flex-shrink: 0;
}
.log-entry-summary {
  color: var(--ui-text);
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}
.log-entry-kind {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  color: var(--green);
  background: var(--app-selected);
  border: 1px solid var(--ui-border-muted);
  padding: 0 5px;
  border-radius: var(--radius-xs);
  flex-shrink: 0;
}
.log-entry-code {
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  background: var(--app-code-bg);
  border: 1px solid var(--ui-border-muted);
  padding: 0 6px;
  border-radius: var(--radius-xs);
  flex-shrink: 0;
}
.log-entry-detail {
  margin: 0 12px 8px 38px;
  border-radius: var(--radius-sm);
  background: var(--app-code-bg);
  border: 1px solid var(--ui-border-muted);
  overflow: hidden;
}
.log-entry-detail-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 10px;
  background: var(--app-panel-mid);
  border-bottom: 1px solid var(--ui-border-muted);
}
.log-entry-detail-label {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  font-weight: var(--font-weight-medium);
}
.log-entry-copy {
  font-size: var(--font-size-caption);
}
.log-entry-raw {
  margin: 0;
  padding: 8px 10px;
  max-height: 220px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--ui-text);
}
.log-entry-raw.is-nowrap {
  white-space: pre;
  overflow-wrap: normal;
}
.tok-key {
  color: var(--ui-text);
  font-weight: var(--font-weight-medium);
}
.tok-string {
  color: var(--green);
}
.tok-number {
  color: var(--ui-info);
}
.tok-boolean,
.tok-null {
  color: var(--ui-warning);
}
.tok-punct {
  color: var(--ui-text-muted);
}
</style>
