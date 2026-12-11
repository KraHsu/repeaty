import { onScopeDispose, watch } from 'vue'
import { locale, t } from '../i18n'

const OVERFLOW_EPSILON_PX = 1
const MATH_SELECTOR = '.markdown-content .katex-display'

export interface MathOverflowLabels {
  scrollRight: string
  scrollBoth: string
  atEnd: string
  ariaLabel: string
}

function defaultLabels(): MathOverflowLabels {
  return {
    scrollRight: t('公式过长，可左右滑动查看 →'),
    scrollBoth: t('← 左右均有未显示内容 →'),
    atEnd: t('← 已滑动至末尾'),
    ariaLabel: t('公式过长，可左右滑动查看完整内容'),
  }
}

function isDisplayMathElement(node: Node): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    node.classList.contains('katex-display') &&
    Boolean(node.closest('.markdown-content'))
  )
}

function nodeMayAffectMath(node: Node): boolean {
  if (!(node instanceof HTMLElement)) return false
  if (node.classList.contains('katex-display') || node.classList.contains('markdown-content')) {
    return true
  }
  return Boolean(node.querySelector?.('.katex-display'))
}

/**
 * Tracks overflowing KaTeX display math blocks (`.markdown-content .katex-display`)
 * and stamps directional overflow attributes + localized hint text without mutating
 * KaTeX DOM children or reading-selection text offsets.
 */
export function installMathOverflowIndicator(
  targetWindow: Window = window,
  getLabels: () => MathOverflowLabels = defaultLabels,
): { refresh: () => void; dispose: () => void } {
  const doc = targetWindow.document
  const tracked = new Set<HTMLElement>()
  let pendingFrame = 0
  let disposed = false

  function syncElement(el: HTMLElement) {
    if (!el.isConnected) {
      tracked.delete(el)
      resizeObserver?.unobserve(el)
      return
    }
    const clientWidth = el.clientWidth
    const scrollWidth = el.scrollWidth
    const overflows = clientWidth > 0 && scrollWidth > clientWidth + OVERFLOW_EPSILON_PX
    if (!overflows) {
      delete el.dataset.mathOverflow
      delete el.dataset.mathOverflowLeft
      delete el.dataset.mathOverflowRight
      delete el.dataset.mathHint
      if (el.dataset.mathTabindex === 'auto') {
        el.removeAttribute('tabindex')
        el.removeAttribute('aria-label')
        delete el.dataset.mathTabindex
      }
      return
    }
    const labels = getLabels()
    const canLeft = el.scrollLeft > OVERFLOW_EPSILON_PX
    const canRight = el.scrollLeft + clientWidth < scrollWidth - OVERFLOW_EPSILON_PX
    el.dataset.mathOverflow = 'true'
    if (canLeft) el.dataset.mathOverflowLeft = 'true'
    else delete el.dataset.mathOverflowLeft
    if (canRight) el.dataset.mathOverflowRight = 'true'
    else delete el.dataset.mathOverflowRight
    el.dataset.mathHint =
      canLeft && canRight
        ? labels.scrollBoth
        : canRight
          ? labels.scrollRight
          : canLeft
            ? labels.atEnd
            : labels.scrollRight
    if (!el.hasAttribute('tabindex') || el.dataset.mathTabindex === 'auto') {
      el.setAttribute('tabindex', '0')
      el.setAttribute('aria-label', labels.ariaLabel)
      el.dataset.mathTabindex = 'auto'
    }
  }

  const ResizeObserverCtor =
    (targetWindow as Window & typeof globalThis).ResizeObserver ?? globalThis.ResizeObserver
  const resizeObserver =
    typeof ResizeObserverCtor === 'function'
      ? new ResizeObserverCtor((entries) => {
          if (disposed) return
          for (const entry of entries) {
            if (entry.target instanceof HTMLElement) syncElement(entry.target)
          }
        })
      : undefined

  function scan() {
    if (disposed || !doc.body) return
    const current = new Set<HTMLElement>()
    for (const el of doc.querySelectorAll<HTMLElement>(MATH_SELECTOR)) {
      current.add(el)
      if (!tracked.has(el)) {
        tracked.add(el)
        resizeObserver?.observe(el)
      }
      syncElement(el)
    }
    for (const old of [...tracked]) {
      if (!current.has(old)) {
        tracked.delete(old)
        resizeObserver?.unobserve(old)
      }
    }
  }

  function scheduleScan() {
    if (disposed || pendingFrame) return
    let ran = false
    const id = targetWindow.requestAnimationFrame(() => {
      ran = true
      pendingFrame = 0
      scan()
    })
    if (!ran) pendingFrame = id
  }

  function onScroll(event: Event) {
    if (disposed) return
    const target = event.target
    if (target instanceof Node && isDisplayMathElement(target)) {
      syncElement(target)
    }
  }

  function onResize() {
    scheduleScan()
  }

  const MutationObserverCtor =
    (targetWindow as Window & typeof globalThis).MutationObserver ?? globalThis.MutationObserver
  const mutationObserver =
    typeof MutationObserverCtor === 'function' && doc.body
      ? new MutationObserverCtor((mutations) => {
          if (disposed) return
          for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
              if (nodeMayAffectMath(node)) {
                scheduleScan()
                return
              }
            }
            for (const node of mutation.removedNodes) {
              if (nodeMayAffectMath(node)) {
                scheduleScan()
                return
              }
            }
          }
        })
      : undefined

  if (doc.body) {
    mutationObserver?.observe(doc.body, { childList: true, subtree: true })
  }
  targetWindow.addEventListener('scroll', onScroll, { capture: true, passive: true })
  targetWindow.addEventListener('resize', onResize, { passive: true })

  const onFontsLoaded = () => scheduleScan()
  const fontSet = doc.fonts
  void fontSet?.ready?.then(() => {
    if (!disposed) scheduleScan()
  })
  fontSet?.addEventListener?.('loadingdone', onFontsLoaded)

  scan()
  scheduleScan()

  return {
    refresh: scan,
    dispose() {
      if (disposed) return
      disposed = true
      if (pendingFrame) {
        targetWindow.cancelAnimationFrame(pendingFrame)
        pendingFrame = 0
      }
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
      targetWindow.removeEventListener('scroll', onScroll, { capture: true })
      targetWindow.removeEventListener('resize', onResize)
      fontSet?.removeEventListener?.('loadingdone', onFontsLoaded)
      for (const el of tracked) {
        delete el.dataset.mathOverflow
        delete el.dataset.mathOverflowLeft
        delete el.dataset.mathOverflowRight
        delete el.dataset.mathHint
        if (el.dataset.mathTabindex === 'auto') {
          el.removeAttribute('tabindex')
          el.removeAttribute('aria-label')
          delete el.dataset.mathTabindex
        }
      }
      tracked.clear()
    },
  }
}

export function useMathOverflow() {
  if (typeof window === 'undefined') return
  const controller = installMathOverflowIndicator(window)
  const stopLocale = watch(locale, () => controller.refresh())
  onScopeDispose(() => {
    stopLocale()
    controller.dispose()
  })
}
