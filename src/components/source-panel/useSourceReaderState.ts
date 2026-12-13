import { computed, onUnmounted, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { createExportFile } from '@repeaty-platform'
import type { DisplayMessage } from '../../i18n'
import type { Library } from '../../core/model'
import type { MaterialLocator } from '../../core/material-data'
import {
  referencedSource,
  sourceAtVersion,
  type Source,
  type SourceExcerpt,
} from '../../core/source-data'
import { sourceExcerpt } from '../../core/sources'
import { sourceContextPath } from '../../core/source-tree'
import { excerptsForSource, matchingExcerpts } from '../../core/source-navigation'
import { sourceProgressPercent } from './constants'

export interface UseSourceReaderStateOptions {
  library: () => Library
  scope: () => string
  source: ComputedRef<Source | undefined>
  selectedId: Ref<string>
  isAlive: () => boolean
  read: (id: string, signal?: AbortSignal, mediaId?: string) => Promise<string>
}

export function useSourceReaderState({
  library,
  scope,
  source,
  selectedId,
  isAlive,
  read,
}: UseSourceReaderStateOptions) {
  const text = ref('')
  const error = ref<DisplayMessage>('')
  const loading = ref(false)
  const excerpt = ref<SourceExcerpt>()
  const navigationError = ref<DisplayMessage>('')
  const originOpen = ref(false)
  const versionsOpen = ref(false)
  const viewingExcerptId = ref('')
  const ancestrySource = shallowRef<Source>()
  const exporting = ref(false)
  const liveReadingFraction = ref<number | null>(null)

  let controller: AbortController | undefined
  let readingLoad: Promise<void> = Promise.resolve()

  const editableText = computed(
    () =>
      !!source.value &&
      (!source.value.document ||
        ['markdown', 'md', 'plain', 'text', 'txt'].includes(source.value.document.format)),
  )

  const linked = computed(() =>
    library().notes.filter((note) => note.excerpt?.sourceId === selectedId.value),
  )

  const original = computed(() => {
    const entry = library().sources.find((item) => item.id === source.value?.origin?.sourceId)
    return entry && source.value?.origin ? referencedSource(entry, source.value.origin) : undefined
  })

  const savedExcerpts = computed(() => excerptsForSource(library(), selectedId.value))
  const duplicates = computed(() => matchingExcerpts(savedExcerpts.value, excerpt.value))

  const viewedExcerpt = computed(
    () => savedExcerpts.value.find((entry) => entry.source.id === viewingExcerptId.value)?.source,
  )

  const ancestry = computed(() =>
    source.value ? sourceContextPath(library().sources, source.value).reverse() : [],
  )

  const viewedSelection = computed<SourceExcerpt | undefined>(() => {
    const child = viewedExcerpt.value
    if (!child?.origin || child.derived || loading.value || error.value || !text.value)
      return undefined
    return {
      sourceId: child.id,
      mediaId: child.mediaId,
      start: 0,
      end: child.characters,
      quote: text.value.slice(child.origin.start, child.origin.end),
    }
  })

  const readingPercent = computed(() => {
    const current = source.value
    if (!current) return 0
    if (
      liveReadingFraction.value !== null &&
      Number.isFinite(liveReadingFraction.value) &&
      liveReadingFraction.value >= 0
    ) {
      return Math.max(0, Math.min(100, Math.round(liveReadingFraction.value * 100)))
    }
    const offset = current.reading?.offset ?? 0
    const length = text.value.length || current.characters
    if (offset > 0 && length > 0) {
      return Math.max(0, Math.min(100, Math.round((offset / length) * 100)))
    }
    return sourceProgressPercent(current)
  })

  function openVersion(mediaId: string) {
    if (source.value) ancestrySource.value = sourceAtVersion(source.value, mediaId)
    versionsOpen.value = false
  }

  function load() {
    readingLoad = readSelected()
    return readingLoad
  }

  function waitForLoad() {
    return readingLoad
  }

  async function readSelected() {
    controller?.abort()
    const current = new AbortController()
    controller = current
    text.value = ''
    originOpen.value = false
    viewingExcerptId.value = ''
    ancestrySource.value = undefined
    navigationError.value = ''
    excerpt.value = undefined
    error.value = ''
    if (!source.value) {
      loading.value = false
      return
    }
    loading.value = true
    const id = source.value.id
    const mediaId = source.value.mediaId
    const activeScope = scope()
    try {
      const result = await read(id, current.signal, mediaId)
      if (
        isAlive() &&
        controller === current &&
        !current.signal.aborted &&
        scope() === activeScope &&
        source.value?.id === id &&
        source.value.mediaId === mediaId
      ) {
        text.value = result
      }
    } catch (issue) {
      if (!current.signal.aborted) error.value = issue as Error
    } finally {
      if (controller === current) loading.value = false
    }
  }

  function select(sourceId: string, start: number, end: number, locator?: MaterialLocator) {
    if (!source.value || source.value.id !== sourceId) return
    try {
      excerpt.value = sourceExcerpt(source.value, text.value, start, end)
      if (locator) excerpt.value.locator = locator
    } catch {
      excerpt.value = undefined
    }
  }

  async function download() {
    if (!source.value || loading.value || exporting.value || error.value) return
    const current = source.value
    const body = text.value
    const activeScope = scope()
    const stillCurrent = () =>
      isAlive() &&
      scope() === activeScope &&
      source.value?.id === current.id &&
      source.value?.mediaId === current.mediaId
    const filename = `repeaty-source-${current.id}.${current.format === 'markdown' ? 'md' : 'txt'}`
    exporting.value = true
    let writable: WritableStream<Uint8Array> | undefined
    try {
      const blob = new Blob([body], {
        type: current.format === 'markdown' ? 'text/markdown' : 'text/plain',
      })
      if (createExportFile) {
        writable = await createExportFile(filename)
        if (!stillCurrent()) {
          await writable.abort().catch(() => {})
          writable = undefined
          return
        }
        await blob.stream().pipeTo(writable)
      } else {
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = filename
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (issue) {
      await writable?.abort().catch(() => {})
      if (stillCurrent() && !(issue instanceof DOMException && issue.name === 'AbortError'))
        error.value = issue as Error
    } finally {
      if (isAlive() && scope() === activeScope) exporting.value = false
    }
  }

  watch([() => source.value?.id, () => source.value?.mediaId, scope], load, {
    immediate: true,
  })

  onUnmounted(() => {
    controller?.abort()
  })

  return {
    text,
    error,
    loading,
    excerpt,
    navigationError,
    originOpen,
    versionsOpen,
    viewingExcerptId,
    ancestrySource,
    exporting,
    liveReadingFraction,
    editableText,
    linked,
    original,
    savedExcerpts,
    duplicates,
    viewedExcerpt,
    ancestry,
    viewedSelection,
    readingPercent,
    openVersion,
    load,
    waitForLoad,
    select,
    download,
  }
}
