<script setup lang="ts">
import { shallowRef } from 'vue'
import { ArrowDown, ArrowUp, GripVertical, Pencil, Trash2 } from '@lucide/vue'
import { UiIconButton } from '../../components/ui'
import type { Deck } from '../../core/model'
import { t } from '../../i18n'

interface Props {
  decks: readonly Deck[]
  focusedDeckId?: string
  deckCards: (id: string) => number
  busy: boolean
}

const props = defineProps<Props>()

const emit = defineEmits<{
  reorder: [ids: string[]]
  edit: [deck: Deck]
  delete: [deck: Deck]
  select: [id: string]
}>()

const draggingId = shallowRef<string | null>(null)
const dropTargetId = shallowRef<string | null>(null)
const dropPosition = shallowRef<'before' | 'after'>('before')

function moveByDelta(index: number, delta: -1 | 1) {
  if (props.busy) return
  const target = index + delta
  if (target < 0 || target >= props.decks.length) return
  const ids = props.decks.map((deck) => deck.id)
  const [moved] = ids.splice(index, 1)
  if (!moved) return
  ids.splice(target, 0, moved)
  emit('reorder', ids)
}

function clearDrag() {
  draggingId.value = null
  dropTargetId.value = null
}

function onDragStart(id: string, event: DragEvent) {
  if (props.busy) {
    event.preventDefault()
    return
  }
  draggingId.value = id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', id)
  }
}

function onDragOver(targetId: string, event: DragEvent) {
  if (props.busy || !draggingId.value || draggingId.value === targetId) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const row = event.currentTarget as HTMLElement | null
  if (row) {
    const rect = row.getBoundingClientRect()
    dropPosition.value = event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before'
  }
  dropTargetId.value = targetId
}

function onDrop(targetId: string, event: DragEvent) {
  event.preventDefault()
  const sourceId = draggingId.value || event.dataTransfer?.getData('text/plain') || ''
  const position = dropPosition.value
  clearDrag()
  if (props.busy || !sourceId || sourceId === targetId) return
  const ids = props.decks.map((deck) => deck.id)
  const from = ids.indexOf(sourceId)
  const to = ids.indexOf(targetId)
  if (from === -1 || to === -1) return
  ids.splice(from, 1)
  const adjustedTo = ids.indexOf(targetId)
  if (adjustedTo === -1) return
  ids.splice(position === 'after' ? adjustedTo + 1 : adjustedTo, 0, sourceId)
  if (ids.some((id, idx) => id !== props.decks[idx]?.id)) {
    emit('reorder', ids)
  }
}
</script>

