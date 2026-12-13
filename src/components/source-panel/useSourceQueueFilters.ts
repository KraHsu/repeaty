import { computed, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import type { Library } from '../../core/model'
import type { Source } from '../../core/source-data'
import { sourceArrangement } from '../../core/reading-operations'
import {
  filterSources,
  queuedSources,
  sourceQueueState,
  type SourceFilter,
  type SourceQueueView,
} from '../../core/source-queue'
import { createPriorityResolver, sourcePriorityGroup } from '../../core/study-priority'
import type { StudySettings } from '../../core/study-settings'
import { QUEUE_VIEWS, SOURCE_PAGE_SIZE, type SourceSelection } from './constants'

export interface UseSourceQueueFiltersOptions {
  library: () => Library
  today: ComputedRef<string>
  scheduling: ComputedRef<StudySettings>
}

export function useSourceQueueFilters({
  library,
  today,
  scheduling,
}: UseSourceQueueFiltersOptions) {
  const view = ref<SourceQueueView>('ready')
  const query = ref('')
  const kind = ref<NonNullable<SourceFilter['kind']>>('all')
  const priority = ref<NonNullable<SourceFilter['priority']>>('all')
  const page = ref(0)
  const filtersOpen = ref(false)
  const bulkOpen = ref(false)
  const selection = shallowRef(new Map<string, SourceSelection>())

  const filters = computed<SourceFilter>(() => ({
    query: query.value,
    kind: kind.value,
    priority: priority.value,
  }))

  const hasFilters = computed(
    () => !!query.value.trim() || kind.value !== 'all' || priority.value !== 'all',
  )

  const matchingSources = computed(() => filterSources(library().sources, filters.value, library()))

  const effectivePriorityGroups = computed(() => {
    const lib = library()
    const resolver = createPriorityResolver(lib)
    return new Map(
      lib.sources.map((source) => {
        const resolved = resolver.source(source)
        return [
          source.id,
          resolved.numeric || scheduling.value.priorityMode === 'weighted'
            ? sourcePriorityGroup(resolved.value)
            : (source.priority ?? 'normal'),
        ]
      }),
    )
  })

  const readyCount = computed(() => {
    const sources = library().sources
    return sources.filter((source) => sourceQueueState(source, today.value, sources) === 'ready')
      .length
  })

  const counts = computed<Record<SourceQueueView, number>>(() => {
    const sources = library().sources
    return Object.fromEntries(
      QUEUE_VIEWS.map((value) => [
        value,
        matchingSources.value.filter(
          (entry) =>
            value === 'all' ||
            (!entry.document?.container && sourceQueueState(entry, today.value, sources) === value),
        ).length,
      ]),
    ) as Record<SourceQueueView, number>
  })

  const filteredReadyCount = computed(() =>
    view.value === 'ready' || view.value === 'all' ? counts.value.ready : 0,
  )

  const filteredSources = computed(() =>
    queuedSources(library().sources, view.value, today.value, filters.value, library()),
  )

  const pages = computed(() =>
    Math.max(1, Math.ceil(filteredSources.value.length / SOURCE_PAGE_SIZE)),
  )

  const filteredSourceIds = computed(() => new Set(filteredSources.value.map((item) => item.id)))

  const visibleSources = computed(() =>
    filteredSources.value.slice(page.value * SOURCE_PAGE_SIZE, (page.value + 1) * SOURCE_PAGE_SIZE),
  )

  function resetFilters() {
    query.value = ''
    kind.value = 'all'
    priority.value = 'all'
  }

  function selectSources(entries: readonly Source[]) {
    const next = new Map(selection.value)
    for (const source of entries) {
      next.set(source.id, {
        id: source.id,
        mediaId: source.mediaId,
        title: source.title,
        before: sourceArrangement(source),
      })
    }
    selection.value = next
  }

  function toggleSelection(source: Source) {
    if (!selection.value.has(source.id)) return selectSources([source])
    const next = new Map(selection.value)
    next.delete(source.id)
    selection.value = next
  }

  function toggleBulk() {
    bulkOpen.value = !(bulkOpen.value || selection.value.size)
    if (!bulkOpen.value) selection.value = new Map()
  }

  function clearBulk() {
    selection.value = new Map()
    bulkOpen.value = false
  }

  function syncSelectionPage(selectedId: Ref<string>, guard: () => boolean) {
    watch(filteredSources, (sources) => {
      if (guard()) return
      if (!sources.some((entry) => entry.id === selectedId.value)) {
        selectedId.value = sources[page.value * SOURCE_PAGE_SIZE]?.id ?? sources[0]?.id ?? ''
      }
      page.value = Math.min(page.value, pages.value - 1)
    })
  }

  watch([query, kind, priority, view], () => {
    page.value = 0
    selection.value = new Map()
  })

  return {
    view,
    query,
    kind,
    priority,
    page,
    filtersOpen,
    bulkOpen,
    selection,
    filters,
    hasFilters,
    matchingSources,
    effectivePriorityGroups,
    readyCount,
    counts,
    filteredReadyCount,
    filteredSources,
    pages,
    filteredSourceIds,
    visibleSources,
    resetFilters,
    selectSources,
    toggleSelection,
    toggleBulk,
    clearBulk,
    syncSelectionPage,
  }
}
