<script setup lang="ts">
import '../../styles/content-pages.css'
import './backup/backup.css'
import { computed, nextTick, onBeforeUnmount, useTemplateRef, watch } from 'vue'
import AppPage from '../../components/AppPage.vue'
import { UiButton, UiNotice, UiProgress } from '../../components/ui'
import { t } from '../../i18n'
import { desktopEdition } from '../../edition'
import { useApplication } from '../context'
import { WorkspaceBackupTools } from '@repeaty-platform'
import { useBackupView, type BackupTab } from './backup/backup-view-store'
import OverviewTab from './backup/OverviewTab.vue'
import SnapshotsTab from './backup/SnapshotsTab.vue'
import TransferTab from './backup/TransferTab.vue'
import StorageTab from './backup/StorageTab.vue'

const { workspace, busy, offline, upload, transfer, cancelTransfer, importData } = useApplication()
const view = useBackupView()

const hasFullBackup = Boolean(WorkspaceBackupTools)
const tabs = computed(() =>
  (
    [
      { id: 'overview', label: '概览' },
      { id: 'snapshots', label: '快照' },
      ...(hasFullBackup ? [{ id: 'full', label: '完整备份' }] : []),
      { id: 'transfer', label: '导入与导出' },
      { id: 'storage', label: '存储空间' },
    ] as { id: BackupTab; label: string }[]
  ).map((tab) => ({ ...tab, label: t(tab.label) })),
)
// The web build has no 完整备份 tab; a stale request falls back to the overview.
const current = computed<BackupTab>(() =>
  tabs.value.some((tab) => tab.id === view.tab) ? view.tab : 'overview',
)
const tabList = useTemplateRef<HTMLElement>('tabList')
function select(id: BackupTab, focus = false) {
  view.open(id)
  if (focus)
    void nextTick(() =>
      tabList.value
        ?.querySelector<HTMLElement>(`[data-tab="${id}"]`)
        ?.focus({ preventScroll: true }),
    )
}
function tabKeydown(event: KeyboardEvent) {
  const ids = tabs.value.map((tab) => tab.id)
  const index = ids.indexOf(current.value)
  let next: number | undefined
  if (event.key === 'ArrowRight') next = (index + 1) % ids.length
  else if (event.key === 'ArrowLeft') next = (index - 1 + ids.length) % ids.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = ids.length - 1
  if (next === undefined) return
  event.preventDefault()
  select(ids[next]!, true)
}
watch(workspace.scope, () => view.reset())
// Every visit starts on 概览 unless another page asked for a specific tab right before.
onBeforeUnmount(() => view.reset())

function bindUpload(instance: unknown) {
  upload.value = instance as typeof upload.value
}
</script>

<template>
  <AppPage
    class="data-page backup-page"
    :title="t('备份与恢复')"
    :description="
      t(
        desktopEdition
          ? '撤销处理刚才的误操作，快照让你回到这个学习库的过去某一刻，完整备份在另一块磁盘上保护整个文件夹。'
          : '撤销处理刚才的误操作，快照让你回到这个学习库的过去某一刻；数据只保存在此浏览器，请定期导出数据包。',
      )
    "
  >
    <!-- Kept mounted at the page root so every tab (and automation) can open the importer. -->
    <input
      :ref="bindUpload"
      class="sr-only"
      type="file"
      accept=".repeaty,.zip,.json,application/zip,application/json"
      :disabled="busy || !!transfer"
      :aria-label="t('导入备份文件')"
      @change="importData"
    />

    <div class="bk-stack">
      <div
        ref="tabList"
        class="bk-tabs"
        role="tablist"
        :aria-label="t('备份与恢复分区')"
        @keydown="tabKeydown"
      >
        <button
          v-for="tab in tabs"
          :id="`backup-tab-${tab.id}`"
          :key="tab.id"
          type="button"
          class="bk-tab"
          role="tab"
          :data-tab="tab.id"
          :aria-selected="current === tab.id"
          :aria-controls="`backup-panel-${tab.id}`"
          :tabindex="current === tab.id ? 0 : -1"
          @click="select(tab.id)"
        >
          {{ tab.label }}
        </button>
      </div>

      <UiNotice v-if="offline.updateReady.value" tone="info" :title="t('有新版本可用')">
        {{ t('刷新页面即可应用已下载的新版本。') }}
        <template #actions>
          <UiButton variant="secondary" :disabled="busy" @click="offline.applyUpdate">
            {{ t('刷新以更新版本') }}
          </UiButton>
        </template>
      </UiNotice>

      <div v-if="transfer" class="bk-progress transfer-status" role="status">
        <div class="bk-progress-head">
          <span
            >{{ t(transfer.label) }}
            <span class="bk-num">{{ Math.floor(transfer.percent) }}%</span></span
          >
          <UiButton variant="ghost" @click="cancelTransfer">{{ t('取消传输') }}</UiButton>
        </div>
        <UiProgress :model-value="transfer.percent" :max="100" :aria-label="t(transfer.label)" />
      </div>

      <section
        :id="`backup-panel-${current}`"
        :key="current"
        class="bk-panel"
        role="tabpanel"
        :aria-labelledby="`backup-tab-${current}`"
      >
        <OverviewTab
          v-if="current === 'overview'"
          :full-backup="WorkspaceBackupTools"
          @open="select"
        />
        <SnapshotsTab v-else-if="current === 'snapshots'" />
        <component
          :is="WorkspaceBackupTools"
          v-else-if="current === 'full' && WorkspaceBackupTools"
          view="full"
        />
        <TransferTab v-else-if="current === 'transfer'" :primary-export="!hasFullBackup" />
        <StorageTab v-else :desktop-tools="WorkspaceBackupTools" @open="select" />
      </section>
    </div>
  </AppPage>
</template>

<style scoped>
.bk-panel {
  min-width: 0;
}
.bk-panel:focus-visible {
  outline: none;
}
</style>
