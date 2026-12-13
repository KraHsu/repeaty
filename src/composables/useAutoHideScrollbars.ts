import { onScopeDispose } from 'vue'

export const DEFAULT_SCROLLBAR_HIDE_DELAY_MS = 900
const FADE_OUT_CLEANUP_MS = 380
const EDGE_REVEAL_PX = 14
const MIN_THUMB_PX = 32
const TRACK_INSET_PX = 4
const TEXTAREA_BOTTOM_INSET_PX = 16
const EDGE_OFFSET_PX = 2

interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

interface OverlayEntry {
  element: Element
  vThumb?: HTMLDivElement
  hThumb?: HTMLDivElement
  vTrackLen: number
  vThumbLen: number
  hTrackLen: number
  hThumbLen: number
  hideTimer?: number
  removeTimer?: number
  hovered: boolean
  dragging: 'v' | 'h' | null
}

function isRootElement(el: Element, doc: Document): boolean {
  return el === doc.documentElement || el === doc.body || el === doc.scrollingElement
}

function resolveScrollElement(target: EventTarget | null, doc: Document): Element | null {
  if (target === doc || target === doc.defaultView) {
    return doc.scrollingElement ?? doc.documentElement
  }
  if (target && typeof target === 'object' && 'getBoundingClientRect' in target) {
    return target as Element
  }
  return null
}

function isHiddenScrollbar(el: Element): boolean {
  return el.hasAttribute('data-no-scrollbar') || el.classList.contains('log-channel-tabs')
}

function overflowAxes(el: Element, doc: Document, win: Window): { v: boolean; h: boolean } {
  if (isHiddenScrollbar(el)) return { v: false, h: false }
  const maybeV = el.scrollHeight > el.clientHeight + 1
  const maybeH = el.scrollWidth > el.clientWidth + 1
  if (!maybeV && !maybeH) return { v: false, h: false }
  const style = win.getComputedStyle(el)
  if (isRootElement(el, doc)) {
    return {
      v: maybeV && style.overflowY !== 'hidden' && style.overflowY !== 'clip',
      h: maybeH && style.overflowX !== 'hidden' && style.overflowX !== 'clip',
    }
  }
  return {
    v:
      maybeV &&
      (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay'),
    h:
      maybeH &&
      (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'overlay'),
  }
}

function hasVerticalOverflow(el: Element, doc: Document, win: Window): boolean {
  return overflowAxes(el, doc, win).v
}

function hasHorizontalOverflow(el: Element, doc: Document, win: Window): boolean {
  return overflowAxes(el, doc, win).h
}

function innerBox(el: Element): Bounds {
  const rect = el.getBoundingClientRect()
  const left = rect.left + el.clientLeft
  const top = rect.top + el.clientTop
  const width = el.clientWidth || rect.width
  const height = el.clientHeight || rect.height
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
  }
}

function visibleBounds(el: Element, doc: Document, win: Window): Bounds | null {
  let bounds: Bounds
  if (isRootElement(el, doc)) {
    bounds = { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }
  } else {
    bounds = innerBox(el)
    let parent = el.parentElement
    while (parent && parent !== doc.documentElement) {
      const style = win.getComputedStyle(parent)
      if (
        style.display !== 'contents' &&
        (style.overflowY !== 'visible' || style.overflowX !== 'visible')
      ) {
        const pb = innerBox(parent)
        bounds = {
          left: Math.max(bounds.left, pb.left),
          top: Math.max(bounds.top, pb.top),
          right: Math.min(bounds.right, pb.right),
          bottom: Math.min(bounds.bottom, pb.bottom),
        }
      }
      parent = parent.parentElement
    }
    bounds = {
      left: Math.max(bounds.left, 0),
      top: Math.max(bounds.top, 0),
      right: Math.min(bounds.right, win.innerWidth),
      bottom: Math.min(bounds.bottom, win.innerHeight),
    }
  }
  if (bounds.right - bounds.left < 16 || bounds.bottom - bounds.top < 16) return null
  return bounds
}

