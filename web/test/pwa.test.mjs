import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

const template = readFileSync(new URL('../service-worker.js', import.meta.url), 'utf8')
const assets = ['/index.html', '/assets/app-test.js', '/assets/app-test.css', '/icon-192.png', '/manifest.webmanifest']

function worker({ failInstall = false } = {}) {
  const events = new Map()
  const saved = new Map(assets.map((path) => [path, { cached: path }]))
  const deleted = [], fetched = [], installed = []
  let claims = 0, skips = 0
  const cache = {
    async addAll(requests) {
      installed.push(...requests)
      if (failInstall) throw new Error('Download failed')
    },
    async match(path) { return saved.get(path) },
  }
  const context = {
    self: {
      location: { origin: 'https://pulse.test' },
      addEventListener: (name, handler) => events.set(name, handler),
      clients: { async claim() { claims++ } },
      async skipWaiting() { skips++ },
    },
    caches: {
      async open(name) { assert.equal(name, 'pulse-shell-test-version'); return cache },
      async keys() { return ['pulse-shell-old', 'pulse-shell-test-version', 'unrelated-app'] },
      async delete(name) { deleted.push(name) },
    },
    Request: class { constructor(url, options) { this.url = url; this.options = options } },
    URL, Set,
    async fetch(request) { fetched.push(request.url); return { network: request.url } },
  }
  vm.runInNewContext(template.replace('__PULSE_VERSION__', 'test-version').replace('__PULSE_ASSETS__', JSON.stringify(assets)), context)
  return {
    saved, deleted, fetched, installed,
    get claims() { return claims }, get skips() { return skips },
    async event(name, properties = {}) {
      const promises = []
      events.get(name)({ ...properties, waitUntil: (promise) => promises.push(promise) })
      await Promise.all(promises)
    },
    fetch(path, overrides = {}) {
      let response
      events.get('fetch')({
        request: { url: new URL(path, 'https://pulse.test').href, method: 'GET', mode: 'cors', ...overrides },
        respondWith: (promise) => { response = promise },
      })
      return response
    },
  }
}

test('installation precaches only the build allowlist, without activating over open edits', async () => {
  const sw = worker()
  await sw.event('install')
  assert.deepEqual(sw.installed.map((request) => request.url), assets)
  assert.ok(sw.installed.every((request) => request.options.cache === 'reload'))
  assert.equal(sw.skips, 0)
})

test('failed installation removes the incomplete cache and rejects', async () => {
  const sw = worker({ failInstall: true })
  await assert.rejects(sw.event('install'), /Download failed/)
  assert.deepEqual(sw.deleted, ['pulse-shell-test-version'])
  assert.equal(sw.claims, 0)
})

test('activation deletes only obsolete Pulse caches', async () => {
  const sw = worker()
  await sw.event('activate')
  assert.deepEqual(sw.deleted, ['pulse-shell-old'])
  assert.equal(sw.claims, 1)
})

test('only an explicit update message activates the waiting worker', async () => {
  const sw = worker()
  await sw.event('message', { data: { type: 'OTHER' } })
  assert.equal(sw.skips, 0)
  await sw.event('message', { data: { type: 'PULSE_ACTIVATE_UPDATE' } })
  assert.equal(sw.skips, 1)
})

test('root and hash-route navigation use the offline app shell', async () => {
  const sw = worker()
  for (const path of ['/', '/#/repeater?tab=tab-1', '/index.html', '/?launch=1']) {
    assert.deepEqual(await sw.fetch(path, { mode: 'navigate' }), { cached: '/index.html' })
  }
  assert.deepEqual(sw.fetched, [])
})

test('all static allowlist resources work without the network', async () => {
  const sw = worker()
  for (const path of assets) assert.deepEqual(await sw.fetch(path), { cached: path })
  assert.deepEqual(sw.fetched, [])
})

