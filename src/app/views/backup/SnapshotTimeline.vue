<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UContextMenu from '@nuxt/ui/components/ContextMenu.vue'
import { Clock, Ellipsis, Hand, History, Pin, ShieldCheck, Zap } from '@lucide/vue'
import { UiIconButton } from '../../../components/ui'
import { t } from '../../../i18n'
import type { BackupSummary, CheckpointKind } from '../../../core/checkpoints'
import { formatFullDateTime, formatSmartDateTime } from '../../../core/format-time'
import { groupSnapshots, snapshotTitle } from './snapshot-model'

export type SnapshotMenuAction = 'rename' | 'pin' | 'export' | 'restore' | 'delete'

const props = defineProps<{
  snapshots: BackupSummary[]
  selected: string[]
  active?: string
  highlighted: string[]
  busy: boolean
  now: Date
  canExport: boolean
}>()
const emit = defineEmits<{
  select: [id: string, modifiers: { toggle: boolean; range: boolean }]
  move: [id: string, extend: boolean]
  remove: []
  selectAll: [ids: string[]]
  action: [action: SnapshotMenuAction, id: string]
}>()

const list = useTemplateRef<HTMLElement>('list')
const groups = computed(() => groupSnapshots(props.snapshots, props.now))
const order = computed(() => groups.value.flatMap((group) => group.items.map((item) => item.id)))
const contextTarget = shallowRef<BackupSummary>()

const kindIcons: Record<CheckpointKind, typeof Clock> = {
  manual: Hand,
  scheduled: Clock,
  operation: Zap,
  safety: ShieldCheck,
}

function title(snapshot: BackupSummary) {
  const value = snapshotTitle(snapshot)
  return value.translate ? t(value.text) : value.text
}

function menuItems(snapshot: BackupSummary | undefined): DropdownMenuItem[][] {
  if (!snapshot) return []
  const run = (action: SnapshotMenuAction) => () => emit('action', action, snapshot.id)
  return [
    [
      {
        label: t('重命名…'),
        icon: 'i-lucide-pencil',
        disabled: props.busy,
        onSelect: run('rename'),
      },
      {
        label: snapshot.pinned ? t('取消固定') : t('固定'),
        icon: snapshot.pinned ? 'i-lucide-pin-off' : 'i-lucide-pin',
        disabled: props.busy,
        onSelect: run('pin'),
      },
      ...(props.canExport
        ? [
            {
              label: t('导出 .repeaty'),
              icon: 'i-lucide-download',
              disabled: props.busy,
              onSelect: run('export'),
            },
          ]
        : []),
    ],
    [
      {
        label: t('恢复…'),
        icon: 'i-lucide-history',
        disabled: props.busy,
        onSelect: run('restore'),
      },
    ],
    [
      {
        label: t('删除…'),
        icon: 'i-lucide-trash-2',
        color: 'error' as const,
        disabled: props.busy,
        onSelect: run('delete'),
      },
    ],
  ]
}

function click(event: MouseEvent, id: string) {
  emit('select', id, { toggle: event.metaKey || event.ctrlKey, range: event.shiftKey })
  list.value?.focus({ preventScroll: true })
}
function contextMenu(snapshot: BackupSummary) {
  contextTarget.value = snapshot
  if (!props.selected.includes(snapshot.id))
    emit('select', snapshot.id, { toggle: false, range: false })
}

function keydown(event: KeyboardEvent) {
  const ids = order.value
  if (!ids.length) return
  const index = props.active ? ids.indexOf(props.active) : -1
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const next =
      event.key === 'ArrowDown'
        ? Math.min(ids.length - 1, index + 1)
        : Math.max(0, index < 0 ? 0 : index - 1)
    emit('move', ids[next]!, event.shiftKey)
    void scrollToActive(ids[next]!)
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    const id = event.key === 'Home' ? ids[0]! : ids[ids.length - 1]!
    emit('move', id, event.shiftKey)
    void scrollToActive(id)
  } else if ((event.key === 'a' || event.key === 'A') && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    emit('selectAll', ids)
  } else if ((event.key === 'Delete' || event.key === 'Backspace') && props.selected.length) {
    event.preventDefault()
    emit('remove')
  }
}
async function scrollToActive(id: string) {
  await nextTick()
  list.value
    ?.querySelector<HTMLElement>(`[data-snapshot-id="${CSS.escape(id)}"]`)
    ?.scrollIntoView({ block: 'nearest' })
}
defineExpose({ scrollToActive, focus: () => list.value?.focus({ preventScroll: true }) })
</script>

<template>
  <UContextMenu :items="menuItems(contextTarget)" :disabled="busy">
    <div
      ref="list"
      class="bk-timeline"
      role="listbox"
      tabindex="0"
      aria-multiselectable="true"
      :aria-label="t('快照时间轴')"
      :aria-activedescendant="active ? `snapshot-${active}` : undefined"
      @keydown="keydown"
    >
      <section v-for="group in groups" :key="group.key" :aria-label="t(group.label)">
        <h3 class="bk-timeline-heading" aria-hidden="true">{{ t(group.label) }}</h3>
        <ul class="bk-timeline-group" role="presentation">
          <li
            v-for="snapshot in group.items"
            :id="`snapshot-${snapshot.id}`"
            :key="snapshot.id"
            class="bk-snap"
            :class="{
              'is-selected': selected.includes(snapshot.id),
              'is-active': snapshot.id === active,
              'is-highlighted': highlighted.includes(snapshot.id),
            }"
            role="option"
            :aria-selected="selected.includes(snapshot.id)"
            :data-snapshot-id="snapshot.id"
            @click="click($event, snapshot.id)"
            @contextmenu="contextMenu(snapshot)"
          >
            <span class="bk-snap-icon" :class="{ 'is-pinned': snapshot.pinned }" aria-hidden="true">
              <component :is="kindIcons[snapshot.kind] ?? History" :size="15" />
            </span>
            <span class="bk-snap-main">
              <span class="bk-snap-line">
                <span class="bk-snap-title">
                  {{ title(snapshot) }}
                  <Pin
                    v-if="snapshot.pinned"
                    :size="12"
                    class="bk-snap-pin"
                    :aria-label="t('已固定')"
                  />
                </span>
                <time
                  class="bk-snap-time"
                  :datetime="snapshot.createdAt"
                  :title="formatFullDateTime(snapshot.createdAt)"
                  >{{ formatSmartDateTime(snapshot.createdAt, now) }}</time
                >
              </span>
              <span class="bk-snap-meta">
                {{
                  t('{notes} 条笔记 · {cards} 张卡片 · {sources} 份材料', {
                    notes: snapshot.notes,
                    cards: snapshot.cards,
                    sources: snapshot.sources,
                  })
                }}
              </span>
            </span>
            <UDropdownMenu :items="menuItems(snapshot)" :content="{ align: 'end' }">
              <UiIconButton
                class="bk-snap-menu"
                tabindex="-1"
                :label="t('快照操作')"
                @click.stop
                @pointerdown.stop
              >
                <Ellipsis :size="16" aria-hidden="true" />
              </UiIconButton>
            </UDropdownMenu>
          </li>
        </ul>
      </section>
    </div>
  </UContextMenu>
</template>

<style scoped>
.bk-snap-pin {
  display: inline;
  margin-left: 0.25rem;
  vertical-align: -1px;
  color: var(--ui-primary);
}
</style>
