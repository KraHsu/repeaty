<script setup lang="ts">
import { computed, onScopeDispose, reactive, shallowRef, useId, watch } from 'vue'
import UInputNumber from '@nuxt/ui/components/InputNumber.vue'
import AppModal from '../../../components/AppModal.vue'
import { UiButton, UiCheckbox } from '../../../components/ui'
import { t } from '../../../i18n'
import type { CheckpointPruneResult, CheckpointPruneRules } from '../../../core/checkpoints'
import { formatBytes } from '../../../core/format-time'

const props = defineProps<{
  busy: boolean
  error?: string
  preview: (rules: CheckpointPruneRules) => Promise<CheckpointPruneResult>
}>()
const emit = defineEmits<{ close: []; confirm: [rules: CheckpointPruneRules] }>()
const formId = `${useId()}-prune`
const form = reactive({
  unpinnedOperations: true,
  olderThan: false,
  olderThanDays: 30,
  keepScheduled: false,
  keepRecentScheduled: 24,
})
const numberUi = { base: 'text-right tabular-nums' }
const numberFormat = { useGrouping: false, maximumFractionDigits: 0 }

const rules = computed<CheckpointPruneRules>(() => ({
  unpinnedOperations: form.unpinnedOperations,
  olderThanDays: form.olderThan ? Math.max(1, Math.round(form.olderThanDays || 1)) : null,
  keepRecentScheduled: form.keepScheduled
    ? Math.max(0, Math.round(form.keepRecentScheduled || 0))
    : null,
}))
const empty = computed(() => !form.unpinnedOperations && !form.olderThan && !form.keepScheduled)
const estimate = shallowRef<CheckpointPruneResult>()
const estimating = shallowRef(false)
const estimateError = shallowRef(false)
let ticket = 0
let timer: ReturnType<typeof setTimeout> | undefined
onScopeDispose(() => {
  ticket++
  if (timer) clearTimeout(timer)
})
watch(
  rules,
  (value) => {
    if (timer) clearTimeout(timer)
    const current = ++ticket
    if (empty.value) {
      estimate.value = undefined
      estimating.value = false
      return
    }
    estimating.value = true
    timer = setTimeout(async () => {
      try {
        const result = await props.preview(value)
        if (current !== ticket) return
        estimate.value = result
        estimateError.value = false
      } catch {
        if (current !== ticket) return
        estimate.value = undefined
        estimateError.value = true
      } finally {
        if (current === ticket) estimating.value = false
      }
    }, 180)
  },
  { immediate: true, deep: true },
)
const canConfirm = computed(
  () => !empty.value && !estimating.value && (estimate.value?.deleted ?? 0) > 0,
)
</script>

<template>
  <AppModal :title="t('清理快照')" size="md" :busy="busy" :error="error" @close="emit('close')">
    <form :id="formId" class="sheet-form" @submit.prevent="canConfirm && emit('confirm', rules)">
      <section class="sheet-section">
        <h3 class="sheet-group-title">{{ t('删除符合任一条件的未固定快照') }}</h3>
        <div class="sheet-group">
          <div class="sheet-row">
            <div class="sheet-row-label">
              <UiCheckbox
                :id="`${formId}-ops`"
                v-model="form.unpinnedOperations"
                :disabled="busy"
                :label="t('所有未固定的“操作前”快照')"
              />
            </div>
          </div>
          <div class="sheet-row">
            <div class="sheet-row-label">
              <UiCheckbox
                :id="`${formId}-older`"
                v-model="form.olderThan"
                :disabled="busy"
                :label="t('早于以下天数的快照')"
              />
            </div>
            <div class="sheet-row-control">
              <UInputNumber
                v-model="form.olderThanDays"
                class="sheet-number"
                orientation="vertical"
                :aria-label="t('天数')"
                :min="1"
                :max="3650"
                :step="1"
                :format-options="numberFormat"
                :ui="numberUi"
                :disabled="busy || !form.olderThan"
              />
              <span class="sheet-value">{{ t('天') }}</span>
            </div>
          </div>
          <div class="sheet-row">
            <div class="sheet-row-label">
              <UiCheckbox
                :id="`${formId}-scheduled`"
                v-model="form.keepScheduled"
                :disabled="busy"
                :label="t('定时快照只保留最近')"
              />
            </div>
            <div class="sheet-row-control">
              <UInputNumber
                v-model="form.keepRecentScheduled"
                class="sheet-number"
                orientation="vertical"
                :aria-label="t('保留份数')"
                :min="0"
                :max="1000"
                :step="1"
                :format-options="numberFormat"
                :ui="numberUi"
                :disabled="busy || !form.keepScheduled"
              />
              <span class="sheet-value">{{ t('份快照') }}</span>
            </div>
          </div>
        </div>
        <p class="sheet-group-footnote">
          {{
            t(
              '已固定的快照始终保留。快照按反向变更保存，只有删除最早的快照才会释放空间，预估已按此计算。',
            )
          }}
        </p>
      </section>
      <p class="bk-sheet-estimate" role="status" aria-live="polite">
        <span v-if="empty">{{ t('请至少选择一个条件。') }}</span>
        <span v-else-if="estimating">{{ t('正在估算…') }}</span>
        <span v-else-if="estimateError">{{ t('暂时无法估算，请稍后重试。') }}</span>
        <strong v-else-if="estimate && estimate.deleted">
          {{
            t('将删除 {count} 份快照，预计释放 {size}', {
              count: estimate.deleted,
              size: formatBytes(estimate.freedBytes),
            })
          }}
        </strong>
        <span v-else>{{ t('没有符合条件的快照。') }}</span>
      </p>
    </form>
    <template #footer="{ requestClose }">
      <UiButton variant="secondary" :disabled="busy" @click="requestClose()">
        {{ t('取消') }}
      </UiButton>
      <UiButton variant="danger" type="submit" :form="formId" :busy="busy" :disabled="!canConfirm">
        {{ t('清理') }}
      </UiButton>
    </template>
  </AppModal>
</template>
