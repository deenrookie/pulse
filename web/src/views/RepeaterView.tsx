import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ShareDialog from '../components/ShareDialog'
import type { ShareSource } from '../api'
import { rawToRequest, requestToRaw } from '../components/RawEditor'
import { applyPluginToRequest, listPlugins } from '../api'
import type { PluginApplyResult } from '../types'
import { RequestInspector } from '../components/MessageViewer'
import { ResponseInspector } from '../components/MessageViewer'
import Split from '../ui/Split'
import Icon from '../ui/Icon'
import Empty from '../ui/Empty'
import ContextMenu, { type MenuItem } from '../components/ContextMenu'
import MarkEditor, { type Mark } from '../ui/MarkEditor'
import { colorTriplet } from '../ui/palette'
import { bodyToText, copyToClipboard, createRepeaterTab, encodeBody } from '../api'
import { DiffView } from '../ui/Diff'
import type { PulseState, RepeaterRaw } from '../state'
import type { RepeaterTab } from '../types'
import { consumeRepeaterTab, lastRepeaterTab, pendingRepeaterTab } from '../repeaterNav'

const MARKS_KEY = 'pulse.marks'

function loadMarks(): Record<string, Mark> {
  try {
    const raw = JSON.parse(localStorage.getItem(MARKS_KEY) ?? '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

/** view params from the address bar: #/repeater?tab=tab-3 */
function viewParam(name: string): string | null {
  const h = window.location.hash
  const q = h.includes('?') ? h.slice(h.indexOf('?') + 1) : ''
  return new URLSearchParams(q).get(name)
}

// Burp-style request options, applied to every Repeater tab (persisted).
const AUTOCL_KEY = 'pulse.repeater.autocl'

function loadAutoCL(): boolean {
  try {
    return localStorage.getItem(AUTOCL_KEY) !== '0'
  } catch {
    return true
  }
}

function ApplyPluginButton({ raw, fallbackUrl, onApplied }: { raw: string; fallbackUrl: string; onApplied: (next: string, url: string) => void }) {
  const [open, setOpen] = useState(false)
  const [plugins, setPlugins] = useState<{ file: string; name: string }[]>([])
  const [result, setResult] = useState<PluginApplyResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [showResult, setShowResult] = useState(false)

  const openPicker = async () => {
    setOpen(true)
    setResult(null)
    setShowResult(false)
    try {
      const r = await listPlugins()
      setPlugins(r.plugins.filter((p) => (p.hooks ?? []).includes('request')).map((p) => ({ file: p.file, name: p.name })))
    } catch {
      setPlugins([])
    }
  }

  const apply = async (file: string) => {
    setBusy(true)
    try {
      const parsed = rawToRequest(raw, fallbackUrl)
      if ('error' in parsed) {
        setOpen(false)
        return
      }
      const r = await applyPluginToRequest(file, {
        method: parsed.method,
        url: parsed.url,
        httpVersion: parsed.httpVersion,
        headers: parsed.headers,
        body: parsed.body,
      })
      setResult(r)
      setShowResult(true)
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        className="btn ghost sm"
        title="Run a plugin's onRequest against this buffer — preview the result, then apply it manually"
        onClick={() => void openPicker()}
      >
        <Icon name="puzzle" size={13} />
        Apply plugin
      </button>
      {open && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="modal" role="dialog" aria-label="Apply plugin" style={{ width: 380 }}>
            <h4>
              <Icon name="puzzle" size={15} />
              Apply plugin
            </h4>
            <div className="sub">The request hook runs on a copy; nothing is sent.</div>
            <div className="rule-list" style={{ maxHeight: 240 }}>
              {plugins.length === 0 && <div className="faint" style={{ padding: 8 }}>No enabled plugins with an onRequest hook.</div>}
              {plugins.map((p) => (
                <button key={p.file} className="btn ghost sm" style={{ width: '100%', justifyContent: 'flex-start' }} disabled={busy} onClick={() => void apply(p.file)}>
                  {p.name} <span className="faint mono" style={{ fontSize: 10.5 }}>{p.file}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {showResult && result && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setShowResult(false)}>
          <div className="modal" role="dialog" aria-label="Plugin preview" style={{ width: 520 }}>
            <h4>
              <Icon name="puzzle" size={15} />
              Plugin preview
            </h4>
            <div className="sub">
              {result.error ? <span className="plugin-status err">error: {result.error}</span> : result.changed ? 'The plugin modified the request:' : 'No changes — the request is untouched.'}
            </div>
            {!result.error && (
              <pre className="plugin-log" style={{ maxHeight: 260, overflow: 'auto' }}>
                {`${result.request.method} ${result.request.url}`}
                {(result.request.headers ?? []).map((h) => `
${h.name}: ${h.value}`).join('')}
                {result.request.body ? `

${result.request.body}` : ''}
              </pre>
            )}
            {(result.logs ?? []).length > 0 && <pre className="plugin-log">{(result.logs ?? []).join('\n')}</pre>}
            <div className="row">
              <button className="btn ghost sm" onClick={() => setShowResult(false)}>Close</button>
              <div className="spacer" />
              {!result.error && result.changed && (
                <button
                  className="btn primary sm"
                  onClick={() => {
                    const next = requestToRaw({
                      id: '',
                      method: result.request.method ?? 'GET',
                      url: result.request.url ?? '',
                      httpVersion: result.request.httpVersion ?? 'HTTP/1.1',
                      headers: result.request.headers ?? [],
                      body: result.request.body ?? '',
                      truncated: false,
                      timestamp: '',
                      source: '',
                    } as never)
                    onApplied(next, result.request.url ?? fallbackUrl)
                    setShowResult(false)
                  }}
                >
                  Apply to editor
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function RequestOptions({ autoCL, setAutoCL }: { autoCL: boolean; setAutoCL: (v: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  // .popover is position:fixed — anchor it to the button's viewport rect
  const toggleOpen = () => {
    if (open) {
      setOpen(false)
      return
    }
    const r = btnRef.current?.getBoundingClientRect()
    if (r) setPos({ x: Math.min(r.left, window.innerWidth - 320), y: Math.min(r.bottom + 6, window.innerHeight - 220) })
    setOpen(true)
  }
  useEffect(() => {
    if (!open) return
    const onDoc = () => setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <span style={{ display: 'inline-flex' }} onMouseDown={(e) => e.stopPropagation()}>
      <button
        ref={btnRef}
        className="btn ghost sm icon-btn"
        title="Request options — auto Content-Length"
        onClick={toggleOpen}
      >
        <Icon name="sliders" size={13} />
      </button>
      {open && pos && createPortal(
        <div
          className="popover"
          style={{ left: pos.x, top: pos.y, width: 300 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <h4>
            <Icon name="sliders" size={14} />
            Request options
          </h4>
          <div className="sub">Applies to every Repeater tab.</div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoCL}
              style={{ marginTop: 2 }}
              onChange={(e) => {
                const v = e.target.checked
                setAutoCL(v)
                try {
                  localStorage.setItem(AUTOCL_KEY, v ? '1' : '0')
                } catch {
                  /* ignore */
                }
              }}
            />
            <span>
              Auto Content-Length
              <div className="sub" style={{ margin: 0 }}>
                On send: Content-Length always mirrors the body — inserted when missing, corrected when stale after a
                body edit, removed when the body is empty.
              </div>
            </span>
          </label>
        </div>,
        document.body,
      )}
    </span>
  )
}

export default function RepeaterView({ pulse, goProxy }: { pulse: PulseState; goProxy: () => void }) {
  const tabs = pulse.repeaterTabs
  // Capture navigation intent before the first render. If the tab list is
  // still refreshing, keep this exact ID selected until it arrives instead
  // of briefly falling back to tabs[0] and writing that old tab to the URL.
  const explicitTabOnEntry = useRef(viewParam('tab'))
  const [selected, setSelected] = useState<string | null>(
    () => explicitTabOnEntry.current ?? pendingRepeaterTab() ?? lastRepeaterTab(),
  )
  const [search, setSearch] = useState('')
  const [marks, setMarks] = useState<Record<string, Mark>>(loadMarks)
  const [menu, setMenu] = useState<{ x: number; y: number; tab: RepeaterTab } | null>(null)
  const [markFor, setMarkFor] = useState<{ x: number; y: number; tab: RepeaterTab } | null>(null)

  const currentId = selected ?? tabs[0]?.id ?? null
  const tab = tabs.find((t) => t.id === currentId) ?? null

  // raw request buffer, tagged with the tab it belongs to so switching tabs
  // reloads it while typing in the same tab does not
  const [raw, setRaw] = useState<RepeaterRaw | null>(null)
  const changeRaw = (next: RepeaterRaw) => {
    pulse.editRepeaterDraft(next)
    setRaw(next)
  }
  const flushDraft = pulse.flushRepeaterDraft
  // request/response history navigation: index into tab.history; null = latest
  const [histIdx, setHistIdx] = useState<number | null>(null)
  const [autoCL, setAutoCL] = useState(loadAutoCL)
  // request/response arrangement: side-by-side (default) or stacked
  const [layout, setLayout] = useState<'v' | 'h'>(() => {
    try {
      return localStorage.getItem('pulse.repeater.layout') === 'v' ? 'v' : 'h'
    } catch {
      return 'h'
    }
  })
  const toggleLayout = () =>
    setLayout((l) => {
      const next = l === 'v' ? 'h' : 'v'
      try {
        localStorage.setItem('pulse.repeater.layout', next)
      } catch {
        /* ignore */
      }
      return next
    })
  const [sentAt, setSentAt] = useState<number>(0)
  const busy = currentId ? pulse.repeaterSending.has(currentId) : false
  const [err, setErr] = useState<string | null>(null)

  const saveMarks = (next: Record<string, Mark>) => {
    setMarks(next)
    try {
      localStorage.setItem(MARKS_KEY, JSON.stringify(next))
    } catch {
      /* ignore */
    }
  }

  // deep link: #/repeater?tab=<id>
  useEffect(() => {
    const apply = () => {
      const id = viewParam('tab')
      if (id) {
        explicitTabOnEntry.current = id
        setSelected(id)
      }
    }
    apply()
    window.addEventListener('hashchange', apply)
    return () => window.removeEventListener('hashchange', apply)
  }, [])

  const initialSelectionResolved = useRef(false)

  // Send to Repeater records the exact created tab. Wait until that tab is
  // present in the asynchronously refreshed list, then select and consume it.
  // This runs on list changes as well as mount; the previous mount-only
  // boolean could be consumed before the new tab arrived.
  useEffect(() => {
    if (explicitTabOnEntry.current) {
      initialSelectionResolved.current = true
      return // explicit deep link wins
    }
    const pending = pendingRepeaterTab()
    if (pending) {
      if (tabs.some((t) => t.id === pending)) {
        setSelected(pending)
        consumeRepeaterTab(pending)
        initialSelectionResolved.current = true
      }
      return
    }
    if (initialSelectionResolved.current) return
    if (tabs.length === 0) return
    try {
      const saved = localStorage.getItem('pulse.repeater.selected')
      if (saved && tabs.some((t) => t.id === saved)) {
        setSelected(saved)
        initialSelectionResolved.current = true
        return
      }
    } catch {
      /* ignore */
    }
    setSelected(null) // falls back to tabs[0]
    initialSelectionResolved.current = true
  }, [tabs])

  // remember the operated tab so a plain revisit restores it
  useEffect(() => {
    if (currentId) {
      try {
        localStorage.setItem('pulse.repeater.selected', currentId)
      } catch {
        /* ignore */
      }
    }
  }, [currentId])

  // address bar mirrors the selected tab (replaceState fires no hashchange)
  useEffect(() => {
    const base = '#/repeater'
    const next = currentId ? `${base}?tab=${currentId}` : base
    if (window.location.hash !== next) window.history.replaceState(null, '', next)
  }, [currentId])

  useEffect(() => {
    if (!tab) {
      setRaw(null)
      return
    }
    setRaw((prev) => (prev && prev.__id === currentId ? prev : pulse.repeaterDrafts.get(currentId!)?.raw ?? { text: requestToRaw(tab.request), url: tab.request.url, __id: currentId }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, tab?.updatedAt])

  useEffect(() => setHistIdx(null), [currentId])

  // Application-owned drafts and save tasks survive view unmounts.
  const draftState = currentId ? pulse.repeaterDrafts.get(currentId) : undefined
  const draftSaving = currentId ? pulse.repeaterSaving.has(currentId) || pulse.repeaterSending.has(currentId) : false

  const filteredTabs = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return tabs
    return tabs.filter((t) => {
      const mark = marks[t.id]
      return `${t.request.method} ${t.request.url} ${t.title} ${mark ? mark.text : ''}`.toLowerCase().includes(needle)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, search, marks])

  const send = async () => {
    if (!currentId || !raw || !tab || busy) return
    let text = raw.text
    // Burp-style auto Content-Length: the header always mirrors the exact
    // body size — inserted when missing, corrected when stale (requests
    // sent to Repeater carry the ORIGINAL Content-Length, so a body edit
    // leaves a wrong value behind), removed when the body is gone.
    if (autoCL) {
      const parsed = rawToRequest(text, raw.url)
      let bodyBytes = 0
      try {
        bodyBytes = parsed.body ? atob(parsed.body).length : 0
      } catch {
        bodyBytes = 0
      }
      const lines = text.replace(/\r\n/g, '\n').split('\n')
      let empty = lines.findIndex((l, i) => i > 0 && l.trim() === '')
      if (empty < 0) empty = lines.length
      const clIdx = lines.slice(1, empty).findIndex((l) => /^content-length\s*:/i.test(l))
      const absIdx = clIdx >= 0 ? 1 + clIdx : -1
      const currentVal = absIdx >= 0 ? lines[absIdx].slice(lines[absIdx].indexOf(':') + 1).trim() : null
      if (bodyBytes > 0) {
        if (absIdx < 0) {
          lines.splice(empty, 0, `Content-Length: ${bodyBytes}`)
        } else if (currentVal !== String(bodyBytes)) {
          lines[absIdx] = `Content-Length: ${bodyBytes}`
        }
      } else if (absIdx >= 0) {
        lines.splice(absIdx, 1) // body removed → stale header goes too
      }
      const next = lines.join('\n')
      if (next !== text) {
        text = next
        changeRaw({ ...raw, text })
      }
    }
    const req = rawToRequest(text, raw.url)
    changeRaw({ ...raw, text })
    setErr(null)
    setSentAt(Date.now())
    try {
      await pulse.repeaterSend(currentId, req)
      setHistIdx(null) // follow the newest response
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  // quick delete: no confirmation — the tab list is long and deletes are frequent
  const remove = async (id: string) => {
    await pulse.repeaterDelete(id)
    pulse.notify('Tab deleted')
    if (selected === id) setSelected(null)
  }

  const duplicateCurrent = async () => {
    if (!raw || !tab) return
    const parsed = rawToRequest(raw.text, raw.url)
    const t = await createRepeaterTab({ request: parsed })
    await pulse.repeaterRefresh()
    setSelected(t.id)
    pulse.notify(`Duplicated to ${t.id}`)
  }

  // Ctrl/Cmd+Enter sends; Ctrl+R (and the raw context menu) duplicate the tab
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        void send()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r' && raw && tab) {
        e.preventDefault()
        e.stopPropagation()
        void duplicateCurrent()
      }
    }
    const onSend = () => void duplicateCurrent()
    window.addEventListener('keydown', onKey, true) // capture: wins over the global handler
    window.addEventListener('pulse:send-to-repeater', onSend)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pulse:send-to-repeater', onSend)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, raw, busy, tab])

  const markPosOf = (id: string) => {
    const el = document.querySelector(`[data-tab-id="${id}"]`)
    if (!el) return { x: 300, y: 300 }
    const r = el.getBoundingClientRect()
    return { x: r.right + 8, y: r.top }
  }

  const [shareSource, setShareSource] = useState<ShareSource | null>(null)
  const tabMenu = (t: RepeaterTab): MenuItem[] => [
    { label: 'Send to Intruder', icon: 'bolt', onClick: () => { window.dispatchEvent(new CustomEvent('pulse:send-to-intruder', { detail: { raw: t.id === currentId && raw ? raw.text : requestToRaw(t.request), targetURL: t.id === currentId && raw ? raw.url : t.request.url } })) } },
    {
      icon: 'shield',
      label: 'Generate CSRF PoC',
      onClick: () => {
        window.dispatchEvent(new CustomEvent('pulse:generate-csrf-poc', { detail: { raw: t.id === currentId && raw ? raw.text : requestToRaw(t.request), url: t.id === currentId && raw ? raw.url : t.request.url } }))
      },
    },
    { label: t.history?.length ? 'Share last exchange' : 'Share request', icon: 'link', disabled: busy, onClick: () => setShareSource({ repeaterId: t.id, historyAt: t.history?.[t.history.length - 1]?.at }) },
    {
      icon: 'play',
      label: 'Send now',
      disabled: t.id !== currentId,
      hint: '⌃↵',
      onClick: () => {
        setSelected(t.id)
        void send()
      },
    },
    {
      icon: 'tag',
      label: marks[t.id] ? 'Edit mark' : 'Mark…',
      separatorAfter: true,
      onClick: () => setMarkFor({ ...markPosOf(t.id), tab: t }),
    },
    ...(marks[t.id]
      ? [
          {
            icon: 'x' as const,
            label: 'Clear mark',
            onClick: () => {
              const next = { ...marks }
              delete next[t.id]
              saveMarks(next)
            },
          } as MenuItem,
        ]
      : []),
    {
      icon: 'copy',
      label: 'Copy URL',
      separatorAfter: true,
      onClick: async () => {
        await copyToClipboard(t.id === currentId && raw ? rawToRequest(raw.text, raw.url).url : t.request.url, { label: 'URL' })
      },
    },
    {
      icon: 'link',
      label: 'Copy link to this tab',
      onClick: async () => {
        await copyToClipboard(`${location.origin}/#/repeater?tab=${t.id}`, { label: 'link' })
      },
    },
    {
      icon: 'trash',
      label: 'Delete tab',
      danger: true,
      separatorAfter: true,
      onClick: () => void remove(t.id),
    },
  ]

  const hist = tab?.history ?? []
  const shownIdx = histIdx === null ? hist.length - 1 : histIdx
  const entry = hist.length > 0 ? hist[shownIdx] : null
  const resp = entry ? entry.response : tab?.lastResponse
  const respError = entry && !entry.response ? entry.error : undefined
  const currentMark = currentId ? marks[currentId] : undefined

  const selectHistory = (index: number) => {
    const selectedEntry = hist[index]
    if (!currentId || !selectedEntry) return
    setHistIdx(index === hist.length - 1 ? null : index)
    // Older history may contain only a response; keep the editable buffer
    // in that case instead of inventing a request for the selected send.
    if (selectedEntry.request) {
      changeRaw({ text: requestToRaw(selectedEntry.request), url: selectedEntry.request.url, __id: currentId })
    }
  }

  // Params-tab edits write straight back into the raw buffer (query → URL,
  // form body → re-encoded body), Burp-style
  const editParam = (where: 'query' | 'body', name: string, value: string) => {
    if (!raw || !tab) return
    const parsed = rawToRequest(raw.text, raw.url)
    if ('error' in parsed) return
    const dec = (x: string) => {
      try {
        return decodeURIComponent(x.replace(/\+/g, ' '))
      } catch {
        return x
      }
    }
    if (where === 'query') {
      const i = parsed.url.indexOf('?')
      const base = i >= 0 ? parsed.url.slice(0, i) : parsed.url
      const pairs = (i >= 0 ? parsed.url.slice(i + 1) : '').split('&').filter(Boolean)
      let done = false
      const next = pairs.map((p) => {
        const [k] = p.split('=')
        if (!done && dec(k) === name) {
          done = true
          return `${k}=${encodeURIComponent(value)}`
        }
        return p
      })
      if (!done) next.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
      parsed.url = next.length ? `${base}?${next.join('&')}` : base
    } else {
      const text = bodyToText(parsed.body)
      if (!text) return
      let done = false
      const next = text.split('&').map((p) => {
        const [k] = p.split('=')
        if (!done && dec(k) === name) {
          done = true
          return `${k}=${encodeURIComponent(value)}`
        }
        return p
      })
      if (!done) next.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
      parsed.body = encodeBody(new TextEncoder().encode(next.join('&')))
    }
    changeRaw({ text: requestToRaw({ ...parsed, id: '', truncated: false, timestamp: '', source: '' }), url: parsed.url, __id: currentId })
  }

  // Burp-style compare: current response vs the previous send
  const [diffOn, setDiffOn] = useState(false)
  const responseText = (r?: { statusCode: number; reason: string; httpVersion?: string; headers?: { name: string; value: string }[]; body?: string | null } | null) =>
    r
      ? `${r.httpVersion || 'HTTP/1.1'} ${r.statusCode} ${r.reason}\n` +
        (r.headers ?? []).map((h) => `${h.name}: ${h.value}`).join('\n') +
        '\n\n' +
        bodyToText(r.body ?? '')
      : ''
  const canDiff = hist.length >= 2 && shownIdx > 0 && hist[shownIdx]?.response
  const diffA = canDiff ? responseText(hist[shownIdx - 1]?.response) : ''
  const diffB = canDiff ? responseText(hist[shownIdx]?.response) : ''

  // parse the edited raw into a request-like object for the shared inspector
  const reqView = useMemo(() => {
    if (!raw || !tab) return tab ? tab.request : null
    const parsed = rawToRequest(raw.text, raw.url)
    if ('error' in parsed) return tab.request // fall back to the saved shape while typing
    return {
      method: parsed.method,
      url: parsed.url,
      httpVersion: parsed.httpVersion,
      headers: parsed.headers,
      body: parsed.body,
      truncated: false,
      timestamp: tab.request.timestamp,
      id: tab.request.id,
      source: tab.request.source,
    }
  }, [raw, tab])

  return (
    <div className="view padded row repeater-view">
      {shareSource && <ShareDialog source={shareSource} onClose={() => setShareSource(null)} />}
      <Split
        dir="h"
        className="repeater-columns"
        storageKey="pulse.split.reptrail"
        initial={0.17}
        min={0.08}
        max={0.45}
        a={
          <div className="panel" style={{ flex: 1 }}>
            <div className="panel-head">
              <span className="title">Tabs</span>
              <span className="badge">{tabs.length || ''}</span>
              <div className="spacer" />
              <button
                className="btn ghost sm icon-btn"
                title="New blank request tab"
                onClick={() => {
                  void pulse.newRepeaterTab().then((id) => {
                    if (id) setSelected(id)
                  })
                }}
              >
                <Icon name="plus" size={14} />
              </button>
            </div>
            <div className="side-search">
              <div className="search-box" style={{ display: 'flex', flex: 1 }}>
                <Icon name="search" size={12} />
                <input
                  className="input"
                  style={{ width: '100%', paddingLeft: 26, paddingRight: 26, fontSize: 12 }}
                  placeholder="Filter tabs…"
                  value={search}
                  spellCheck={false}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {search && (
                  <button className="clear-btn" title="Clear filter" onClick={() => setSearch('')}>
                    <Icon name="x" size={11} />
                  </button>
                )}
              </div>
            </div>
            <div className="panel-body">
              {tabs.length === 0 ? (
                <Empty icon="repeat" title="No Repeater tabs">
                  Pick a flow in Live Traffic and use
                  <br />
                  “Send to Repeater”, or start a blank tab.
                  <button className="btn sm" style={{ marginTop: 6 }} onClick={goProxy}>
                    <Icon name="waves" size={13} />
                    Go to traffic
                  </button>
                </Empty>
              ) : filteredTabs.length === 0 ? (
                <Empty icon="search" title="No matching tabs" />
              ) : (
                filteredTabs.map((t) => {
                  const mark = marks[t.id]
                  return (
                    <div
                      key={t.id}
                      data-tab-id={t.id}
                      className={`side-item ${currentId === t.id ? 'selected' : ''}`}
                      style={
                        mark
                          ? ({
                              '--hl-bar': mark.color,
                              background: `rgb(${colorTriplet(mark.color)} / ${mark.text ? 0.1 : 0.22})`,
                            } as React.CSSProperties)
                          : undefined
                      }
                      onClick={() => setSelected(t.id)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        setSelected(t.id)
                        setMenu({ x: e.clientX, y: e.clientY, tab: t })
                      }}
                      title={`${t.request.url} — right-click for actions`}
                    >
                      <div className="l1">
                        {mark ? (
                          <Icon name="tag" size={11} className="lead-icon marked" style={{ color: mark.color }} />
                        ) : (
                          <Icon name="file" size={11} className="lead-icon" />
                        )}
                        <span className={`method-${t.request.method}`}>{t.request.method}</span>
                        {t.lastResponse && (
                          <span className={`status${Math.floor(t.lastResponse.statusCode / 100)}`} style={{ fontWeight: 700 }}>
                            {t.lastResponse.statusCode}
                          </span>
                        )}
                        <span className="grow" />
                        {mark && (
                          <span className="mark-mini" title={mark.text || 'marked'}>
                            <span className="hl-dot" style={{ background: mark.color, margin: 0 }} />
                            {mark.text}
                          </span>
                        )}
                        <span className="id">{t.id.replace('tab-', '')}</span>
                        <button
                          className="tab-x"
                          title="Delete tab"
                          onClick={(e) => {
                            e.stopPropagation()
                            void remove(t.id)
                          }}
                        >
                          <Icon name="x" size={11} />
                        </button>
                      </div>
                      <div className="l2" title={t.title}>
                        {t.title}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        }
        b={
          <div className="panel" style={{ flex: 1 }}>
            <div className="panel-head repeater-actions">
              {/* common actions live left, next to the title */}
              <button className="btn primary" disabled={!tab || busy} onClick={send} title="Ctrl+Enter">
                {busy ? <span className="spinner" /> : <Icon name="play" size={13} />}
                Send
                <kbd>⌃↵</kbd>
              </button>
              <button className="btn danger sm" disabled={!tab} onClick={() => currentId && remove(currentId)}>
                <Icon name="trash" size={13} />
                Delete
              </button>
              <button className="btn sm" disabled={busy || !tab} title={hist[shownIdx]?.request ? 'Share the request and response from the selected send' : 'Share the saved request without a response'} onClick={() => currentId && setShareSource({ repeaterId: currentId, historyAt: hist[shownIdx]?.at })}>
                <Icon name="link" size={13} /> {hist[shownIdx]?.request ? 'Share exchange' : 'Share request'}
              </button>
              <button
                className="btn ghost sm icon-btn"
                title="Deep search — Ctrl+Shift+F: keyword across traffic + repeater, requests & responses"
                onClick={() => window.dispatchEvent(new CustomEvent('pulse:open-search'))}
              >
                <Icon name="search" size={13} />
              </button>
              <button
                className="btn ghost sm icon-btn"
                title={layout === 'v' ? 'Switch to side-by-side (request | response)' : 'Switch to stacked (request above response)'}
                onClick={toggleLayout}
              >
                <Icon name="layout" size={13} />
              </button>
              {hist.length > 0 && (
                <span className="hist-nav" key={sentAt}>
                  <button
                    className="btn ghost sm icon-btn"
                    title="Previous request / response"
                    disabled={busy || shownIdx <= 0}
                    onClick={() => selectHistory(shownIdx - 1)}
                  >
                    <Icon name="chevronsLeft" size={12} />
                  </button>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>
                    {shownIdx + 1}/{hist.length}
                  </span>
                  <button
                    className="btn ghost sm icon-btn"
                    title="Next request / response"
                    disabled={busy || shownIdx >= hist.length - 1}
                    onClick={() => selectHistory(shownIdx + 1)}
                  >
                    <Icon name="chevronRight" size={12} />
                  </button>
                  <button
                    className={`btn ghost sm icon-btn ${diffOn ? 'active' : ''}`}
                    title="Diff with the previous response"
                    disabled={!canDiff}
                    onClick={() => setDiffOn((v) => !v)}
                  >
                    <Icon name="arrowDownUp" size={12} />
                  </button>
                </span>
              )}
              {currentMark && (
                <span
                  className="mark-chip"
                  style={{
                    background: `rgb(${colorTriplet(currentMark.color)} / 0.22)`,
                    border: `1px solid ${currentMark.color}`,
                  }}
                  title={currentMark.text || 'marked'}
                >
                  <span className="hl-dot" style={{ background: currentMark.color, margin: 0 }} />
                  {currentMark.text || 'marked'}
                </span>
              )}
              <div className="spacer" />
              {err && (
                <span className="err-inline" title={err}>
                  <Icon name="alert" size={13} />
                  {err}
                </span>
              )}
              <span className="meta">{tab ? tab.id : ''}</span>
              {tab && (
                <button
                  className="btn ghost sm icon-btn"
                  title="Copy a link that opens this tab selected"
                  onClick={() => {
                    void copyToClipboard(`${location.origin}/#/repeater?tab=${tab.id}`, { label: 'link' })
                  }}
                >
                  <Icon name="link" size={13} />
                </button>
              )}
            </div>
            {draftState && (
              <div className={`draft-status ${draftState.error ? 'failed' : ''}`} role="status" aria-live="polite">
                <span>{draftState.error ? `Draft not saved: ${draftState.error}. Kept in this browser session. Retry before closing or reloading.` : draftState.pending ? (draftSaving ? 'Saving draft…' : 'Unsaved draft') : 'Draft saved'}</span>
                {draftState.pending && <button className="btn sm" disabled={draftSaving} onClick={() => currentId && void flushDraft(currentId)}>Retry save</button>}
              </div>
            )}
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', padding: 0 }}>
              {raw ? (
                <Split
                  dir={layout}
                  className="repeater-editors"
                  storageKey={layout === 'v' ? 'pulse.split.repeater.v' : 'pulse.split.repeater.h'}
                  initial={layout === 'v' ? 0.55 : 0.5}
                  a={
                    reqView ? (
                      <RequestInspector
                        req={reqView}
                        raw={raw.text}
                        onRawChange={(text) => changeRaw({ ...raw, text })}
                        onParamEdit={editParam}
                        extraMenu={(
                          [{
                            icon: 'shield' as const,
                            label: 'Generate CSRF PoC',
                            onClick: () => {
                              window.dispatchEvent(new CustomEvent('pulse:generate-csrf-poc', { detail: { raw: raw.text, url: raw.url } }))
                            },
                          }])
                        }
                        headerExtra={(
                          <>
                            <ApplyPluginButton raw={raw.text} fallbackUrl={raw.url} onApplied={(next, url) => changeRaw({ ...raw, text: next, url })} />
                            <RequestOptions autoCL={autoCL} setAutoCL={setAutoCL} />
                          </>
                        )}
                      />
                    ) : null
                  }
                  b={diffOn && canDiff ? <DiffView a={diffA} b={diffB} labelA={`send #${shownIdx}`} labelB={`send #${shownIdx + 1}`} /> : <ResponseInspector resp={resp} error={respError} busy={busy} />}
                />
              ) : (
                <Empty icon="repeat" title="Create a tab first">
                  Send a flow here from Live Traffic, or press + for a blank request.
                </Empty>
              )}
            </div>
          </div>
        }
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={tabMenu(menu.tab)} onClose={() => setMenu(null)} />}
      {markFor && (
        <MarkEditor
          initial={marks[markFor.tab.id] ?? null}
          x={markFor.x}
          y={markFor.y}
          onSave={(mark) => {
            const next = { ...marks }
            if (mark) next[markFor.tab.id] = mark
            else delete next[markFor.tab.id]
            saveMarks(next)
            setMarkFor(null)
          }}
          onClose={() => setMarkFor(null)}
        />
      )}
    </div>
  )
}
