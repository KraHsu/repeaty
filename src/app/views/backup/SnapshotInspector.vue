<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { ChevronDown, Pin } from '@lucide/vue'
import { UiButton, UiCollapsible, UiTextarea } from '../../../components/ui'
import { t } from '../../../i18n'
import type {
  BackupSummary,
  CheckpointDiffNote,
  CheckpointDiffResult,
} from '../../../core/checkpoints'
import { formatBytes, formatFullDateTime, formatRelativeTime } from '../../../core/format-time'
import { formatDelta, snapshotKindLabel, snapshotTitle } from './snapshot-model'

const props = defineProps<{
  snapshot: BackupSummary
  busy: boolean
  now: Date
  /** Bumps whenever the current library changes so the diff is recomputed. */
  libraryVersion: unknown
  canExport: boolean
  diff: (id: string, offset: number, limit: number) => Promise<CheckpointDiffResult>
}>()
const emit = defineEmits<{
  rename: []
  pin: []
  export: []
  restore: []
  remove: []
  saveNote: [note: string | null]
}>()

const title = computed(() => {
  const value = snapshotTitle(props.snapshot)
  return value.translate ? t(value.text) : value.text
})

// Inline note: saved on blur / ⌘↩, never per keystroke.
const note = shallowRef(props.snapshot.note ?? '')
watch(
  () => [props.snapshot.id, props.snapshot.note] as const,
  ([, value]) => {
    note.value = value ?? ''
  },
)
function commitNote() {
  const next = note.value.trim()
  if (next === (props.snapshot.note ?? '').trim()) return
  emit('saveNote', next || null)
}

const diff = shallowRef<CheckpointDiffResult>()
const changes = shallowRef<{ kind: 'added' | 'removed' | 'modified'; note: CheckpointDiffNote }[]>(
  [],
)
const diffError = shallowRef(false)
const loadingMore = shallowRef(false)
let generation = 0
onScopeDispose(() => {
  generation++
})
function collect(result: CheckpointDiffResult) {
  return [
    ...result.modifiedNotes.map((note) => ({ kind: 'modified' as const, note })),
    ...result.addedNotes.map((note) => ({ kind: 'added' as const, note })),
    ...result.removedNotes.map((note) => ({ kind: 'removed' as const, note })),
  ]
}
watch(
  () => [props.snapshot.id, props.libraryVersion] as const,
  async ([id]) => {
    const ticket = ++generation
    diffError.value = false
    try {
      const result = await props.diff(id, 0, 20)
      if (ticket !== generation) return
      diff.value = result
      changes.value = collect(result)
    } catch {
      if (ticket !== generation) return
      diff.value = undefined
      changes.value = []
      diffError.value = true
    }
  },
  { immediate: true },
)
async function loadMore() {
  const current = diff.value
  if (!current?.hasMore || loadingMore.value) return
  const ticket = generation
  loadingMore.value = true
  try {
    const result = await props.diff(props.snapshot.id, changes.value.length, 50)
    if (ticket !== generation) return
    diff.value = result
    changes.value = [...changes.value, ...collect(result)]
  } catch {
    if (ticket === generation) diffError.value = true
  } finally {
    if (ticket === generation) loadingMore.value = false
  }
}

