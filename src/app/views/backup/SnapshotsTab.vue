<script setup lang="ts">
import { computed, onMounted, onScopeDispose, shallowRef, useTemplateRef, watch } from 'vue'
import { AlertCircle, History, Layers, Plus, Sparkles } from '@lucide/vue'
import { UiButton, UiInput, UiSelect } from '../../../components/ui'
import { t, type DisplayMessage } from '../../../i18n'
import type {
  BackupSummary,
  CheckpointCreateInput,
  CheckpointPolicy,
  CheckpointPruneRules,
} from '../../../core/checkpoints'
import { formatBytes } from '../../../core/format-time'
import { useApplication } from '../../context'
import { useBackupView } from './backup-view-store'
import {
  filterSnapshots,
  nextSelection,
  snapshotFilters,
  snapshotTitle,
  sortSnapshots,
  type SnapshotFilter,
} from './snapshot-model'
import SnapshotTimeline, { type SnapshotMenuAction } from './SnapshotTimeline.vue'
import SnapshotInspector from './SnapshotInspector.vue'
import SnapshotCreateDialog from './SnapshotCreateDialog.vue'
import SnapshotRenameDialog from './SnapshotRenameDialog.vue'
import SnapshotDeleteDialog from './SnapshotDeleteDialog.vue'
import SnapshotPruneDialog from './SnapshotPruneDialog.vue'
import SnapshotPolicy from './SnapshotPolicy.vue'

const {
  workspace,
  library,
  busy: libraryBusy,
  backups,
  backupError,
  now,
  notice,
  transfer,
  openSnapshot,
  exportSnapshot,
  createSnapshot,
} = useApplication()
const view = useBackupView()

const query = shallowRef('')
const filter = shallowRef<SnapshotFilter>('all')
const selected = shallowRef<string[]>([])
const active = shallowRef<string>()
const anchor = shallowRef<string>()
const highlighted = shallowRef<string[]>([])
const pending = shallowRef(false)
const busy = computed(() => libraryBusy.value || pending.value || !!transfer.value)
const timeline = useTemplateRef<InstanceType<typeof SnapshotTimeline>>('timeline')

const all = computed(() => sortSnapshots(backups.value as BackupSummary[]))
const visible = computed(() => filterSnapshots(all.value, query.value, filter.value, t))
const activeSnapshot = computed(() => all.value.find((entry) => entry.id === active.value))
const selectedSnapshots = computed(() =>
  all.value.filter((entry) => selected.value.includes(entry.id)),
)
const filterItems = computed(() =>
  snapshotFilters.map((item) => ({ value: item.value, label: t(item.label) })),
)
const canCreate = computed(
  () => !busy.value && (library.value.notes.length > 0 || library.value.sources.length > 0),
)

// Totals and policy come from the full listing; refetch only when the list itself changes.
const totalHistoryBytes = shallowRef<number>()
const policy = shallowRef<CheckpointPolicy>()
const signature = computed(() =>
  all.value.map((entry) => `${entry.id}:${entry.pinned ? 1 : 0}`).join('|'),
)
let listTicket = 0
let alive = true
onScopeDispose(() => {
  alive = false
  listTicket++
})
async function refreshListing() {
  const ticket = ++listTicket
  try {
    const result = await workspace.listCheckpoints()
    if (!alive || ticket !== listTicket) return
    totalHistoryBytes.value = result.totalHistoryBytes
    policy.value = result.policy
  } catch {
    // The timeline keeps the last known list; totals simply stay hidden.
  }
}
watch(signature, (next, previous) => {
  if (next !== previous) void refreshListing()
})
onMounted(() => {
  void refreshListing()
  applyFocus()
})

// Keep selection consistent with what still exists.
watch(
  all,
  (list) => {
    const ids = new Set(list.map((entry) => entry.id))
    selected.value = selected.value.filter((id) => ids.has(id))
    highlighted.value = highlighted.value.filter((id) => ids.has(id))
    if (active.value && !ids.has(active.value)) active.value = undefined
    if (!active.value && list.length && !selected.value.length) {
      active.value = list[0]!.id
      selected.value = [list[0]!.id]
      anchor.value = list[0]!.id
    }
  },
  { immediate: true },
)

function select(id: string, modifiers: { toggle: boolean; range: boolean }) {
  const order = visible.value.map((entry) => entry.id)
  const next = nextSelection(order, selected.value, anchor.value, id, modifiers)
  selected.value = next.selected
  anchor.value = next.anchor
  active.value = next.selected.includes(id) ? id : next.selected[next.selected.length - 1]
}
function move(id: string, extend: boolean) {
  if (extend) select(id, { toggle: false, range: true })
  else select(id, { toggle: false, range: false })
}
function selectAll(ids: string[]) {
  selected.value = [...ids]
}

