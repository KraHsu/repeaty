import {
  computed,
  nextTick,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'
import { t } from '../../i18n'
import type { Library } from '../../core/model'
import type {
  ReadingFeedback,
  ReadingUpdate,
  Source,
  SourceBatchAction,
  SourceBatchUpdate,
  SourceQueueAction,
  SourceQueueUpdate,
} from '../../core/source-data'
import { adaptiveReadingPlan } from '../../core/adaptive-reading'
import { recentSource } from '../../core/sources'
import {
  nextReadingDay,
  nextReadingInterval,
  sourceQueueState,
  type SourceFilter,
  type SourceQueueView,
} from '../../core/source-queue'
import {
  advanceReadingRound,
  reconcileReadingRound,
  startReadingRound,
  type ReadingRound,
} from '../../core/reading-round'
import type { StudySettings } from '../../core/study-settings'
import type { ReadingProgress } from '../../composables/useReadingProgress'
import type { MaterialWorkbenchActions } from '../material-workbench-actions'
import { KIND_LABELS, PRIORITY_BADGES, SOURCE_PAGE_SIZE, type SourceSelection } from './constants'

export interface ReaderHandle {
  ready?: boolean
  capture: () => ReadingUpdate
  locate: (target: unknown) => Promise<unknown>
  resume: () => Promise<unknown>
  restart: () => void
}

export interface UseReadingRoundActionsOptions {
  round?: ShallowRef<ReadingRound | undefined>
  library: () => Library
  scope: () => string
  now: () => Date
  busy: () => boolean
  session: () => { sourceId: string; mediaId: string } | undefined
  autoStart: () => boolean | undefined
  canUndoReading: () => boolean
  readingUndoId: () => string | undefined
  reading: ReadingProgress
  scheduling: ComputedRef<StudySettings>
  today: ComputedRef<string>
  source: ComputedRef<Source | undefined>
  selectedId: Ref<string>
  editingContent: Ref<boolean>
  loading: Ref<boolean>
  error: Ref<unknown>
  mobileListHidden: ComputedRef<boolean>
  filteredSources: ComputedRef<Source[]>
  readyCount: ComputedRef<number>
  filteredReadyCount: ComputedRef<number>
  view: Ref<SourceQueueView>
  page: Ref<number>
  selection: ShallowRef<Map<string, SourceSelection>>
  workbench: () => MaterialWorkbenchActions | undefined
  isAlive: () => boolean
  isReaderReady: () => boolean
  getReader: () => ReaderHandle | undefined
  isAnnotationsDirty: () => boolean
  flushEditor: () => Promise<boolean>
  savePosition: () => Promise<boolean>
  resetFilters: () => void
  arrangeSource: (update: SourceQueueUpdate) => Promise<boolean>
  arrangeBatch: (update: SourceBatchUpdate) => Promise<boolean>
  undoReading: () => Promise<boolean>
  clearNotice: () => void
  onStartHandled: () => void
  onSessionDone: (arranged: boolean) => void
}

export function useReadingRoundActions(options: UseReadingRoundActionsOptions) {
  const {
    library,
    scope,
    now,
    busy,
    session,
    autoStart,
    canUndoReading,
    readingUndoId,
    reading,
    scheduling,
    today,
    source,
    selectedId,
    editingContent,
    loading,
    error,
    mobileListHidden,
    filteredSources,
    readyCount,
    filteredReadyCount,
    view,
    page,
    selection,
    workbench,
    isAlive,
    isReaderReady,
    getReader,
    isAnnotationsDirty,
    flushEditor,
    savePosition,
    resetFilters,
    arrangeSource,
    arrangeBatch,
    undoReading,
    clearNotice,
    onStartHandled,
    onSessionDone,
  } = options

  const round = options.round ?? shallowRef<ReadingRound>()
  const inRound = computed(() => !!round.value || !!session())
  const roundFilter = shallowRef<SourceFilter>()
  const roundEnded = computed(
    () => !!round.value && round.value.cursor === round.value.entries.length,
  )
  const roundUndo = shallowRef<{ id: string; before: ReadingRound; after: ReadingRound }[]>([])
  const batchDraft = shallowRef<{ entries: SourceSelection[]; scope: string }>()
  const savingBatch = ref(false)
  const undoing = ref(false)
  const deferring = ref(false)
  const schedulingRead = ref(false)
  const resettingInterval = ref(false)
  const arranging = ref(false)
  const moving = ref(false)
  const deferDate = ref('')
  const scheduleMode = ref<'fixed' | 'adaptive'>('fixed')
  const readingFeedback = ref<ReadingFeedback>('good')

  const roundFilterLabel = computed(() => {
    const filter = roundFilter.value
    if (!filter) return ''
    return [
      t(KIND_LABELS[filter.kind ?? 'all']),
      t(
        !filter.priority || filter.priority === 'all'
          ? '全部优先级'
          : PRIORITY_BADGES[filter.priority],
      ),
      filter.query?.trim(),
    ]
      .filter(Boolean)
      .join(' · ')
  })

  const queueState = computed(() =>
    source.value ? sourceQueueState(source.value, today.value, library().sources) : undefined,
  )

  const deferOptions = computed(() => [
    { label: '明天', date: nextReadingDay(now(), 1, scheduling.value) },
    { label: '3 天后', date: nextReadingDay(now(), 3, scheduling.value) },
    { label: '1 周后', date: nextReadingDay(now(), 7, scheduling.value) },
  ])

  const intervalPlan = computed(
    () => source.value && nextReadingInterval(source.value, now(), library()),
  )
  const adaptivePlan = computed(
    () =>
      source.value &&
      adaptiveReadingPlan(source.value, readingFeedback.value, now(), scheduling.value),
  )
  const selectedPlan = computed(() =>
    scheduleMode.value === 'adaptive' ? adaptivePlan.value : intervalPlan.value,
  )

  const canMove = computed(
    () =>
      !busy() &&
      !arranging.value &&
      !moving.value &&
      !loading.value &&
      !error.value &&
      (isReaderReady() || editingContent.value || mobileListHidden.value),
  )

  function showRound(next: ReadingRound) {
    editingContent.value = false
    round.value = next
    selectedId.value = next.entries[next.cursor]?.sourceId ?? ''
    const index = filteredSources.value.findIndex((entry) => entry.id === selectedId.value)
    if (index >= 0) page.value = Math.floor(index / SOURCE_PAGE_SIZE)
  }

  async function beginRound(filter?: SourceFilter) {
    if (
      busy() ||
      moving.value ||
      arranging.value ||
      !(filter ? filteredReadyCount.value : readyCount.value) ||
      (source.value && !canMove.value)
    )
      return
    const activeScope = scope()
    const chosen = filter && { ...filter }
    moving.value = true
    clearNotice()
    try {
      if (source.value && !mobileListHidden.value && !(await savePosition())) return
      if (!isAlive() || scope() !== activeScope) return
      const next = startReadingRound(library().sources, today.value, chosen, library())
      if (!next.entries.length) return
      if (!chosen) {
        view.value = 'ready'
        resetFilters()
      }
      page.value = 0
      roundFilter.value = chosen
      showRound(next)
    } finally {
      moving.value = false
    }
  }

  async function nextSource() {
    const current = round.value
    const activeScope = scope()
    if (!current || roundEnded.value || !canMove.value) return
    moving.value = true
    clearNotice()
    try {
      if ((await savePosition()) && isAlive() && scope() === activeScope && round.value === current)
        showRound(advanceReadingRound(current, library().sources, today.value))
    } finally {
      moving.value = false
    }
  }

  async function stopRound(): Promise<boolean> {
    const current = round.value
    const activeScope = scope()
    if (!current || busy() || moving.value || arranging.value) return false
    moving.value = true
    clearNotice()
    try {
      if (
        source.value &&
        isReaderReady() &&
        !loading.value &&
        !error.value &&
        !(await savePosition())
      )
        return false
      if (!isAlive() || scope() !== activeScope || round.value !== current) return false
      round.value = undefined
      if (!filteredSources.value.some((entry) => entry.id === selectedId.value))
        selectedId.value = recentSource(filteredSources.value)?.id ?? ''
      const index = filteredSources.value.findIndex((entry) => entry.id === selectedId.value)
      if (index >= 0) page.value = Math.floor(index / SOURCE_PAGE_SIZE)
      return true
    } finally {
      if (isAlive() && scope() === activeScope) moving.value = false
    }
  }

  async function leaveSession() {
    if (busy() || moving.value || arranging.value || loading.value) return false
    moving.value = true
    try {
      if (!(await flushEditor())) return false
      return !source.value || !!error.value || mobileListHidden.value || (await savePosition())
    } finally {
      moving.value = false
    }
  }

  async function finishSession() {
    const activeSession = session()
    if (!activeSession || busy() || moving.value || arranging.value || loading.value) return
    const snapshot = { ...activeSession }
    const activeScope = scope()
    moving.value = true
    clearNotice()
    try {
      const saved = !source.value || !!error.value || (await savePosition())
      if (
        saved &&
        isAlive() &&
        scope() === activeScope &&
        session()?.sourceId === snapshot.sourceId &&
        session()?.mediaId === snapshot.mediaId
      )
        onSessionDone(false)
    } finally {
      moving.value = false
    }
  }

  function openDefer() {
    clearNotice()
    deferDate.value = nextReadingDay(now(), 1, scheduling.value)
    deferring.value = true
  }

  function openReadSchedule() {
    if (!canMove.value || queueState.value === 'archived') return
    clearNotice()
    scheduleMode.value = source.value?.adaptiveReading ? 'adaptive' : 'fixed'
    readingFeedback.value = 'good'
    schedulingRead.value = true
  }

  function openIntervalReset() {
    clearNotice()
    resettingInterval.value = true
  }

  function saveReadSchedule() {
    if (scheduleMode.value === 'adaptive' && adaptivePlan.value)
      return arrange({
        type: 'read-adaptive',
        feedback: readingFeedback.value,
        ...adaptivePlan.value,
      })
    if (intervalPlan.value) return arrange({ type: 'read', ...intervalPlan.value })
  }

  async function arrange(action: SourceQueueAction) {
    const current = source.value
    if (!current || busy() || arranging.value || moving.value) return
    const started = round.value
    const undoId = readingUndoId()
    const pending = reading.pending.get(current.id)
    const position = isReaderReady() ? getReader()?.capture().position : pending?.update.position
    const activeScope = scope()
    arranging.value = true
    clearNotice()
    try {
      if (
        !(await flushEditor()) ||
        !isAlive() ||
        scope() !== activeScope ||
        source.value?.id !== current.id
      )
        return
      if (
        await arrangeSource({
          sourceId: current.id,
          mediaId: current.mediaId,
          scope: activeScope,
          action,
          position,
        })
      ) {
        reading.acknowledge(current.id, pending?.token)
        if (isAlive() && scope() === activeScope) {
          deferring.value = false
          schedulingRead.value = false
          resettingInterval.value = false
          if (session() && ['defer', 'archive', 'read', 'read-adaptive'].includes(action.type)) {
            await nextTick()
            if (isAlive()) onSessionDone(true)
          }
          if (
            started &&
            round.value === started &&
            (action.type === 'defer' ||
              action.type === 'archive' ||
              action.type === 'read' ||
              action.type === 'read-adaptive')
          ) {
            const after = advanceReadingRound(started, library().sources, today.value)
            showRound(after)
            await nextTick()
            const nextUndoId = readingUndoId()
            if (nextUndoId && nextUndoId !== undoId)
              roundUndo.value = [
                ...roundUndo.value.slice(-19),
                { id: nextUndoId, before: started, after },
              ]
          } else if (action.type === 'priority') {
            const index = filteredSources.value.findIndex((entry) => entry.id === current.id)
            if (index >= 0) page.value = Math.floor(index / SOURCE_PAGE_SIZE)
          }
        }
      }
    } finally {
      arranging.value = false
    }
  }

  function changePriority(value: string) {
    if (value !== 'high' && value !== 'normal' && value !== 'low') return
    return arrange({ type: 'priority', priority: value })
  }

  async function changeStudyPriority(value: number | undefined) {
    const actions = workbench()
    if (!source.value || busy() || arranging.value || moving.value || !actions?.setPriority) return
    const target = source.value.id
    const activeScope = scope()
    arranging.value = true
    clearNotice()
    try {
      if (
        !(await flushEditor()) ||
        (isReaderReady() && !(await savePosition())) ||
        !isAlive() ||
        activeScope !== scope() ||
        source.value?.id !== target
      )
        return
      if (await actions.setPriority('source', target, value)) {
        if (!isAlive() || activeScope !== scope()) return
        const index = filteredSources.value.findIndex((entry) => entry.id === target)
        if (index >= 0) page.value = Math.floor(index / SOURCE_PAGE_SIZE)
      }
    } finally {
      if (isAlive() && activeScope === scope()) arranging.value = false
    }
  }

  function openBatch() {
    if (busy() || moving.value || arranging.value || !selection.value.size || round.value) return
    clearNotice()
    batchDraft.value = { entries: [...selection.value.values()], scope: scope() }
  }

  async function saveBatch(action: SourceBatchAction) {
    const draft = batchDraft.value
    if (!draft || busy() || savingBatch.value) return
    const current = source.value
    const target =
      current &&
      draft.entries.find((entry) => entry.id === current.id && entry.mediaId === current.mediaId)
    const pending = current && reading.pending.get(current.id)
    const readingUpdate =
      target && isReaderReady() && !loading.value && !error.value
        ? getReader()?.capture()
        : undefined
    savingBatch.value = true
    clearNotice()
    try {
      const saved = await arrangeBatch({
        targets: draft.entries,
        action,
        scope: draft.scope,
        reading: readingUpdate,
      })
      if (saved && isAlive() && scope() === draft.scope && batchDraft.value === draft) {
        if (readingUpdate) reading.acknowledge(readingUpdate.sourceId, pending?.token)
        batchDraft.value = undefined
        selection.value = new Map()
        roundUndo.value = []
      }
    } finally {
      savingBatch.value = false
    }
  }

  async function undoArrangement() {
    if (!canUndoReading() || busy() || moving.value || arranging.value || undoing.value) return
    const activeScope = scope()
    const undoId = readingUndoId()
    const current = round.value
    const previous = roundUndo.value.find((entry) => entry.id === undoId)
    undoing.value = true
    moving.value = true
    clearNotice()
    try {
      if ((await undoReading()) && isAlive() && scope() === activeScope) {
        if (previous && previous.id === undoId && current === previous.after)
          showRound(reconcileReadingRound(previous.before, library().sources, today.value))
        roundUndo.value = roundUndo.value.filter((entry) => entry.id !== undoId)
        selection.value = new Map()
      }
    } finally {
      undoing.value = false
      moving.value = false
    }
  }

  function resetOnScopeChange() {
    arranging.value = false
    moving.value = false
  }

  watch([() => source.value?.id, () => source.value?.mediaId], () => {
    schedulingRead.value = false
    resettingInterval.value = false
  })

  watch([() => library().sources, today, busy, moving, arranging], () => {
    if (
      !round.value ||
      busy() ||
      moving.value ||
      arranging.value ||
      editingContent.value ||
      isAnnotationsDirty()
    )
      return
    const next = reconcileReadingRound(round.value, library().sources, today.value)
    if (next !== round.value) showRound(next)
  })

  watch(
    [autoStart, canMove],
    () => {
      if (!autoStart() || round.value || !readyCount.value || (source.value && !canMove.value))
        return
      onStartHandled()
      void beginRound()
    },
    { immediate: true, flush: 'post' },
  )

  return {
    round,
    inRound,
    roundFilter,
    roundEnded,
    roundFilterLabel,
    batchDraft,
    savingBatch,
    undoing,
    deferring,
    schedulingRead,
    resettingInterval,
    arranging,
    moving,
    deferDate,
    scheduleMode,
    readingFeedback,
    queueState,
    deferOptions,
    selectedPlan,
    canMove,
    beginRound,
    nextSource,
    stopRound,
    leaveSession,
    finishSession,
    openDefer,
    openReadSchedule,
    openIntervalReset,
    saveReadSchedule,
    arrange,
    changePriority,
    changeStudyPriority,
    openBatch,
    saveBatch,
    undoArrangement,
    resetOnScopeChange,
  }
}
