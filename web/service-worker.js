// Build-time placeholders are filled by pwa-plugin.ts. No runtime data cache.
const CACHE_PREFIX = 'pulse-shell-'
const CACHE_NAME = CACHE_PREFIX + '__PULSE_VERSION__'
const ASSETS = __PULSE_ASSETS__
const STATIC_PATHS = new Set(ASSETS)

self.addEventListener('install', (event) => {
  // A failed download leaves the current worker active; never install half a shell.
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME)
    try {
      await cache.addAll(ASSETS.map((path) => new Request(path, { cache: 'reload' })))
    } catch (error) {
      await caches.delete(CACHE_NAME)
      throw error
    }
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) await caches.delete(name)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'PULSE_ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting())
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  // Only the root hash-routed app gets a navigation fallback. In particular,
  // /api/* and /share/* must never be intercepted or stored by this worker.
  const shell = request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')
  if (!shell && (url.search || !STATIC_PATHS.has(url.pathname))) return
  const path = shell ? '/index.html' : url.pathname
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME)
    return (await cache.match(path)) || fetch(request)
  })())
})