// Attachments → "查看这些快照" / "删除这些快照后可释放…".
function applyFocus() {
  const request = view.consumeSnapshotFocus()
  if (!request) return
  const ids = all.value
    .filter((entry) => request.ids.includes(entry.id) || request.revisions.includes(entry.revision))
    .map((entry) => entry.id)
  query.value = ''
  filter.value = 'all'
  highlighted.value = ids
  if (!ids.length) return
  selected.value = ids
  active.value = ids[0]
  anchor.value = ids[0]
  void timeline.value?.scrollToActive(ids[0]!)
  if (request.cleanup) deleteIds.value = ids
}
watch(
  () => view.snapshotFocus,
  (value) => {
    if (value) applyFocus()
  },
)

// Dialog state.
const createOpen = shallowRef(false)
const renameId = shallowRef<string>()
const deleteIds = shallowRef<string[]>()
const pruneOpen = shallowRef(false)
const dialogError = shallowRef<DisplayMessage>('')
const renameTarget = computed(() => all.value.find((entry) => entry.id === renameId.value))
const deleteTargets = computed(() =>
  all.value.filter((entry) => deleteIds.value?.includes(entry.id)),
)
const oldestId = computed(
  () =>
    [...all.value].sort(
      (a, b) => a.revision - b.revision || a.createdAt.localeCompare(b.createdAt),
    )[0]?.id,
)
function closeDialogs() {
  createOpen.value = false
  renameId.value = undefined
  deleteIds.value = undefined
  pruneOpen.value = false
  dialogError.value = ''
}
async function guarded(action: () => Promise<void>) {
  if (pending.value) return false
  pending.value = true
  dialogError.value = ''
  try {
    await action()
    return true
  } catch (error) {
    if (alive) dialogError.value = error instanceof Error ? error : String(error)
    return false
  } finally {
    if (alive) pending.value = false
  }
}
const errorText = computed(() => (dialogError.value ? t(dialogError.value) : undefined))

async function create(input: CheckpointCreateInput) {
  pending.value = true
  try {
    const result = await createSnapshot(input)
    if (!alive || !result) return
    closeDialogs()
    active.value = result.checkpoint.id
    selected.value = [result.checkpoint.id]
    anchor.value = result.checkpoint.id
    if (!result.created) highlighted.value = [result.checkpoint.id]
    void timeline.value?.scrollToActive(result.checkpoint.id)
  } finally {
    if (alive) pending.value = false
  }
}
async function rename(label: string | null) {
  const id = renameId.value
  if (!id) return
  if (await guarded(async () => void (await workspace.updateCheckpoint({ id, label }))))
    closeDialogs()
}
async function togglePin(id: string) {
  const target = all.value.find((entry) => entry.id === id)
  if (!target) return
  const ok = await guarded(
    async () => void (await workspace.updateCheckpoint({ id, pinned: !target.pinned })),
  )
  if (ok)
    notice.value = {
      text: target.pinned ? '已取消固定，此快照可能被自动清理' : '已固定，此快照不会被自动清理',
      error: false,
    }
  else if (dialogError.value) notice.value = { text: dialogError.value, error: true }
}
async function saveNote(id: string, note: string | null) {
  const ok = await guarded(async () => void (await workspace.updateCheckpoint({ id, note })))
  if (!ok && dialogError.value) notice.value = { text: dialogError.value, error: true }
}
async function confirmDelete() {
  const ids = deleteIds.value
  if (!ids?.length) return
  let freed = 0
  let deleted = 0
  const ok = await guarded(async () => {
    const result = await workspace.deleteCheckpoints(ids)
    freed = result.freedBytes
    deleted = result.deleted
  })
  if (!ok) return
  closeDialogs()
  notice.value = {
    text: freed
      ? t('已删除 {count} 份快照，释放 {size}', { count: deleted, size: formatBytes(freed) })
      : t('已删除 {count} 份快照', { count: deleted }),
    error: false,
  }
  timeline.value?.focus()
}
async function confirmPrune(rules: CheckpointPruneRules) {
  let freed = 0
  let deleted = 0
  const ok = await guarded(async () => {
    const result = await workspace.pruneCheckpoints(rules, false)
    freed = result.freedBytes
    deleted = result.deleted
  })
  if (!ok) return
  closeDialogs()
  notice.value = {
    text: t('已清理 {count} 份快照，释放 {size}', { count: deleted, size: formatBytes(freed) }),
    error: false,
  }
}
function previewPrune(rules: CheckpointPruneRules) {
  return workspace.pruneCheckpoints(rules, true)
}
async function savePolicy(next: CheckpointPolicy) {
  const ok = await guarded(async () => {
    policy.value = await workspace.setCheckpointPolicy(next)
  })
  if (ok) notice.value = { text: '快照保留规则已保存', error: false }
  else if (dialogError.value) notice.value = { text: dialogError.value, error: true }
}

function menuAction(action: SnapshotMenuAction, id: string) {
  if (action === 'rename') renameId.value = id
  else if (action === 'pin') void togglePin(id)
  else if (action === 'export') void exportSnapshot(id)
  else if (action === 'restore') void openSnapshot(id)
  else if (action === 'delete')
    deleteIds.value =
      selected.value.includes(id) && selected.value.length > 1 ? selected.value : [id]
}
function removeSelected() {
  if (selected.value.length) deleteIds.value = [...selected.value]
}
function titleOf(entry: BackupSummary) {
  const value = snapshotTitle(entry)
  return value.translate ? t(value.text) : value.text
}
</script>

