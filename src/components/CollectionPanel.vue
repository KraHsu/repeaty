<script setup lang="ts">
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { UiInput, UiSelect, UiButton, UiIconButton, UiCheckbox, UiCollapsible } from './ui'
import { t, locale } from '../i18n'
import { computed, ref, shallowRef, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Ellipsis,
  History,
  Layers,
  PanelRight,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat2,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from '@lucide/vue'
import AppModal from './AppModal.vue'
import CardSearchInput from './CardSearchInput.vue'
import CollectionSearchTools from './CollectionSearchTools.vue'
import CardInspector from './CardInspector.vue'
import MaterialStateIcon from './MaterialStateIcon.vue'
import { appearance } from '../appearance'
import { formatFullDateTime, formatSmartDateTime } from '../core/format-time'
import { desktopEdition } from '../edition'
import {
  cardViews,
  filterStates,
  noteTypes,
  type CardView,
  type Library,
  type SearchFilter,
  type StudySession,
} from '../core/model'
import { canResetCard, type CardAction } from '../core/scheduler'
import { cardStatus } from '../core/search'
import { studySettings } from '../core/study-settings'
import type { CardPage } from '../core/storage'
import type { BatchEdit } from '../core/batch'
import { usePlugins } from '../plugins'
import { usePluginManager } from '../plugins/manager'

const props = defineProps<{
  queryCards: (
    filter: SearchFilter,
    page: number,
    now: Date,
    study: boolean,
    signal?: AbortSignal,
  ) => Promise<CardPage>
  library: Library
  now: Date
  busy: boolean
  change: (ids: string[], action: CardAction) => Promise<boolean>
  batchEdit: (ids: string[], edit: BatchEdit) => Promise<boolean>
  saveSearch: (filter: SearchFilter, name: string, id?: string) => Promise<boolean>
  deleteSearch: (id: string) => Promise<boolean>
}>()
const deckId = defineModel<string>('deckId', { default: '' })
const emit = defineEmits<{
  edit: [card?: CardView]
  delete: [noteIds: string[]]
  reset: [ids: string[]]
  review: []
  study: [session: StudySession]
  history: [card: CardView]
  balance: [ids: string[]]
}>()
const query = defineModel<string>('query', { default: '' })
const state = defineModel<SearchFilter['state']>('state', { default: 'all' })
const selected = ref<string[]>([]),
  page = ref(1)
const targetDeck = ref(''),
  addTags = ref(''),
  removeTags = ref('')
const wideScreen = useMediaQuery('(min-width: 80rem)')
const narrowViewport = useMediaQuery('(max-width: 720px)')
const wideViewport = useMediaQuery('(min-width: 721px)')
const isMobile = computed(() => !desktopEdition && narrowViewport.value && !wideViewport.value)
const inspectorOverride = shallowRef<boolean | null>(null)
const showInspector = computed(
  () => !isMobile.value && (inspectorOverride.value ?? wideScreen.value),
)
const inspectedId = shallowRef('')
const mobileFiltersOpen = ref(false)
const mobileInspectorOpen = ref(false)
const mobileMultiSelect = ref(false)
const mobileQuickStates: readonly SearchFilter['state'][] = ['all', '待复习', '新卡片', '已暂停']

watch(wideScreen, () => {
  inspectorOverride.value = null
})
watch(isMobile, (mobile) => {
  if (!mobile) {
    mobileFiltersOpen.value = false
    mobileInspectorOpen.value = false
    mobileMultiSelect.value = false
  }
})

function toggleInspector() {
  inspectorOverride.value = !showInspector.value
}

const cards = computed(() => cardViews(props.library))
const deckNames = computed(() => new Map(props.library.decks.map((deck) => [deck.id, deck.name])))
const deckColors = computed(() => new Map(props.library.decks.map((deck) => [deck.id, deck.color])))
const historyCardIds = computed(() => new Set(props.library.practices.map((entry) => entry.cardId)))
const filter = computed<SearchFilter>(() => ({
  query: query.value,
  state: state.value,
  deckId: deckId.value,
}))
const result = shallowRef<CardPage & { error: string | Error }>({
  cards: [],
  total: 0,
  eligible: 0,
  studyIds: [],
  error: '',
})
const loading = ref(false)
const expanded = ref(false)
watch(
  [filter, page, expanded, () => props.library, () => props.now],
  async (_value, _old, onCleanup) => {
    let active = true
    const controller = new AbortController()
    onCleanup(() => {
      active = false
      controller.abort()
    })
    loading.value = true
    try {
      const data = await props.queryCards(
        filter.value,
        page.value,
        props.now,
        expanded.value,
        controller.signal,
      )
      if (active) {
        result.value = { ...data, error: '' }
        page.value = Math.min(page.value, Math.max(1, Math.ceil(data.total / 50)))
      }
    } catch (error) {
      if (active)
        result.value = { cards: [], total: 0, eligible: 0, studyIds: [], error: error as Error }
    } finally {
      if (active) loading.value = false
    }
  },
  { immediate: true },
)
const savedId = ref(''),
  savedName = ref(''),
  reschedule = ref(false),
  studyLimit = ref(50)
function applySaved() {
  const saved = props.library.savedSearches.find((entry) => entry.id === savedId.value)
  if (!saved) {
    savedName.value = ''
    return
  }
  query.value = saved.query
  state.value = saved.state
  deckId.value = saved.deckId
  savedName.value = saved.name
}
async function saveFilter(update = false) {
  if (await props.saveSearch(filter.value, savedName.value, update ? savedId.value : undefined)) {
    if (!update) savedId.value = props.library.savedSearches.at(-1)?.id ?? ''
    return true
  }
  return false
}
async function removeFilter() {
  if (await props.deleteSearch(savedId.value)) {
    savedId.value = ''
    savedName.value = ''
    return true
  }
  return false
}
function startStudy() {
  if (
    props.busy ||
    loading.value ||
    result.value.error ||
    !Number.isInteger(studyLimit.value) ||
    studyLimit.value < 1 ||
    studyLimit.value > 500
  )
    return
  const ids = result.value.studyIds.slice(0, studyLimit.value)
  if (ids.length) emit('study', { ids, reschedule: reschedule.value })
}
const pages = computed(() => Math.max(1, Math.ceil(result.value.total / 50)))
const visible = computed(() => result.value.cards)
const inspectedCard = computed<CardView | null>(() => {
  if (!visible.value.length) return null
  return visible.value.find((card) => card.id === inspectedId.value) ?? visible.value[0] ?? null
})
watch(visible, (entries) => {
  if (!entries.length) {
    inspectedId.value = ''
    mobileInspectorOpen.value = false
    return
  }
  if (!entries.some((card) => card.id === inspectedId.value)) {
    inspectedId.value = entries[0]!.id
    if (mobileInspectorOpen.value) mobileInspectorOpen.value = false
  }
})
const selectedNotes = computed(() => [
  ...new Set(
    cards.value.filter((card) => selected.value.includes(card.id)).map((card) => card.noteId),
  ),
])
const selectedCards = computed(() => cards.value.filter((card) => selected.value.includes(card.id)))
const allSelectedSuspended = computed(
  () => selectedCards.value.length > 0 && selectedCards.value.every((card) => card.suspended),
)
const hasMixedSuspended = computed(
  () => !allSelectedSuspended.value && selectedCards.value.some((card) => card.suspended),
)
const selectedNoteIdSet = computed(() => new Set(selectedNotes.value))
const affectedCardCount = computed(
  () => cards.value.filter((card) => selectedNoteIdSet.value.has(card.noteId)).length,
)
const batchEditOpen = shallowRef(false)
const allSelected = computed(
  () => visible.value.length > 0 && visible.value.every((card) => selected.value.includes(card.id)),
)
const currentStudySettings = computed(() => studySettings(props.library))
const canResetSelected = computed(
  () =>
    !props.busy &&
    selected.value.some((id) => {
      const card = cards.value.find((entry) => entry.id === id)
      return Boolean(card && canResetCard(card, props.now, currentStudySettings.value))
    }),
)
const canBalanceSelected = computed(
  () =>
    !props.busy &&
    selected.value.length > 0 &&
    !selected.value.some((id) => {
      const card = cards.value.find((entry) => entry.id === id)
      return !card || card.schedule.state !== 0 || card.schedule.reps !== 0 || card.suspended
    }),
)
const batchMoreItems = computed<DropdownMenuItem[]>(() => [
  ...(hasMixedSuspended.value
    ? [
        {
          label: t('恢复所选'),
          icon: 'i-lucide-play',
          disabled: props.busy,
          onSelect: () => {
            void change('resume')
          },
        },
      ]
    : []),
  {
    label: t('今天暂缓'),
    icon: 'i-lucide-clock',
    disabled: props.busy,
    onSelect: () => {
      void change('bury')
    },
  },
  {
    label: t('取消暂缓'),
    icon: 'i-lucide-clock-arrow-up',
    disabled: props.busy,
    onSelect: () => {
      void change('unbury')
    },
  },
  {
    label: t('清除顽固标记'),
    icon: 'i-lucide-eraser',
    disabled: props.busy,
    onSelect: () => {
      void change('clearLeech')
    },
  },
  {
    label: t('恢复为新卡'),
    icon: 'i-lucide-rotate-ccw',
    disabled: !canResetSelected.value,
    onSelect: () => {
      emit('reset', [...selected.value])
    },
  },
  {
    label: t('均衡安排新卡'),
    icon: 'i-lucide-calendar-range',
    disabled: !canBalanceSelected.value,
    onSelect: () => {
      emit('balance', [...selected.value])
    },
  },
])
watch(
  () => selected.value.length === 0,
  (empty) => {
    if (empty) batchEditOpen.value = false
  },
)
function inspectCard(card: CardView) {
  inspectedId.value = card.id
  if (!isMobile.value && !showInspector.value) inspectorOverride.value = true
}
function rowMenuItems(card: CardView): DropdownMenuItem[] {
  const items: DropdownMenuItem[] = [
    {
      label: t('编辑'),
      icon: 'i-lucide-pencil',
      onSelect: () => emit('edit', card),
    },
  ]
  if (historyCardIds.value.has(card.id)) {
    items.push({
      label: t('查看练习历史'),
      icon: 'i-lucide-history',
      onSelect: () => emit('history', card),
    })
  }
  items.push({
    label: card.suspended ? t('恢复') : t('暂停'),
    icon: card.suspended ? 'i-lucide-play' : 'i-lucide-pause',
    disabled: props.busy,
    onSelect: () => {
      void change(card.suspended ? 'resume' : 'suspend', [card.id])
    },
  })
  if (canResetCard(card, props.now, currentStudySettings.value)) {
    items.push({
      label: t('恢复为新卡'),
      icon: 'i-lucide-rotate-ccw',
      disabled: props.busy,
      onSelect: () => emit('reset', [card.id]),
    })
  }
  items.push({
    label: t('删除'),
    icon: 'i-lucide-trash-2',
    color: 'error',
    disabled: props.busy,
    onSelect: () => emit('delete', [card.noteId]),
  })
  return items
}
watch([query, state, deckId], () => {
  selected.value = []
  page.value = 1
})
watch(
  () => props.library,
  () => {
    selected.value = selected.value.filter((id) => cards.value.some((card) => card.id === id))
  },
)
function selectPage() {
  const ids = new Set(selected.value)
  for (const card of visible.value) {
    if (allSelected.value) ids.delete(card.id)
    else ids.add(card.id)
  }
  selected.value = [...ids]
}
async function change(action: CardAction, ids = selected.value) {
  await props.change(ids, action)
}
function split(text: string) {
  return [
    ...new Set(
      text
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ]
}
async function editSelected() {
  if (
    await props.batchEdit(selectedNotes.value, {
      deckId: targetDeck.value || undefined,
      addTags: split(addTags.value),
      removeTags: split(removeTags.value),
    })
  ) {
    targetDeck.value = ''
    addTags.value = ''
    removeTags.value = ''
    batchEditOpen.value = false
  }
}
const mobileActiveFilterCount = computed(() => {
  let count = 0
  if (deckId.value) count++
  if (state.value !== 'all' && !mobileQuickStates.includes(state.value)) count++
  if (savedId.value) count++
  return count
})
/** One-line, markup-free preview for list rows; plain cards keep their literal text. */
function previewText(text: string, format: CardView['format']) {
  if (format !== 'markdown') return text.replace(/\s+/g, ' ').trim()
  return text
    .replace(/^\s*(```|~~~).*$/gm, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(\*|_)(?=\S)([^*_\n]*?\S)\1(?!\w)/g, '$2')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\$\$?([^$]+)\$\$?/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
function cardFrontPreview(card: CardView) {
  return card.front.trim()
    ? previewText(card.front, card.format)
    : t('{p0} 个媒体', { p0: card.frontMedia.length })
}
function cardBackPreview(card: CardView) {
  if (card.back.trim()) return previewText(card.back, card.format)
  if (card.backMedia.length) return t('{p0} 个媒体', { p0: card.backMedia.length })
  return ''
}
function cardFrontText(card: CardView) {
  return card.front.trim() ? card.front : t('{p0} 个媒体', { p0: card.frontMedia.length })
}
function cardBackText(card: CardView) {
  if (card.back.trim()) return card.back
  if (card.backMedia.length) return t('{p0} 个媒体', { p0: card.backMedia.length })
  return ''
}
function cardStatusText(card: CardView) {
  return t(cardStatus(card, props.now, currentStudySettings.value))
}
function cardBadgeTone(card: CardView): 'due' | 'new' | 'warn' | 'rose' | 'gray' {
  if (card.suspended) return 'warn'
  if (card.leech) return 'rose'
  if (card.schedule.state === 0) return 'new'
  if (cardStatus(card, props.now, currentStudySettings.value) === '待复习') return 'due'
  return 'gray'
}
const { installedPlugins } = usePlugins()
const { pluginPackages } = usePluginManager()

function pluginLabel(id?: string): string {
  if (!id) return t('插件')
  const installed = installedPlugins.find(({ plugin }) => plugin.id === id)
  if (installed?.plugin.label) return t(installed.plugin.label)
  const pkg = pluginPackages.find((entry) => entry.id === id)
  if (pkg?.bundle?.manifest.name) return pkg.bundle.manifest.name
  return id
}

function cardTypeLabel(card: CardView) {
  if (card.type === 'cloze') return t('挖空 {number}', { number: Number(card.variant.slice(6)) })
  if (card.type === 'plugin') {
    return pluginLabel(card.plugin?.id)
  }
  const base = t(noteTypes[card.type])
  if (card.type === 'reversed') {
    return `${base} · ${t(card.variant === 'reverse' ? '背面 → 正面' : '正面 → 背面')}`
  }
  return base
}
function cardStabilityLabel(card: CardView) {
  if (card.schedule.state === 0 || card.schedule.stability <= 0) return '—'
  const rounded =
    card.schedule.stability >= 10
      ? card.schedule.stability.toFixed(1)
      : card.schedule.stability.toFixed(2)
  return t('{days} 天', { days: rounded })
}
function cardDueLabel(card: CardView) {
  if (card.suspended) return t('已暂停')
  if (card.schedule.state === 0) return t('尚未开始')
  return new Date(card.schedule.due).toLocaleString(locale.value, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
function toggleCardSelected(cardId: string, checked?: boolean) {
  const isSelected = selected.value.includes(cardId)
  const next = checked ?? !isSelected
  selected.value = next
    ? isSelected
      ? selected.value
      : [...selected.value, cardId]
    : selected.value.filter((value) => value !== cardId)
}
function openMobileCard(card: CardView) {
  if (mobileMultiSelect.value || selected.value.length > 0) {
    toggleCardSelected(card.id)
    return
  }
  inspectedId.value = card.id
  mobileInspectorOpen.value = true
}
function toggleMobileMultiSelect() {
  if (mobileMultiSelect.value || selected.value.length > 0) {
    mobileMultiSelect.value = false
    selected.value = []
  } else {
    mobileMultiSelect.value = true
  }
}
function clearMobileFilters() {
  query.value = ''
  deckId.value = ''
  state.value = 'all'
  savedId.value = ''
  savedName.value = ''
}
</script>
<template>
  <section v-if="isMobile" class="mobile-cards-controls">
    <div class="mobile-cards-search-row">
      <CardSearchInput v-model="query" :library="library" />
      <UiButton
        variant="secondary"
        type="button"
        class="mobile-cards-filter-trigger"
        :class="{ 'is-active': mobileActiveFilterCount > 0 }"
        :aria-expanded="mobileFiltersOpen"
        :aria-label="t('筛选笔记')"
        @click="mobileFiltersOpen = true"
      >
        <SlidersHorizontal :size="17" aria-hidden="true" />
        <span v-if="mobileActiveFilterCount" class="mobile-filter-count">{{
          mobileActiveFilterCount
        }}</span>
      </UiButton>
      <UiButton
        variant="secondary"
        type="button"
        class="mobile-cards-select-trigger"
        :class="{ 'is-active': mobileMultiSelect || selected.length > 0 }"
        :aria-pressed="mobileMultiSelect || selected.length > 0"
        :aria-label="t('批量选择')"
        @click="toggleMobileMultiSelect"
      >
        <CheckSquare :size="17" aria-hidden="true" />
      </UiButton>
    </div>
    <div class="mobile-cards-segments" role="group" :aria-label="t('筛选状态')">
      <UiButton
        v-for="entry in mobileQuickStates"
        :key="entry"
        variant="ghost"
        type="button"
        class="mobile-cards-segment"
        :class="{ 'is-active': state === entry }"
        :aria-pressed="state === entry"
        @click="state = entry"
      >
        {{ entry === 'all' ? t('全部') : t(entry) }}
      </UiButton>
    </div>
    <div class="mobile-cards-meta">
      <span class="library-count" :aria-busy="loading">
        {{ t('{p0} 张卡片 · 全库 {p1} 条笔记', { p0: result.total, p1: library.notes.length }) }}
      </span>
      <div class="mobile-cards-meta-actions">
        <UiButton
          v-if="mobileMultiSelect || selected.length > 0"
          variant="ghost"
          type="button"
          class="mobile-cards-meta-btn"
          @click="selectPage"
        >
          {{ allSelected ? t('取消选择') : t('选择本页') }}
        </UiButton>
        <UiButton
          v-else
          variant="ghost"
          type="button"
          class="mobile-cards-meta-btn"
          @click="emit('review')"
        >
          <Repeat2 :size="15" aria-hidden="true" />{{ t('复习') }}
        </UiButton>
      </div>
    </div>
  </section>

  <section v-else class="cards-command-bar">
    <div class="library-toolbar">
      <CardSearchInput v-model="query" :library="library" />
      <UiSelect
        class="library-filter w-auto min-w-0"
        :items="[
          { label: t('全部卡组'), value: '' },
          ...library.decks.map((deck) => ({ label: deck.name, value: deck.id })),
        ]"
        v-model="deckId"
        :aria-label="t('筛选卡组')"
      ></UiSelect>
      <UiSelect
        class="library-filter w-auto min-w-0"
        :items="[
          { label: t('全部状态'), value: 'all' },
          ...filterStates
            .filter((entry) => entry !== 'all')
            .map((label) => ({ label: t(label), value: label })),
        ]"
        v-model="state"
        :aria-label="t('筛选状态')"
      ></UiSelect>
      <CollectionSearchTools
        v-model:saved-id="savedId"
        v-model:saved-name="savedName"
        v-model:reschedule="reschedule"
        v-model:study-limit="studyLimit"
        v-model:study-open="expanded"
        :saved-searches="library.savedSearches"
        :filter="filter"
        :deck-name="deckNames.get(deckId) ?? t('全部卡组')"
        :busy="busy"
        :loading="loading"
        :error="!!result.error"
        :eligible="result.eligible"
        :save-filter="saveFilter"
        :remove-filter="removeFilter"
        @apply-saved="applySaved"
        @study="startStudy"
      />
      <UiIconButton
        class="inspector-toggle shrink-0"
        :class="{ 'is-active': showInspector }"
        :aria-pressed="showInspector"
        :label="t('显示或隐藏卡片检查器')"
        @click="toggleInspector"
      >
        <PanelRight :size="16" />
      </UiIconButton>
    </div>
  </section>

  <p v-if="result.error" class="import-warning" role="alert">{{ t(result.error) }}</p>

  <div v-if="!isMobile" class="library-count" :aria-busy="loading">
    {{ t('{p0} 张卡片 · 全库 {p1} 条笔记', { p0: result.total, p1: library.notes.length }) }}
  </div>

  <div class="cards-workspace" :class="{ 'has-inspector': showInspector }">
    <div class="cards-main-column">
      <div v-if="result.total && isMobile" class="mobile-card-list" role="list">
        <div
          v-for="card in visible"
          :key="card.id"
          role="listitem"
          class="mobile-card-row"
          :class="{ 'is-selected': selected.includes(card.id) }"
        >
          <div v-if="mobileMultiSelect || selected.length > 0" class="mobile-card-row__check">
            <UiCheckbox
              :model-value="selected.includes(card.id)"
              :value="card.id"
              :aria-label="t('选择卡片 {p0}', { p0: card.front })"
              @update:model-value="(checked) => toggleCardSelected(card.id, checked === true)"
            />
          </div>
          <UiButton
            variant="ghost"
            type="button"
            class="mobile-card-row__trigger"
            @click="openMobileCard(card)"
          >
            <div class="mobile-card-row__body">
              <div class="mobile-card-row__top">
                <span class="mobile-card-row__front">{{ cardFrontPreview(card) }}</span>
                <span class="mobile-card-row__deck">{{ deckNames.get(card.deckId) }}</span>
              </div>
              <div class="mobile-card-row__bottom">
                <span class="mobile-card-row__back">{{
                  cardBackPreview(card) || cardTypeLabel(card)
                }}</span>
                <span class="mobile-card-badge" :data-tone="cardBadgeTone(card)">{{
                  cardStatusText(card)
                }}</span>
              </div>
            </div>
            <ChevronRight
              v-if="!mobileMultiSelect && !selected.length"
              :size="16"
              class="mobile-card-row__chev"
              aria-hidden="true"
            />
          </UiButton>
        </div>
      </div>
      <div v-else-if="result.total" class="card-table-wrap">
        <table class="card-table expanded-table">
          <thead>
            <tr>
              <th class="select-column">
                <UiCheckbox
                  :model-value="allSelected"
                  :aria-label="t('选择本页卡片')"
                  @update:model-value="selectPage"
                />
              </th>
              <th>{{ t('问题 / 答案') }}</th>
              <th>{{ t('卡组') }}</th>
              <th>{{ t('状态') }}</th>
              <th>{{ t('操作') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="card in visible"
              :key="card.id"
              :class="{
                'is-inspected': showInspector && inspectedCard?.id === card.id,
                'is-selected': selected.includes(card.id),
              }"
              @click="inspectCard(card)"
              @dblclick="emit('edit', card)"
            >
              <td @click.stop>
                <UiCheckbox
                  :model-value="selected.includes(card.id)"
                  @update:model-value="
                    (checked) => {
                      selected =
                        checked === true
                          ? [...selected, card.id]
                          : selected.filter((value) => value !== card.id)
                    }
                  "
                  :value="card.id"
                  :aria-label="t('选择卡片 {p0}', { p0: card.front })"
                />
              </td>
              <td>
                <div class="card-row-content">
                  <UiButton
                    variant="ghost"
                    type="button"
                    class="card-row-title block w-full truncate px-0 text-left"
                    @click.stop="inspectCard(card)"
                    @dblclick.stop="emit('edit', card)"
                  >
                    {{ cardFrontPreview(card) }}
                  </UiButton>
                  <p v-if="cardBackPreview(card)" class="card-row-answer">
                    {{ cardBackPreview(card) }}
                  </p>
                </div>
              </td>
              <td class="card-row-deck">
                <div class="card-row-deck-name" :title="deckNames.get(card.deckId)">
                  <span
                    class="deck-dot"
                    :data-deck-color="deckColors.get(card.deckId)"
                    aria-hidden="true"
                  /><span class="card-row-deck-label">{{ deckNames.get(card.deckId) }}</span>
                </div>
                <div
                  class="tag-list card-row-tags"
                  :title="[cardTypeLabel(card), ...card.tags].join(' · ')"
                >
                  <span class="tag">{{ cardTypeLabel(card) }}</span
                  ><span v-if="card.frontMedia.length + card.backMedia.length" class="tag">{{
                    t('{p0} 个媒体', { p0: card.frontMedia.length + card.backMedia.length })
                  }}</span
                  ><span v-for="tag in card.tags" :key="tag" class="tag">{{ tag }}</span>
                </div>
              </td>
              <td class="card-row-status">
                <div class="card-row-status-stack">
                  <span
                    :class="[
                      'status-chip status-chip-with-icon',
                      { fresh: card.schedule.state === 0 },
                    ]"
                    ><MaterialStateIcon
                      kind="review"
                      :state="
                        card.suspended
                          ? 'archived'
                          : card.schedule.state === 0
                            ? 'pending'
                            : 'scheduled'
                      "
                    /><span
                      :style="{
                        opacity: appearance.strongContrast
                          ? 1
                          : appearance.reviewIcons[
                              card.suspended
                                ? 'archived'
                                : card.schedule.state === 0
                                  ? 'pending'
                                  : 'scheduled'
                            ].textOpacity,
                      }"
                      >{{ t(cardStatus(card, now, studySettings(library))) }}</span
                    ></span
                  >
                  <span v-if="card.leech" class="status-chip leech">{{ t('顽固卡') }}</span>
                  <small
                    v-if="card.schedule.state !== 0 || card.schedule.lapses > 0"
                    class="due-date"
                    :title="
                      card.schedule.state !== 0 ? formatFullDateTime(card.schedule.due) : undefined
                    "
                    >{{
                      [
                        card.schedule.state !== 0
                          ? formatSmartDateTime(card.schedule.due, now)
                          : '',
                        card.schedule.lapses > 0
                          ? t('正式遗忘 {p0} 次', { p0: card.schedule.lapses })
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    }}</small
                  >
                </div>
              </td>
              <td @click.stop>
                <div class="row-actions">
                  <UDropdownMenu :items="rowMenuItems(card)" :content="{ align: 'end' }">
                    <UiIconButton class="row-menu-trigger" :label="t('更多操作')" :disabled="busy">
                      <Ellipsis :size="16" aria-hidden="true" />
                    </UiIconButton>
                  </UDropdownMenu>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="empty-state">
        <Layers :size="36" />
        <h2>{{ query || state !== 'all' ? t('没有匹配的卡片') : t('暂无卡片') }}</h2>
        <p>
          {{
            query || state !== 'all'
              ? t('更换关键词或调整筛选条件。')
              : t('点击「添加卡片」，或从 CSV / TSV 文件导入。')
          }}
        </p>
        <UiButton
          variant="primary"
          type="button"
          v-if="!query && state === 'all'"
          @click="emit('edit')"
        >
          <Plus :size="16" />{{ t('添加卡片') }}
        </UiButton>
      </div>
      <div v-if="pages > 1" class="pagination">
        <UiButton variant="secondary" type="button" :disabled="page === 1" @click="page--">
          {{ t('上一页') }}</UiButton
        ><span>{{ page }} / {{ pages }}</span
        ><UiButton variant="secondary" type="button" :disabled="page === pages" @click="page++">
          {{ t('下一页') }}
        </UiButton>
      </div>

      <!-- Contextual Sticky Floating Batch Bar (only appears when 1+ cards selected) -->
      <section v-if="selected.length" class="batch-panel">
        <div class="batch-bar-header">
          <strong class="batch-selection-count">{{
            t('已选 {p0} 张卡片（{p1} 条笔记）', {
              p0: selected.length,
              p1: selectedNotes.length,
            })
          }}</strong>
          <UiIconButton
            :label="t('取消选择')"
            @click="
              () => {
                selected = []
                mobileMultiSelect = false
              }
            "
          >
            <X :size="15" />
          </UiIconButton>
        </div>
        <div class="batch-actions">
          <UiButton
            variant="secondary"
            type="button"
            :disabled="busy"
            @click="change(allSelectedSuspended ? 'resume' : 'suspend')"
          >
            <Play v-if="allSelectedSuspended" :size="14" aria-hidden="true" />
            <Pause v-else :size="14" aria-hidden="true" />
            {{ allSelectedSuspended ? t('恢复所选') : t('暂停所选') }}
          </UiButton>
          <UiButton
            variant="secondary"
            type="button"
            :aria-expanded="batchEditOpen"
            :disabled="busy"
            @click="batchEditOpen = !batchEditOpen"
          >
            <SlidersHorizontal :size="14" aria-hidden="true" />{{ t('移动 / 标签…') }}
          </UiButton>
          <UDropdownMenu :items="batchMoreItems" :content="{ align: 'start' }">
            <UiButton variant="ghost" type="button" :disabled="busy">
              {{ t('更多') }}<ChevronDown :size="14" aria-hidden="true" />
            </UiButton>
          </UDropdownMenu>
          <UiButton
            variant="danger"
            type="button"
            class="batch-delete-action"
            :disabled="busy"
            @click="emit('delete', selectedNotes)"
          >
            {{
              t('删除 {notes} 条内容（共 {cards} 张卡片）', {
                notes: selectedNotes.length,
                cards: affectedCardCount,
              })
            }}
          </UiButton>
        </div>
        <div v-if="batchEditOpen" class="batch-edit-drawer">
          <div class="batch-edit-body">
            <p class="form-note">
              {{ t('同一笔记的所有关联卡片都会更新，复习进度保留。暂停和暂缓仅影响勾选的卡片。') }}
            </p>
            <div class="batch-fields">
              <label
                >{{ t('移动到卡组')
                }}<UiSelect
                  :items="[
                    { label: t('保持原卡组'), value: '' },
                    ...library.decks.map((deck) => ({ label: deck.name, value: deck.id })),
                  ]"
                  v-model="targetDeck"
                ></UiSelect></label
              ><label
                >{{ t('添加标签')
                }}<UiInput v-model="addTags" maxlength="820" :placeholder="t('逗号分隔')" /></label
              ><label
                >{{ t('移除标签')
                }}<UiInput v-model="removeTags" maxlength="820" :placeholder="t('逗号分隔')"
              /></label>
            </div>
            <UiButton
              variant="primary"
              type="button"
              :disabled="busy || (!targetDeck && !addTags.trim() && !removeTags.trim())"
              @click="editSelected"
            >
              {{ t('应用笔记修改') }}
            </UiButton>
          </div>
        </div>
      </section>
    </div>

    <CardInspector
      v-if="showInspector"
      :card="inspectedCard"
      :library="library"
      :now="now"
      :busy="busy"
      :has-history="!!inspectedCard && historyCardIds.has(inspectedCard.id)"
      :closable="!wideScreen"
      @edit="emit('edit', $event)"
      @toggle-suspend="change($event.suspended ? 'resume' : 'suspend', [$event.id])"
      @reset="emit('reset', [$event.id])"
      @delete="emit('delete', [$event])"
      @history="emit('history', $event)"
      @close="inspectorOverride = false"
    />
  </div>

  <AppModal
    v-if="isMobile && mobileFiltersOpen"
    :title="t('筛选笔记')"
    @close="mobileFiltersOpen = false"
  >
    <div class="mobile-sheet-body">
      <div class="mobile-sheet-fields">
        <label class="mobile-sheet-field">
          <span>{{ t('筛选卡组') }}</span>
          <UiSelect
            :items="[
              { label: t('全部卡组'), value: '' },
              ...library.decks.map((deck) => ({ label: deck.name, value: deck.id })),
            ]"
            v-model="deckId"
            :aria-label="t('筛选卡组')"
          />
        </label>
        <label class="mobile-sheet-field">
          <span>{{ t('筛选状态') }}</span>
          <UiSelect
            :items="[
              { label: t('全部状态'), value: 'all' },
              ...filterStates
                .filter((entry) => entry !== 'all')
                .map((label) => ({ label: t(label), value: label })),
            ]"
            v-model="state"
            :aria-label="t('筛选状态')"
          />
        </label>
      </div>
      <CollectionSearchTools
        v-model:saved-id="savedId"
        v-model:saved-name="savedName"
        v-model:reschedule="reschedule"
        v-model:study-limit="studyLimit"
        v-model:study-open="expanded"
        :saved-searches="library.savedSearches"
        :filter="filter"
        :deck-name="deckNames.get(deckId) ?? t('全部卡组')"
        :busy="busy"
        :loading="loading"
        :error="!!result.error"
        :eligible="result.eligible"
        :save-filter="saveFilter"
        :remove-filter="removeFilter"
        @apply-saved="applySaved"
        @study="
          () => {
            mobileFiltersOpen = false
            startStudy()
          }
        "
      />
      <div class="mobile-sheet-footer">
        <UiButton
          v-if="query || deckId || state !== 'all' || savedId"
          variant="secondary"
          type="button"
          @click="clearMobileFilters"
        >
          {{ t('清除筛选') }}
        </UiButton>
        <UiButton variant="primary" type="button" @click="mobileFiltersOpen = false">
          {{ t('应用') }}
        </UiButton>
      </div>
    </div>
  </AppModal>

  <AppModal
    v-if="isMobile && mobileInspectorOpen && inspectedCard"
    :title="t('卡片检查器')"
    @close="mobileInspectorOpen = false"
  >
    <div class="mobile-sheet-body">
      <section class="mobile-card-preview">
        <div class="mobile-card-preview__meta">
          <span class="mobile-card-preview__deck">{{ deckNames.get(inspectedCard.deckId) }}</span>
          <span class="mobile-card-badge" :data-tone="cardBadgeTone(inspectedCard)">{{
            cardStatusText(inspectedCard)
          }}</span>
          <span v-if="inspectedCard.leech" class="mobile-card-badge" data-tone="rose">{{
            t('顽固卡')
          }}</span>
        </div>
        <p class="mobile-card-preview__front">{{ cardFrontText(inspectedCard) }}</p>
        <div class="mobile-card-preview__divider" aria-hidden="true" />
        <p class="mobile-card-preview__back">{{ cardBackText(inspectedCard) || '—' }}</p>
      </section>

      <dl class="mobile-grouped-facts">
        <div class="mobile-grouped-fact">
          <dt>{{ t('卡片类型') }}</dt>
          <dd>{{ cardTypeLabel(inspectedCard) }}</dd>
        </div>
        <div class="mobile-grouped-fact">
          <dt>{{ t('复习与遗忘') }}</dt>
          <dd class="mobile-fact-mono">
            {{
              t('{reps} 次复习 · {lapses} 次遗忘', {
                reps: inspectedCard.schedule.reps,
                lapses: inspectedCard.schedule.lapses,
              })
            }}
          </dd>
        </div>
        <div class="mobile-grouped-fact">
          <dt>{{ t('下次到期') }}</dt>
          <dd class="mobile-fact-mono">{{ cardDueLabel(inspectedCard) }}</dd>
        </div>
      </dl>

      <UiCollapsible :unmount-on-hide="false" class="mobile-schedule-details">
        <template #default="{ open }">
          <UiButton
            variant="ghost"
            type="button"
            class="mobile-schedule-details-trigger"
            :aria-expanded="open"
          >
            <span>{{ t('复习安排详情') }}</span>
            <ChevronUp v-if="open" :size="15" aria-hidden="true" />
            <ChevronDown v-else :size="15" aria-hidden="true" />
          </UiButton>
        </template>
        <template #content>
          <dl class="mobile-grouped-facts">
            <div class="mobile-grouped-fact mobile-grouped-fact-explained">
              <div class="mobile-grouped-fact-row">
                <dt>{{ t('记忆稳定性') }}</dt>
                <dd class="mobile-fact-mono">{{ cardStabilityLabel(inspectedCard) }}</dd>
              </div>
              <p class="mobile-fact-note">{{ t('回忆概率降至 90% 前预计可保持的天数') }}</p>
            </div>
            <div class="mobile-grouped-fact mobile-grouped-fact-explained">
              <div class="mobile-grouped-fact-row">
                <dt>{{ t('记忆难度') }}</dt>
                <dd class="mobile-fact-mono">
                  {{
                    inspectedCard.schedule.state === 0 || inspectedCard.schedule.difficulty <= 0
                      ? '—'
                      : inspectedCard.schedule.difficulty.toFixed(1)
                  }}
                </dd>
              </div>
              <p class="mobile-fact-note">{{ t('1–10 分，数值越高表示越容易遗忘') }}</p>
            </div>
          </dl>
        </template>
      </UiCollapsible>

      <div v-if="inspectedCard.tags.length" class="mobile-card-tags">
        <span v-for="tag in inspectedCard.tags" :key="tag" class="tag">{{ tag }}</span>
      </div>

      <div class="mobile-sheet-actions">
        <UiButton
          variant="secondary"
          type="button"
          class="mobile-sheet-action"
          @click="
            () => {
              const target = inspectedCard!
              mobileInspectorOpen = false
              emit('edit', target)
            }
          "
        >
          <Pencil :size="16" aria-hidden="true" />{{ t('编辑') }}
        </UiButton>
        <UiButton
          variant="secondary"
          type="button"
          class="mobile-sheet-action"
          :disabled="busy"
          @click="change(inspectedCard.suspended ? 'resume' : 'suspend', [inspectedCard.id])"
        >
          <Play v-if="inspectedCard.suspended" :size="16" aria-hidden="true" />
          <Pause v-else :size="16" aria-hidden="true" />
          {{ inspectedCard.suspended ? t('恢复') : t('暂停') }}
        </UiButton>
        <UiButton
          variant="danger"
          type="button"
          class="mobile-sheet-action"
          :disabled="busy"
          @click="
            () => {
              const noteId = inspectedCard!.noteId
              mobileInspectorOpen = false
              emit('delete', [noteId])
            }
          "
        >
          <Trash2 :size="16" aria-hidden="true" />{{ t('删除') }}
        </UiButton>
      </div>

      <div
        v-if="
          canResetCard(inspectedCard, now, currentStudySettings) ||
          historyCardIds.has(inspectedCard.id)
        "
        class="mobile-sheet-secondary-actions"
      >
        <UiButton
          v-if="canResetCard(inspectedCard, now, currentStudySettings)"
          variant="secondary"
          type="button"
          class="mobile-sheet-action"
          :disabled="busy"
          @click="
            () => {
              const cardId = inspectedCard!.id
              mobileInspectorOpen = false
              emit('reset', [cardId])
            }
          "
        >
          <RotateCcw :size="16" aria-hidden="true" />{{ t('恢复为新卡') }}
        </UiButton>
        <UiButton
          v-if="historyCardIds.has(inspectedCard.id)"
          variant="secondary"
          type="button"
          class="mobile-sheet-action"
          @click="
            () => {
              const target = inspectedCard!
              mobileInspectorOpen = false
              emit('history', target)
            }
          "
        >
          <History :size="16" aria-hidden="true" />{{ t('查看练习历史') }}
        </UiButton>
      </div>
    </div>
  </AppModal>
</template>

<style scoped>
.expanded-table th:last-child {
  width: 3.5rem;
}
.row-actions {
  display: flex;
  justify-content: flex-end;
}
.batch-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.batch-delete-action {
  margin-left: auto;
}
.mobile-schedule-details {
  display: grid;
  gap: 0.375rem;
}
.mobile-schedule-details-trigger {
  justify-content: space-between;
  width: 100%;
  font-size: var(--font-size-meta);
  color: var(--ui-text-muted);
}
.mobile-grouped-fact-explained {
  flex-direction: column;
  align-items: stretch;
  gap: 0.25rem;
}
.mobile-grouped-fact-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.mobile-fact-note {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--ui-text-dimmed);
}
</style>
