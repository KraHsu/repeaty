import { computed, nextTick, onUnmounted, ref, shallowRef, watch, type Ref } from 'vue'
import type { Library } from '../../core/model'
import type {
  ReadingUpdate,
  SaveSourceExcerptInput,
  SourceBatchUpdate,
  SourceDetailsUpdate,
  SourceExcerpt,
  SourceInput,
  SourceQueueUpdate,
} from '../../core/source-data'
import { recentSource } from '../../core/sources'
import { studyDay } from '../../core/study-day'
import { studySettings } from '../../core/study-settings'
import { queuedSources } from '../../core/source-queue'
import type { ReadingRound } from '../../core/reading-round'
import type { ReadingProgress } from '../../composables/useReadingProgress'
import { useReadingPanels } from '../../composables/useReadingPanels'
import { createMaterialKnowledge } from '../../composables/material-knowledge'
import { registerMaterialSearchIndex } from '../../settings/search-index'
import type { MaterialWorkbenchActions } from '../material-workbench-actions'
import { buildReaderActions } from './constants'
import { useSourceQueueFilters } from './useSourceQueueFilters'
import { useSourceImport } from './useSourceImport'
import { useSourceReaderState } from './useSourceReaderState'
import { useReadingRoundActions, type ReaderHandle } from './useReadingRoundActions'
import { useSourceRecordActions } from './useSourceRecordActions'
import { useSourceMobileState } from './useSourceMobileState'

export interface SourcePanelProps {
  library: Library
  busy: boolean
  scope: string
  reading: ReadingProgress
  now: Date
  canShare?: boolean
  autoStart?: boolean
  session?: { sourceId: string; mediaId: string }
  canUndoReading: boolean
  readingUndoId?: string
  arrangeBatch: (update: SourceBatchUpdate) => Promise<boolean>
  undoReading: () => Promise<boolean>
  actionError?: string
  getMedia?: (id: string) => Promise<Blob | undefined>
  read: (id: string, signal?: AbortSignal, mediaId?: string) => Promise<string>
  save: (input: SourceInput, scope: string) => Promise<boolean>
  updateDetails: (update: SourceDetailsUpdate) => Promise<boolean>
  saveExcerpt: (input: SaveSourceExcerptInput) => Promise<boolean>
  remove: (id: string, scope: string) => Promise<boolean>
  arrange: (update: SourceQueueUpdate) => Promise<boolean>
  saveReading: (update: ReadingUpdate) => Promise<boolean>
  workbench?: MaterialWorkbenchActions
  readProperties?: (id: string) => Promise<string>
}

export interface SourcePanelCallbacks {
  onCreate: (excerpt: SourceExcerpt, format: 'plain' | 'markdown', type?: 'cloze') => void
  onShare: (excerpt: SourceExcerpt) => void
  onClearNotice: () => void
  onStartHandled: () => void
  onSessionDone: (arranged: boolean) => void
  onActivity: (busy: boolean) => void
  onSettings: (category: string) => void
}

export interface SourcePanelViewRefs {
  readerPane: Ref<
    | {
        readerReady: boolean
        getReader: () => ReaderHandle | undefined
        flushContentEditor: () => Promise<boolean>
        restartReader: () => void
      }
    | undefined
  >
  contextSidebar: Ref<
    | {
        scrollIntoView: () => void
        flushAnnotations: () => Promise<boolean>
        addAnnotation: (excerpt: SourceExcerpt) => void
        isAnnotationsDirty: () => boolean
        showExcerptMatches: () => void
      }
    | undefined
  >
  collectionImport: Ref<{ show: () => void } | undefined>
}

