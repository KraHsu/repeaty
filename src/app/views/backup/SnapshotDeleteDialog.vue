<script setup lang="ts">
import { computed } from 'vue'
import AppModal from '../../../components/AppModal.vue'
import { UiButton } from '../../../components/ui'
import { t } from '../../../i18n'
import type { BackupSummary } from '../../../core/checkpoints'
import { snapshotTitle } from './snapshot-model'

const props = defineProps<{
  snapshots: BackupSummary[]
  /** Whether the oldest snapshot is included (only then is history space released). */
  includesOldest: boolean
  busy: boolean
  error?: string
}>()
const emit = defineEmits<{ close: []; confirm: [] }>()
const pinnedCount = computed(() => props.snapshots.filter((entry) => entry.pinned).length)
const heading = computed(() => {
  if (props.snapshots.length !== 1)
    return t('删除 {count} 份快照？', { count: props.snapshots.length })
  const value = snapshotTitle(props.snapshots[0]!)
  return t('删除快照「{name}」？', { name: value.translate ? t(value.text) : value.text })
})
</script>

<template>
  <AppModal
    :title="heading"
    size="sm"
    role="alertdialog"
    :busy="busy"
    :error="error"
    @close="emit('close')"
  >
    <p class="confirmation-text">
      {{ t('删除后无法再恢复到这些时间点。当前学习库不会改变。') }}
    </p>
    <p v-if="pinnedCount" class="confirmation-text">
      {{ t('其中 {count} 份已固定。', { count: pinnedCount }) }}
    </p>
    <p class="form-note">
      {{
        includesOldest
          ? t('包含最早的快照，删除后会释放它之前保留的变更记录。')
          : t('快照按反向变更保存；只删除中间的快照几乎不会释放空间。')
      }}
    </p>
    <template #footer="{ requestClose }">
      <UiButton variant="secondary" :disabled="busy" @click="requestClose()">
        {{ t('取消') }}
      </UiButton>
      <UiButton variant="danger" :busy="busy" @click="emit('confirm')">
        {{ t('删除') }}
      </UiButton>
    </template>
  </AppModal>
</template>
