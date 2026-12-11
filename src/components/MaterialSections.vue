<script setup lang="ts">
import { t } from '../i18n'
import { UiButton } from './ui'

defineProps<{
  modelValue: 'library' | 'inbox' | 'connections'
  inboxCount: number
  connections?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: 'library' | 'inbox' | 'connections'] }>()
</script>
<template>
  <nav class="material-sections" :aria-label="t('材料工作区')">
    <UiButton
      variant="ghost"
      :aria-pressed="modelValue === 'library'"
      :disabled="disabled"
      @click="emit('update:modelValue', 'library')"
      >{{ t('阅读材料') }}</UiButton
    >
    <UiButton
      variant="ghost"
      :aria-pressed="modelValue === 'inbox'"
      :disabled="disabled"
      @click="emit('update:modelValue', 'inbox')"
      >{{ t('收件箱')
      }}<span v-if="inboxCount" class="material-section-count">{{ inboxCount }}</span></UiButton
    >
    <UiButton
      v-if="connections"
      variant="ghost"
      :aria-pressed="modelValue === 'connections'"
      :disabled="disabled"
      @click="emit('update:modelValue', 'connections')"
      >{{ t('来源') }}</UiButton
    >
  </nav>
</template>
<style scoped>
.material-sections {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  width: fit-content;
  max-width: 100%;
  gap: 0.125rem;
  padding: 0.1875rem;
  margin-bottom: 0.875rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--radius-md);
  background: var(--app-code-bg);
}
.material-sections > :deep(button.ui-button) {
  min-height: 1.875rem;
  padding-inline: 0.75rem;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ui-text-muted);
  font-size: var(--font-size-meta);
  transition:
    background-color var(--motion-base) ease-out,
    color var(--motion-base) ease-out;
}
.material-sections > :deep(button.ui-button:hover:not([aria-pressed='true'])) {
  background: var(--app-fill-hover);
  color: var(--ui-text);
}
.material-sections > :deep(button.ui-button[aria-pressed='true']) {
  background: var(--ui-bg);
  color: var(--ui-text);
  box-shadow: var(--shadow-card);
}
.material-section-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.125rem;
  padding: 0 0.3rem;
  border-radius: var(--radius-xs);
  background: var(--app-selected);
  color: var(--green);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}
</style>
