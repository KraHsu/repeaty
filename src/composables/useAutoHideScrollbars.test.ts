// @vitest-environment jsdom
import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SCROLLBAR_HIDE_DELAY_MS,
  SCROLLBAR_ACTIVE_ATTR,
  installAutoHideScrollbars,
  useAutoHideScrollbars,
} from './useAutoHideScrollbars'

describe('useAutoHideScrollbars', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.documentElement.removeAttribute(SCROLLBAR_ACTIVE_ATTR)
    document.body.removeAttribute(SCROLLBAR_ACTIVE_ATTR)
    document.body.innerHTML = ''
  })

  it('marks both html and body during document scroll and hides them after idle delay', () => {
    vi.useFakeTimers()
    const stop = installAutoHideScrollbars(window, 600)

    expect(document.documentElement.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)
    expect(document.body.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)
    document.dispatchEvent(new Event('scroll'))
    expect(document.documentElement.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(true)
    expect(document.body.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(true)

    vi.advanceTimersByTime(599)
    expect(document.documentElement.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(true)
    expect(document.body.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(true)

    vi.advanceTimersByTime(1)
    expect(document.documentElement.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)
    expect(document.body.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)

    stop()
  })

  it('tracks nested scroll containers independently and extends the timer on repeated scroll', () => {
    vi.useFakeTimers()
    const stop = installAutoHideScrollbars(window, 500)
    const panel = document.createElement('div')
    document.body.append(panel)

    panel.dispatchEvent(new Event('scroll'))
    expect(panel.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(true)
    expect(document.documentElement.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)
    expect(document.body.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)

    vi.advanceTimersByTime(350)
    panel.dispatchEvent(new Event('scroll'))

    vi.advanceTimersByTime(350)
    expect(panel.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(true)

    vi.advanceTimersByTime(150)
    expect(panel.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)

    stop()
  })

  it('cleans up listeners, pending timers, and active attributes on dispose', () => {
    vi.useFakeTimers()
    const panel = document.createElement('div')
    document.body.append(panel)

    const scope = effectScope()
    scope.run(() => useAutoHideScrollbars(DEFAULT_SCROLLBAR_HIDE_DELAY_MS))

    panel.dispatchEvent(new Event('scroll'))
    expect(panel.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(true)

    scope.stop()
    expect(panel.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)

    panel.dispatchEvent(new Event('scroll'))
    expect(panel.hasAttribute(SCROLLBAR_ACTIVE_ATTR)).toBe(false)
  })
})
