import { onScopeDispose } from 'vue'

export const SCROLLBAR_ACTIVE_ATTR = 'data-scrolling'
export const DEFAULT_SCROLLBAR_HIDE_DELAY_MS = 1000

function resolveScrollElements(target: EventTarget | null, doc: Document): Element[] {
  if (target === doc || target === doc.defaultView) {
    // Blink's root viewport scrollbar resolves custom properties from both <html>
    // and <body>; mark every root scrolling target so live wheel scrolling repaints.
    const roots = new Set<Element>()
    if (doc.documentElement) roots.add(doc.documentElement)
    if (doc.body) roots.add(doc.body)
    if (doc.scrollingElement) roots.add(doc.scrollingElement)
    return [...roots]
  }
  if (
    target &&
    typeof target === 'object' &&
    'setAttribute' in target &&
    'removeAttribute' in target
  ) {
    return [target as Element]
  }
  return []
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
    for (const element of resolveScrollElements(event.target, targetWindow.document)) {
      markScrolling(element)
    }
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