/**
 * Renders zero-layout-footprint macOS-style overlay scrollbar thumbs above
 * native scrolling containers:
 * - 0px horizontal/vertical content compression (native scrollbars hidden when
 *   forced-colors is inactive; native scrollbars stay active in high contrast).
 * - Smooth opacity fade-in while scrolling or hovering the container edge, and
 *   smooth fade-out after an idle pause.
 * - Full pointer drag-to-scroll support on vertical and horizontal thumbs.
 */
export function installAutoHideScrollbars(
  targetWindow: Window = window,
  hideDelayMs: number = DEFAULT_SCROLLBAR_HIDE_DELAY_MS,
): () => void {
  const doc = targetWindow.document
  const entries = new Map<Element, OverlayEntry>()
  const scrollableCache = new WeakMap<
    Element,
    { epoch: number; at: number; items: { el: Element; v: boolean; h: boolean }[] }
  >()
  let layoutEpoch = 0
  let root: HTMLDivElement | null = null
  let edgeHoveredElement: Element | null = null
  let edgeHoveredAxis: 'v' | 'h' | null = null
  let hoverFrame = 0
  let pendingPointer: { x: number; y: number; target: EventTarget | null } | null = null
  let activeDrag: {
    entry: OverlayEntry
    axis: 'v' | 'h'
    startPointer: number
    startScroll: number
    maxScroll: number
    travel: number
    pointerId: number
    thumb: HTMLDivElement
  } | null = null

  function ensureRoot(): HTMLDivElement | null {
    if (root && root.isConnected) return root
    if (!doc.body) return null
    const container = doc.createElement('div')
    container.className = 'mac-scrollbar-root'
    container.setAttribute('aria-hidden', 'true')
    doc.body.append(container)
    root = container
    return container
  }

  function createThumb(entry: OverlayEntry, axis: 'v' | 'h'): HTMLDivElement | null {
    const container = ensureRoot()
    if (!container) return null
    const thumb = doc.createElement('div')
    thumb.className = `mac-scrollbar-thumb ${axis === 'v' ? 'is-vertical' : 'is-horizontal'}`
    thumb.setAttribute('data-axis', axis)
    thumb.addEventListener('pointerenter', () => {
      entry.hovered = true
      thumb.classList.add('is-hovered')
      showEntry(entry)
    })
    thumb.addEventListener('pointerleave', () => {
      entry.hovered = false
      thumb.classList.remove('is-hovered')
      if (!entry.dragging) scheduleHide(entry, Math.min(hideDelayMs, 450))
    })
    thumb.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      const el = entry.element
      const isV = axis === 'v'
      const maxScroll = isV ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
      if (maxScroll <= 0) return
      const trackLen = isV ? entry.vTrackLen : entry.hTrackLen
      const thumbLen = isV ? entry.vThumbLen : entry.hThumbLen
      const travel = Math.max(1, trackLen - thumbLen)
      entry.dragging = axis
      thumb.classList.add('is-dragging')
      thumb.setPointerCapture?.(event.pointerId)
      clearTimers(entry)
      activeDrag = {
        entry,
        axis,
        startPointer: isV ? event.clientY : event.clientX,
        startScroll: isV ? el.scrollTop : el.scrollLeft,
        maxScroll,
        travel,
        pointerId: event.pointerId,
        thumb,
      }
    })
    container.append(thumb)
    return thumb
  }

  function clearTimers(entry: OverlayEntry) {
    if (entry.hideTimer !== undefined) {
      targetWindow.clearTimeout(entry.hideTimer)
      entry.hideTimer = undefined
    }
    if (entry.removeTimer !== undefined) {
      targetWindow.clearTimeout(entry.removeTimer)
      entry.removeTimer = undefined
    }
  }

  function destroyEntry(entry: OverlayEntry) {
    if (activeDrag?.entry === entry) {
      const { thumb, pointerId } = activeDrag
      activeDrag = null
      entry.dragging = null
      thumb.classList.remove('is-dragging')
      try {
        thumb.releasePointerCapture?.(pointerId)
      } catch {
        // Ignore if capture was already released.
      }
    }
    if (edgeHoveredElement === entry.element) {
      edgeHoveredElement = null
      edgeHoveredAxis = null
    }
    clearTimers(entry)
    entry.vThumb?.remove()
    entry.hThumb?.remove()
    entries.delete(entry.element)
  }

  function scheduleHide(entry: OverlayEntry, delay = hideDelayMs) {
    clearTimers(entry)
    if (entry.hovered || entry.dragging) return
    entry.hideTimer = targetWindow.setTimeout(() => {
      entry.hideTimer = undefined
      if (entry.hovered || entry.dragging) return
      entry.vThumb?.classList.remove('is-visible', 'is-hovered')
      entry.hThumb?.classList.remove('is-visible', 'is-hovered')
      entry.removeTimer = targetWindow.setTimeout(() => {
        entry.removeTimer = undefined
        if (
          !entry.hovered &&
          !entry.dragging &&
          !entry.vThumb?.classList.contains('is-visible') &&
          !entry.hThumb?.classList.contains('is-visible')
        ) {
          destroyEntry(entry)
        }
      }, FADE_OUT_CLEANUP_MS)
    }, delay)
  }

  function positionEntry(entry: OverlayEntry): boolean {
    const el = entry.element
    if (!el.isConnected) {
      destroyEntry(entry)
      return false
    }
    const bounds = visibleBounds(el, doc, targetWindow)
    if (!bounds) {
      entry.vThumb?.classList.remove('is-visible')
      entry.hThumb?.classList.remove('is-visible')
      return false
    }

    const inModal =
      !isRootElement(el, doc) && Boolean(el.closest('[data-app-modal-content], [role="dialog"]'))
    let anyActive = false

    const showV = hasVerticalOverflow(el, doc, targetWindow)
    const showH = hasHorizontalOverflow(el, doc, targetWindow)

    if (showV) {
      const bottomInset =
        el.tagName === 'TEXTAREA' ? TEXTAREA_BOTTOM_INSET_PX : showH ? 12 : TRACK_INSET_PX
      const trackLen = Math.max(0, bounds.bottom - bounds.top - TRACK_INSET_PX - bottomInset)
      if (trackLen > 12) {
        let newlyCreated = false
        if (!entry.vThumb) {
          entry.vThumb = createThumb(entry, 'v') ?? undefined
          newlyCreated = Boolean(entry.vThumb)
        }
        if (entry.vThumb) {
          const thumbLen = Math.min(
            trackLen,
            Math.max(MIN_THUMB_PX, Math.round((el.clientHeight / el.scrollHeight) * trackLen)),
          )
          const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight)
          const ratio = Math.min(1, Math.max(0, el.scrollTop / maxScroll))
          const top = bounds.top + TRACK_INSET_PX + ratio * (trackLen - thumbLen)
          const left = bounds.right - 12 - EDGE_OFFSET_PX
          entry.vTrackLen = trackLen
          entry.vThumbLen = thumbLen
          entry.vThumb.classList.toggle('in-modal', inModal)
          entry.vThumb.style.height = `${thumbLen}px`
          entry.vThumb.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`
          if (newlyCreated) void entry.vThumb.offsetWidth
          anyActive = true
        }
      }
    } else if (entry.vThumb) {
      entry.vThumb.classList.remove('is-visible')
    }

    if (showH) {
      const rightInset = showV ? 12 : TRACK_INSET_PX
      const trackLen = Math.max(0, bounds.right - bounds.left - TRACK_INSET_PX - rightInset)
      if (trackLen > 12) {
        let newlyCreated = false
        if (!entry.hThumb) {
          entry.hThumb = createThumb(entry, 'h') ?? undefined
          newlyCreated = Boolean(entry.hThumb)
        }
        if (entry.hThumb) {
          const thumbLen = Math.min(
            trackLen,
            Math.max(MIN_THUMB_PX, Math.round((el.clientWidth / el.scrollWidth) * trackLen)),
          )
          const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth)
          const ratio = Math.min(1, Math.max(0, el.scrollLeft / maxScroll))
          const left = bounds.left + TRACK_INSET_PX + ratio * (trackLen - thumbLen)
          const top = bounds.bottom - 12 - EDGE_OFFSET_PX
          entry.hTrackLen = trackLen
          entry.hThumbLen = thumbLen
          entry.hThumb.classList.toggle('in-modal', inModal)
          entry.hThumb.style.width = `${thumbLen}px`
          entry.hThumb.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`
          if (newlyCreated) void entry.hThumb.offsetWidth
          anyActive = true
        }
      }
    } else if (entry.hThumb) {
      entry.hThumb.classList.remove('is-visible')
    }

    return anyActive
  }

  function showEntry(entry: OverlayEntry, delay = hideDelayMs) {
    clearTimers(entry)
    if (!positionEntry(entry)) return
    if (entry.vThumb && hasVerticalOverflow(entry.element, doc, targetWindow)) {
      entry.vThumb.classList.add('is-visible')
    }
    if (entry.hThumb && hasHorizontalOverflow(entry.element, doc, targetWindow)) {
      entry.hThumb.classList.add('is-visible')
    }
    scheduleHide(entry, delay)
  }

  function getOrCreateEntry(el: Element): OverlayEntry {
    let entry = entries.get(el)
    if (!entry) {
      entry = {
        element: el,
        vTrackLen: 0,
        vThumbLen: 0,
        hTrackLen: 0,
        hThumbLen: 0,
        hovered: false,
        dragging: null,
      }
      entries.set(el, entry)
    }
    return entry
  }

  function onScroll(event: Event) {
    const el = resolveScrollElement(event.target, doc)
    if (el) {
      const axes = overflowAxes(el, doc, targetWindow)
      if (axes.v || axes.h) {
        if (!entries.has(el)) layoutEpoch++
        showEntry(getOrCreateEntry(el))
      }
    }
    // Keep any already-visible nested/outer overlay thumbs aligned during scroll.
    for (const entry of entries.values()) {
      if (entry.element !== el) positionEntry(entry)
    }
  }

  function onResize() {
    layoutEpoch++
    for (const entry of [...entries.values()]) {
      positionEntry(entry)
    }
  }

  function resolveScrollableAncestors(target: Element) {
    const now = targetWindow.performance?.now?.() ?? Date.now()
    const cached = scrollableCache.get(target)
    if (
      cached &&
      cached.epoch === layoutEpoch &&
      now - cached.at < 250 &&
      cached.items.every((item) => item.el.isConnected)
    ) {
      return cached.items
    }
    const items: { el: Element; v: boolean; h: boolean }[] = []
    let node: Element | null = target
    while (node) {
      const axes = overflowAxes(node, doc, targetWindow)
      if (axes.v || axes.h) items.push({ el: node, v: axes.v, h: axes.h })
      node = node.parentElement
    }
    scrollableCache.set(target, { epoch: layoutEpoch, at: now, items })
    return items
  }

  function evaluateEdgeHover() {
    hoverFrame = 0
    if (!pendingPointer || activeDrag) return
    const { x, y, target } = pendingPointer
    pendingPointer = null

    let matched: Element | null = null
    let matchedAxis: 'v' | 'h' | null = null
    const candidates =
      target instanceof Element && target.isConnected ? resolveScrollableAncestors(target) : []
    for (const item of candidates) {
      const node = item.el
      const b = visibleBounds(node, doc, targetWindow)
      if (!b) continue
      if (item.h) {
        const isMathDisplay = node.classList.contains('katex-display')
        if (
          x >= b.left &&
          x <= b.right &&
          (isMathDisplay
            ? y >= b.top && y <= b.bottom
            : y >= b.bottom - EDGE_REVEAL_PX && y <= b.bottom + 2)
        ) {
          matched = node
          matchedAxis = 'h'
          break
        }
      }
      if (item.v) {
        if (x >= b.right - EDGE_REVEAL_PX && x <= b.right + 2 && y >= b.top && y <= b.bottom) {
          matched = node
          matchedAxis = 'v'
          break
        }
      }
    }
    if (!matched) {
      const rootEl = doc.scrollingElement ?? doc.documentElement
      if (rootEl && hasVerticalOverflow(rootEl, doc, targetWindow)) {
        if (x >= targetWindow.innerWidth - EDGE_REVEAL_PX && x <= targetWindow.innerWidth) {
          matched = rootEl
          matchedAxis = 'v'
        }
      }
    }

    if (edgeHoveredElement && (edgeHoveredElement !== matched || edgeHoveredAxis !== matchedAxis)) {
      const prev = entries.get(edgeHoveredElement)
      if (prev && !prev.dragging) {
        prev.hovered = false
        prev.vThumb?.classList.remove('is-hovered')
        prev.hThumb?.classList.remove('is-hovered')
        scheduleHide(prev, Math.min(hideDelayMs, 450))
      }
      edgeHoveredElement = null
      edgeHoveredAxis = null
    }

    if (matched && matchedAxis) {
      edgeHoveredElement = matched
      edgeHoveredAxis = matchedAxis
      const entry = getOrCreateEntry(matched)
      entry.hovered = true
      showEntry(entry)
      if (matchedAxis === 'v') entry.vThumb?.classList.add('is-hovered')
      else entry.hThumb?.classList.add('is-hovered')
    }
  }

  function onPointerMove(event: PointerEvent) {
    if (activeDrag) {
      if (!activeDrag.entry.element.isConnected) {
        destroyEntry(activeDrag.entry)
        return
      }
      const { entry, axis, startPointer, startScroll, maxScroll, travel } = activeDrag
      const delta = (axis === 'v' ? event.clientY : event.clientX) - startPointer
      const nextScroll = Math.min(
        maxScroll,
        Math.max(0, startScroll + (delta / travel) * maxScroll),
      )
      if (axis === 'v') entry.element.scrollTop = nextScroll
      else entry.element.scrollLeft = nextScroll
      positionEntry(entry)
      return
    }
    pendingPointer = { x: event.clientX, y: event.clientY, target: event.target }
    if (!hoverFrame) {
      hoverFrame = targetWindow.requestAnimationFrame(evaluateEdgeHover)
    }
  }

  function endDrag() {
    if (!activeDrag) return
    const { entry, thumb, pointerId } = activeDrag
    activeDrag = null
    entry.dragging = null
    thumb.classList.remove('is-dragging')
    try {
      thumb.releasePointerCapture?.(pointerId)
    } catch {
      // Ignore if capture was already released.
    }
    scheduleHide(entry)
  }

  targetWindow.addEventListener('scroll', onScroll, { capture: true, passive: true })
  targetWindow.addEventListener('resize', onResize, { passive: true })
  targetWindow.addEventListener('pointermove', onPointerMove, { passive: true })
  targetWindow.addEventListener('pointerup', endDrag, { passive: true })
  targetWindow.addEventListener('pointercancel', endDrag, { passive: true })

  return () => {
    if (hoverFrame) targetWindow.cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    pendingPointer = null
    activeDrag = null
    edgeHoveredElement = null
    edgeHoveredAxis = null
    targetWindow.removeEventListener('scroll', onScroll, { capture: true })
    targetWindow.removeEventListener('resize', onResize)
    targetWindow.removeEventListener('pointermove', onPointerMove)
    targetWindow.removeEventListener('pointerup', endDrag)
    targetWindow.removeEventListener('pointercancel', endDrag)
    for (const entry of [...entries.values()]) destroyEntry(entry)
    entries.clear()
    root?.remove()
    root = null
  }
}

export function useAutoHideScrollbars(hideDelayMs: number = DEFAULT_SCROLLBAR_HIDE_DELAY_MS) {
  if (typeof window === 'undefined') return
  onScopeDispose(installAutoHideScrollbars(window, hideDelayMs))
}
