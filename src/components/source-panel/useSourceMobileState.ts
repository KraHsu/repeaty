import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { desktopEdition } from '../../edition'
import type { Source, SourceExcerpt } from '../../core/source-data'

export interface UseSourceMobileStateOptions {
  scope: () => string
  busy: () => boolean
  session: () => { sourceId: string; mediaId: string } | undefined
  section: Ref<'library' | 'inbox' | 'connections'>
  source: ComputedRef<Source | undefined>
  isInRound: () => boolean
  hasRound: () => boolean
  isMoving: () => boolean
  isArranging: () => boolean
  contextOpen: Ref<boolean>
  getExcerpt: () => SourceExcerpt | undefined
  isAlive: () => boolean
  isReaderReady: () => boolean
  finishSession: () => Promise<void>
  stopRound: () => Promise<boolean>
  flushEditor: () => Promise<boolean>
  savePosition: () => Promise<boolean>
  openExcerpt: () => void
  scrollContextIntoView: () => void
}

export function useSourceMobileState(options: UseSourceMobileStateOptions) {
  const {
    scope,
    busy,
    session,
    section,
    source,
    isInRound,
    hasRound,
    isMoving,
    isArranging,
    contextOpen,
    getExcerpt,
    isAlive,
    isReaderReady,
    finishSession,
    stopRound,
    flushEditor,
    savePosition,
    openExcerpt,
    scrollContextIntoView,
  } = options

  const narrowViewport = useMediaQuery('(max-width: 720px)')
  const wideViewport = useMediaQuery('(min-width: 721px)')
  const isMobile = computed(() => !desktopEdition && narrowViewport.value && !wideViewport.value)
  const mobileReaderOpen = ref(Boolean(session()))
  const mobileActionsOpen = ref(false)

  const mobileReaderActive = computed(
    () =>
      isMobile.value &&
      section.value === 'library' &&
      (isInRound() || (mobileReaderOpen.value && !!source.value)),
  )
  const mobileListHidden = computed(() => isMobile.value && !mobileReaderActive.value)

  watch(
    isMobile,
    (mobile, wasMobile) => {
      if (!mobile) {
        mobileActionsOpen.value = false
        return
      }
      if (wasMobile === false && source.value && section.value === 'library') {
        mobileReaderOpen.value = true
      }
    },
    { flush: 'sync' },
  )

  watch(
    scope,
    () => {
      mobileReaderOpen.value = Boolean(session())
      mobileActionsOpen.value = false
    },
    { flush: 'sync' },
  )

  watch(session, (activeSession) => {
    if (activeSession && isMobile.value) mobileReaderOpen.value = true
  })

  watch([() => source.value?.id, () => source.value?.mediaId], ([id]) => {
    if (!id) {
      mobileReaderOpen.value = false
      mobileActionsOpen.value = false
    }
  })

  async function closeMobileReader() {
    if (busy() || isMoving() || isArranging()) return
    const activeScope = scope()
    if (session()) {
      await finishSession()
      return
    }
    if (hasRound()) {
      if (!(await stopRound())) return
      if (!isAlive() || activeScope !== scope()) return
      mobileActionsOpen.value = false
      mobileReaderOpen.value = false
      return
    }
    if (!(await flushEditor()) || (isReaderReady() && !(await savePosition()))) return
    if (!isAlive() || activeScope !== scope()) return
    mobileActionsOpen.value = false
    mobileReaderOpen.value = false
  }

  async function openMobileContext() {
    contextOpen.value = true
    mobileActionsOpen.value = false
    await nextTick()
    scrollContextIntoView()
  }

  function handleMobileExcerpt() {
    if (getExcerpt()) {
      openExcerpt()
      return
    }
    void openMobileContext()
  }

  return {
    isMobile,
    mobileReaderOpen,
    mobileActionsOpen,
    mobileReaderActive,
    mobileListHidden,
    closeMobileReader,
    openMobileContext,
    handleMobileExcerpt,
  }
}
