<script setup lang="ts">
import { computed, reactive, useId, watch } from 'vue'
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'
import { ChevronDown } from '@lucide/vue'
import { UiButton, UiCollapsible, UiSelect } from '../../../components/ui'
import { t } from '../../../i18n'
import type { CheckpointPolicy } from '../../../core/checkpoints'
import { formatBytes } from '../../../core/format-time'

const props = defineProps<{
  policy?: CheckpointPolicy
  totalHistoryBytes?: number
  busy: boolean
}>()
const emit = defineEmits<{ save: [policy: CheckpointPolicy] }>()
const formId = `${useId()}-policy`
const draft = reactive<CheckpointPolicy>({
  scheduledIntervalMinutes: 30,
  keepOperationCount: 20,
  keepOperationDays: 7,
  keepScheduledHourlyHours: 24,
  keepScheduledDailyDays: 7,
})
watch(
  () => props.policy,
  (value) => {
    if (value) Object.assign(draft, value)
  },
  { immediate: true },
)
const intervals = computed(() => [
  { value: 0, label: t('关闭') },
  { value: 15, label: t('{count} 分钟', { count: 15 }) },
  { value: 30, label: t('{count} 分钟', { count: 30 }) },
  { value: 60, label: t('{count} 分钟', { count: 60 }) },
])
const numberUi = { base: 'text-right tabular-nums' }
const numberFormat = { useGrouping: false, maximumFractionDigits: 0 }
const fields = [
  { key: 'keepOperationCount', label: '“操作前”快照最多保留', unit: '份快照', max: 500 },
  { key: 'keepOperationDays', label: '“操作前”快照保留天数', unit: '天', max: 3650 },
  { key: 'keepScheduledHourlyHours', label: '定时快照：每小时一份，保留', unit: '小时', max: 168 },
  { key: 'keepScheduledDailyDays', label: '定时快照：每天一份，保留', unit: '天', max: 365 },
] as const
/** Instant save, like System Settings: every committed change is written; invalid values roll back. */
function commit(key: keyof CheckpointPolicy, value: number | null | undefined) {
  if (!props.policy) return
  if (value === null || value === undefined || !Number.isFinite(value)) {
    Object.assign(draft, props.policy)
    return
  }
  const next = { ...props.policy, [key]: Math.round(value) } as CheckpointPolicy
  if (JSON.stringify(next) === JSON.stringify(props.policy)) return
  emit('save', next)
}
</script>

<template>
  <UiCollapsible class="bk-section" :default-open="false" :unmount-on-hide="false">
    <template #default="{ open }">
      <UiButton variant="ghost" class="bk-disclosure-trigger">
        <ChevronDown
          :size="14"
          class="bk-chevron"
          :class="{ 'is-open': open }"
          aria-hidden="true"
        />
        <span>{{ t('保留规则') }}</span>
        <span v-if="totalHistoryBytes !== undefined" class="bk-section-meta">
          · {{ t('快照共占用 {size}', { size: formatBytes(totalHistoryBytes) }) }}
        </span>
      </UiButton>
    </template>
    <template #content>
      <div class="sheet-form bk-policy">
        <div class="sheet-group">
          <div class="sheet-row">
            <label class="sheet-row-label" :id="`${formId}-interval`">
              {{ t('定时快照间隔') }}
            </label>
            <div class="sheet-row-control">
              <UiSelect
                :model-value="draft.scheduledIntervalMinutes"
                :items="intervals"
                :aria-labelledby="`${formId}-interval`"
                :disabled="busy || !policy"
                class="bk-policy-select"
                @update:model-value="commit('scheduledIntervalMinutes', Number($event))"
              />
            </div>
          </div>
          <div v-for="field in fields" :key="field.key" class="sheet-row">
            <label class="sheet-row-label" :for="`${formId}-${field.key}`">
              {{ t(field.label) }}
            </label>
            <div class="sheet-row-control">
              <UInputNumber
                :id="`${formId}-${field.key}`"
                v-model="draft[field.key]"
                class="sheet-number"
                orientation="vertical"
                :min="0"
                :max="field.max"
                :step="1"
                :format-options="numberFormat"
                :ui="numberUi"
                :disabled="busy || !policy"
                @update:model-value="commit(field.key, $event)"
              />
              <span class="sheet-value bk-policy-unit">{{ t(field.unit) }}</span>
            </div>
          </div>
        </div>
        <p class="sheet-group-footnote">
          {{ t('修改即时生效。已固定和手动创建的快照不会被自动删除。') }}
        </p>
      </div>
    </template>
  </UiCollapsible>
</template>

<style scoped>
.bk-policy {
  max-width: 40rem;
  padding-top: 0.25rem;
}
.bk-policy-select {
  min-width: 7.5rem;
}
.bk-policy-unit {
  min-width: 2.5em;
  text-align: left;
}
</style>
