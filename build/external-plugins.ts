import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

interface CachedPackage {
  mtimeMs: number
  size: number
  source: string
  manifest: Record<string, unknown>
}

const DEFAULT_INSTALLED_IDS = new Set(['review-history', 'leetcode'])
const PLUGIN_PATH_RE = /^plugins\/([a-z][a-z0-9-]{0,63})\.repeaty-plugin$/

/** Copies independently built packages; never compiles plugin source into the application. */
export function externalPlugins(desktop: boolean): Plugin {
  const ids = desktop
    ? [
        'review-history',
        'leetcode',
        'review-heatmap',
        'format-cleanup',
        'pdf-reader',
        'document-reader',
        'visual-occlusion',
        'obsidian',
        'readwise',
        'fsrs-optimizer',
        'study-statistics',
        'assistant',
        'web-lookup',
      ]
    : [
        'review-history',
        'review-heatmap',
        'format-cleanup',
        'pdf-reader',
        'document-reader',
        'visual-occlusion',
        'obsidian',
        'readwise',
        'fsrs-optimizer',
        'study-statistics',
        'web-lookup',
      ]
  const allowedIds = new Set(ids)
  const packageCache = new Map<string, CachedPackage>()
  let catalogCache: { signature: string; source: string } | undefined

  function readPackage(id: string): CachedPackage {
    const filePath = fileURLToPath(
      new URL(`../plugins/packages/${id}.repeaty-plugin`, import.meta.url),
    )
    const stat = statSync(filePath)
    const cached = packageCache.get(id)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached
    const bundle = JSON.parse(readFileSync(filePath, 'utf8')) as {
      manifest: Record<string, unknown>
    }
    const entry: CachedPackage = {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      source: JSON.stringify(bundle),
      manifest: bundle.manifest,
    }
    packageCache.set(id, entry)
    return entry
  }

  function readCatalog(): string {
    const entries = ids.map((id) => ({ id, pkg: readPackage(id) }))
    const signature = entries.map(({ id, pkg }) => `${id}:${pkg.mtimeMs}:${pkg.size}`).join('|')
    if (catalogCache?.signature === signature) return catalogCache.source
    const catalog = entries.map(({ id, pkg }) => ({
      ...pkg.manifest,
      path: `plugins/${id}.repeaty-plugin`,
      installByDefault: DEFAULT_INSTALLED_IDS.has(id),
    }))
    const source = JSON.stringify(catalog)
    catalogCache = { signature, source }
    return source
  }

  function readResource(path: string): string | undefined {
    if (path === 'plugins/catalog.json') return readCatalog()
    const match = PLUGIN_PATH_RE.exec(path)
    if (!match) return undefined
    const id = match[1]!
    if (!allowedIds.has(id)) return undefined
    return readPackage(id).source
  }

  return {
    name: 'repeaty-external-plugin-packages',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? '').split('?')[0]!
        const path = pathname.startsWith(server.config.base)
          ? pathname.slice(server.config.base.length)
          : pathname.replace(/^\//, '')
        if (!path.startsWith('plugins/')) return next()
        try {
          const source = readResource(path)
          if (source === undefined) return next()
          response.setHeader('Content-Type', 'application/json; charset=utf-8')
          response.setHeader('Cache-Control', 'no-store')
          response.end(source)
        } catch (error) {
          next(error)
        }
      })
    },
    generateBundle() {
      for (const id of ids) {
        this.emitFile({
          type: 'asset',
          fileName: `plugins/${id}.repeaty-plugin`,
          source: readPackage(id).source,
        })
      }
      this.emitFile({
        type: 'asset',
        fileName: 'plugins/catalog.json',
        source: readCatalog(),
      })
    },
  }
}
