import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

export function selectPrecacheBundleFiles(
  bundle: Record<string, { type: string; source?: string | Uint8Array; code?: string }>,
): string[] {
  const defaultPlugins = new Set<string>()
  const catalogAsset = bundle['plugins/catalog.json']
  if (catalogAsset?.type === 'asset' && catalogAsset.source !== undefined) {
    const catalog = JSON.parse(String(catalogAsset.source))
    if (Array.isArray(catalog)) {
      for (const entry of catalog) {
        if (entry?.installByDefault === true && typeof entry.path === 'string')
          defaultPlugins.add(entry.path)
      }
    }
  } else {
    defaultPlugins.add('plugins/review-history.repeaty-plugin')
  }
  return Object.keys(bundle)
    .filter((name) => {
      if (name.endsWith('.map') || name.startsWith('.vite/')) return false
      if (name.startsWith('plugins/') && name.endsWith('.repeaty-plugin'))
        return defaultPlugins.has(name)
      return true
    })
    .sort()
}

export function offlinePlugin(): Plugin {
  let base = '/'
  return {
    name: 'repeaty-offline-shell',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      base = config.base
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const template = readFileSync(
          fileURLToPath(new URL('./service-worker.js', import.meta.url)),
          'utf8',
        )
        const publicFiles = [
          'favicon.svg',
          'icon-192.png',
          'icon-512.png',
          'manifest.webmanifest',
          'manifest.en.webmanifest',
          'example.csv',
          'example.en.csv',
          'licenses/ibm-plex.txt',
          'licenses/nuxt-ui.txt',
          'licenses/repeaty.txt',
          'skills/repeaty-cards/SKILL.md',
          'skills/repeaty-cards/example.csv',
        ]
        const precachedBundleFiles = selectPrecacheBundleFiles(bundle)
        const assets = [...new Set([...precachedBundleFiles, ...publicFiles])]
        const hash = createHash('sha256').update(template).update(base)
        for (const name of precachedBundleFiles) {
          const output = bundle[name]!
          hash.update(name)
          hash.update(output.type === 'chunk' ? output.code : output.source)
        }
        for (const name of publicFiles)
          hash.update(readFileSync(fileURLToPath(new URL(`../public/${name}`, import.meta.url))))
        const source = template
          .replace('__PRECACHE_FILES__', JSON.stringify(assets))
          .replace('__CACHE_VERSION__', JSON.stringify(hash.digest('hex').slice(0, 16)))
        this.emitFile({ type: 'asset', fileName: 'sw.js', source })
      },
    },
  }
}
