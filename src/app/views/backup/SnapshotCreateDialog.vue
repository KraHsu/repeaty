<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import AppModal from '../../../components/AppModal.vue'
import { UiButton, UiInput, UiTextarea } from '../../../components/ui'
import { t } from '../../../i18n'
import type { CheckpointCreateInput } from '../../../core/checkpoints'

defineProps<{ busy: boolean; error?: string }>()
const emit = defineEmits<{ close: []; create: [input: CheckpointCreateInput] }>()
const formId = `${useId()}-snapshot-create`
const label = shallowRef('')
const note = shallowRef('')
const pinned = shallowRef(true)
const dirty = computed(() => Boolean(label.value.trim() || note.value.trim()))
function submit() {
  emit('create', {
    label: label.value.trim() || null,
    note: note.value.trim() || null,
    pinned: pinned.value,
  })
}
</script>

<template>
  <AppModal
    :title="t('创建快照')"
    size="sm"
    :busy="busy"
    :dirty="dirty"
    :error="error"
    @close="emit('close')"
  >
    <form :id="formId" class="sheet-form" @submit.prevent="submit">
      <section class="sheet-section">
        <div class="sheet-group">
          <div class="sheet-row sheet-row-fill">
            <label class="sheet-row-label" :for="`${formId}-label`">{{ t('名称') }}</label>
            <div class="sheet-row-control">
              <UiInput
                :id="`${formId}-label`"
                v-model="label"
                maxlength="80"
                :placeholder="t('手动快照')"
                :disabled="busy"
                autofocus
              />
            </div>
          </div>
          <div class="sheet-row sheet-row-fill sheet-row-top">
            <label class="sheet-row-label" :for="`${formId}-note`">{{ t('备注') }}</label>
            <div class="sheet-row-control">
              <UiTextarea
                :id="`${formId}-note`"
                v-model="note"
                :rows="2"
                autoresize
                :maxrows="5"
                maxlength="500"
                :placeholder="t('选填，例如：考前整理完')"
                :disabled="busy"
              />
            </div>
          </div>
          <div class="sheet-row">
            <label class="sheet-row-label" :for="`${formId}-pin`">{{ t('固定此快照') }}</label>
            <div class="sheet-row-control">
              <USwitch :id="`${formId}-pin`" v-model="pinned" :disabled="busy" />
            </div>
          </div>
        </div>
        <p class="sheet-group-footnote">
          {{ t('已固定的快照不会被自动清理。内容与最近的快照相同时不会重复创建。') }}
        </p>
      </section>
    </form>
    <template #footer="{ requestClose }">
      <UiButton variant="secondary" :disabled="busy" @click="requestClose()">
        {{ t('取消') }}
      </UiButton>
      <UiButton variant="primary" type="submit" :form="formId" :busy="busy">
        {{ t('创建快照') }}
      </UiButton>
    </template>
  </AppModal>
</template>
