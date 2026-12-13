import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { offlinePlugin, selectPrecacheBundleFiles } from './offline'
import {
  findForbiddenStaticModules,
  isForbiddenStaticModule,
  staticIsolationGuard,
} from './static-isolation'
import { externalPlugins } from './external-plugins'
// @ts-expect-error ESM script without .d.mts declaration
import { checkStaticBuild } from '../scripts/check-static-build.mjs'

const tempDirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('offline precache filtering (H-31)', () => {
  it('excludes optional .repeaty-plugin bundles while keeping catalog.json and default plugins', () => {
    const catalog = [
      {
        id: 'review-history',
        path: 'plugins/review-history.repeaty-plugin',
        installByDefault: true,
      },
      { id: 'pdf-reader', path: 'plugins/pdf-reader.repeaty-plugin', installByDefault: false },
      {
        id: 'fsrs-optimizer',
        path: 'plugins/fsrs-optimizer.repeaty-plugin',
        installByDefault: false,
      },
    ]
    const bundle = {
      'index.html': { type: 'asset', source: '<html></html>' },
      'assets/app.js': { type: 'chunk', code: 'console.log(1)' },
      'assets/app.js.map': { type: 'asset', source: '{}' },
      '.vite/manifest.json': { type: 'asset', source: '{}' },
      'plugins/catalog.json': { type: 'asset', source: JSON.stringify(catalog) },
      'plugins/review-history.repeaty-plugin': { type: 'asset', source: '{"manifest":{}}' },
      'plugins/pdf-reader.repeaty-plugin': { type: 'asset', source: '{"manifest":{}}' },
      'plugins/fsrs-optimizer.repeaty-plugin': { type: 'asset', source: '{"manifest":{}}' },
    }

    const selected = selectPrecacheBundleFiles(bundle)
    expect(selected).toEqual([
      'assets/app.js',
      'index.html',
      'plugins/catalog.json',
      'plugins/review-history.repeaty-plugin',
    ])
    expect(selected).not.toContain('plugins/pdf-reader.repeaty-plugin')
    expect(selected).not.toContain('plugins/fsrs-optimizer.repeaty-plugin')
    expect(selected).not.toContain('.vite/manifest.json')
    expect(selected).not.toContain('assets/app.js.map')

    // Optional plugin packages remain emitted in bundle for on-demand fetching.
    const emitted = new Map<string, string>()
    const plugin = offlinePlugin()
    const hook = plugin.generateBundle!
    const generate = typeof hook === 'function' ? hook : hook.handler
    generate.call(
      {
        emitFile(asset: { fileName: string; source: string }) {
          emitted.set(asset.fileName, asset.source)
        },
      } as never,
      {} as never,
      bundle as never,
      false,
    )
    const sw = emitted.get('sw.js')!
    const files = JSON.parse(sw.match(/^const FILES = (.+)$/m)![1]!) as string[]
    expect(files).toContain('plugins/catalog.json')
    expect(files).toContain('plugins/review-history.repeaty-plugin')
    expect(files).not.toContain('plugins/pdf-reader.repeaty-plugin')
    expect(files).not.toContain('plugins/fsrs-optimizer.repeaty-plugin')
  })
})

