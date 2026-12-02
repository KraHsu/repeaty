// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prefersReducedMotion } from './motion'

describe('prefersReducedMotion', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-reduce-motion')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('returns false when neither app preference nor system media query requests reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: false,
    } as MediaQueryList)
    expect(prefersReducedMotion()).toBe(false)

    document.documentElement.dataset.reduceMotion = 'false'
    expect(prefersReducedMotion()).toBe(false)
  })

  it('returns true when the system prefers-reduced-motion media query matches', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
    } as MediaQueryList)
    expect(prefersReducedMotion()).toBe(true)
  })

  it('returns true when the app data-reduce-motion attribute is enabled even if system allows motion', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: false,
    } as MediaQueryList)

    document.documentElement.dataset.reduceMotion = 'true'
    expect(prefersReducedMotion()).toBe(true)

    document.documentElement.setAttribute('data-reduce-motion', '')
    expect(prefersReducedMotion()).toBe(true)
  })
})