<template>
  <div class="bk-stack">
    <div class="bk-toolbar" role="toolbar" :aria-label="t('快照工具栏')">
      <UiButton variant="secondary" :disabled="!canCreate" @click="createOpen = true">
        <Plus :size="16" aria-hidden="true" />{{ t('创建快照…') }}
      </UiButton>
      <UiButton variant="secondary" :disabled="busy || !all.length" @click="pruneOpen = true">
        <Sparkles :size="15" aria-hidden="true" />{{ t('清理…') }}
      </UiButton>
      <span class="bk-toolbar-spacer" />
      <UiInput
        v-model="query"
        class="bk-toolbar-search w-auto"
        icon="i-lucide-search"
        type="search"
        :placeholder="t('搜索名称或备注')"
        :aria-label="t('搜索快照名称或备注')"
      />
      <div class="bk-toolbar-filter">
        <UiSelect
          v-model="filter"
          :items="filterItems"
          class="w-full"
          :aria-label="t('显示的快照类型')"
        />
      </div>
    </div>

    <div v-if="backupError" class="bk-notice is-error" role="alert">
      <AlertCircle :size="16" aria-hidden="true" />
      <p>{{ t(backupError) }}</p>
    </div>

    <div v-if="all.length" class="bk-split">
      <SnapshotTimeline
        v-if="visible.length"
        ref="timeline"
        :snapshots="visible"
        :selected="selected"
        :active="active"
        :highlighted="highlighted"
        :busy="busy"
        :now="now"
        :can-export="true"
        @select="select"
        @move="move"
        @select-all="selectAll"
        @remove="removeSelected"
        @action="menuAction"
      />
      <div v-else class="bk-timeline bk-empty">
        <History :size="28" aria-hidden="true" />
        <p>{{ t('没有符合条件的快照。') }}</p>
      </div>

      <div v-if="selectedSnapshots.length > 1" class="bk-inspector">
        <div class="bk-inspector-body">
          <header class="bk-inspector-head">
            <h3 class="bk-inspector-title">
              <Layers :size="16" aria-hidden="true" />
              {{ t('已选择 {count} 份快照', { count: selectedSnapshots.length }) }}
            </h3>
            <p class="bk-inspector-sub">
              {{ titleOf(selectedSnapshots[0]!) }} ·
              {{ titleOf(selectedSnapshots[selectedSnapshots.length - 1]!) }}
            </p>
          </header>
          <p class="bk-inspector-text">
            {{ t('按 ⌘ 或 Ctrl 点击可增减选择，按 ⇧ 点击可连续选择。') }}
          </p>
        </div>
        <div class="bk-inspector-footer">
          <UiButton variant="secondary" :disabled="busy" @click="removeSelected">
            {{ t('删除 {count} 份快照…', { count: selectedSnapshots.length }) }}
          </UiButton>
        </div>
      </div>
      <SnapshotInspector
        v-else-if="activeSnapshot"
        :key="activeSnapshot.id"
        :snapshot="activeSnapshot"
        :busy="busy"
        :now="now"
        :library-version="library"
        :can-export="true"
        :diff="workspace.diffCheckpoint"
        @rename="renameId = activeSnapshot.id"
        @pin="togglePin(activeSnapshot.id)"
        @export="exportSnapshot(activeSnapshot.id)"
        @restore="openSnapshot(activeSnapshot.id)"
        @remove="deleteIds = [activeSnapshot.id]"
        @save-note="saveNote(activeSnapshot.id, $event)"
      />
      <div v-else class="bk-inspector bk-empty">
        <p>{{ t('选择一份快照查看详情。') }}</p>
      </div>
    </div>
    <div v-else class="bk-group bk-empty">
      <History :size="28" aria-hidden="true" />
      <p>{{ t('暂无快照。添加卡片后可手动创建，也会自动保存。') }}</p>
    </div>

    <SnapshotPolicy
      :policy="policy"
      :total-history-bytes="totalHistoryBytes"
      :busy="busy"
      @save="savePolicy"
    />

    <SnapshotCreateDialog
      v-if="createOpen"
      :busy="pending"
      @close="createOpen = false"
      @create="create"
    />
    <SnapshotRenameDialog
      v-if="renameTarget"
      :title="t('重命名快照')"
      :initial="renameTarget.label ?? ''"
      :placeholder="t(snapshotTitle({ label: null, reason: renameTarget.reason }).text)"
      :busy="pending"
      :error="errorText"
      @close="closeDialogs"
      @save="rename"
    />
    <SnapshotDeleteDialog
      v-if="deleteTargets.length"
      :snapshots="deleteTargets"
      :includes-oldest="!!oldestId && deleteTargets.some((entry) => entry.id === oldestId)"
      :busy="pending"
      :error="errorText"
      @close="closeDialogs"
      @confirm="confirmDelete"
    />
    <SnapshotPruneDialog
      v-if="pruneOpen"
      :busy="pending"
      :error="errorText"
      :preview="previewPrune"
      @close="closeDialogs"
      @confirm="confirmPrune"
    />
  </div>
</template>
