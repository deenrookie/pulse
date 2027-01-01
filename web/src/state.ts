// Central state hook: live flow list via SSE, intercept queue, repeater tabs.
import { useCallback, useEffect, useRef, useState } from 'react'
import * as api from './api'
import type { EditableRequest, Flow, FlowMeta, InterceptSummary, RepeaterTab, Status } from './types'
import { armRepeaterTab } from './repeaterNav'
import { rawToRequest, requestToRaw } from './components/RawEditor'

const MAX_ROWS = 5000

export interface Toast {
  text: string
  kind: 'ok' | 'err'
}

export type RepeaterRaw = { text: string; url: string; __id: string | null }
type RepeaterDraft = { raw: RepeaterRaw; pending: boolean; error: string | null }

export function usePulse() {
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)
  /** the API has never answered — the panel can't reach a Pulse instance */
  const [apiError, setApiError] = useState(false)
  const [flows, setFlows] = useState<FlowMeta[]>([])
  const [total, setTotal] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedFlow, setSelectedFlow] = useState<Flow | null>(null)
  const [intercept, setIntercept] = useState<InterceptSummary>({ enabled: false, capacity: 50, pending: [] })
  const [repeaterTabs, setRepeaterTabs] = useState<RepeaterTab[]>([])
  const [toast, setToast] = useState<Toast | null>(null)
  const [toastLeaving, setToastLeaving] = useState(false)
  const toastTimer = useRef<number | undefined>(undefined)
  const selectedIdRef = useRef<string | null>(null)
  selectedIdRef.current = selectedId

  // Drafts belong to the application, not the mounted Repeater view. Keep the
  // exact editor text and origin through tab/view navigation and async writes.
  const repeaterDrafts = useRef(new Map<string, RepeaterDraft>()).current
  const repeaterSaving = useRef(new Map<string, Promise<void>>()).current
  const repeaterSending = useRef(new Set<string>()).current
  const sendWriteBarrier = useRef(new Set<string>()).current
  const draftTimers = useRef(new Map<string, number>()).current
  const tabVersions = useRef(new Map<string, number>()).current
  const [, redrawDrafts] = useState(0)
  const touchTab = useCallback((id: string) => {
    tabVersions.set(id, (tabVersions.get(id) ?? 0) + 1)
    redrawDrafts((n) => n + 1)
  }, [tabVersions])

  const repeaterRefresh = useCallback(async () => {
    const versions = new Map(tabVersions)
    const r = await api.listRepeater()
    setRepeaterTabs((prev) => {
      const changed = (id: string) => versions.get(id) !== tabVersions.get(id)
      const incoming = r.tabs.flatMap((tab) => {
        if (!changed(tab.id)) return [tab]
        const current = prev.find((t) => t.id === tab.id)
        return current ? [current] : []
      })
      // An older list response must not delete a locally changed/created tab.
      return [...incoming, ...prev.filter((t) => changed(t.id) && !r.tabs.some((x) => x.id === t.id))]
    })
  }, [tabVersions])

  const flushRepeaterDraft = useCallback((id: string): Promise<void> => {
    const running = repeaterSaving.get(id)
    if (running) return running
    if (sendWriteBarrier.has(id)) return Promise.resolve()
    window.clearTimeout(draftTimers.get(id))
    draftTimers.delete(id)
    const task = (async () => {
      let draft = repeaterDrafts.get(id)
      while (draft?.pending && !sendWriteBarrier.has(id)) {
        const snapshot = draft
        snapshot.error = null
        touchTab(id)
        try {
          const saved = await api.updateRepeaterTab(id, rawToRequest(snapshot.raw.text, snapshot.raw.url))
          // PUT returns the updated tab; it does not broadcast an SSE event.
          setRepeaterTabs((prev) => prev.map((t) => t.id === id ? saved : t))
          if (repeaterDrafts.get(id) === snapshot && !sendWriteBarrier.has(id)) snapshot.pending = false
        } catch (e) {
          if (repeaterDrafts.get(id) === snapshot) {
            snapshot.error = e instanceof Error ? e.message : 'Could not save this draft.'
            break
          }
        } finally {
          touchTab(id)
        }
        draft = repeaterDrafts.get(id)
      }
    })()
    repeaterSaving.set(id, task)
    redrawDrafts((n) => n + 1)
    void task.finally(() => { repeaterSaving.delete(id); redrawDrafts((n) => n + 1) })
    return task
  }, [repeaterDrafts, repeaterSaving, sendWriteBarrier, draftTimers, touchTab])

  const editRepeaterDraft = useCallback((raw: RepeaterRaw) => {
    if (!raw.__id) return
    const id = raw.__id
    repeaterDrafts.set(id, { raw, pending: true, error: null })
    touchTab(id)
    window.clearTimeout(draftTimers.get(id))
    draftTimers.set(id, window.setTimeout(() => void flushRepeaterDraft(id), 800))
  }, [repeaterDrafts, draftTimers, flushRepeaterDraft, touchTab])

  useEffect(() => {
    const retry = () => { for (const [id, d] of repeaterDrafts) if (d.pending) void flushRepeaterDraft(id) }
    const warn = (e: BeforeUnloadEvent) => {
      if (repeaterSending.size || [...repeaterDrafts.values()].some((d) => d.pending)) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('online', retry)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('online', retry)
      window.removeEventListener('beforeunload', warn)
      for (const timer of draftTimers.values()) window.clearTimeout(timer)
    }
  }, [repeaterDrafts, repeaterSending, draftTimers, flushRepeaterDraft])

  const notify = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    setToastLeaving(false)
    setToast({ text, kind })
    window.clearTimeout(toastTimer.current)
    // play the CSS exit transition before unmounting
    toastTimer.current = window.setTimeout(() => {
      setToastLeaving(true)
      toastTimer.current = window.setTimeout(() => setToast(null), 200)
    }, 2400)
  }, [])

  // toast bridge: components without a pulse handle (e.g. RawEditor) dispatch
  // window event 'pulse:notify' with { text, kind }
  useEffect(() => {
    const onToast = (e: Event) => {
      const d = (e as CustomEvent<{ text: string; kind?: Toast['kind'] }>).detail
      if (d?.text) notify(d.text, d.kind ?? 'ok')
    }
    window.addEventListener('pulse:notify', onToast)
    return () => window.removeEventListener('pulse:notify', onToast)
  }, [notify])

  const metaOfFlow = (fl: Flow): FlowMeta => ({
    id: fl.id,
    method: fl.request.method,
    url: fl.request.url,
    host: hostOf(fl.request.url),
    path: pathOf(fl.request.url),
    statusCode: fl.response?.statusCode ?? 0,
    contentType: headerOf(fl.response?.headers ?? [], 'content-type'),
    reqSize: b64Size(fl.request.body),
    respSize: fl.response ? b64Size(fl.response.body) : 0,
    durationMs: fl.response?.durationMs ?? 0,
    state: fl.state,
    timestamp: fl.request.timestamp,
    source: fl.request.source,
    wsCount: fl.ws ? fl.ws.length : 0,
    highlight: fl.highlight,
  })

  // Initial load + one long-lived SSE subscription.
  useEffect(() => {
    let alive = true
    const refreshStatus = () =>
      api
        .getPulseStatus()
        .then((s) => {
          if (!alive) return
          setStatus(s)
          setApiError(false)
        })
        .catch(() => alive && setApiError(true))
    const refreshIntercept = () => api.getIntercept().then((s) => alive && setIntercept(s)).catch(() => {})
    const refreshRepeater = () => repeaterRefresh().catch(() => {})
    const refreshInterceptSoon = debounce(refreshIntercept, 150)

    api
      .listFlows()
      .then(({ total, items }) => {
        if (!alive) return
        setTotal(total)
        setFlows(items.slice(-MAX_ROWS))
      })
      .catch(() => {})
    // flow annotations (star/note) update the affected row in place
    const onAnno = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; star?: boolean; note?: string }>).detail
      if (!d?.id) return
      setFlows((prev) => prev.map((m) => (m.id === d.id ? { ...m, star: d.star ?? m.star, note: d.note ?? m.note } : m)))
    }
    window.addEventListener('pulse:flow-annotated', onAnno)

    refreshStatus()
    refreshIntercept()
    refreshRepeater()

    const close = api.subscribeEvents({
      onOpen: () => setConnected(true),
      onClose: () => setConnected(false),
      onFlow: (fl) => {
        setFlows((prev) => {
          const next = prev.length >= MAX_ROWS ? prev.slice(prev.length - MAX_ROWS + 1) : prev.slice()
          next.push(metaOfFlow(fl))
          return next
        })
        setTotal((t) => t + 1)
      },
      onFlowUpdate: (fl) => {
        setFlows((prev) => {
          const idx = prev.findIndex((m) => m.id === fl.id)
          if (idx < 0) return prev
          const next = prev.slice()
          next[idx] = metaOfFlow(fl)
          return next
        })
        if (fl.id === selectedIdRef.current) setSelectedFlow(fl)
      },
      onIntercept: () => refreshInterceptSoon(),
    })

    const statusTimer = window.setInterval(refreshStatus, 10000)
    return () => {
      alive = false
      close()
      window.clearInterval(statusTimer)
      window.removeEventListener('pulse:flow-annotated', onAnno)
    }
  }, [])

  // Full detail fetch on selection; live updates arrive via SSE.
  useEffect(() => {
    if (!selectedId) {
      setSelectedFlow(null)
      return
    }
    let alive = true
    api
      .getFlow(selectedId)
      .then((fl) => alive && setSelectedFlow(fl))
      .catch(() => alive && setSelectedFlow(null))
    return () => {
      alive = false
    }
  }, [selectedId])

  const selectFlow = useCallback((id: string | null) => setSelectedId(id), [])

  const clearAllFlows = useCallback(async () => {
    try {
      await api.clearFlows()
      setFlows([])
      setTotal(0)
      setSelectedId(null)
      setSelectedFlow(null)
      notify('History cleared')
    } catch (e) {
      notify(`Clear failed: ${(e as Error).message}`, 'err')
    }
  }, [notify])

  const removeFlow = useCallback(
    async (id: string) => {
      try {
        await api.deleteFlow(id)
        setFlows((prev) => prev.filter((m) => m.id !== id))
        setTotal((t) => Math.max(0, t - 1))
        if (selectedId === id) setSelectedId(null)
      } catch (e) {
        notify(`Delete failed: ${(e as Error).message}`, 'err')
      }
    },
    [selectedId, notify],
  )

  const toggleInterceptResp = useCallback(
    async (respEnabled: boolean) => {
      setIntercept((prev) => ({ ...prev, respEnabled }))
      try {
        const s = await api.setInterceptRespEnabled(respEnabled)
        setIntercept(s)
        notify(respEnabled ? 'Response intercept is on — responses are held before the client' : 'Response intercept is off')
      } catch (e) {
        notify(`Toggle failed: ${(e as Error).message}`, 'err')
      }
    },
    [notify],
  )

  const toggleIntercept = useCallback(
    async (enabled: boolean) => {
      setIntercept((prev) => ({ ...prev, enabled }))
      try {
        const s = await api.setInterceptEnabled(enabled)
        setIntercept(s)
        notify(enabled ? 'Intercept is on — requests are being held' : 'Intercept is off')
      } catch (e) {
        notify(`Toggle failed: ${(e as Error).message}`, 'err')
      }
    },
    [notify],
  )

  const refreshIntercept = useCallback(() => {
    api.getIntercept().then(setIntercept).catch(() => {})
  }, [])

  const forwardPending = useCallback(
    async (id: string, request?: EditableRequest) => {
      await api.forwardHeld(id, request)
      refreshIntercept()
    },
    [refreshIntercept],
  )

  const dropPending = useCallback(
    async (id: string) => {
      await api.dropHeld(id)
      refreshIntercept()
    },
    [refreshIntercept],
  )

  const sendToRepeater = useCallback(
    async (flowId: string) => {
      try {
        const tab = await api.createRepeaterTab({ flowId })
        armRepeaterTab(tab.id)
        await repeaterRefresh()
        notify(`Sent to Repeater (${tab.id})`)
        return true
      } catch (e) {
        notify(`Send to Repeater failed: ${(e as Error).message}`, 'err')
        return false
      }
    },
    [notify, repeaterRefresh],
  )

  // Intercept's held requests are not flows — same outcome from a parsed
  // request object (tab created, Repeater badge refreshed, exact tab armed)
  const sendRequestToRepeater = useCallback(
    async (request: EditableRequest) => {
      try {
        const tab = await api.createRepeaterTab({ request })
        armRepeaterTab(tab.id)
        await repeaterRefresh()
        notify(`Sent to Repeater (${tab.id})`)
        return true
      } catch (e) {
        notify(`Send to Repeater failed: ${(e as Error).message}`, 'err')
        return false
      }
    },
    [notify, repeaterRefresh],
  )

  // blank tab with a sensible default request (API needs flowId or request)
  const newRepeaterTab = useCallback(async () => {
    try {
      const tab = await api.createRepeaterTab({
        request: {
          method: 'GET',
          url: 'https://example.com/',
          httpVersion: 'HTTP/1.1',
          headers: [{ name: 'Host', value: 'example.com' }, { name: 'User-Agent', value: 'Pulse' }, { name: 'Accept', value: '*/*' }, { name: 'Connection', value: 'close' }],
          body: '',
        },
      })
      await repeaterRefresh()
      return tab.id
    } catch (e) {
      notify(`New tab failed: ${(e as Error).message}`, 'err')
      return null
    }
  }, [notify, repeaterRefresh])

  const repeaterSend = useCallback(
    async (id: string, request?: EditableRequest) => {
      if (repeaterSending.has(id)) return
      repeaterSending.add(id)
      sendWriteBarrier.add(id)
      touchTab(id)
      try {
        // POST /send writes its snapshot before performing the request. No PUT
        // may race that write; finish an existing PUT before sending snapshot A.
        await repeaterSaving.get(id)
        const r0 = await api.sendRepeaterTab(id, request)
        const fl = r0.flow
        if (fl.state === 'error') {
          notify(`Send failed: ${fl.error ?? 'unknown error'}`, 'err')
        } else if (fl.response) {
          notify(`Sent · ${fl.response.statusCode} ${fl.response.reason || ''} · ${fl.response.durationMs}ms`)
        } else {
          notify('Sent · no response')
        }
        await repeaterRefresh()
      } finally {
        // Even a failed send may have written A. Re-save the latest editor
        // snapshot B, and keep it pending/protected if that write fails.
        const draft = repeaterDrafts.get(id)
        if (draft) draft.pending = true
        sendWriteBarrier.delete(id)
        touchTab(id)
        await flushRepeaterDraft(id)
        repeaterSending.delete(id)
        touchTab(id)
      }
    },
    [notify, repeaterRefresh, repeaterSending, repeaterSaving, repeaterDrafts, sendWriteBarrier, flushRepeaterDraft, touchTab],
  )

  const repeaterSave = useCallback(async (id: string, request: EditableRequest) => {
    editRepeaterDraft({ __id: id, text: requestToRaw(request as RepeaterTab['request']), url: request.url })
    await flushRepeaterDraft(id)
  }, [editRepeaterDraft, flushRepeaterDraft])

  const repeaterDelete = useCallback(async (id: string) => {
    if (repeaterSending.has(id)) return
    window.clearTimeout(draftTimers.get(id))
    await repeaterSaving.get(id)
    await api.deleteRepeaterTab(id)
    repeaterDrafts.delete(id)
    touchTab(id)
    setRepeaterTabs((prev) => prev.filter((t) => t.id !== id))
  }, [repeaterSending, repeaterSaving, repeaterDrafts, draftTimers, touchTab])

  return {
    connected,
    apiError,
    status,
    flows,
    total,
    selectedId,
    selectedFlow,
    selectFlow,
    clearAllFlows,
    removeFlow,
    intercept,
    toggleIntercept,
    toggleInterceptResp,
    refreshIntercept,
    forwardPending,
    dropPending,
    repeaterTabs,
    repeaterDrafts,
    repeaterSaving,
    repeaterSending,
    editRepeaterDraft,
    flushRepeaterDraft,
    repeaterRefresh,
    sendToRepeater,
    sendRequestToRepeater,
    newRepeaterTab,
    repeaterSend,
    repeaterSave,
    repeaterDelete,
    toast,
    toastLeaving,
    notify,
  }
}

export type PulseState = ReturnType<typeof usePulse>

// ---------- small local helpers ----------

function b64Size(b64: string | null | undefined): number {
  return b64 ? Math.floor((b64.length * 3) / 4) : 0
}

function debounce<F extends (...args: never[]) => void>(fn: F, ms: number): F {
  let t: number | undefined
  return ((...args: Parameters<F>) => {
    window.clearTimeout(t)
    t = window.setTimeout(() => fn(...args), ms)
  }) as F
}

function hostOf(url: string): string {
  const m = url.match(/^\w+:\/\/([^/?#]+)/)
  return m ? m[1] : url
}

function pathOf(url: string): string {
  const i = url.indexOf('://')
  const rest = i >= 0 ? url.slice(i + 3) : url
  const j = rest.indexOf('/')
  return j >= 0 ? rest.slice(j) : '/'
}

function headerOf(headers: { name: string; value: string }[], name: string): string {
  const h = headers.find((x) => x.name.toLowerCase() === name)
  return h?.value ?? ''
}