const rows = computed(() => {
  const value = diff.value
  if (!value) return []
  return (
    [
      ['notes', '笔记'],
      ['cards', '卡片'],
      ['sources', '学习材料'],
      ['reviews', '复习记录'],
    ] as const
  ).map(([key, label]) => {
    const before = value.snapshotCounts[key]
    const after = value.currentCounts[key]
    return { key, label, before, after, delta: formatDelta(before, after), sign: after - before }
  })
})
const changeLabels = { added: '之后新增', removed: '之后删除', modified: '之后修改' } as const
function plain(text: string) {
  return text
    .replace(/[#*_`>[\]()!]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
</script>

<template>
  <aside class="bk-inspector" :aria-label="t('快照详情')">
    <div class="bk-inspector-body">
      <header class="bk-inspector-head">
        <h3 class="bk-inspector-title">
          <Pin v-if="snapshot.pinned" :size="15" class="bk-inspector-pin" aria-hidden="true" />
          <span>{{ title }}</span>
        </h3>
        <p class="bk-inspector-sub">
          <span class="bk-badge" :class="{ 'is-accent': snapshot.pinned }">
            {{ t(snapshot.pinned ? '已固定' : snapshotKindLabel(snapshot.kind)) }}
          </span>
          <time :datetime="snapshot.createdAt" :title="formatRelativeTime(snapshot.createdAt, now)">
            {{ formatFullDateTime(snapshot.createdAt) }}
          </time>
        </p>
      </header>

      <div class="bk-inspector-block">
        <label class="bk-inspector-label" :for="`snapshot-note-${snapshot.id}`">{{
          t('备注')
        }}</label>
        <UiTextarea
          :id="`snapshot-note-${snapshot.id}`"
          v-model="note"
          class="w-full"
          :rows="2"
          autoresize
          :maxrows="6"
          maxlength="500"
          :placeholder="t('添加备注…')"
          :disabled="busy"
          @blur="commitNote"
          @keydown.meta.enter.prevent="commitNote"
          @keydown.ctrl.enter.prevent="commitNote"
        />
      </div>

      <div class="bk-inspector-block" aria-live="polite">
        <p class="bk-inspector-label">{{ t('此快照 → 当前学习库') }}</p>
        <dl v-if="rows.length" class="bk-diff">
          <template v-for="row in rows" :key="row.key">
            <dt>{{ t(row.label) }}</dt>
            <dd>{{ row.before }} → {{ row.after }}</dd>
            <dd class="bk-delta" :class="{ 'is-up': row.sign > 0, 'is-down': row.sign < 0 }">
              {{ row.delta }}
            </dd>
          </template>
        </dl>
        <p v-else-if="diffError" class="bk-inspector-text">{{ t('暂时无法比较此快照。') }}</p>
        <p v-else class="bk-inspector-text">{{ t('正在比较…') }}</p>
        <p v-if="diff && !diff.totalChanged" class="bk-inspector-text">
          {{ t('笔记内容与当前学习库相同。') }}
        </p>
        <UiCollapsible v-else-if="diff" :default-open="false" :unmount-on-hide="false">
          <template #default="{ open }">
            <UiButton variant="ghost" class="bk-disclosure-trigger">
              <ChevronDown
                :size="14"
                class="bk-chevron"
                :class="{ 'is-open': open }"
                aria-hidden="true"
              />
              <span>{{ t('{count} 条笔记有变化', { count: diff.totalChanged }) }}</span>
            </UiButton>
          </template>
          <template #content>
            <ul class="bk-change-list">
              <li v-for="change in changes" :key="`${change.kind}:${change.note.id}`">
                <span class="bk-badge">{{ t(changeLabels[change.kind]) }}</span>
                <span :title="plain(change.note.front)">{{ plain(change.note.front) || '—' }}</span>
              </li>
            </ul>
            <UiButton
              v-if="diff.hasMore"
              variant="ghost"
              class="bk-link"
              :busy="loadingMore"
              @click="loadMore"
            >
              {{ t('显示更多') }}
            </UiButton>
          </template>
        </UiCollapsible>
      </div>

      <div class="bk-inspector-block">
        <p class="bk-inspector-label">{{ t('占用空间') }}</p>
        <p class="bk-inspector-text">
          {{
            !snapshot.estimatedPinnedBytes
              ? t('此快照之后暂无需要额外保留的变更记录。')
              : snapshot.pinned
                ? t(
                    '固定会保留此快照之后的全部变更记录，当前约 {size}。需要长期保存时，可先导出 .repeaty，再取消固定以释放空间。',
                    { size: formatBytes(snapshot.estimatedPinnedBytes) },
                  )
                : t('快照记录的是反向变更。固定它会保留之后的全部变更记录，当前约 {size}。', {
                    size: formatBytes(snapshot.estimatedPinnedBytes),
                  })
          }}
        </p>
        <div class="bk-inspector-actions">
          <UiButton variant="secondary" :disabled="busy" @click="emit('rename')">
            {{ t('重命名…') }}
          </UiButton>
          <UiButton variant="secondary" :disabled="busy" @click="emit('pin')">
            {{ t(snapshot.pinned ? '取消固定' : '固定') }}
          </UiButton>
          <UiButton v-if="canExport" variant="secondary" :disabled="busy" @click="emit('export')">
            {{ t('导出…') }}
          </UiButton>
        </div>
      </div>
    </div>

    <footer class="bk-inspector-footer">
      <UiButton variant="ghost" class="bk-quiet-danger" :disabled="busy" @click="emit('remove')">
        {{ t('删除快照') }}
      </UiButton>
      <UiButton variant="primary" :disabled="busy" @click="emit('restore')">
        {{ t('恢复到此快照…') }}
      </UiButton>
    </footer>
  </aside>
</template>

<style scoped>
.bk-inspector-pin {
  flex-shrink: 0;
  color: var(--ui-primary);
}
</style>