describe('service worker navigation & subpath scope handling (H-31)', () => {
  interface WorkerEvent {
    request?: Request
    waitUntil: (task: Promise<unknown>) => void
    respondWith: (task: Promise<Response>) => void
  }

  function createWorker(scope: string, files: string[], responses: Record<string, string>) {
    const buckets = new Map<string, Map<string, { request: Request; response: Response }>>()
    const handlers = new Map<string, (event: WorkerEvent) => void>()
    let online = true
    const networkCalls: string[] = []
    const fetchMock = async (request: Request) => {
      networkCalls.push(request.url)
      if (!online) throw new Error('offline')
      const rel = new URL(request.url).pathname.slice(new URL(scope).pathname.length)
      return new Response(responses[rel] ?? `net:${rel}`, { headers: { Vary: 'Origin' } })
    }
    const caches = {
      async open(key: string) {
        if (!buckets.has(key)) buckets.set(key, new Map())
        const cache = buckets.get(key)!
        return {
          async addAll(requests: Request[]) {
            const list = await Promise.all(requests.map(fetchMock))
            requests.forEach((request, index) =>
              cache.set(request.url, { request, response: list[index]! }),
            )
          },
          async match(
            request: string | Request,
            options?: { ignoreSearch?: boolean; ignoreVary?: boolean },
          ) {
            let key = typeof request === 'string' ? request : request.url
            if (options?.ignoreSearch) key = key.split('?')[0]!
            const cached = cache.get(key)
            if (!cached) return
            return cached.response.clone()
          },
        }
      },
      async keys() {
        return [...buckets.keys()]
      },
      async delete(key: string) {
        return buckets.delete(key)
      },
    }
    const source = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8')
      .replace('__PRECACHE_FILES__', JSON.stringify(files))
      .replace('__CACHE_VERSION__', JSON.stringify('v1'))
    runInNewContext(source, {
      URL,
      Request,
      Response,
      encodeURIComponent,
      caches,
      fetch: fetchMock,
      self: {
        registration: { scope },
        clients: { async claim() {} },
        skipWaiting() {},
        addEventListener(type: string, handler: (event: WorkerEvent) => void) {
          handlers.set(type, handler)
        },
      },
    })
    async function dispatch(type: string, extra: Partial<WorkerEvent> = {}) {
      let responded = false
      let result: Promise<unknown> = Promise.resolve(undefined)
      handlers.get(type)!({
        ...extra,
        waitUntil(task) {
          result = task
        },
        respondWith(task) {
          responded = true
          result = task
        },
      })
      return { responded, value: await result }
    }
    return {
      dispatch,
      networkCalls,
      setOffline(value: boolean) {
        online = !value
      },
    }
  }

  it('serves precached non-HTML files directly on navigate and fetches uncached static files instead of index.html', async () => {
    const scope = 'https://repeaty.example/repeaty/'
    const worker = createWorker(
      scope,
      [
        'index.html',
        'skills/repeaty-cards/SKILL.md',
        'licenses/repeaty.txt',
        'plugins/catalog.json',
      ],
      {
        'index.html': '<html>app-shell</html>',
        'skills/repeaty-cards/SKILL.md': '# Repeaty Skill',
        'licenses/repeaty.txt': 'AGPL-3.0',
        'plugins/catalog.json': '[{"id":"review-history"}]',
        'plugins/pdf-reader.repeaty-plugin': '{"manifest":{"id":"pdf-reader"}}',
      },
    )
    await worker.dispatch('install')
    await worker.dispatch('activate')
    worker.networkCalls.length = 0

    // Navigating to precached static files serves the actual file even offline.
    worker.setOffline(true)
    for (const [rel, expected] of [
      ['skills/repeaty-cards/SKILL.md', '# Repeaty Skill'],
      ['licenses/repeaty.txt', 'AGPL-3.0'],
      ['plugins/catalog.json', '[{"id":"review-history"}]'],
    ] as const) {
      const request = new Request(scope + rel)
      Object.defineProperty(request, 'mode', { value: 'navigate' })
      const { responded, value } = await worker.dispatch('fetch', { request })
      expect(responded).toBe(true)
      expect(await (value as Response).text()).toBe(expected)
    }

    // Navigating to root or SPA route still falls back to index.html offline.
    for (const target of [scope, scope + '?page=cards', scope + 'cards']) {
      const request = new Request(target)
      Object.defineProperty(request, 'mode', { value: 'navigate' })
      const { value } = await worker.dispatch('fetch', { request })
      expect(await (value as Response).text()).toBe('<html>app-shell</html>')
    }

    // Navigating to an un-precached optional plugin fetches from network rather than returning index.html.
    worker.setOffline(false)
    const pluginNav = new Request(scope + 'plugins/pdf-reader.repeaty-plugin')
    Object.defineProperty(pluginNav, 'mode', { value: 'navigate' })
    const { value: pluginResp } = await worker.dispatch('fetch', { request: pluginNav })
    expect(await (pluginResp as Response).text()).toBe('{"manifest":{"id":"pdf-reader"}}')
    expect(worker.networkCalls).toContain(scope + 'plugins/pdf-reader.repeaty-plugin')
  })

  it('bypasses /v1/ and /healthz under both root and subpath deployments', async () => {
    for (const scope of ['https://repeaty.example/', 'https://repeaty.example/repeaty/']) {
      const worker = createWorker(scope, ['index.html'], { 'index.html': '<html>shell</html>' })
      await worker.dispatch('install')
      for (const path of ['v1/sync', 'v1/items/1', 'healthz']) {
        const request = new Request(scope + path)
        const { responded } = await worker.dispatch('fetch', { request })
        expect(responded).toBe(false)
      }
    }
  })
})

