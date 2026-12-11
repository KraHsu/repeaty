<script setup lang="ts">
import { computed } from 'vue'
import { SettingField, UiSelect } from './ui'
import { t } from '../i18n'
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
const options = computed(() => [
  { value: 'inherit', label: `${t('继承上级')} · ${props.inheritedValue}` },
  { value: '0', label: t('0 · 绝对优先') },
  ...Array.from({ length: 9 }, (_, index) => ({
    value: String(index + 1),
    label:
      index === 0
        ? t('1 · 最高常规优先级')
        : index === 8
          ? t('9 · 最低常规优先级')
          : String(index + 1),
  })),
])
const description = computed(() =>
  [
    props.inheritedFrom ? t('继承来源：{p0}。', { p0: props.inheritedFrom }) : '',
    t('0 为绝对优先，1–9 从高到低；选择继承时随上级设置变化。优先级不修改到期日期。'),
  ]
    .filter(Boolean)
    .join(' '),
)
function onChange(value: unknown) {
  emit('update:modelValue', value === 'inherit' ? undefined : Number(value))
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
