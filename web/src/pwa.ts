import { useSyncExternalStore } from 'react'

interface InstallPrompt extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

interface PwaState {
  support: 'unsupported' | 'deployment' | 'supported'
  offline: boolean
  installed: boolean
  installable: boolean
  ready: boolean
  updateReady: boolean
  error: string | null
}

const standalone = window.matchMedia('(display-mode: standalone)')
let state: PwaState = {
  support: !('serviceWorker' in navigator) ? 'unsupported' : !import.meta.env.PROD || !window.isSecureContext ? 'deployment' : 'supported',
  offline: !navigator.onLine,
  installed: standalone.matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone),
  installable: false,
  ready: false,
  updateReady: false,
  error: null,
}
const listeners = new Set<() => void>()
let installPrompt: InstallPrompt | null = null
let registration: ServiceWorkerRegistration | undefined
let started = false
let reloadOnUpdate = false

function publish(next: Partial<PwaState>) {
  state = { ...state, ...next }
  listeners.forEach((listener) => listener())
}

function waitingUpdate() {
  const active = registration?.active
  const waiting = registration?.waiting
  // A first installation can briefly be waiting before auto-activation.
  // Only a distinct installed worker replacing an active one is an update.
  return active && waiting && waiting !== active && waiting.state === 'installed' ? waiting : null
}

function syncWorkerState() {
  publish({
    ready: registration?.active?.state === 'activated',
    updateReady: Boolean(waitingUpdate()),
  })
}

export function usePwa() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, () => state)
}

export function startPwa() {
  if (started || location.pathname.startsWith('/share/')) return
  started = true
  window.addEventListener('online', () => publish({ offline: false }))
  window.addEventListener('offline', () => publish({ offline: true }))
  standalone.addEventListener('change', () => publish({ installed: standalone.matches }))
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    installPrompt = event as InstallPrompt
    publish({ installable: true })
  })
  window.addEventListener('appinstalled', () => {
    installPrompt = null
    publish({ installed: true, installable: false })
  })
  // The worker is generated only for production builds; never cache Vite/HMR.
  if (state.support !== 'supported') return
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    syncWorkerState()
    if (reloadOnUpdate) {
      reloadOnUpdate = false
      location.reload()
    }
  })
  void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then((reg) => {
    registration = reg
    const watched = new WeakSet<ServiceWorker>()
    const watch = () => {
      for (const worker of [reg.installing, reg.waiting, reg.active]) {
        if (!worker || watched.has(worker)) continue
        watched.add(worker)
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' || worker.state === 'activated') {
            publish({ error: null })
          } else if (worker.state === 'redundant' && !reg.active) {
            publish({ error: 'Offline setup failed. Reopen Pulse while online to retry.' })
          }
          watch()
        })
      }
      syncWorkerState()
    }
    reg.addEventListener('updatefound', watch)
    watch()
    void navigator.serviceWorker.ready.then(watch)
    // Check when returning to the workspace without interrupting active edits.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void reg.update().catch(() => {})
    })
  }).catch(() => publish({ error: 'Offline setup failed. Reopen Pulse while online to retry.' }))
}

export async function installPwa() {
  const prompt = installPrompt
  if (!prompt) return
  installPrompt = null
  publish({ installable: false, error: null })
  try {
    await prompt.prompt()
    await prompt.userChoice
  } catch {
    publish({ error: 'Installation did not finish. Try the install option in your browser menu.' })
  }
}

export function activatePwaUpdate() {
  const worker = waitingUpdate()
  if (!worker) {
    syncWorkerState()
    return
  }
  reloadOnUpdate = true
  worker.postMessage({ type: 'PULSE_ACTIVATE_UPDATE' })
}
