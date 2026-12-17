// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  applyWindowChrome,
  detectWindowPlatform,
  usesNativeWindowControls,
} from './window-platform'

it('detects the window chrome platform from navigator hints', () => {
  expect(
    detectWindowPlatform({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15',
    }),
  ).toBe('macos')
  expect(detectWindowPlatform({ userAgentData: { platform: 'macOS' } })).toBe('macos')
  expect(
    detectWindowPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/120' }),
  ).toBe('windows')
  expect(detectWindowPlatform({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe('linux')
  expect(detectWindowPlatform({})).toBe('other')
  expect(usesNativeWindowControls('macos')).toBe(true)
  for (const platform of ['windows', 'linux', 'other'] as const)
    expect(usesNativeWindowControls(platform)).toBe(false)
})

it('exposes the chrome mode on the root and only removes values it still owns', () => {
  const root = document.createElement('div')
  const release = applyWindowChrome(root, 'macos')
  expect(root.dataset.windowControls).toBe('native')
  expect(root.dataset.windowPlatform).toBe('macos')
  release()
  expect(root.dataset.windowControls).toBeUndefined()
  expect(root.dataset.windowPlatform).toBeUndefined()

  const stale = applyWindowChrome(root, 'macos')
  const current = applyWindowChrome(root, 'windows')
  stale()
  expect(root.dataset.windowControls).toBe('custom')
  expect(root.dataset.windowPlatform).toBe('windows')
  current()
  expect(root.dataset.windowControls).toBeUndefined()
})
