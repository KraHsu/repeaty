import { nextTick, ref, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue'
import type { MaterialSearchHit } from '@repeaty/plugin-api'
import type { DisplayMessage } from '../../i18n'
import type { Library } from '../../core/model'
import type { MaterialLocator } from '../../core/material-data'
import {
  characterBoundary,
  type SaveSourceExcerptInput,
  type Source,
  type SourceDetailsUpdate,
  type SourceExcerpt,
} from '../../core/source-data'
import { sourceExcerpt } from '../../core/sources'
import type { SavedExcerpt } from '../../core/source-navigation'
import type { SourceQueueView } from '../../core/source-queue'
import type { ReadingRound } from '../../core/reading-round'
import type { ReadingProgress } from '../../composables/useReadingProgress'
import { useOptionalNotifications } from '../../notifications'
import { SOURCE_PAGE_SIZE } from './constants'
import type { ReaderHandle } from './useReadingRoundActions'

export interface UseSourceRecordActionsOptions {
  library: () => Library
  scope: () => string
  busy: () => boolean
  reading: ReadingProgress
  source: ComputedRef<Source | undefined>
  selectedId: Ref<string>
  text: Ref<string>
  excerpt: Ref<SourceExcerpt | undefined>
  loading: Ref<boolean>
  error: Ref<DisplayMessage>
  inRound: ComputedRef<boolean>
  round: ShallowRef<ReadingRound | undefined>
  isMobile: ComputedRef<boolean>
  mobileReaderOpen: Ref<boolean>
  editingContent: Ref<boolean>
  moving: Ref<boolean>
  arranging: Ref<boolean>
  canLocateExcerpt: ComputedRef<boolean>
  savedExcerpts: ComputedRef<SavedExcerpt[]>
  filteredSources: ComputedRef<Source[]>
  view: Ref<SourceQueueView>
  page: Ref<number>
  viewingExcerptId: Ref<string>
  navigationError: Ref<DisplayMessage>
  isAlive: () => boolean
  isReaderReady: () => boolean
  getReader: () => ReaderHandle | undefined
  waitForLoad: () => Promise<void>
  flushEditor: () => Promise<boolean>
  savePosition: () => Promise<boolean>
  resetFilters: () => void
  updateDetails: (update: SourceDetailsUpdate) => Promise<boolean>
  saveExcerpt: (input: SaveSourceExcerptInput) => Promise<boolean>
  removeSource: (id: string, scope: string) => Promise<boolean>
  clearNotice: () => void
  onCreateExcerpt: (excerpt: SourceExcerpt, format: 'plain' | 'markdown') => void
}

export function useSourceRecordActions(options: UseSourceRecordActionsOptions) {
  const {
    library,
    scope,
    busy,
    reading,
    source,
    selectedId,
    text,
    excerpt,
    loading,
    error,
    inRound,
    round,
    isMobile,
    mobileReaderOpen,
    editingContent,
    moving,
    arranging,
    canLocateExcerpt,
    savedExcerpts,
    filteredSources,
    view,
    page,
    viewingExcerptId,
    navigationError,
    isAlive,
    isReaderReady,
    getReader,
    waitForLoad,
    flushEditor,
    savePosition,
    resetFilters,
    updateDetails,
    saveExcerpt: saveExcerptProp,
    removeSource,
    clearNotice,
    onCreateExcerpt,
  } = options

  const notifications = useOptionalNotifications()
  const detailsDraft = ref<Omit<SourceDetailsUpdate, 'position'>>()
  const savingDetails = ref(false)
  const excerptDraft = shallowRef<{ input: SaveSourceExcerptInput; token?: number }>()
  const excerptTitle = ref('')
  const savingExcerpt = ref(false)
  const deleting = ref(false)

  let navigationGeneration = 0

  watch(detailsDraft, (next) => {
    if (!next) notifications?.dismissNotificationContext('source-details')
  })
  watch(excerptDraft, (next) => {
    if (!next) notifications?.dismissNotificationContext('source-excerpt')
  })

  function bumpNavigationGeneration() {
    navigationGeneration++
  }

  function openExcerpt() {
    if (!source.value || !excerpt.value || busy()) return
    clearNotice()
    const current = source.value
    const selected = excerpt.value
    const title = selected.quote.replace(/\s+/gu, ' ').trim()
    excerptTitle.value = title.slice(0, characterBoundary(title, 160))
    excerptDraft.value = {
      input: {
        title: excerptTitle.value,
        excerpt: { ...selected },
        mediaId: current.mediaId,
        scope: scope(),
        position: isReaderReady() ? getReader()?.capture().position : undefined,
      },
      token: reading.pending.get(current.id)?.token,
    }
  }

  async function saveExcerpt() {
    const draft = excerptDraft.value
    if (!draft || busy() || savingExcerpt.value) return
    savingExcerpt.value = true
    try {
      if (!(await saveExcerptProp({ ...draft.input, title: excerptTitle.value }))) return
      if (!isAlive() || scope() !== draft.input.scope || excerptDraft.value !== draft) return
      reading.acknowledge(draft.input.excerpt.sourceId, draft.token)
      excerptDraft.value = undefined
      if (!inRound.value) {
        resetFilters()
        view.value = 'ready'
        const child = library().sources.at(-1)
        selectedId.value = child?.id ?? ''
        const index = filteredSources.value.findIndex((entry) => entry.id === child?.id)
        page.value = Math.max(0, Math.floor(index / SOURCE_PAGE_SIZE))
      }
    } finally {
      savingExcerpt.value = false
    }
  }

  function createFromWholeExcerpt() {
    if (!source.value || source.value.kind !== 'excerpt' || !text.value || busy()) return
    onCreateExcerpt(
      sourceExcerpt(source.value, text.value, 0, text.value.length),
      source.value.format,
    )
  }

  async function openSource(id: string) {
    if (id === selectedId.value) {
      if (isMobile.value) mobileReaderOpen.value = true
      return true
    }
    const generation = ++navigationGeneration
    const activeScope = scope()
    if (!(await flushEditor())) return false
    if (
      !isAlive() ||
      generation !== navigationGeneration ||
      scope() !== activeScope ||
      !library().sources.some((item) => item.id === id)
    )
      return false
    editingContent.value = false
    selectedId.value = id
    if (isMobile.value) mobileReaderOpen.value = true
    const entry = library().sources.find((item) => item.id === id)
    if (entry?.reading)
      reading.record(
        { sourceId: id, mediaId: entry.mediaId, scope: activeScope, position: entry.reading },
        true,
      )
    return true
  }

  async function resume(id: string) {
    const activeScope = scope()
    if (!(await openSource(id))) return
    await nextTick()
    await waitForLoad()
    await nextTick()
    if (activeScope === scope() && source.value?.id === id) await getReader()?.resume()
  }

  async function openSearchResult(hit: MaterialSearchHit) {
    const entry = library().sources.find(
      (item) => item.id === hit.sourceId && item.mediaId === hit.versionId,
    )
    if (!entry || busy() || inRound.value) return
    const activeScope = scope()
    resetFilters()
    view.value = 'all'
    page.value = Math.max(
      0,
      Math.floor(
        filteredSources.value.findIndex((item) => item.id === hit.sourceId) / SOURCE_PAGE_SIZE,
      ),
    )
    if (!(await openSource(entry.id))) return
    await nextTick()
    await waitForLoad()
    await nextTick()
    if (
      !isAlive() ||
      activeScope !== scope() ||
      source.value?.id !== hit.sourceId ||
      source.value.mediaId !== hit.versionId
    )
      return
    if (hit.locator?.kind === 'text') {
      try {
        await getReader()?.locate({
          sourceId: hit.sourceId,
          mediaId: hit.versionId,
          start: hit.locator.start,
          end: hit.locator.end,
          locator: hit.locator,
        })
      } catch (issue) {
        if (isAlive() && activeScope === scope()) navigationError.value = issue as Error
      }
    }
  }

  async function openDocumentSource(id: string, locator?: MaterialLocator) {
    if (busy() || inRound.value) return
    const entry = library().sources.find((item) => item.id === id)
    if (!entry || (locator && (locator.sourceId !== id || locator.versionId !== entry.mediaId)))
      return
    const activeScope = scope()
    if (!(await openSource(id))) return
    if (!locator) return
    await nextTick()
    await waitForLoad()
    await nextTick()
    if (
      !isAlive() ||
      activeScope !== scope() ||
      source.value?.id !== id ||
      source.value.mediaId !== locator.versionId
    )
      return
    const start =
      locator.kind === 'text' || locator.kind === 'epub' || locator.kind === 'formula'
        ? (locator.start ?? 0)
        : 0
    const end =
      locator.kind === 'text' || locator.kind === 'epub' || locator.kind === 'formula'
        ? (locator.end ?? Math.min(text.value.length, start + 1))
        : Math.min(text.value.length, 1)
    try {
      await getReader()?.locate({ sourceId: id, mediaId: locator.versionId, start, end, locator })
    } catch (issue) {
      if (isAlive() && activeScope === scope()) navigationError.value = issue as Error
    }
  }

  async function locateExcerpt(id: string) {
    const entry = savedExcerpts.value.find((item) => item.source.id === id)
    if (!entry || !canLocateExcerpt.value) return
    clearNotice()
    navigationError.value = ''
    moving.value = true
    try {
      await getReader()?.locate(entry.origin)
    } catch (issue) {
      if (isAlive()) navigationError.value = issue as Error
    } finally {
      moving.value = false
    }
  }

  async function openExcerptSource(id: string) {
    const entry = savedExcerpts.value.find((item) => item.source.id === id)
    const parent = source.value
    const activeScope = scope()
    if (!entry || !parent || busy() || moving.value || arranging.value) return
    clearNotice()
    navigationError.value = ''
    if (inRound.value) {
      viewingExcerptId.value = id
      return
    }
    moving.value = true
    const current = () =>
      isAlive() &&
      scope() === activeScope &&
      !round.value &&
      source.value?.id === parent.id &&
      source.value.mediaId === parent.mediaId &&
      savedExcerpts.value.some(
        (candidate) =>
          candidate.source.id === id && candidate.source.mediaId === entry.source.mediaId,
      )
    try {
      if (!loading.value && !error.value && isReaderReady() && !(await savePosition())) return
      if (!current()) return
      view.value = 'all'
      resetFilters()
      await nextTick()
      if (!current()) return
      await resume(id)
      if (isAlive() && scope() === activeScope && selectedId.value === id) {
        const index = filteredSources.value.findIndex((item) => item.id === id)
        page.value = Math.max(0, Math.floor(index / SOURCE_PAGE_SIZE))
      }
    } finally {
      moving.value = false
    }
  }

  function openDetails() {
    const current = source.value
    if (
      !current ||
      busy() ||
      moving.value ||
      arranging.value ||
      savingDetails.value ||
      editingContent.value
    )
      return
    clearNotice()
    detailsDraft.value = {
      sourceId: current.id,
      mediaId: current.mediaId,
      scope: scope(),
      before: { title: current.title, url: current.url },
      details: { title: current.title, url: current.url },
    }
  }

  async function saveDetails() {
    const draft = detailsDraft.value
    if (!draft || busy() || savingDetails.value) return
    const current = source.value
    const pending = reading.pending.get(draft.sourceId)
    const position =
      current?.id === draft.sourceId &&
      current.mediaId === draft.mediaId &&
      !loading.value &&
      !error.value &&
      isReaderReady()
        ? getReader()?.capture().position
        : pending?.update.mediaId === draft.mediaId
          ? pending.update.position
          : undefined
    savingDetails.value = true
    clearNotice()
    try {
      const saved = await updateDetails({
        ...draft,
        before: { ...draft.before },
        details: { ...draft.details },
        position,
      })
      if (saved && isAlive() && scope() === draft.scope && detailsDraft.value === draft) {
        reading.acknowledge(draft.sourceId, pending?.token)
        detailsDraft.value = undefined
      }
    } finally {
      savingDetails.value = false
    }
  }

  function openDelete() {
    clearNotice()
    deleting.value = true
  }

  async function remove() {
    const current = source.value
    const activeScope = scope()
    if (
      !(await flushEditor()) ||
      !isAlive() ||
      scope() !== activeScope ||
      current?.id !== source.value?.id
    )
      return
    if (
      current &&
      (await removeSource(current.id, activeScope)) &&
      isAlive() &&
      scope() === activeScope
    ) {
      deleting.value = false
      editingContent.value = false
    }
  }

  return {
    detailsDraft,
    savingDetails,
    excerptDraft,
    excerptTitle,
    savingExcerpt,
    deleting,
    bumpNavigationGeneration,
    openExcerpt,
    saveExcerpt,
    createFromWholeExcerpt,
    openSource,
    resume,
    openSearchResult,
    openDocumentSource,
    locateExcerpt,
    openExcerptSource,
    openDetails,
    saveDetails,
    openDelete,
    remove,
  }
}