test('API, SSE, shares, cross-origin, unknown and query-bearing assets bypass the cache', () => {
  const sw = worker()
  for (const path of ['/api/status', '/api/events', '/api/repeater/1/send', '/share/secret', '/share/secret/data', '/share/secret/decode', '/unknown', '/assets/unknown.js', '/assets/app-test.js?secret=1', 'https://remote.test/assets/app-test.js', '/sw.js']) {
    assert.equal(sw.fetch(path), undefined, path)
    assert.equal(sw.fetch(path, { mode: 'navigate' }), undefined, path)
  }
  assert.equal(sw.fetch('/index.html', { method: 'POST', mode: 'navigate' }), undefined)
  assert.equal(sw.fetch('/assets/app-test.js', { method: 'PUT' }), undefined)
  assert.deepEqual(sw.fetched, [])
})

test('a missing static cache entry goes to the network without adding runtime data', async () => {
  const sw = worker()
  sw.saved.delete('/assets/app-test.js')
  assert.deepEqual(await sw.fetch('/assets/app-test.js'), { network: 'https://pulse.test/assets/app-test.js' })
  assert.equal(sw.saved.has('/assets/app-test.js'), false)
})

test('manifest has a stable identity, standalone launch and correctly sized PNG icons', () => {
  const manifest = JSON.parse(readFileSync(new URL('../pwa-assets/manifest.webmanifest', import.meta.url), 'utf8'))
  assert.equal(manifest.id, '/')
  assert.equal(manifest.scope, '/')
  assert.equal(manifest.start_url, '/#/proxy')
  assert.equal(manifest.display, 'standalone')
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ['192x192', '512x512'])
  assert.ok(manifest.icons.some((icon) => icon.purpose.includes('maskable')))
  for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
    const png = readFileSync(new URL(`../pwa-assets/${name}`, import.meta.url))
    assert.equal(png.subarray(1, 4).toString(), 'PNG')
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
  }
})

// Exercise the actual client module with controlled browser lifecycle events.
// First installation can briefly expose registration.waiting without an old
// active worker, which must never be presented as an available update.
function eventSource(properties = {}) {
  const listeners = new Map()
  return Object.assign(properties, {
    addEventListener(name, listener) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(listener)
    },
    emit(name) { for (const listener of listeners.get(name) ?? []) listener() },
  })
}

function lifecycleWorker(state) {
  return eventSource({ state, messages: [], postMessage(message) { this.messages.push(message) } })
}

async function pwaClient({ active = null, waiting = null, installing = null, supported = true, secure = true, production = true } = {}) {
  const reg = eventSource({ active, waiting, installing })
  let resolveReady
  const serviceWorker = eventSource({
    controller: active,
    register: async () => reg,
    ready: new Promise((resolve) => { resolveReady = resolve }),
  })
  let reloads = 0
  const context = {
    exports: {},
    require: (name) => {
      assert.equal(name, 'react')
      return { useSyncExternalStore: (_subscribe, snapshot) => snapshot() }
    },
    window: eventSource({ isSecureContext: secure, matchMedia: () => eventSource({ matches: false }) }),
    document: eventSource({ visibilityState: 'visible' }),
    navigator: { onLine: true, ...(supported ? { serviceWorker } : {}) },
    location: { pathname: '/', reload: () => { reloads++ } },
  }
  const source = readFileSync(new URL('../src/pwa.ts', import.meta.url), 'utf8').replaceAll('import.meta.env.PROD', String(production))
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } })
  vm.runInNewContext(outputText, context)
  context.exports.startPwa()
  await Promise.resolve()
  return {
    reg, serviceWorker, api: context.exports,
    get state() { return context.exports.usePwa() },
    get reloads() { return reloads },
    async ready() { resolveReady(reg); await Promise.resolve() },
  }
}

