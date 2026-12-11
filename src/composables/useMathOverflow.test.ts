// @vitest-environment jsdom
import { effectScope, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installMathOverflowIndicator, useMathOverflow } from './useMathOverflow'
import { setLocale } from '../i18n'

function setWidthMetrics(el: HTMLElement, clientWidth: number, scrollWidth: number) {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth })
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth })
}

function mountFormula(clientWidth: number, scrollWidth: number) {
  const host = document.createElement('div')
  host.className = 'markdown-content'
  const display = document.createElement('span')
  display.className = 'katex-display'
  setWidthMetrics(display, clientWidth, scrollWidth)
  host.append(display)
  document.body.append(host)
  return { host, display }
}

describe('useMathOverflow', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    setLocale('zh-CN')
    vi.restoreAllMocks()
  })

  it('leaves fitting display formulas clean and marks overflowing formulas with directional hints', () => {
    setLocale('zh-CN')
    const { display: shortFormula } = mountFormula(400, 380)
    const { display: longFormula } = mountFormula(300, 620)

    const controller = installMathOverflowIndicator(window)

    expect(shortFormula.dataset.mathOverflow).toBeUndefined()
    expect(shortFormula.dataset.mathHint).toBeUndefined()
    expect(shortFormula.hasAttribute('tabindex')).toBe(false)

    expect(longFormula.dataset.mathOverflow).toBe('true')
    expect(longFormula.dataset.mathOverflowLeft).toBeUndefined()
    expect(longFormula.dataset.mathOverflowRight).toBe('true')
    expect(longFormula.dataset.mathHint).toBe('公式过长，可左右滑动查看 →')
    expect(longFormula.getAttribute('tabindex')).toBe('0')

    // Scroll partway right: both left and right indicators should activate.
    longFormula.scrollLeft = 120
    longFormula.dispatchEvent(new Event('scroll'))
    expect(longFormula.dataset.mathOverflowLeft).toBe('true')
    expect(longFormula.dataset.mathOverflowRight).toBe('true')
    expect(longFormula.dataset.mathHint).toBe('← 左右均有未显示内容 →')

    // Scroll to the far right end: right indicator clears so user knows the full formula was seen.
    longFormula.scrollLeft = 320
    longFormula.dispatchEvent(new Event('scroll'))
    expect(longFormula.dataset.mathOverflowLeft).toBe('true')
    expect(longFormula.dataset.mathOverflowRight).toBeUndefined()
    expect(longFormula.dataset.mathHint).toBe('← 已滑动至末尾')

    // Widening the container removes overflow attributes and auto tabindex cleanly.
    setWidthMetrics(longFormula, 700, 620)
    controller.refresh()
    expect(longFormula.dataset.mathOverflow).toBeUndefined()
    expect(longFormula.dataset.mathHint).toBeUndefined()
    expect(longFormula.hasAttribute('tabindex')).toBe(false)

    controller.dispose()
  })

  it('detects dynamically inserted formulas, reacts to locale switches, and cleans up on dispose', async () => {
    setLocale('zh-CN')
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0)
        return 1
      })
    const scope = effectScope()
    scope.run(() => useMathOverflow())

    const { display } = mountFormula(260, 520)
    await nextTick()
    await Promise.resolve()

    expect(display.dataset.mathOverflow).toBe('true')
    expect(display.dataset.mathHint).toBe('公式过长，可左右滑动查看 →')

    setLocale('en')
    await nextTick()
    expect(display.dataset.mathHint).toBe('Formula overflows — scroll horizontally →')

    scope.stop()
    expect(display.dataset.mathOverflow).toBeUndefined()
    expect(display.dataset.mathHint).toBeUndefined()
    expect(display.hasAttribute('tabindex')).toBe(false)
    raf.mockRestore()
  })
})
