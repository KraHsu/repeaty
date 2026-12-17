<script setup lang="ts">
import { computed, onMounted, onScopeDispose, shallowRef } from 'vue'
import { AlertTriangle, ArrowDownToLine } from '@lucide/vue'
import { UiButton } from '../../../components/ui'
import { t } from '../../../i18n'
import type { BackupSummary } from '../../../core/checkpoints'
import { formatBytes, formatFullDateTime, formatRelativeTime } from '../../../core/format-time'
import { useApplication } from '../../context'
import { sortSnapshots } from './snapshot-model'
import type { BackupTab } from './backup-view-store'

const props = defineProps<{
  /** Desktop full-backup status rows (WorkspaceRecovery in overview mode), if available. */
  fullBackup?: object
}>()
const emit = defineEmits<{ open: [tab: BackupTab] }>()
const {
  workspace,
  library,
  busy,
  backups,
  backupError,
  now,
  transfer,
  exportData,
  createSnapshot,
} = useApplication()

const latest = computed(() => sortSnapshots(backups.value as BackupSummary[])[0])
const canCreate = computed(
  () =>
    !busy.value &&
    !transfer.value &&
    (library.value.notes.length > 0 || library.value.sources.length > 0),
)
const totalHistoryBytes = shallowRef<number>()
let alive = true
onScopeDispose(() => {
  alive = false
})
onMounted(async () => {
  try {
    const result = await workspace.listCheckpoints()
    if (alive) totalHistoryBytes.value = result.totalHistoryBytes
  } catch {
    // Size is optional context.
  }
})
const desktopAttention = shallowRef<string[]>([])
const attention = computed(() => [
  ...(backupError.value ? [backupError.value] : []),
  ...desktopAttention.value,
])
const creating = shallowRef(false)
async function quickSnapshot() {
  creating.value = true
  try {
    await createSnapshot({})
  } finally {
    if (alive) creating.value = false
  }
}
</script>

<template>
  <div class="bk-stack">
    <section class="bk-section" aria-labelledby="bk-status-title">
      <div class="bk-section-head">
        <h2 id="bk-status-title" class="bk-section-title">{{ t('数据保护状态') }}</h2>
        <span class="bk-section-meta">
          {{
            t('{decks} 个卡组 · {cards} 张卡片 · {sources} 份材料', {
              decks: library.decks.length,
              cards: library.cards.length,
              sources: library.sources.length,
            })
          }}
        </span>
      </div>
      <ul class="bk-group" :style="{ '--bk-inset': '2.375rem' }">
        <li class="bk-row">
          <span
            class="bk-dot"
            :class="backupError ? 'is-warn' : latest ? 'is-ok' : 'is-off'"
            aria-hidden="true"
          />
          <div class="bk-row-main">
            <p class="bk-row-title">{{ t('快照') }}</p>
            <p v-if="latest" class="bk-row-sub bk-num">
              <span :title="formatFullDateTime(latest.createdAt)">
                {{ t('最近 {time}', { time: formatRelativeTime(latest.createdAt, now) }) }}
              </span>
              · {{ t('共 {count} 份', { count: backups.length }) }}
              <template v-if="totalHistoryBytes !== undefined">
                · {{ t('占用 {size}', { size: formatBytes(totalHistoryBytes) }) }}
              </template>
            </p>
            <p v-else class="bk-row-sub">{{ t('还没有快照') }}</p>
          </div>
          <div class="bk-row-actions">
            <UiButton variant="ghost" class="bk-link" @click="emit('open', 'snapshots')">
              {{ t('管理') }}
            </UiButton>
            <UiButton
              variant="secondary"
              :disabled="!canCreate"
              :busy="creating"
              @click="quickSnapshot"
            >
              {{ t('立即创建快照') }}
            </UiButton>
          </div>
        </li>
        <component
          :is="props.fullBackup"
          v-if="props.fullBackup"
          view="overview"
          @open-tab="emit('open', $event)"
          @attention="desktopAttention = $event"
        />
        <li v-else class="bk-row">
          <span class="bk-dot is-off" aria-hidden="true" />
          <div class="bk-row-main">
            <p class="bk-row-title">{{ t('数据导出') }}</p>
            <p class="bk-row-sub">
              {{ t('数据只保存在此浏览器，请定期导出 .repeaty 数据包') }}
            </p>
          </div>
          <div class="bk-row-actions">
            <UiButton variant="primary" :disabled="busy || !!transfer" @click="exportData()">
              <ArrowDownToLine :size="16" aria-hidden="true" />{{ t('导出数据包') }}
            </UiButton>
          </div>
        </li>
      </ul>
    </section>

    <div v-for="(message, index) in attention" :key="index" class="bk-notice" role="status">
      <AlertTriangle :size="16" aria-hidden="true" />
      <p>{{ t(message) }}</p>
    </div>
  </div>
</template>
