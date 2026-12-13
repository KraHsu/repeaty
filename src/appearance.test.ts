// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { effectScope } from 'vue'
import {
  appearance,
  appearanceError,
  APPEARANCE_KEY,
  appearanceVariables,
  contrastRatio,
  defaultMaterialIcons,
  readableInk,
  resetAppearance,
  restoreAppearance,
  setAppearance,
} from './appearance'
import { restorePreferences } from './preferences'
import { useSettingsStore } from './settings-store'
import { useColorTheme } from './app/useColorTheme'
let data: Map<string, string>
beforeEach(() => {
  data = new Map()
  useSettingsStore({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
  })
  restorePreferences()
})
it('persists validated appearance and restores the selected library without saving defaults', () => {
  expect(data.size).toBe(0)
  setAppearance('readingSize', 24)
  setAppearance('readingWidth', 600)
  setAppearance('readingFont', 'Noto Serif SC')
  restoreAppearance()
  expect(appearance).toMatchObject({
    readingSize: 24,
    readingWidth: 600,
    readingFont: 'Noto Serif SC',
  })
  data = new Map()
  restorePreferences()
  expect(appearance).toMatchObject({ readingSize: 18, readingWidth: 800, readingFont: '' })
  expect(data.size).toBe(0)
})
it('rejects CSS injection and invalid ranges without altering saved values', () => {
  expect(setAppearance('readingFont', 'Arial; background:url(https://example.com)')).toBe(false)
  expect(setAppearance('interfaceScale', 1000)).toBe(false)
  expect(setAppearance('light', { ...appearance.light, accent: 'url(x)' })).toBe(false)
  expect(data.size).toBe(0)
  expect(appearanceError.value).not.toBe('')
})
it('recovers from corrupt records and malformed nested palettes', () => {
  data.set(APPEARANCE_KEY, '{bad')
  restoreAppearance()
  expect(appearance.readingSize).toBe(18)
  data.set(APPEARANCE_KEY, JSON.stringify({ readingSize: 22, light: { accent: 'red' } }))
  restoreAppearance()
  expect(appearance.readingSize).toBe(22)
  expect(appearance.light.accent).toBe('#34674d')
})
it('selects legible button ink for dark and light accents', () => {
  expect(readableInk('#34674d')).toBe('#ffffff')
  expect(readableInk('#5fbf86')).toBe('#14271f')
  expect(readableInk('#a2c7a3')).toBe('#14271f')
  expect(contrastRatio('#000000', '#ffffff')).toBe(21)
  expect(contrastRatio(appearance.light.text, appearance.light.surface)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(appearance.light.text, appearance.light.canvas)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(appearance.light.accent, appearance.light.surface)).toBeGreaterThanOrEqual(
    4.5,
  )
  expect(contrastRatio(appearance.dark.text, appearance.dark.surface)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(appearance.dark.text, appearance.dark.canvas)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(appearance.dark.accent, appearance.dark.surface)).toBeGreaterThanOrEqual(4.5)
  expect(appearanceVariables(appearance, false)['--ui-text-inverted']).toBe('#ffffff')
  expect(appearanceVariables(appearance, true)['--ui-text-inverted']).toBe('#14271f')
})
it('clears custom CSS on reset and applies changes to the shared root', () => {
  const scope = effectScope()
  scope.run(useColorTheme)
  setAppearance('font', 'Noto Sans')
  setAppearance('readingSize', 24)
  expect(document.documentElement.style.getPropertyValue('--font-ui')).toBe('Noto Sans, sans-serif')
  expect(document.documentElement.style.getPropertyValue('--font-size-reading')).toBe('1.5rem')
  resetAppearance()
  expect(document.documentElement.style.getPropertyValue('--font-ui')).toBe('')
  expect(document.documentElement.style.getPropertyValue('--font-size-reading')).toBe('1.125rem')
  scope.stop()
})
it('keeps old asynchronous storage errors out of the next library', async () => {
  let fail!: (error: Error) => void
  useSettingsStore({
    getItem: () => null,
    setItem: () =>
      new Promise<void>((_, reject) => {
        fail = reject
      }),
  })
  setAppearance('readingSize', 22)
  restoreAppearance()
  fail(new Error('old disk'))
  await Promise.resolve()
  expect(appearanceError.value).toBe('')
})
it('reports current persistence failure while preserving the session choice', async () => {
  useSettingsStore({ getItem: () => null, setItem: () => Promise.reject(new Error('disk')) })
  setAppearance('readingSize', 22)
  await Promise.resolve()
  expect(appearance.readingSize).toBe(22)
  expect(appearanceError.value).toContain('未能保存')
})
it('allows bounded SVG path geometry without accepting markup or external resources', () => {
  expect(
    setAppearance('materialIcons', {
      ...defaultMaterialIcons,
      pending: { ...defaultMaterialIcons.pending, shape: 'custom', path: 'M2 2L22 22Z' },
    }),
  ).toBe(true)
  const saved = data.get(APPEARANCE_KEY)
  expect(
    setAppearance('materialIcons', {
      ...defaultMaterialIcons,
      pending: { ...defaultMaterialIcons.pending, path: '<svg onload="alert(1)">' },
    }),
  ).toBe(false)
  expect(data.get(APPEARANCE_KEY)).toBe(saved)
})
it('applies the macOS Vibrancy three-depth gray system and white-opacity hairlines in dark mode', () => {
  const vars = appearanceVariables(appearance, true)
  expect(vars['--app-rail']).toBe('#1c1c1e')
  expect(vars['--app-canvas']).toBe('#2c2c2e')
  expect(vars['--app-panel-mid']).toBe('#2c2c2e')
  expect(vars['--ui-bg']).toBe('#3a3a3c')
  expect(vars['--ui-border-muted']).toBe('rgba(255, 255, 255, 0.08)')
  expect(vars['--ui-border']).toBe('rgba(255, 255, 255, 0.1)')
  expect(vars['--ui-border-accented']).toBe('rgba(255, 255, 255, 0.12)')
  expect(vars['--app-nav-active']).toBe('rgba(255, 255, 255, 0.1)')
  expect(vars['--app-nav-ink']).toBe('rgba(255, 255, 255, 0.95)')
  expect(vars['--app-focus-border']).toBe('rgba(255, 255, 255, 0.25)')
})
it('bundles IBM Plex Latin WOFF2 faces with local IBM Plex Sans SC fallback and OFL notice', () => {
  const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
  const fonts = readFileSync(resolve(process.cwd(), 'src/styles/fonts.css'), 'utf8')
  const license = readFileSync(resolve(process.cwd(), 'public/licenses/ibm-plex.txt'), 'utf8')
  expect(tokens).toMatch(/--font-heading:\s*'IBM Plex Serif'/)
  expect(tokens).toMatch(/--font-ui:\s*'IBM Plex Sans',\s*'IBM Plex Sans SC'/)
  expect(tokens).toMatch(/--font-mono:\s*'IBM Plex Mono'/)
  expect(fonts).toContain("font-family: 'IBM Plex Sans'")
  expect(fonts).toContain("font-family: 'IBM Plex Serif'")
  expect(fonts).toContain("font-family: 'IBM Plex Mono'")
  expect(fonts).not.toMatch(/https?:\/\//)
  expect(license).toContain('SIL OPEN FONT LICENSE Version 1.1')
})
it('returns fresh clones from schema fallbacks and accepts key-order-independent object values', () => {
  // Mutating appearance after fallback parse must not share references with defaults or reviewIcons
  data.set(APPEARANCE_KEY, JSON.stringify({ materialIcons: 'corrupt', reviewIcons: 'corrupt' }))
  restoreAppearance()
  expect(appearance.materialIcons).not.toBe(defaultMaterialIcons)
  expect(appearance.materialIcons).not.toBe(appearance.reviewIcons)
  expect(appearance.materialIcons.pending).not.toBe(defaultMaterialIcons.pending)

  // Key-order-independent equality for palette objects
  const reorderedPalette = {
    cloze: '#34674d',
    highlight: '#f7eac0',
    selection: '#cde0d4',
    sidebar: '#ececef',
    surface: '#ffffff',
    canvas: '#f2f2f5',
    text: '#1c1c1e',
    accent: '#225544',
  }
  expect(setAppearance('light', reorderedPalette)).toBe(true)
  expect(appearance.light.accent).toBe('#225544')
})
