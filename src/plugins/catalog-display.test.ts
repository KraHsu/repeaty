import { afterEach, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setLocale } from '../i18n'
import { PLUGIN_AVATAR_TONES, pluginAvatar, pluginDisplay } from './catalog-display'

afterEach(() => setLocale('zh-CN'))

const manifests = readdirSync('plugins', { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) => {
    try {
      return [
        JSON.parse(readFileSync(join('plugins', entry.name, 'manifest.json'), 'utf8')) as {
          id: string
          name: string
          description?: string
          kind: 'frontend' | 'local'
        },
      ]
    } catch {
      return []
    }
  })

it('localizes every official catalog name and description in both Chinese and English', () => {
  expect(manifests.length).toBeGreaterThan(0)
  for (const manifest of manifests) {
    setLocale('zh-CN')
    const chinese = pluginDisplay({ ...manifest, official: true })
    // No raw English manifest sentence leaks into the Chinese catalog.
    expect(chinese.description, manifest.id).toMatch(/[\u4e00-\u9fff]/u)
    setLocale('en')
    const english = pluginDisplay({ ...manifest, official: true })
    expect(english.description, manifest.id).not.toMatch(/[\u4e00-\u9fff]/u)
    expect(english.name, manifest.id).not.toMatch(/[\u4e00-\u9fff]/u)
  }
})

it('keeps third-party names and descriptions as declared, with a runtime fallback', () => {
  expect(
    pluginDisplay({ id: 'review-history', official: false, name: 'Mine', description: 'Mine.' }),
  ).toEqual({ name: 'Mine', description: 'Mine.' })
  expect(pluginDisplay({ id: 'x', official: false, kind: 'local' })).toEqual({
    name: 'x',
    description: '桌面应用',
  })
  expect(pluginDisplay({ id: 'x', official: false, label: 'Label', name: 'Name' }).name).toBe(
    'Label',
  )
})

it('derives a stable letter avatar whose color follows the id, not the translated name', () => {
  expect(pluginAvatar('pdf-reader', 'PDF 阅读器')).toEqual(pluginAvatar('pdf-reader', 'PDF reader'))
  expect(pluginAvatar('pdf-reader', 'PDF 阅读器').letter).toBe('P')
  expect(pluginAvatar('assistant', '学习助手').letter).toBe('学')
  expect(pluginAvatar('x', '  @leet').letter).toBe('L')
  expect(pluginAvatar('x', '***').letter).toBe('?')
  expect(PLUGIN_AVATAR_TONES).toContain(pluginAvatar('anything', 'A').tone)
  // Official plugins should not all share one identical tile.
  const tones = new Set(manifests.map(({ id, name }) => pluginAvatar(id, name).tone))
  expect(tones.size).toBeGreaterThanOrEqual(Math.min(6, manifests.length))
})
