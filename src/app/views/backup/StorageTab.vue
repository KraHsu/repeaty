<script setup lang="ts">
import { computed, onMounted, onScopeDispose, shallowRef, watch } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { UiButton } from '../../../components/ui'
import { t } from '../../../i18n'
import type { StorageBreakdown } from '../../../core/checkpoints'
import { formatBytes } from '../../../core/format-time'
import { useApplication } from '../../context'
import { useBackupView, type BackupTab } from './backup-view-store'

const props = defineProps<{ desktopTools?: object }>()
const emit = defineEmits<{ open: [tab: BackupTab] }>()
const { workspace, backups, library } = useApplication()
const view = useBackupView()

const breakdown = shallowRef<StorageBreakdown>()
const loading = shallowRef(false)
const failed = shallowRef(false)
let ticket = 0
onScopeDispose(() => {
  ticket++
})
async function load() {
  const current = ++ticket
  loading.value = true
  try {
    const value = await workspace.getStorageBreakdown()
    if (current !== ticket) return
    breakdown.value = value
    failed.value = false
  } catch {
    if (current === ticket) failed.value = true
  } finally {
    if (current === ticket) loading.value = false
  }
}
onMounted(load)
// Snapshot deletions, purges and restores change the composition.
watch([() => backups.value.length, library], () => void load())

const segments = computed(() => {
  const value = breakdown.value
  if (!value) return []
  // The database figure already contains snapshot history and removed content.
  const data = Math.max(0, value.dbBytes - value.historyBytes - value.retiredBytes)
  return [
    { key: 'data', label: '学习数据', bytes: data, color: 'var(--ui-primary)' },
    {
      key: 'history',
      label: '快照历史',
      bytes: value.historyBytes,
      color: 'var(--deck-blue-swatch)',
    },
    {
      key: 'attachments',
      label: '附件',
      bytes: value.attachmentsBytes,
      color: 'var(--deck-sand-swatch)',
    },
    {
      key: 'retired',
      label: '已移除内容',
      bytes: value.retiredBytes,
      color: 'var(--deck-lavender-swatch)',
    },
    {
      key: 'trash',
      label: '附件回收站',
      bytes: value.trashBytes,
      color: 'var(--deck-rose-swatch)',
    },
  ]
})
const total = computed(() => segments.value.reduce((sum, item) => sum + item.bytes, 0))
function share(bytes: number) {
  return total.value ? `${Math.max(0.6, (bytes / total.value) * 100)}%` : '0%'
}
function focusSnapshots(input: { revisions?: number[]; ids?: string[]; cleanup?: boolean }) {
  view.focusSnapshots(input)
  emit('open', 'snapshots')
}
</script>

<template>
  <div class="bk-stack">
    <section class="bk-section" aria-labelledby="bk-storage-title">
      <div class="bk-section-head">
        <h2 id="bk-storage-title" class="bk-section-title">{{ t('空间构成') }}</h2>
        <span class="bk-section-meta">
          <template v-if="breakdown">{{ t('共 {size}', { size: formatBytes(total) }) }}</template>
        </span>
      </div>
      <div class="bk-card bk-storage-card" :aria-busy="loading">
        <template v-if="breakdown">
          <div class="bk-storage-bar" role="img" :aria-label="t('空间构成')">
            <span
              v-for="segment in segments.filter((item) => item.bytes > 0)"
              :key="segment.key"
              :style="{ width: share(segment.bytes), background: segment.color }"
              :title="`${t(segment.label)} · ${formatBytes(segment.bytes)}`"
            />
          </div>
          <dl class="bk-legend">
            <div v-for="segment in segments" :key="segment.key">
              <span class="bk-swatch" :style="{ background: segment.color }" aria-hidden="true" />
              <dt>{{ t(segment.label) }}</dt>
              <dd>{{ formatBytes(segment.bytes) }}</dd>
            </div>
          </dl>
          <div class="bk-storage-actions">
            <UiButton variant="ghost" class="bk-link" @click="emit('open', 'snapshots')">
              {{ t('管理快照以释放历史空间') }}
            </UiButton>
            <UiButton variant="ghost" :disabled="loading" @click="load">
              <RefreshCw :size="14" aria-hidden="true" />{{ t('刷新') }}
            </UiButton>
          </div>
        </template>
        <p v-else-if="failed" class="bk-card-text">{{ t('暂时无法统计空间占用。') }}</p>
        <p v-else class="bk-card-text">{{ t('正在统计…') }}</p>
      </div>
    </section>

    <component
      :is="props.desktopTools"
      v-if="props.desktopTools"
      view="storage"
      @focus-snapshots="focusSnapshots"
      @changed="load"
    />
  </div>
</template>

<style scoped>
.bk-storage-card {
  gap: 1rem;
}
.bk-storage-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
</style>
