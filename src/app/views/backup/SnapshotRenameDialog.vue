<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue'
import AppModal from '../../../components/AppModal.vue'
import { UiButton, UiInput } from '../../../components/ui'
import { t } from '../../../i18n'

const props = defineProps<{
  title: string
  initial: string
  placeholder: string
  busy: boolean
  error?: string
}>()
const emit = defineEmits<{ close: []; save: [label: string | null] }>()
const formId = `${useId()}-rename`
const label = shallowRef(props.initial)
const dirty = computed(() => label.value.trim() !== props.initial.trim())
</script>

<template>
  <AppModal
    :title="title"
    size="sm"
    :busy="busy"
    :dirty="dirty"
    :error="error"
    @close="emit('close')"
  >
    <form :id="formId" class="sheet-form" @submit.prevent="emit('save', label.trim() || null)">
      <div class="sheet-group">
        <div class="sheet-row sheet-row-fill">
          <label class="sheet-row-label" :for="`${formId}-label`">{{ t('名称') }}</label>
          <div class="sheet-row-control">
            <UiInput
              :id="`${formId}-label`"
              v-model="label"
              maxlength="80"
              :placeholder="placeholder"
              :disabled="busy"
              autofocus
            />
          </div>
        </div>
      </div>
      <p class="sheet-group-footnote">{{ t('留空则显示默认名称。') }}</p>
    </form>
    <template #footer="{ requestClose }">
      <UiButton variant="secondary" :disabled="busy" @click="requestClose()">
        {{ t('取消') }}
      </UiButton>
      <UiButton variant="primary" type="submit" :form="formId" :busy="busy">
        {{ t('保存') }}
      </UiButton>
    </template>
  </AppModal>
</template>
