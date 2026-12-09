<script setup lang="ts">
import { UiButton } from './ui'
import { computed, onMounted, onUnmounted, shallowRef } from 'vue'
import { X, CheckCircle2, TriangleAlert, CircleAlert, Terminal } from '@lucide/vue'
import { t } from '../i18n'
import { useNotifications, type Notification } from '../notifications'

const { dismissNotification } = useNotifications()
const props = defineProps<{ entry: Notification; inline?: boolean }>()
const emit = defineEmits<{ inspectLog: [logId: number] }>()

const icon = computed(() =>
  props.entry.level === 'error'
    ? CircleAlert
    : props.entry.level === 'warning'
      ? TriangleAlert
      : CheckCircle2,
)

const titleText = computed(() =>
  t(
    props.entry.title ??
      (props.entry.level === 'error'
        ? '操作失败'
        : props.entry.level === 'warning'
          ? '需要注意'
          : '操作提示'),
  ),
)

const primaryText = computed(() => t(props.entry.text))

const hintText = computed(() => {
  if (!props.entry.hint) return undefined
  const hint = t(props.entry.hint)
  return hint === primaryText.value ? undefined : hint
})

const showLogAction = computed(
  () =>
    props.entry.logId !== undefined &&
    (props.entry.hasRaw || props.entry.level === 'error' || props.entry.level === 'warning'),
)

const dismissDuration = computed(() =>
  props.entry.autoDismissMs !== undefined
    ? props.entry.autoDismissMs
    : props.entry.level === 'info'
      ? 5000
      : undefined,
)

let timer: ReturnType<typeof setTimeout> | undefined
let remaining = dismissDuration.value ?? 0
let started = 0
const hovering = shallowRef(false)
const focused = shallowRef(false)

function pause() {
  if (timer) remaining = Math.max(0, remaining - (Date.now() - started))
  clearTimeout(timer)
  timer = undefined
}

function resume() {
  if (dismissDuration.value === undefined || hovering.value || focused.value || timer) return
  started = Date.now()
  timer = setTimeout(() => dismissNotification(props.entry.id), remaining)
}

function pointerIn() {
  hovering.value = true
  pause()
}

function pointerOut() {
  hovering.value = false
  resume()
}

function focusIn() {
  focused.value = true
  pause()
}

function focusOut() {
  focused.value = false
  resume()
}

function openLog() {
  if (props.entry.logId !== undefined) emit('inspectLog', props.entry.logId)
}

function triggerAction() {
  props.entry.action?.run()
  dismissNotification(props.entry.id)
}

onMounted(resume)
onUnmounted(pause)
</script>

<template>
  <article
    :class="['notification', entry.level, { 'inline-notification': inline }]"
    :role="entry.level === 'info' ? 'status' : 'alert'"
    @mouseenter="pointerIn"
    @mouseleave="pointerOut"
    @focusin="focusIn"
    @focusout="focusOut"
  >
    <span class="notification-accent" aria-hidden="true" />
    <span class="notification-icon" aria-hidden="true">
      <component :is="icon" :size="18" />
    </span>
    <div class="notification-body">
      <div class="notification-header">
        <strong class="notification-title">{{ titleText }}</strong>
        <UiButton
          variant="ghost"
          icon
          class="notification-close"
          :aria-label="t('关闭提示')"
          @click="dismissNotification(entry.id)"
        >
          <X :size="15" />
        </UiButton>
      </div>
      <p class="notification-message">{{ primaryText }}</p>
      <p v-if="hintText" class="notification-hint">{{ hintText }}</p>
      <div v-if="entry.action || showLogAction" class="notification-actions">
        <UiButton
          v-if="entry.action"
          variant="secondary"
          class="notification-link-action"
          @click="triggerAction"
        >
          {{ t(entry.action.label) }}
        </UiButton>
        <UiButton
          v-if="showLogAction"
          variant="ghost"
          class="notification-link-action"
          @click="openLog"
        >
          <Terminal :size="14" aria-hidden="true" />
          {{ t('查看日志') }}
        </UiButton>
      </div>
    </div>
  </article>
</template>

<style scoped>
.notification {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: 12px;
  padding: 12px 12px 12px 16px;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--radius-lg);
  background: var(--ui-bg);
  color: var(--ui-text);
  box-shadow: var(--shadow-popover);
  overflow: hidden;
}
.notification.info {
  --notification-tone: var(--ui-primary);
}
.notification.warning {
  --notification-tone: var(--ui-warning);
}
.notification.error {
  --notification-tone: var(--ui-error);
}
.notification-accent {
  position: absolute;
  inset: 0 auto 0 0;
  width: 3px;
  background: var(--notification-tone);
}
.notification-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin-top: 1px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--notification-tone) 22%, transparent);
  background: color-mix(in srgb, var(--notification-tone) 12%, transparent);
  color: var(--notification-tone);
  flex-shrink: 0;
}
.notification-body {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.notification-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 22px;
}
.notification-title {
  font-size: var(--font-size-control);
  font-weight: var(--font-weight-semibold);
  line-height: 1.35;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.notification-close {
  width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  margin: -3px -4px -3px 0;
  flex-shrink: 0;
  color: var(--ui-text-muted);
}
.notification-message {
  margin: 0;
  font-size: var(--font-size-meta);
  line-height: 1.5;
  color: var(--ui-text-muted);
  overflow-wrap: anywhere;
}
.notification-hint {
  margin: 2px 0 0;
  font-size: var(--font-size-caption);
  line-height: 1.45;
  color: var(--ui-text-dimmed);
  overflow-wrap: anywhere;
}
.notification-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.notification-link-action {
  min-height: 26px;
  padding: 2px 9px;
  white-space: nowrap;
  font-size: var(--font-size-caption);
}
.inline-notification {
  box-shadow: none;
  border-radius: var(--radius-md);
}
</style>
