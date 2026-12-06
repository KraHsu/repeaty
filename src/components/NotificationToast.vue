<script setup lang="ts">
import UAlert from '@nuxt/ui/components/Alert.vue'
import { UiButton } from './ui'
import { computed, onMounted, onUnmounted, shallowRef } from 'vue'
import { X, Info, TriangleAlert, CircleAlert, Terminal } from '@lucide/vue'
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
      : Info,
)

const titleText = computed(() => (props.entry.title ? t(props.entry.title) : undefined))

const descriptionText = computed(() => {
  const main = t(props.entry.text)
  if (!props.entry.hint) return main
  const hint = t(props.entry.hint)
  return hint === main ? main : `${main} ${hint}`
})

const showLogAction = computed(
  () =>
    props.entry.logId !== undefined &&
    (props.entry.hasRaw || props.entry.level === 'error' || props.entry.level === 'warning'),
)

let timer: ReturnType<typeof setTimeout> | undefined
let remaining = 5000
let started = 0
const hovering = shallowRef(false)
const focused = shallowRef(false)

function pause() {
  if (timer) remaining = Math.max(0, remaining - (Date.now() - started))
  clearTimeout(timer)
  timer = undefined
}

function resume() {
  if (props.entry.level !== 'info' || hovering.value || focused.value || timer) return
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
  <UAlert
    :class="['notification', entry.level, { 'inline-notification': inline }]"
    :role="entry.level === 'info' ? 'status' : 'alert'"
    :color="entry.level === 'info' ? 'info' : entry.level === 'warning' ? 'warning' : 'error'"
    variant="soft"
    orientation="horizontal"
    :title="titleText"
    :description="descriptionText"
    @mouseenter="pointerIn"
    @mouseleave="pointerOut"
    @focusin="focusIn"
    @focusout="focusOut"
  >
    <template #leading><component :is="icon" :size="20" aria-hidden="true" /></template>
    <template #actions>
      <div class="notification-actions">
        <UiButton
          v-if="entry.action"
          variant="ghost"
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
          <Terminal :size="15" aria-hidden="true" />
          {{ t('查看日志') }}
        </UiButton>
        <UiButton
          variant="ghost"
          icon
          :aria-label="t('关闭提示')"
          @click="dismissNotification(entry.id)"
        >
          <X :size="18" />
        </UiButton>
      </div>
    </template>
  </UAlert>
</template>

<style scoped>
.notification-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.notification-link-action {
  white-space: nowrap;
  font-size: var(--font-size-caption);
}
</style>