describe('static isolation guard (H-33)', () => {
  it('flags desktop, Tauri, and plugin source modules while allowing browser and node_modules code', () => {
    const root = '/repo/repeaty'
    const forbidden = [
      '/repo/repeaty/node_modules/@tauri-apps/api/core.js',
      '@tauri-apps/api/window',
      '/repo/repeaty/src/desktop/DesktopTitlebar.vue?vue&type=script',
      '/repo/repeaty/src/desktop/retirement.ts',
      '/repo/repeaty/src/plugins/platform-desktop.ts',
      '/repo/repeaty/src/collection-platform-desktop.ts',
      '/repo/repeaty/src/platform/desktop.ts',
      '/repo/repeaty/plugins/leetcode/src/index.ts',
      '/repo/repeaty/docs/examples/custom-plugin/src/index.ts',
      'C:\\repo\\repeaty\\src\\desktop\\workspaces.ts',
    ]
    for (const id of forbidden) {
      const checkRoot = id.startsWith('C:') ? 'C:\\repo\\repeaty' : root
      expect(isForbiddenStaticModule(id, checkRoot), id).toBe(true)
    }

    const allowed = [
      '/repo/repeaty/src/core/retirement.ts',
      '/repo/repeaty/src/plugins/platform-browser.ts',
      '/repo/repeaty/src/collection-platform-browser.ts',
      '/repo/repeaty/src/platform/static.ts',
      '/repo/repeaty/node_modules/markdown-it/lib/plugins/example.js',
      '/repo/repeaty/src/App.vue',
    ]
    for (const id of allowed) {
      expect(isForbiddenStaticModule(id, root), id).toBe(false)
    }
  })

  it('fails generateBundle when a statically imported desktop module is bundled into a chunk', () => {
    const root = '/repo/repeaty'
    const violations = findForbiddenStaticModules(
      {
        'assets/index.js': {
          type: 'chunk',
          fileName: 'assets/index.js',
          moduleIds: ['/repo/repeaty/src/main.ts', '/repo/repeaty/src/desktop/proxy.ts'],
        },
      },
      root,
    )
    expect(violations).toEqual([
      { chunk: 'assets/index.js', moduleId: '/repo/repeaty/src/desktop/proxy.ts' },
    ])

    const plugin = staticIsolationGuard()
    const configResolved = plugin.configResolved!
    ;(typeof configResolved === 'function' ? configResolved : configResolved.handler).call(
      {} as never,
      { root } as never,
    )
    const generateBundle = plugin.generateBundle!
    const run = typeof generateBundle === 'function' ? generateBundle : generateBundle.handler
    const errors: string[] = []
    run.call(
      {
        error(message: string) {
          errors.push(message)
        },
      } as never,
      {} as never,
      {
        'assets/index.js': {
          type: 'chunk',
          fileName: 'assets/index.js',
          moduleIds: ['/repo/repeaty/src/plugins/platform-desktop.ts'],
          modules: {},
        },
      } as never,
      false,
    )
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('src/plugins/platform-desktop.ts')
  })
})

