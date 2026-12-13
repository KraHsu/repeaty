<script setup lang="ts">
import { computed } from 'vue'
import { SettingField, UiSelect } from './ui'
import { t } from '../i18n'
import {
  parseStudyPriority,
  studyPriorityDescription,
  studyPriorityOptions,
} from './study-priority'
const props = defineProps<{
  modelValue?: number
  inheritedValue: number
  inheritedFrom?: string
  disabled?: boolean
  label?: string
  id?: string
  compact?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: number | undefined] }>()
const options = computed(() => studyPriorityOptions(props.inheritedValue))
const description = computed(() => studyPriorityDescription(props.inheritedFrom))
function onChange(value: unknown) {
  emit('update:modelValue', parseStudyPriority(value))
}
</script>
<template>
  <div v-if="compact" class="form-field study-priority-compact" :title="description">
    <label :for="id">{{ label ?? t('学习优先级') }}</label>
    <UiSelect
      :id="id"
      :aria-label="label ?? t('学习优先级')"
      :disabled="disabled"
      :model-value="modelValue === undefined ? 'inherit' : String(modelValue)"
      :items="options"
      @update:model-value="onChange"
    />
    <span v-if="inheritedFrom && modelValue === undefined" class="study-priority-origin">
      {{ t('继承来源：{p0}。', { p0: inheritedFrom }) }}
    </span>
  </div>
  <SettingField
    v-else
    :id="id"
    :label="label ?? t('学习优先级')"
    type="select"
    :disabled="disabled"
    :model-value="modelValue === undefined ? 'inherit' : String(modelValue)"
    :options="options"
    :description="description"
    @update:model-value="onChange"
  />
</template>
<style scoped>
.study-priority-origin {
  font-size: var(--font-size-caption);
  line-height: 1.3;
  color: var(--ui-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