export function useSourcePanelState(
  props: SourcePanelProps,
  callbacks: SourcePanelCallbacks,
  refs: SourcePanelViewRefs,
) {
  let alive = true
  let releaseReading: (() => void) | undefined

  const newKnowledge = () =>
    createMaterialKnowledge({
      sources: () => props.library.sources,
      scope: () => props.scope,
      read: (id, signal, mediaId) => props.read(id, signal, mediaId),
    })
  const knowledge = shallowRef(newKnowledge())
  let unregisterSearchIndex = registerMaterialSearchIndex(props.scope, knowledge.value)
  const wikiTarget = ref<string>()
  watch(
    () => props.scope,
    (nextScope) => {
      unregisterSearchIndex()
      knowledge.value.dispose()
      knowledge.value = newKnowledge()
      unregisterSearchIndex = registerMaterialSearchIndex(nextScope, knowledge.value)
      wikiTarget.value = undefined
    },
    { flush: 'sync' },
  )

  onUnmounted(() => {
    alive = false
    unregisterSearchIndex()
    knowledge.value.dispose()
    releaseReading?.()
  })

  const scheduling = computed(() => studySettings(props.library))
  const today = computed(() => studyDay(props.now, scheduling.value))
  const section = ref<'library' | 'inbox' | 'connections'>('library')
  const collecting = ref(false)
  const editingContent = ref(false)
  const readerReady = computed(() => Boolean(refs.readerPane.value?.readerReady))
  const inboxCount = computed(
    () => props.library.sources.filter((entry) => entry.inbox?.state === 'new').length,
  )

  const panels = useReadingPanels(computed(() => props.scope))
  const organizationView = panels.organizationView
  const contextOpen = panels.contextOpen

  const queue = useSourceQueueFilters({ library: () => props.library, today, scheduling })
  const selectedId = ref(
    props.session?.sourceId ??
      recentSource(queuedSources(props.library.sources, 'ready', today.value, {}, props.library))
        ?.id ??
      '',
  )
  const source = computed(() =>
    props.library.sources.find(
      (entry) =>
        entry.id === selectedId.value &&
        (!props.session || entry.mediaId === props.session.mediaId),
    ),
  )

  const readerState = useSourceReaderState({
    library: () => props.library,
    scope: () => props.scope,
    source,
    selectedId,
    isAlive: () => alive,
    read: (id, signal, mediaId) => props.read(id, signal, mediaId),
  })

  async function flushEditor() {
    if (!((await refs.contextSidebar.value?.flushAnnotations()) ?? true)) return false
    return !editingContent.value || !!(await refs.readerPane.value?.flushContentEditor())
  }

  async function savePosition() {
    if (editingContent.value) return flushEditor()
    if (!((await refs.contextSidebar.value?.flushAnnotations()) ?? true)) return false
    const current = source.value
    const handle = refs.readerPane.value?.getReader()
    if (
      !current ||
      !readerReady.value ||
      !handle ||
      readerState.loading.value ||
      readerState.error.value
    )
      return false
    const scope = props.scope
    const pending = props.reading.pending.get(current.id)
    const saved = await props.saveReading(handle.capture())
    if (saved && alive && scope === props.scope)
      props.reading.acknowledge(current.id, pending?.token)
    return saved
  }

  const round = shallowRef<ReadingRound>()

  const mobile = useSourceMobileState({
    scope: () => props.scope,
    busy: () => props.busy,
    session: () => props.session,
    section,
    source,
    isInRound: () => Boolean(round.value || props.session),
    hasRound: () => Boolean(round.value),
    isMoving: () => rounds.moving.value,
    isArranging: () => rounds.arranging.value,
    contextOpen,
    getExcerpt: () => readerState.excerpt.value,
    isAlive: () => alive,
    isReaderReady: () => readerReady.value,
    finishSession: () => rounds.finishSession(),
    stopRound: () => rounds.stopRound(),
    flushEditor,
    savePosition,
    openExcerpt: () => records.openExcerpt(),
    scrollContextIntoView: () => refs.contextSidebar.value?.scrollIntoView(),
  })

  const rounds = useReadingRoundActions({
    round,
    library: () => props.library,
    scope: () => props.scope,
    now: () => props.now,
    busy: () => props.busy,
    session: () => props.session,
    autoStart: () => props.autoStart,
    canUndoReading: () => props.canUndoReading,
    readingUndoId: () => props.readingUndoId,
    reading: props.reading,
    scheduling,
    today,
    source,
    selectedId,
    editingContent,
    loading: readerState.loading,
    error: readerState.error,
    mobileListHidden: mobile.mobileListHidden,
    filteredSources: queue.filteredSources,
    readyCount: queue.readyCount,
    filteredReadyCount: queue.filteredReadyCount,
    view: queue.view,
    page: queue.page,
    selection: queue.selection,
    workbench: () => props.workbench,
    isAlive: () => alive,
    isReaderReady: () => readerReady.value,
    getReader: () => refs.readerPane.value?.getReader(),
    isAnnotationsDirty: () => Boolean(refs.contextSidebar.value?.isAnnotationsDirty()),
    flushEditor,
    savePosition,
    resetFilters: queue.resetFilters,
    arrangeSource: (update) => props.arrange(update),
    arrangeBatch: (update) => props.arrangeBatch(update),
    undoReading: () => props.undoReading(),
    clearNotice: callbacks.onClearNotice,
    onStartHandled: callbacks.onStartHandled,
    onSessionDone: callbacks.onSessionDone,
  })

  // Locating an excerpt only moves within the already loaded immutable text.
  // Background persistence must not disable its focused keyboard control.
  const canLocateExcerpt = computed(
    () =>
      !rounds.arranging.value &&
      !rounds.moving.value &&
      !readerState.loading.value &&
      !readerState.error.value &&
      !editingContent.value &&
      readerReady.value,
  )

  const records = useSourceRecordActions({
    library: () => props.library,
    scope: () => props.scope,
    busy: () => props.busy,
    reading: props.reading,
    source,
    selectedId,
    text: readerState.text,
    excerpt: readerState.excerpt,
    loading: readerState.loading,
    error: readerState.error,
    inRound: rounds.inRound,
    round: rounds.round,
    isMobile: mobile.isMobile,
    mobileReaderOpen: mobile.mobileReaderOpen,
    editingContent,
    moving: rounds.moving,
    arranging: rounds.arranging,
    canLocateExcerpt,
    savedExcerpts: readerState.savedExcerpts,
    filteredSources: queue.filteredSources,
    view: queue.view,
    page: queue.page,
    viewingExcerptId: readerState.viewingExcerptId,
    navigationError: readerState.navigationError,
    isAlive: () => alive,
    isReaderReady: () => readerReady.value,
    getReader: () => refs.readerPane.value?.getReader(),
    waitForLoad: readerState.waitForLoad,
    flushEditor,
    savePosition,
    resetFilters: queue.resetFilters,
    updateDetails: (update) => props.updateDetails(update),
    saveExcerpt: (input) => props.saveExcerpt(input),
    removeSource: (id, activeScope) => props.remove(id, activeScope),
    clearNotice: callbacks.onClearNotice,
    onCreateExcerpt: (item, format) => callbacks.onCreate(item, format),
  })

  const importer = useSourceImport({
    scope: () => props.scope,
    busy: () => props.busy,
    isAlive: () => alive,
    flushBeforeOpen: async () => {
      if (!(await flushEditor())) return false
      editingContent.value = false
      return true
    },
    clearNotice: callbacks.onClearNotice,
    saveSource: (input, activeScope) => props.save(input, activeScope),
    onSaved: () => {
      queue.resetFilters()
      queue.view.value = 'ready'
      queue.page.value = 0
      selectedId.value = props.library.sources.at(-1)?.id ?? ''
      if (mobile.isMobile.value && selectedId.value) mobile.mobileReaderOpen.value = true
    },
  })

  queue.syncSelectionPage(
    selectedId,
    () =>
      editingContent.value ||
      Boolean(refs.contextSidebar.value?.isAnnotationsDirty()) ||
      organizationView.value === 'tree' ||
      rounds.inRound.value,
  )

  const readingError = computed(() => props.reading.pending.get(selectedId.value)?.error)
  const pendingReading = computed(() => props.reading.pending.has(selectedId.value))
  const hasChildExcerpts = computed(() =>
    Boolean(
      source.value &&
      props.library.sources.some((entry) => entry.origin?.sourceId === source.value!.id),
    ),
  )

  function openWiki(target: string) {
    contextOpen.value = true
    wikiTarget.value = target
  }

  function addAnnotation() {
    contextOpen.value = true
    if (readerState.excerpt.value)
      refs.contextSidebar.value?.addAnnotation(readerState.excerpt.value)
  }

  const readerActions = computed(() =>
    buildReaderActions({
      busy: props.busy,
      excerpt: readerState.excerpt.value,
      source: source.value,
      hasDecks: props.library.decks.length > 0,
      canShare: props.canShare,
      hasWorkbench: Boolean(props.workbench),
      onExcerpt: records.openExcerpt,
      onCreate: callbacks.onCreate,
      onShare: callbacks.onShare,
      onAnnotation: addAnnotation,
    }),
  )

  watch(
    () =>
      importer.importing.value ||
      collecting.value ||
      records.deleting.value ||
      rounds.deferring.value ||
      rounds.schedulingRead.value ||
      rounds.resettingInterval.value ||
      rounds.moving.value ||
      editingContent.value ||
      rounds.arranging.value ||
      !!records.detailsDraft.value ||
      !!records.excerptDraft.value ||
      !!rounds.batchDraft.value,
    (held) => {
      if (held) releaseReading ??= props.reading.hold()
      else {
        releaseReading?.()
        releaseReading = undefined
      }
    },
    { flush: 'sync' },
  )

  watch(
    () => props.scope,
    () => {
      editingContent.value = false
      rounds.resetOnScopeChange()
      readerState.exporting.value = false
      section.value = 'library'
      readerState.liveReadingFraction.value = null
      records.bumpNavigationGeneration()
    },
    { flush: 'sync' },
  )

  watch(
    () => props.session,
    (session) => {
      if (session) selectedId.value = session.sourceId
    },
  )

  watch([() => source.value?.id, () => source.value?.mediaId], () => {
    wikiTarget.value = undefined
    readerState.liveReadingFraction.value = null
  })

  watch(
    () =>
      props.busy ||
      readerState.loading.value ||
      rounds.arranging.value ||
      rounds.moving.value ||
      records.savingExcerpt.value ||
      records.savingDetails.value ||
      rounds.savingBatch.value ||
      rounds.undoing.value,
    (value) => callbacks.onActivity(value),
    { immediate: true, flush: 'sync' },
  )

  async function changeSection(value: 'library' | 'inbox' | 'connections') {
    if (value === section.value || props.busy || rounds.moving.value || rounds.inRound.value) return
    const scope = props.scope
    if (section.value === 'library') {
      if (!(await flushEditor()) || (readerReady.value && !(await savePosition()))) return
      if (!alive || scope !== props.scope) return
    }
    section.value = value
  }

  async function openCollection() {
    const scope = props.scope
    if (!(await flushEditor()) || (readerReady.value && !(await savePosition()))) return
    if (!alive || scope !== props.scope) return
    refs.collectionImport.value?.show()
  }

  function collected(ids: readonly string[], destination: 'inbox' | 'library') {
    if (destination === 'inbox') section.value = 'inbox'
    else {
      section.value = 'library'
      queue.resetFilters()
      queue.view.value = 'all'
      queue.page.value = 0
      selectedId.value = ids[0] ?? ''
      if (mobile.isMobile.value && ids[0]) mobile.mobileReaderOpen.value = true
    }
  }

  async function filed(id: string) {
    section.value = 'library'
    queue.resetFilters()
    queue.view.value = 'all'
    await nextTick()
    await records.openSource(id)
  }

  async function beginEdit() {
    if (
      !props.workbench ||
      !readerState.editableText.value ||
      props.busy ||
      readerState.loading.value ||
      readerState.error.value
    )
      return
    const current = source.value
    const scope = props.scope
    if (!((await refs.contextSidebar.value?.flushAnnotations()) ?? true)) return
    if (readerReady.value && !(await savePosition())) return
    if (
      !alive ||
      props.scope !== scope ||
      source.value?.id !== current?.id ||
      source.value?.mediaId !== current?.mediaId
    )
      return
    editingContent.value = true
  }

  async function searchSettings() {
    if (!(await flushEditor())) return
    if (readerReady.value && !(await savePosition())) return
    callbacks.onSettings('general.search')
  }

  function remember() {
    const update = refs.readerPane.value?.getReader()?.capture()
    if (update) props.reading.record(update, true)
  }

  function onReaderPosition(update: ReadingUpdate) {
    readerState.liveReadingFraction.value = update.position.fraction
    props.reading.record(update)
  }

  function updateImportField(field: keyof SourceInput, value: string) {
    if (field === 'format') {
      importer.form.format = value === 'plain' ? 'plain' : 'markdown'
      return
    }
    importer.form[field] = value
  }

  function handleImported(ids: readonly string[]) {
    queue.resetFilters()
    queue.view.value = 'all'
    queue.page.value = 0
    selectedId.value = ids[0] ?? ''
    if (mobile.isMobile.value && ids[0]) mobile.mobileReaderOpen.value = true
  }

  const studying = computed(() => Boolean(source.value && !readerState.error.value))
  const locked = computed(
    () =>
      props.busy ||
      rounds.moving.value ||
      rounds.arranging.value ||
      readerState.loading.value ||
      rounds.undoing.value ||
      (!!source.value &&
        !editingContent.value &&
        !readerState.error.value &&
        !mobile.mobileListHidden.value &&
        !readerReady.value),
  )

  return {
    knowledge,
    wikiTarget,
    scheduling,
    today,
    section,
    collecting,
    editingContent,
    readerReady,
    inboxCount,
    panels,
    organizationView,
    contextOpen,
    queue,
    selectedId,
    source,
    readerState,
    mobile,
    rounds,
    canLocateExcerpt,
    records,
    importer,
    readingError,
    pendingReading,
    hasChildExcerpts,
    readerActions,
    studying,
    locked,
    changeSection,
    openCollection,
    collected,
    filed,
    openWiki,
    addAnnotation,
    beginEdit,
    searchSettings,
    remember,
    onReaderPosition,
    updateImportField,
    handleImported,
  }
}
