import { onScopeDispose } from 'vue'

export const SCROLLBAR_ACTIVE_ATTR = 'data-scrolling'
export const DEFAULT_SCROLLBAR_HIDE_DELAY_MS = 1000

function resolveScrollElement(target: EventTarget | null, doc: Document): Element | null {
  if (target === doc || target === doc.defaultView) {
    return doc.scrollingElement ?? doc.documentElement
  }
  if (
    target &&
    typeof target === 'object' &&
    'setAttribute' in target &&
    'removeAttribute' in target
  ) {
    return target as Element
  }
  return null
}

/**
 * Reveals trackless macOS-style scrollbar thumbs only while an element is
 * actively scrolling, then hides them again after a brief idle pause.
 */
export function installAutoHideScrollbars(
  targetWindow: Window = window,
  hideDelayMs: number = DEFAULT_SCROLLBAR_HIDE_DELAY_MS,
): () => void {
  const timers = new Map<Element, number>()

  function markScrolling(element: Element) {
    if (!element.hasAttribute(SCROLLBAR_ACTIVE_ATTR)) {
      element.setAttribute(SCROLLBAR_ACTIVE_ATTR, '')
    }
    const existing = timers.get(element)
    if (existing !== undefined) targetWindow.clearTimeout(existing)
    const timer = targetWindow.setTimeout(() => {
      timers.delete(element)
      element.removeAttribute(SCROLLBAR_ACTIVE_ATTR)
    }, hideDelayMs)
    timers.set(element, timer)
  }

  function onScroll(event: Event) {
    const element = resolveScrollElement(event.target, targetWindow.document)
    if (element) markScrolling(element)
  }

  targetWindow.addEventListener('scroll', onScroll, { capture: true, passive: true })

  return () => {
    targetWindow.removeEventListener('scroll', onScroll, { capture: true })
    for (const [element, timer] of timers) {
      targetWindow.clearTimeout(timer)
      element.removeAttribute(SCROLLBAR_ACTIVE_ATTR)
    }
    timers.clear()
  }
}

export function useAutoHideScrollbars(hideDelayMs: number = DEFAULT_SCROLLBAR_HIDE_DELAY_MS) {
  if (typeof window === 'undefined') return
  onScopeDispose(installAutoHideScrollbars(window, hideDelayMs))
}
