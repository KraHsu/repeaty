<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, Info, Terminal, TriangleAlert } from '@lucide/vue'
import AppModal from './AppModal.vue'
import { UiButton } from './ui'
import { t } from '../i18n'
import type { Notification } from '../notifications'

const props = defineProps<{ entry: Notification }>()
const emit = defineEmits<{ dismiss: []; inspectLog: [logId: number] }>()

const icon = computed(() =>
  props.entry.level === 'error'
    ? CircleAlert
    : props.entry.level === 'warning'
      ? TriangleAlert
      : Info,
)

const modalTitle = computed(() =>
  t(
    props.entry.title ??
      (props.entry.level === 'error'
        ? '操作失败'
        : props.entry.level === 'warning'
          ? '警告'
          : '信息'),
  ),
)

const showRawHint = computed(
  () =>
    props.entry.hasRaw &&
    (!props.entry.hint || t(props.entry.hint) !== t('请在输出日志中查看完整原始记录以便排查。')),
)

function runAction() {
  props.entry.action?.run()
  emit('dismiss')
}

function inspectLog() {
  if (props.entry.logId !== undefined) emit('inspectLog', props.entry.logId)
}
</script>

<template>
  <AppModal :title="modalTitle" @close="emit('dismiss')">
    <div class="notification-modal-body" :class="entry.level" role="alert">
      <div class="notification-modal-lead">
        <span class="notification-modal-icon" aria-hidden="true">
          <component :is="icon" :size="22" />
        </span>
        <div class="notification-modal-copy">
          <p class="notification-modal-message">{{ t(entry.text) }}</p>
          <p v-if="entry.hint" class="notification-modal-hint">{{ t(entry.hint) }}</p>
          <p v-if="showRawHint" class="notification-modal-hint">
            {{ t('请在输出日志中查看完整原始记录以便排查。') }}
          </p>
          <p v-if="entry.code" class="notification-modal-meta">
            <span class="notification-modal-meta-label">{{ t('错误代码') }}</span>
            <code class="notification-modal-code">{{ entry.code }}</code>
          </p>
        </div>
      </div>
    </div>
    <template #footer>
      <div class="notification-modal-footer">
        <UiButton v-if="entry.logId !== undefined" variant="ghost" @click="inspectLog">
          <Terminal :size="16" aria-hidden="true" />
          {{ t(entry.hasRaw ? '查看原始日志' : '查看日志') }}
        </UiButton>
        <div class="notification-modal-footer-end">
          <UiButton v-if="entry.action" variant="secondary" @click="runAction">
            {{ t(entry.action.label) }}
          </UiButton>
          <UiButton variant="primary" @click="emit('dismiss')">
            {{ t('知道了') }}
          </UiButton>
        </div>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.notification-modal-body {
  display: grid;
  gap: 0.75rem;
}
.notification-modal-lead {
  display: flex;
  align-items: flex-start;
  gap: 0.875rem;
}
.notification-modal-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--ui-border-muted);
  flex-shrink: 0;
  color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 12%, transparent);
}
.notification-modal-body.warning .notification-modal-icon {
  color: var(--ui-warning);
  background: color-mix(in srgb, var(--ui-warning) 14%, transparent);
}
.notification-modal-body.info .notification-modal-icon {
  color: var(--ui-info);
  background: color-mix(in srgb, var(--ui-info) 12%, transparent);
}
.notification-modal-copy {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
  flex: 1;
}
.notification-modal-message {
  margin: 0;
  font-size: var(--font-size-body);
  line-height: 1.6;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.notification-modal-hint {
  margin: 0;
  font-size: var(--font-size-meta);
  line-height: 1.55;
  color: var(--ui-text-muted);
}
.notification-modal-meta {
  margin: 0.25rem 0 0;
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.notification-modal-code {
  padding: 2px 7px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--ui-border-muted);
  background: var(--app-code-bg);
  color: var(--ui-text);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
}
.notification-modal-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
}
.notification-modal-footer-end {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-left: auto;
}
</style>