test('first install transient waiting never displays an update and becomes offline-ready without reloading', async () => {
  const first = lifecycleWorker('installing')
  const client = await pwaClient({ installing: first })
  assert.equal(client.state.updateReady, false)
  client.reg.installing = null
  client.reg.waiting = first
  first.state = 'installed'
  first.emit('statechange')
  assert.equal(client.state.updateReady, false, 'first installation is not an update')
  client.api.activatePwaUpdate()
  assert.equal(first.messages.length, 0)
  client.reg.waiting = null
  client.reg.active = first
  first.state = 'activating'
  first.emit('statechange')
  client.serviceWorker.controller = first
  client.serviceWorker.emit('controllerchange')
  first.state = 'activated'
  first.emit('statechange')
  await client.ready()
  assert.equal(client.state.ready, true)
  assert.equal(client.state.updateReady, false)
  assert.equal(client.reloads, 0)
})

test('registration during the initial transient waiting stage does not offer an update', async () => {
  const first = lifecycleWorker('installed')
  const client = await pwaClient({ waiting: first })
  assert.equal(client.state.updateReady, false)
  client.reg.waiting = null
  client.reg.active = first
  first.state = 'activated'
  first.emit('statechange')
  await client.ready()
  assert.equal(client.state.ready, true)
  assert.equal(client.state.updateReady, false)
})

test('a genuine waiting update reloads only after the user activates it, once', async () => {
  const previous = lifecycleWorker('activated')
  const next = lifecycleWorker('installing')
  const client = await pwaClient({ active: previous, installing: next })
  assert.equal(client.state.updateReady, false)
  client.reg.installing = null
  client.reg.waiting = next
  next.state = 'installed'
  next.emit('statechange')
  assert.equal(client.state.updateReady, true)
  assert.equal(client.reloads, 0)
  assert.equal(next.messages.length, 0)
  client.api.activatePwaUpdate()
  assert.equal(next.messages[0].type, 'PULSE_ACTIVATE_UPDATE')
  assert.equal(client.reloads, 0)
  client.reg.waiting = null
  client.reg.active = next
  next.state = 'activating'
  next.emit('statechange')
  assert.equal(client.state.updateReady, false)
  client.serviceWorker.controller = next
  client.serviceWorker.emit('controllerchange')
  client.serviceWorker.emit('controllerchange')
  assert.equal(client.reloads, 1)
})

test('an already-waiting update activated by another tab clears the notice without reloading this tab', async () => {
  const previous = lifecycleWorker('activated')
  const next = lifecycleWorker('installed')
  const client = await pwaClient({ active: previous, waiting: next })
  assert.equal(client.state.updateReady, true)
  client.reg.waiting = null
  client.reg.active = next
  next.state = 'activated'
  next.emit('statechange')
  client.serviceWorker.controller = next
  client.serviceWorker.emit('controllerchange')
  assert.equal(client.state.updateReady, false)
  assert.equal(client.reloads, 0)
})

test('stale update click clears the notice if the waiting worker has already gone away', async () => {
  const client = await pwaClient({ active: lifecycleWorker('activated'), waiting: lifecycleWorker('installed') })
  assert.equal(client.state.updateReady, true)
  client.reg.waiting = null
  client.api.activatePwaUpdate()
  assert.equal(client.state.updateReady, false)
  assert.equal(client.reloads, 0)
})

test('capability injection distinguishes unsupported browsers from deployment requirements and pending setup', async () => {
  const unsupported = await pwaClient({ supported: false })
  assert.equal(unsupported.state.support, 'unsupported')
  assert.equal(unsupported.state.ready, false)
  assert.equal(unsupported.state.installable, false)
  assert.equal((await pwaClient({ secure: false })).state.support, 'deployment')
  assert.equal((await pwaClient({ production: false })).state.support, 'deployment')
  const pending = await pwaClient()
  assert.equal(pending.state.support, 'supported')
  assert.equal(pending.state.ready, false)
  assert.equal(pending.state.updateReady, false)
})