describe('check-static-build script (H-33)', () => {
  async function createStaticDist() {
    const dir = await makeTempDir('repeaty-static-check-')
    await mkdir(join(dir, '.vite'), { recursive: true })
    await mkdir(join(dir, 'assets'), { recursive: true })
    await mkdir(join(dir, 'plugins'), { recursive: true })
    await writeFile(join(dir, 'index.html'), '<html></html>')
    await writeFile(join(dir, 'assets/app.js'), 'console.log("browser")')
    await writeFile(
      join(dir, '.vite/manifest.json'),
      JSON.stringify({ 'index.html': { file: 'assets/app.js', src: 'index.html' } }),
    )
    const catalog = [
      {
        id: 'review-history',
        kind: 'frontend',
        path: 'plugins/review-history.repeaty-plugin',
        installByDefault: true,
      },
      {
        id: 'pdf-reader',
        kind: 'frontend',
        path: 'plugins/pdf-reader.repeaty-plugin',
        installByDefault: false,
      },
    ]
    await writeFile(join(dir, 'plugins/catalog.json'), JSON.stringify(catalog))
    await writeFile(
      join(dir, 'plugins/review-history.repeaty-plugin'),
      JSON.stringify({ manifest: { id: 'review-history', kind: 'frontend' } }),
    )
    await writeFile(
      join(dir, 'plugins/pdf-reader.repeaty-plugin'),
      JSON.stringify({ manifest: { id: 'pdf-reader', kind: 'frontend' } }),
    )
    await writeFile(
      join(dir, 'sw.js'),
      `const FILES = ${JSON.stringify([
        'index.html',
        'assets/app.js',
        'plugins/catalog.json',
        'plugins/review-history.repeaty-plugin',
      ])}\n`,
    )
    return dir
  }

  it('passes a clean static artifact and removes .vite/manifest.json', async () => {
    const dir = await createStaticDist()
    await checkStaticBuild(dir)
    await expect(access(join(dir, '.vite/manifest.json'))).rejects.toThrow()
  })

  it('rejects kind: local catalog entries, leaked Tauri chunk references, and precached optional plugins', async () => {
    const localDir = await createStaticDist()
    await writeFile(
      join(localDir, 'plugins/catalog.json'),
      JSON.stringify([
        {
          id: 'leetcode',
          kind: 'local',
          path: 'plugins/leetcode.repeaty-plugin',
          installByDefault: true,
        },
      ]),
    )
    await expect(checkStaticBuild(localDir)).rejects.toThrow(/Local-only plugin/)

    const tauriDir = await createStaticDist()
    await writeFile(join(tauriDir, 'assets/app.js'), 'window.__TAURI_INTERNALS__.invoke()')
    await expect(checkStaticBuild(tauriDir)).rejects.toThrow(/Desktop runtime reference/)

    const precacheDir = await createStaticDist()
    await writeFile(
      join(precacheDir, 'sw.js'),
      `const FILES = ${JSON.stringify([
        'index.html',
        'assets/app.js',
        'plugins/catalog.json',
        'plugins/review-history.repeaty-plugin',
        'plugins/pdf-reader.repeaty-plugin',
      ])}\n`,
    )
    await expect(checkStaticBuild(precacheDir)).rejects.toThrow(/Optional plugin package/)
  })
})

describe('externalPlugins dev middleware (L-24)', () => {
  it('serves only requested allowed bundles and rejects local-only or invalid plugin paths in static mode', () => {
    let middleware:
      | ((
          req: { url?: string },
          res: { setHeader: (k: string, v: string) => void; end: (body: string) => void },
          next: (err?: unknown) => void,
        ) => void)
      | undefined
    const plugin = externalPlugins(false)
    const configure = plugin.configureServer!
    ;(typeof configure === 'function' ? configure : configure.handler).call(
      {} as never,
      {
        config: { base: '/repeaty/' },
        middlewares: {
          use(fn: typeof middleware) {
            middleware = fn
          },
        },
      } as never,
    )
    expect(middleware).toBeTypeOf('function')

    const headers: Record<string, string> = {}
    let body = ''
    let nextCalled = false
    middleware!(
      { url: '/repeaty/plugins/review-history.repeaty-plugin?v=1' },
      {
        setHeader(k, v) {
          headers[k] = v
        },
        end(v) {
          body = v
        },
      },
      () => {
        nextCalled = true
      },
    )
    expect(nextCalled).toBe(false)
    expect(headers['Content-Type']).toBe('application/json; charset=utf-8')
    expect(JSON.parse(body).manifest.id).toBe('review-history')

    // Local-only plugins and traversal attempts are not served in static mode.
    for (const blocked of [
      '/repeaty/plugins/leetcode.repeaty-plugin',
      '/repeaty/plugins/assistant.repeaty-plugin',
      '/repeaty/plugins/../package.json',
    ]) {
      let skipped = false
      middleware!({ url: blocked }, { setHeader() {}, end() {} }, (err) => {
        expect(err).toBeUndefined()
        skipped = true
      })
      expect(skipped, blocked).toBe(true)
    }

    // Catalog excludes local-only plugins in static mode.
    let catalogBody = ''
    middleware!(
      { url: '/repeaty/plugins/catalog.json' },
      {
        setHeader() {},
        end(v) {
          catalogBody = v
        },
      },
      () => {
        throw new Error('catalog should be served')
      },
    )
    const catalog = JSON.parse(catalogBody) as { id: string; kind: string }[]
    expect(catalog.length).toBeGreaterThan(0)
    expect(catalog.every((entry) => entry.kind !== 'local')).toBe(true)
  })
})
