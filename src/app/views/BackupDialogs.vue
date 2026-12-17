<script setup lang="ts">
import './backup/backup.css'
import { computed } from 'vue'
import { UiButton } from '../../components/ui'
import { t } from '../../i18n'
import AppModal from '../../components/AppModal.vue'
import { formatSmartDateTime } from '../../core/format-time'
import { snapshotTitle } from './backup/snapshot-model'
import { useApplication } from '../context'
const {
  busy,
  modal,
  modalError,
  pendingBackup,
  pendingSnapshot,
  pendingSnapshotSummary,
  pendingSnapshotDiff,
  restoreSnapshot,
  restoreBackup,
} = useApplication()
function dialogError(context: string) {
  const message = modalError?.(context)
  return message ? t(message) : undefined
}
const snapshotHeading = computed(() => {
  const summary = pendingSnapshotSummary?.value
  if (!summary) return t('恢复此快照？')
  const title = snapshotTitle(summary)
  return t('恢复到「{name}」？', { name: title.translate ? t(title.text) : title.text })
})
const snapshotChanges = computed(() => {
  const diff = pendingSnapshotDiff?.value
  if (!diff) return []
  const added = diff.addedCount ?? diff.addedNotes.length
  const removed = diff.removedCount ?? diff.removedNotes.length
  const modified = diff.modifiedCount ?? diff.modifiedNotes.length
  return [
    added && t('移除此后新增的 {count} 条笔记', { count: added }),
    removed && t('找回 {count} 条已删除的笔记', { count: removed }),
    modified && t('还原 {count} 条笔记的修改', { count: modified }),
  ].filter((item): item is string => Boolean(item))
})
</script>
<template>
  <AppModal
    v-if="modal === 'snapshot' && pendingSnapshot"
    :title="snapshotHeading"
    size="sm"
    role="alertdialog"
    :busy="busy"
    :error="dialogError('modal:snapshot')"
    @close="modal = null"
  >
    <p class="confirmation-text">
      {{
        pendingSnapshotSummary
          ? t(
              '当前学习库会被替换为 {time} 的状态。恢复前会自动创建一份当前状态的快照，可随时回来。',
              { time: formatSmartDateTime(pendingSnapshotSummary.createdAt) },
            )
          : t('恢复会替换当前学习库的数据。恢复前会自动创建一份当前状态的快照，可随时回来。')
      }}
    </p>
    <ul v-if="snapshotChanges.length" class="bk-restore-changes">
      <li v-for="change in snapshotChanges" :key="change">{{ change }}</li>
    </ul>
    <p v-else-if="pendingSnapshotDiff" class="confirmation-text">
      {{ t('笔记内容与当前学习库相同，恢复主要还原复习进度和设置。') }}
    </p>
    <p class="form-note bk-num">
      {{
        t('恢复后：{notes} 条笔记 · {cards} 张卡片 · {sources} 份材料', {
          notes: pendingSnapshot.notes.length,
          cards: pendingSnapshot.cards.length,
          sources: pendingSnapshot.sources.length,
        })
      }}
    </p>
    <template #footer>
      <UiButton variant="secondary" :disabled="busy" @click="modal = null">
        {{ t('取消') }}
      </UiButton>
      <UiButton variant="danger" :busy="busy" @click="restoreSnapshot">
        {{ t('恢复') }}
      </UiButton>
    </template>
  </AppModal>
  <AppModal
    v-if="modal === 'import' && pendingBackup"
    :title="t('恢复此备份？')"
    size="sm"
    role="alertdialog"
    :busy="busy"
    :error="dialogError('modal:import')"
    @close="modal = null"
  >
    <p class="confirmation-text">
      {{
        t('备份包含 {p0} 个卡组、{p1} 张卡片和 {p2} 条复习记录。', {
          p0: pendingBackup.library.decks.length,
          p1: pendingBackup.library.cards.length,
          p2: pendingBackup.library.reviews.length,
        })
      }}
    </p>
    <p v-if="pendingBackup.library.sources.length" class="confirmation-text">
      {{
        t('还包含 {count} 份学习材料及其原文快照。', {
          count: pendingBackup.library.sources.length,
        })
      }}
    </p>
    <p class="confirmation-text">
      {{
        t(
          '当前学习库的卡组、卡片和复习进度会被替换。替换前会自动创建一份当前状态的快照，可在“快照”中找回。',
        )
      }}
    </p>
    <template #footer>
      <UiButton variant="secondary" :disabled="busy" @click="modal = null">
        {{ t('取消') }}
      </UiButton>
      <UiButton variant="danger" :busy="busy" @click="restoreBackup">
        {{ t('替换并恢复') }}
      </UiButton>
    </template>
  </AppModal>
</template>
<style scoped>
.bk-restore-changes {
  display: grid;
  gap: 0.25rem;
  margin: 0.75rem 0 0;
  padding-left: 1.25rem;
  color: var(--ui-text);
  font-size: var(--font-size-control);
  font-variant-numeric: tabular-nums;
  list-style: disc;
}
</style>