<template>
  <div class="deck-manage-shell">
    <p class="deck-manage-hint">
      {{ t('拖拽卡组或使用上下按钮调整顺序，修改会自动保存并支持撤销。') }}
    </p>
    <ul class="deck-manage-list" :aria-label="t('管理卡组')">
      <li
        v-for="(deck, index) in decks"
        :key="deck.id"
        class="deck-manage-row"
        :aria-current="focusedDeckId === deck.id ? 'true' : undefined"
        :class="{
          'is-focused': focusedDeckId === deck.id,
          'is-dragging': draggingId === deck.id,
          'is-drop-before': dropTargetId === deck.id && dropPosition === 'before',
          'is-drop-after': dropTargetId === deck.id && dropPosition === 'after',
        }"
        :draggable="!busy"
        @dragstart="onDragStart(deck.id, $event)"
        @dragover="onDragOver(deck.id, $event)"
        @drop="onDrop(deck.id, $event)"
        @dragend="clearDrag"
      >
        <span class="deck-manage-grip" aria-hidden="true">
          <GripVertical :size="16" />
        </span>
        <span
          class="deck-dot deck-manage-swatch"
          :data-deck-color="deck.color"
          aria-hidden="true"
        />
        <button
          type="button"
          class="deck-manage-main"
          :disabled="busy"
          @click="emit('select', deck.id)"
        >
          <span class="deck-manage-name">{{ deck.name }}</span>
          <span class="deck-manage-count">{{ t('{p0} 张卡片', { p0: deckCards(deck.id) }) }}</span>
        </button>
        <div class="deck-manage-actions">
          <UiIconButton
            class="deck-manage-move"
            :label="t('上移 {p0}', { p0: deck.name })"
            :disabled="busy || index === 0"
            @click="moveByDelta(index, -1)"
          >
            <ArrowUp :size="15" aria-hidden="true" />
          </UiIconButton>
          <UiIconButton
            class="deck-manage-move"
            :label="t('下移 {p0}', { p0: deck.name })"
            :disabled="busy || index === decks.length - 1"
            @click="moveByDelta(index, 1)"
          >
            <ArrowDown :size="15" aria-hidden="true" />
          </UiIconButton>
          <UiIconButton
            :label="t('编辑卡组 {p0}', { p0: deck.name })"
            :disabled="busy"
            @click="emit('edit', deck)"
          >
            <Pencil :size="15" aria-hidden="true" />
          </UiIconButton>
          <UiIconButton
            class="deck-manage-delete"
            :label="t('删除卡组 {p0}', { p0: deck.name })"
            :disabled="busy"
            @click="emit('delete', deck)"
          >
            <Trash2 :size="15" aria-hidden="true" />
          </UiIconButton>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.deck-manage-shell {
  display: grid;
  gap: 0.625rem;
}
.deck-manage-hint {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.deck-manage-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--ui-border);
  border-radius: var(--radius-md);
  background: var(--paper);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.deck-manage-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 0.625rem 0.75rem;
  background: var(--paper);
  transition: background-color var(--motion-fast) var(--ease-standard);
}
.deck-manage-row + .deck-manage-row {
  border-top: 1px solid var(--app-soft-line);
}
.deck-manage-row:hover {
  background: var(--app-fill-subtle);
}
.deck-manage-row.is-focused {
  /* Quiet 2px accent bar marks the overview's focused deck without looking "selected". */
  box-shadow: inset 2px 0 0 var(--ui-primary);
}
.deck-manage-row.is-dragging {
  opacity: 0.45;
}
.deck-manage-row.is-drop-before::before,
.deck-manage-row.is-drop-after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--ui-primary);
  pointer-events: none;
}
.deck-manage-row.is-drop-before::before {
  top: 0;
}
.deck-manage-row.is-drop-after::after {
  bottom: 0;
}
.deck-manage-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-text-dimmed);
  cursor: grab;
  flex-shrink: 0;
}
.deck-manage-row:active .deck-manage-grip {
  cursor: grabbing;
}
.deck-manage-swatch {
  width: 10px;
  height: 10px;
}
.deck-manage-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.625rem;
  padding: 0.125rem 0;
  border: 0;
  background: transparent;
  text-align: left;
  color: var(--ui-text);
  cursor: pointer;
}
.deck-manage-name {
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
}
.deck-manage-count {
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}
.deck-manage-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  flex-shrink: 0;
}
.deck-manage-actions :deep(.ui-icon-button),
.deck-manage-actions :deep(button) {
  color: var(--ui-text-muted);
}
/* Reorder buttons stay in the tab order and appear on hover or keyboard focus. */
.deck-manage-move {
  opacity: 0;
  transition: opacity var(--motion-fast) var(--ease-standard);
}
.deck-manage-row:hover .deck-manage-move,
.deck-manage-row:focus-within .deck-manage-move,
.deck-manage-move:focus-visible {
  opacity: 1;
}
.deck-manage-actions :deep(.deck-manage-delete:hover:not(:disabled)),
.deck-manage-actions :deep(.deck-manage-delete:focus-visible) {
  color: var(--ui-error);
  background: color-mix(in srgb, var(--ui-error) 10%, transparent);
}
@media (hover: none), (pointer: coarse) {
  .deck-manage-move {
    opacity: 1;
  }
}
@media (max-width: 640px) {
  .deck-manage-row {
    flex-wrap: wrap;
    padding: 0.75rem;
  }
  .deck-manage-actions {
    width: 100%;
    justify-content: flex-end;
    padding-top: 0.25rem;
  }
}
</style>
