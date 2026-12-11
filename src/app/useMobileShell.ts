import { computed, getCurrentScope, onScopeDispose, readonly, shallowRef, watch } from 'vue'

export const MOBILE_SHELL_MEDIA_QUERY = '(max-width: 720px)'

export interface UseMobileShellOptions {
  desktop: boolean
  query?: string
}

/** Tracks whether the non-desktop Direction B mobile shell is active (<= 720px). */
export function useMobileShell({
  desktop,
  query = MOBILE_SHELL_MEDIA_QUERY,
}: UseMobileShellOptions) {
  const matches = shallowRef(false)
  const pageGridOpen = shallowRef(false)

  if (!desktop && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const media = window.matchMedia(query)
    matches.value = media.matches
    const handleChange = (event: MediaQueryListEvent) => {
      matches.value = event.matches
    }
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', handleChange)
      if (getCurrentScope()) {
        onScopeDispose(() => {
          media.removeEventListener('change', handleChange)
        })
      }
    }
  }

  const isMobileShell = computed(() => !desktop && matches.value)

  watch(isMobileShell, (active) => {
    if (!active) pageGridOpen.value = false
  })

  function openPageGrid() {
    if (isMobileShell.value) pageGridOpen.value = true
  }

  function closePageGrid() {
    pageGridOpen.value = false
  }

  function togglePageGrid() {
    if (!isMobileShell.value) return
    pageGridOpen.value = !pageGridOpen.value
  }

  return {
    isMobileShell,
    pageGridOpen: readonly(pageGridOpen),
    openPageGrid,
    closePageGrid,
    togglePageGrid,
  }
}
