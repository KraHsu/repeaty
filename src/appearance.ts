import { reactive, readonly, ref, type DeepReadonly } from 'vue'
import { z } from 'zod'
import { readSetting, writeSetting } from './settings-store'

export const APPEARANCE_KEY = 'repeaty.appearance.v1'
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const font = z
  .string()
  .max(120)
  .regex(/^[\p{L}\p{N} ,.'_-]*$/u)
  .catch('')
export const paletteSchema = z.object({
  accent: color,
  text: color,
  canvas: color,
  surface: color,
  sidebar: color,
  selection: color,
  highlight: color,
  cloze: color,
})
export const defaultPalettes = {
  light: {
    accent: '#34674d',
    text: '#1c1c1e',
    canvas: '#f2f2f5',
    surface: '#ffffff',
    sidebar: '#ececef',
    selection: '#cde0d4',
    highlight: '#f7eac0',
    cloze: '#34674d',
  },
  dark: {
    accent: '#5fbf86',
    text: '#f2f2f2',
    canvas: '#2c2c2e',
    surface: '#3a3a3c',
    sidebar: '#1c1c1e',
    selection: '#355241',
    highlight: '#5e4e27',
    cloze: '#5fbf86',
  },
}
export const materialIconStates = ['pending', 'scheduled', 'archived'] as const
export const materialIconShapes = [
  'document',
  'leaf',
  'hexagon',
  'diamond',
  'circle',
  'square',
  'triangle',
  'custom',
] as const
export const materialIconSchema = z.object({
  shape: z.enum(materialIconShapes),
  color: z.union([color, z.literal('')]),
  scale: z.number().min(0.5).max(2),
  lineWidth: z.number().min(0.25).max(4),
  doubleLine: z.boolean(),
  innerScale: z.number().min(0.25).max(0.95),
  innerWidth: z.number().min(0).max(4),
  opacity: z.number().min(0.2).max(1),
  textOpacity: z.number().min(0.3).max(1),
  path: z
    .string()
    .max(8192)
    .regex(/^[MmZzLlHhVvCcSsQqTtAaEe0-9+.,\s-]*$/),
})
export type MaterialIcon = z.infer<typeof materialIconSchema>
export const defaultMaterialIcons: Record<(typeof materialIconStates)[number], MaterialIcon> = {
  pending: {
    shape: 'document',
    color: '',
    scale: 1,
    lineWidth: 1.5,
    doubleLine: false,
    innerScale: 0.7,
    innerWidth: 1,
    opacity: 1,
    textOpacity: 1,
    path: '',
  },
  scheduled: {
    shape: 'leaf',
    color: '',
    scale: 1,
    lineWidth: 1.5,
    doubleLine: true,
    innerScale: 0.7,
    innerWidth: 1,
    opacity: 1,
    textOpacity: 1,
    path: '',
  },
  archived: {
    shape: 'document',
    color: '',
    scale: 1,
    lineWidth: 1.5,
    doubleLine: false,
    innerScale: 0.7,
    innerWidth: 1,
    opacity: 0.6,
    textOpacity: 0.7,
    path: '',
  },
}
export const appearanceSchema = z.object({
  font: font.default(''),
  monoFont: font.default(''),
  readingFont: font.default(''),
  interfaceScale: z.number().min(75).max(200).catch(100),
  navigationScale: z.number().min(75).max(150).catch(100),
  listScale: z.number().min(75).max(150).catch(100),
  readingSize: z.number().min(12).max(36).catch(18),
  readingWidth: z.number().min(360).max(1400).catch(800),
  readingLineHeight: z.number().min(1.3).max(2.5).catch(1.75),
  paragraphSpacing: z.number().min(0).max(2).catch(0.75),
  dividerStrength: z.number().min(0).max(100).catch(14),
  dimImages: z.boolean().catch(false),
  pdfMode: z.enum(['original', 'warm', 'inverted']).catch('original'),
  fontSmoothing: z.enum(['system', 'antialiased']).catch('antialiased'),
  reduceMotion: z.boolean().catch(false),
  strongContrast: z.boolean().catch(false),
  materialIcons: z
    .record(z.enum(materialIconStates), materialIconSchema)
    .catch(() => structuredClone(defaultMaterialIcons)),
  reviewIcons: z
    .record(z.enum(materialIconStates), materialIconSchema)
    .catch(() => structuredClone(defaultMaterialIcons)),
  light: paletteSchema.catch(() => structuredClone(defaultPalettes.light)),
  dark: paletteSchema.catch(() => structuredClone(defaultPalettes.dark)),
  favorites: z
    .array(z.object({ name: z.string().min(1).max(60), light: paletteSchema, dark: paletteSchema }))
    .max(12)
    .catch(() => []),
})
export type Appearance = z.infer<typeof appearanceSchema>
export type Palette = Appearance['light']
const state = reactive(appearanceSchema.parse({}))
export const appearance = readonly(state)
export const appearanceError = ref('')
let generation = 0
export function restoreAppearance() {
  generation++
  try {
    Object.assign(state, appearanceSchema.parse(JSON.parse(readSetting(APPEARANCE_KEY) ?? '{}')))
  } catch {
    Object.assign(state, appearanceSchema.parse({}))
  }
  appearanceError.value = ''
}
function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => deepEqual(item, b[index]))
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  return keysA.every(
    (key) =>
      Object.hasOwn(b, key) &&
      deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  )
}
export function setAppearance<K extends keyof Appearance>(key: K, value: Appearance[K]) {
  const result = appearanceSchema.safeParse({ ...state, [key]: value })
  if (!result.success || !deepEqual(result.data[key], value)) {
    appearanceError.value = '设置值无效，请检查颜色、字体名称或数值范围。'
    return false
  }
  Object.assign(state, result.data)
  appearanceError.value = ''
  const current = generation
  try {
    writeSetting(APPEARANCE_KEY, JSON.stringify(state), () => {
      if (current !== generation) return
      appearanceError.value = '设置已生效，但未能保存；下次打开时可能恢复默认设置。'
    })
  } catch {
    appearanceError.value = '设置已生效，但未能保存；下次打开时可能恢复默认设置。'
  }
  return true
}
export function resetAppearance() {
  Object.assign(state, appearanceSchema.parse({}))
  setAppearance('readingSize', state.readingSize)
}
export function contrastRatio(a: string, b: string) {
  const luminance = (hex: string) => {
    const rgb = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722
  }
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
export function readableInk(background: string) {
  return contrastRatio(background, '#ffffff') >= contrastRatio(background, '#14271f')
    ? '#ffffff'
    : '#14271f'
}
/** Only controlled values enter CSS; custom fonts are installed font names, never CSS/URLs. */
export function appearanceVariables(
  value: DeepReadonly<Appearance>,
  dark: boolean,
): Record<string, string> {
  const palette = dark ? value.dark : value.light
  const defaultBorder = !value.strongContrast && value.dividerStrength === 14
  const borderBase = dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(28, 28, 30, 0.1)'
  const borderMuted = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(28, 28, 30, 0.08)'
  const borderAccented = dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(28, 28, 30, 0.12)'
  const vars: Record<string, string> = {
    '--reading-font': value.readingFont ? `${value.readingFont}, var(--font-ui)` : 'var(--font-ui)',
    '--font-size-reading': `${value.readingSize / 16}rem`,
    '--reading-width': `${value.readingWidth / 16}rem`,
    '--line-height-reading': String(value.readingLineHeight),
    '--reading-paragraph-spacing': `${value.paragraphSpacing}em`,
    '--navigation-scale': String(value.navigationScale / 100),
    '--list-scale': String(value.listScale / 100),
    '--ui-primary': palette.accent,
    '--ui-text':
      dark && palette.text === defaultPalettes.dark.text
        ? 'rgba(255, 255, 255, 0.95)'
        : palette.text,
    '--ui-text-highlighted':
      dark && palette.text === defaultPalettes.dark.text
        ? 'rgba(255, 255, 255, 0.95)'
        : palette.text,
    '--ui-text-muted': value.strongContrast
      ? palette.text
      : dark
        ? `color-mix(in srgb, ${palette.text} 70%, transparent)`
        : `color-mix(in srgb, ${palette.text} 70%, ${palette.surface})`,
    '--ui-text-toned': dark
      ? `color-mix(in srgb, ${palette.text} 82%, transparent)`
      : `color-mix(in srgb, ${palette.text} 82%, ${palette.surface})`,
    '--ui-text-dimmed': value.strongContrast
      ? palette.text
      : dark
        ? `color-mix(in srgb, ${palette.text} 42%, transparent)`
        : `color-mix(in srgb, ${palette.text} 48%, ${palette.surface})`,
    '--ui-text-inverted': readableInk(palette.accent),
    '--ui-bg': palette.surface,
    '--ui-bg-muted': palette.canvas,
    '--ui-bg-elevated': palette.sidebar,
    '--ui-bg-accented': dark
      ? 'rgba(255, 255, 255, 0.1)'
      : `color-mix(in srgb, ${palette.text} 8%, ${palette.surface})`,
    '--app-canvas': palette.canvas,
    '--app-panel-mid': palette.canvas,
    '--app-rail': palette.sidebar,
    '--app-rail-vibrancy': `color-mix(in srgb, ${palette.sidebar} ${dark ? 80 : 82}%, transparent)`,
    '--app-surface-subtle': dark
      ? palette.surface
      : `color-mix(in srgb, ${palette.canvas} 45%, ${palette.surface})`,
    '--app-fill-subtle': dark
      ? 'rgba(255, 255, 255, 0.05)'
      : `color-mix(in srgb, ${palette.text} 5%, transparent)`,
    '--app-fill-hover': dark
      ? 'rgba(255, 255, 255, 0.08)'
      : `color-mix(in srgb, ${palette.text} 8%, transparent)`,
    '--app-accent-tint': `color-mix(in srgb, ${palette.accent} ${dark ? 14 : 12}%, transparent)`,
    '--app-nav-ink': dark ? 'rgba(255, 255, 255, 0.95)' : 'rgba(28, 28, 30, 0.95)',
    '--app-nav-active': dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(28, 28, 30, 0.1)',
    '--app-nav-hover': dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(28, 28, 30, 0.06)',
    '--app-focus-border': dark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(28, 28, 30, 0.25)',
    '--app-selected': dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(28, 28, 30, 0.09)',
    '--app-soft-line': 'var(--ui-border-muted)',
    '--app-table-heading': 'transparent',
    '--app-stack-near': palette.canvas,
    '--app-stack-far': palette.sidebar,
    '--app-code-bg': palette.sidebar,
    '--scrollbar-track': 'transparent',
    '--scrollbar-thumb': `color-mix(in srgb, ${palette.text} ${dark ? 26 : 28}%, transparent)`,
    '--scrollbar-thumb-hover': `color-mix(in srgb, ${palette.text} ${dark ? 40 : 42}%, transparent)`,
    '--scrollbar-thumb-active': `color-mix(in srgb, ${palette.text} ${dark ? 54 : 56}%, transparent)`,
    '--ui-border': defaultBorder
      ? borderBase
      : `color-mix(in srgb, ${palette.text} ${value.strongContrast ? 65 : value.dividerStrength}%, ${palette.surface})`,
    '--ui-border-muted': defaultBorder
      ? borderMuted
      : `color-mix(in srgb, ${palette.text} ${value.strongContrast ? 55 : Math.max(6, Math.round(value.dividerStrength * 0.6))}%, ${palette.surface})`,
    '--ui-border-accented': defaultBorder
      ? borderAccented
      : `color-mix(in srgb, ${palette.text} ${value.strongContrast ? 75 : Math.min(24, Math.round(value.dividerStrength * 1.15))}%, ${palette.surface})`,
    '--app-selection': palette.selection,
    '--reading-highlight': palette.highlight,
    '--reading-cloze': palette.cloze,
  }
  if (value.font) vars['--font-ui'] = `${value.font}, sans-serif`
  if (value.monoFont) vars['--font-mono'] = `${value.monoFont}, monospace`
  return vars
}
