// @vitest-environment jsdom
import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SCROLLBAR_HIDE_DELAY_MS,
  installAutoHideScrollbars,
  useAutoHideScrollbars,
} from './useAutoHideScrollbars'

function mockScrollMetrics(
  el: HTMLElement,
  metrics: {
    clientWidth?: number
    clientHeight?: number
    scrollWidth?: number
    scrollHeight?: number
    rect?: Partial<DOMRect>
  },
) {
  Object.defineProperty(el, 'clientWidth', {
    configurable: true,
    value: metrics.clientWidth ?? 300,
  })
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    value: metrics.clientHeight ?? 200,
  })
  Object.defineProperty(el, 'scrollWidth', {
    configurable: true,
    value: metrics.scrollWidth ?? 300,
  })
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    value: metrics.scrollHeight ?? 800,
  })
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: metrics.clientWidth ?? 300,
      bottom: metrics.clientHeight ?? 200,
      width: metrics.clientWidth ?? 300,
      height: metrics.clientHeight ?? 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
      ...metrics.rect,
    }) as DOMRect
}

describe('useAutoHideScrollbars (zero-width macOS overlay)', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
    document.documentElement.style.overflowY = ''
  })

  it('creates an overlay thumb on nested scroll, fades it out on idle, and cleans up the node', () => {
    vi.useFakeTimers()
    const stop = installAutoHideScrollbars(window, 600)

    const panel = document.createElement('div')
    panel.style.overflowY = 'auto'
    mockScrollMetrics(panel, { clientWidth: 400, clientHeight: 200, scrollHeight: 1000 })
    document.body.append(panel)

    expect(document.querySelector('.mac-scrollbar-thumb')).toBeNull()

    panel.scrollTop = 100
    panel.dispatchEvent(new Event('scroll'))
    const thumb = document.querySelector<HTMLElement>('.mac-scrollbar-thumb.is-vertical')
    expect(thumb).not.toBeNull()
    expect(thumb!.classList.contains('is-visible')).toBe(true)

    vi.advanceTimersByTime(599)
    expect(thumb!.classList.contains('is-visible')).toBe(true)

    // After idle timeout, removes is-visible so CSS opacity fades out smoothly.
    vi.advanceTimersByTime(1)
    expect(thumb!.classList.contains('is-visible')).toBe(false)

    // After fade-out completes, removes the idle DOM node.
    vi.advanceTimersByTime(400)
    expect(document.querySelector('.mac-scrollbar-thumb')).toBeNull()

    stop()
  })

  it('extends visibility on repeated scrolls and removes root on scope disposal', () => {
    vi.useFakeTimers()
    const panel = document.createElement('div')
    panel.style.overflowY = 'auto'
    mockScrollMetrics(panel, { clientWidth: 320, clientHeight: 240, scrollHeight: 960 })
    document.body.append(panel)

    const scope = effectScope()
    scope.run(() => useAutoHideScrollbars(DEFAULT_SCROLLBAR_HIDE_DELAY_MS))

    panel.dispatchEvent(new Event('scroll'))
    const thumb = document.querySelector<HTMLElement>('.mac-scrollbar-thumb.is-vertical')!
    expect(thumb.classList.contains('is-visible')).toBe(true)

    vi.advanceTimersByTime(600)
    panel.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(600)
    expect(thumb.classList.contains('is-visible')).toBe(true)

    scope.stop()
    expect(document.querySelector('.mac-scrollbar-root')).toBeNull()
  })

  it('supports dragging the floating vertical thumb to scroll the underlying container', () => {
    vi.useFakeTimers()
    const stop = installAutoHideScrollbars(window, 800)

    const panel = document.createElement('div')
    panel.style.overflowY = 'auto'
    mockScrollMetrics(panel, { clientWidth: 400, clientHeight: 200, scrollHeight: 1000 })
    document.body.append(panel)

    panel.dispatchEvent(new Event('scroll'))
    const thumb = document.querySelector<HTMLElement>('.mac-scrollbar-thumb.is-vertical')!

    thumb.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientY: 10, bubbles: true, cancelable: true }),
    )
    expect(thumb.classList.contains('is-dragging')).toBe(true)

    window.dispatchEvent(new MouseEvent('pointermove', { clientY: 90, bubbles: true }))
    expect(panel.scrollTop).toBeGreaterThan(0)

    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
    expect(thumb.classList.contains('is-dragging')).toBe(false)

    stop()
  })

  it('ignores display:contents ancestors with overflow:hidden when computing visible bounds', () => {
    vi.useFakeTimers()
    const stop = installAutoHideScrollbars(window, 600)

    const fieldset = document.createElement('fieldset')
    fieldset.style.display = 'contents'
    fieldset.style.overflow = 'hidden'
    fieldset.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect

    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    mockScrollMetrics(scroller, { clientWidth: 600, clientHeight: 300, scrollHeight: 1200 })

    fieldset.append(scroller)
    document.body.append(fieldset)

    scroller.scrollTop = 120
    scroller.dispatchEvent(new Event('scroll'))
    const thumb = document.querySelector<HTMLElement>('.mac-scrollbar-thumb.is-vertical')
    expect(thumb).not.toBeNull()
    expect(thumb!.classList.contains('is-visible')).toBe(true)

    stop()
  })

  it('reveals the horizontal overlay thumb when hovering anywhere over an overflowing display formula', () => {
    vi.useFakeTimers()
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0)
        return 1
      })
    const stop = installAutoHideScrollbars(window, 600)

    const math = document.createElement('span')
    math.className = 'katex-display'
    math.style.display = 'block'
    math.style.overflowX = 'auto'
    math.style.overflowY = 'hidden'
    mockScrollMetrics(math, {
      clientWidth: 320,
      clientHeight: 80,
      scrollWidth: 680,
      scrollHeight: 80,
    })
    document.body.append(math)

    math.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 20, bubbles: true }))
    const hThumb = document.querySelector<HTMLElement>('.mac-scrollbar-thumb.is-horizontal')
    expect(hThumb).not.toBeNull()
    expect(hThumb!.classList.contains('is-visible')).toBe(true)
    expect(hThumb!.classList.contains('is-hovered')).toBe(true)

    stop()
    raf.mockRestore()
  })

  it('caches scrollable ancestor lookup across repeated pointermoves and clears activeDrag on disconnect', () => {
    vi.useFakeTimers()
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0)
        return 1
      })
    const stop = installAutoHideScrollbars(window, 600)

    const outer = document.createElement('div')
    const middle = document.createElement('div')
    const inner = document.createElement('span')
    outer.append(middle)
    middle.append(inner)
    document.body.append(outer)

    const styleSpy = vi.spyOn(window, 'getComputedStyle')
    for (let i = 0; i < 10; i++) {
      inner.dispatchEvent(
        new MouseEvent('pointermove', { clientX: 50 + i, clientY: 50, bubbles: true }),
      )
    }
    const callsAfterMoves = styleSpy.mock.calls.length
    expect(callsAfterMoves).toBeLessThanOrEqual(4)

    // Disconnecting a dragged container clears activeDrag without mutating detached scrollTop
    const panel = document.createElement('div')
    panel.style.overflowY = 'auto'
    mockScrollMetrics(panel, { clientWidth: 400, clientHeight: 200, scrollHeight: 1000 })
    document.body.append(panel)
    panel.dispatchEvent(new Event('scroll'))
    const thumb = document.querySelector<HTMLElement>('.mac-scrollbar-thumb.is-vertical')!
    thumb.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, clientY: 10, bubbles: true, cancelable: true }),
    )
    panel.remove()
    const scrollBefore = panel.scrollTop
    window.dispatchEvent(new MouseEvent('pointermove', { clientY: 120, bubbles: true }))
    expect(panel.scrollTop).toBe(scrollBefore)
    expect(document.querySelector('.mac-scrollbar-thumb.is-vertical')).toBeNull()

    stop()
    raf.mockRestore()
  })
})
