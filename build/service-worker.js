/* Build replaces these placeholders with this release's complete application shell. */
const FILES = __PRECACHE_FILES__
const VERSION = __CACHE_VERSION__
const PREFIX = 'repeaty-shell-' + encodeURIComponent(self.registration.scope) + '-'
const CACHE = PREFIX + VERSION
const SCOPE_PATH = new URL(self.registration.scope).pathname.replace(/\/?$/, '/')
const STATIC_ASSET_EXT =
  /\.(?:md|txt|csv|json|svg|png|jpe?g|webp|ico|webmanifest|repeaty-plugin|js|mjs|css|wasm|woff2?|ttf|otf|xml)$/i
const url = (path) => new URL(path, self.registration.scope).href
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE)
        await cache.addAll(FILES.map((path) => new Request(url(path), { cache: 'reload' })))
      } catch (error) {
        await caches.delete(CACHE)
        throw error
      }
    })(),
  )
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key)
      await self.clients.claim()
    })(),
  )
})
self.addEventListener('message', (event) => {
  if (event.data?.type === 'ACTIVATE_UPDATE') self.skipWaiting()
})
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return
  const { pathname } = new URL(request.url)
  const relativePath = pathname.startsWith(SCOPE_PATH)
    ? pathname.slice(SCOPE_PATH.length)
    : pathname.replace(/^\/+/, '')
  if (relativePath.startsWith('v1/') || relativePath === 'healthz') return
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE)
      // This versioned cache contains only the build's static shell. CORS requests
      // can add Origin after precaching; a server's Vary header must not hide it.
      const cached = await cache.match(request, { ignoreSearch: true, ignoreVary: true })
      if (request.mode === 'navigate') {
        if (cached) return cached
        if (STATIC_ASSET_EXT.test(relativePath)) return fetch(request)
        const shell = await cache.match(url('index.html'), { ignoreVary: true })
        if (shell) return shell
      }
      return cached ?? fetch(request)
    })(),
  )
})
