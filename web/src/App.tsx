import { useCallback, useEffect, useState } from 'react'
import ExtensionsView from './views/ExtensionsView'
import InterceptView from './views/InterceptView'
import ProxyView from './views/ProxyView'
import RepeaterView from './views/RepeaterView'
import IntruderView from './views/IntruderView'
import SiteMapView from './views/SiteMapView'
import SettingsView from './views/SettingsView'
import Icon, { type IconName } from './ui/Icon'
import Decoder from './ui/Decoder'
import Comparer from './ui/Comparer'
import GlobalSearch from './ui/GlobalSearch'
import CsrfPocDialog from './components/CsrfPocDialog'
import { applyFontSize, loadFontSize } from './ui/fontSize'
import { usePulse } from './state'
import { apiBase, getRemoteConfig } from './api'
import { getSearchHistory, removeSearchHistory, SEARCH_HISTORY_EVT } from './ui/searchHistory'


type Tab = 'proxy' | 'intercept' | 'repeater' | 'intruder' | 'sitemap' | 'extensions' | 'settings'
type Theme = 'warm' | 'midnight' | 'linear'

/** Full-panel fallback when no Pulse instance answers: on the hosted panel
 *  this is almost always Chrome's local-network permission — show the exact
 *  unblock path instead of a wall of empty views. */
function ApiUnreachable() {
  const rc = getRemoteConfig()
  const target = apiBase() || location.origin
  const hosted = !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
  return (
    <div className="view">
      <div className="empty api-unreachable">
        <div className="glyph">
          <Icon name="alert" size={22} />
        </div>
        <b>Can't reach the Pulse instance</b>
        <div>
          Target: <code>{target}</code>
          {rc ? ' (configured under Settings → Remote instance)' : ''}
        </div>
        {hosted ? (
          <>
            <div>
              Chrome blocks HTTPS pages from calling local or intranet services until you allow it
              for this site (Local Network Access):
            </div>
            <ol className="steps" style={{ textAlign: 'left' }}>
              <li>
                Click the <b>🔒 / tune icon</b> at the left of the address bar
              </li>
              <li>
                Open <b>Site settings</b> and find <b>Local network access</b>
              </li>
              <li>
                Set it to <b>Allow</b>, then reload this page
              </li>
            </ol>
            {!rc && (
              <div>
                Or skip the permission entirely — open the local panel directly:{' '}
                <a href="http://127.0.0.1:8787">http://127.0.0.1:8787</a>
              </div>
            )}
          </>
        ) : (
          <div>Is Pulse running? Start it on this machine and reload.</div>
        )}
        <div className="actions">
          <button className="btn primary" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    </div>
  )
}

const THEMES: { id: Theme; label: string; hint: string }[] = [
  { id: 'warm', label: 'Warm', hint: 'Warm charcoal + cream (Warp)' },
  { id: 'midnight', label: 'Midnight', hint: 'Violet midnight + lime (Sentry)' },
  { id: 'linear', label: 'Linear', hint: 'White + lavender light (Linear)' },
]

/** favicon canvas/ink per theme — the tab icon follows the switch */
const THEME_MARK: Record<Theme, [string, string]> = {
  warm: ['#2b2622', '#f7f5f0'],
  midnight: ['#150f23', '#c2ef4e'],
  linear: ['#ffffff', '#5e6ad2'],
}

function readTheme(): Theme {
  try {
    const v = localStorage.getItem('pulse.theme')
    return THEMES.some((t) => t.id === v) ? (v as Theme) : 'linear'
  } catch {
    return 'linear'
  }
}

const VIEWS: { id: Tab; icon: IconName; label: string; title: string; subtitle: string }[] = [
  { id: 'proxy', icon: 'waves', label: 'Live Traffic', title: 'Live Traffic', subtitle: 'Everything passing through the proxy, in real time' },
  { id: 'intercept', icon: 'hand', label: 'Intercept', title: 'Intercept', subtitle: 'Hold requests, edit them, then forward or drop' },
  { id: 'repeater', icon: 'repeat', label: 'Repeater', title: 'Repeater', subtitle: 'Edit and resend any captured request' },
  { id: 'intruder', icon: 'bolt', label: 'Intruder', title: 'Intruder', subtitle: 'Batch-fuzz §positions§ with a payload list' },
  { id: 'sitemap', icon: 'sitemap', label: 'Site Map', title: 'Site Map', subtitle: 'Every captured endpoint as a host → path tree' },
  { id: 'extensions', icon: 'puzzle', label: 'Extensions', title: 'Extensions', subtitle: 'Match & Replace rules and JavaScript plugins' },
  { id: 'settings', icon: 'gear', label: 'Settings', title: 'Settings', subtitle: 'CA certificate, runtime configuration' },
]

export default function App() {
  const pulse = usePulse()
  const viewFromHash = () => {
    // strip any query (#/repeater?tab=x → repeater) before matching a view
    const h = window.location.hash.replace(/^#\/?/, '').split('?')[0]
    return VIEWS.some((v) => v.id === h) ? (h as Tab) : null
  }
  const [tab, setTab] = useState<Tab>(() => {
    const fromHash = viewFromHash()
    if (fromHash) return fromHash
    try {
      const saved = localStorage.getItem('pulse.view')
      return VIEWS.some((v) => v.id === saved) ? (saved as Tab) : 'proxy'
    } catch {
      return 'proxy'
    }
  })
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem('pulse.rail') === 'collapsed'
    } catch {
      return false
    }
  })
  const [theme, setTheme] = useState<Theme>(readTheme)
  const [decoderOpen, setDecoderOpen] = useState(false)
  const [comparerOpen, setComparerOpen] = useState(false)
  const [decoderSeed, setDecoderSeed] = useState<{ text: string; n: number } | null>(null)
  const [intruderSeed, setIntruderSeed] = useState<{ raw: string; targetURL?: string; n: number } | null>(null)
  // "Generate CSRF PoC" from any request surface: opens the dialog on the raw
  // request text (n forces a remount when a second request is sent right away;
  // url preserves the request's scheme — the raw buffer only has a Host header)
  const [csrfPoc, setCsrfPoc] = useState<{ raw: string; url?: string; n: number } | null>(null)

  // SSE down while REST answers — the signature of the browser proxy
  // forwarding the panel's own API (the capture pipeline buffers the
  // endless event stream, so it never arrives). Show a hint after it
  // persists for a few seconds; it clears itself when the stream recovers.
  const [sseWarn, setSseWarn] = useState(false)
  const [sseWarnDismissed, setSseWarnDismissed] = useState(false)
  useEffect(() => {
    if (pulse.connected || !pulse.status) {
      setSseWarn(false)
      return
    }
    const t = window.setTimeout(() => setSseWarn(true), 5000)
    return () => window.clearTimeout(t)
  }, [pulse.connected, pulse.status])
  const sseTargetHost = (() => {
    try {
      return new URL(apiBase() || location.origin).host
    } catch {
      return location.host
    }
  })()

  // footer search-history tabs: one per recent keyword, click reopens the
  // search window pre-filled, × drops it from history (and closes its window)
  const [searchHistory, setSearchHistory] = useState<string[]>(getSearchHistory)
  const [activeSearch, setActiveSearch] = useState('')
  useEffect(() => {
    const upd = () => setSearchHistory(getSearchHistory())
    const focus = (e: Event) => setActiveSearch((e as CustomEvent<{ q?: string }>).detail?.q ?? '')
    window.addEventListener(SEARCH_HISTORY_EVT, upd)
    window.addEventListener('pulse:search-focus', focus)
    return () => {
      window.removeEventListener(SEARCH_HISTORY_EVT, upd)
      window.removeEventListener('pulse:search-focus', focus)
    }
  }, [])

  // "Send to Intruder": hand the raw request to the Intruder view as a seed
  // prop (dispatched before that view mounts, so an event listener would miss it)
  useEffect(() => {
    const onSeed = (e: Event) => {
      const detail = (e as CustomEvent<string | { raw: string; targetURL?: string }>).detail
      const raw = typeof detail === 'string' ? detail : detail.raw
      if (!raw) return
      setIntruderSeed(() => ({ raw, targetURL: typeof detail === 'string' ? undefined : detail.targetURL, n: Date.now() }))
      go('intruder')
    }
    window.addEventListener('pulse:send-to-intruder', onSeed)
    return () => window.removeEventListener('pulse:send-to-intruder', onSeed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // "Send to Decoder" from anywhere: opens the decoder card with the selected
  // text loaded as its input (n forces a re-seed even for identical text)
  useEffect(() => {
    const onSend = (e: Event) => {
      const text = (e as CustomEvent<string>).detail
      if (!text) return
      setDecoderSeed((prev) => ({ text, n: (prev?.n ?? 0) + 1 }))
      setDecoderOpen(true)
    }
    window.addEventListener('pulse:send-to-decoder', onSend)
    return () => window.removeEventListener('pulse:send-to-decoder', onSend)
  }, [])

  // "Generate CSRF PoC" from any request surface (traffic rows, request panes,
  // Repeater): the raw request text seeds the dialog
  useEffect(() => {
    const onGen = (e: Event) => {
      const detail = (e as CustomEvent<string | { raw: string; url?: string }>).detail
      const raw = typeof detail === 'string' ? detail : detail?.raw
      if (!raw) return
      const url = typeof detail === 'string' ? undefined : detail.url
      setCsrfPoc((prev) => ({ raw, url, n: (prev?.n ?? 0) + 1 }))
    }
    window.addEventListener('pulse:generate-csrf-poc', onGen)
    return () => window.removeEventListener('pulse:generate-csrf-poc', onGen)
  }, [])

  // restore the persisted UI font scale before first paint settles
  useEffect(() => {
    applyFontSize(loadFontSize())
  }, [])

  // apply theme to <html>, persist it, and keep the favicon in sync
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('pulse.theme', theme)
    } catch {
      /* ignore */
    }
    const [bg, fg] = THEME_MARK[theme]
    const svg =
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>` +
      `<rect width='24' height='24' rx='5' fill='${bg}'/>` +
      `<path d='M3 12h4l2.5-7 4 14 2.5-7h5' fill='none' stroke='${fg}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/></svg>`
    let link = document.querySelector<HTMLLinkElement>("link[rel='icon']")
    if (!link) {
      link = document.createElement('link')
      link.rel = 'icon'
      document.head.appendChild(link)
    }
    link.href = 'data:image/svg+xml,' + encodeURIComponent(svg)
  }, [theme])

  const go = useCallback((t: Tab) => {
    setTab(t)
    try {
      localStorage.setItem('pulse.view', t)
    } catch {
      /* ignore */
    }
    window.history.replaceState(null, '', `#/${t}`)
  }, [])

  const toggleRail = useCallback(() => {
    setRailCollapsed((c) => {
      try {
        localStorage.setItem('pulse.rail', c ? 'expanded' : 'collapsed')
      } catch {
        /* ignore */
      }
      return !c
    })
  }, [])

  // follow #/view links while the app is already open (hashchange fires on
  // same-document navigation; our own go() uses replaceState so it never loops)
  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.replace(/^#\/?/, '').split('?')[0]
      if (VIEWS.some((v) => v.id === h) && h !== tab) {
        setTab(h as Tab)
        try {
          localStorage.setItem('pulse.view', h)
        } catch {
          /* ignore */
        }
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [tab])

  // global shortcuts: Ctrl/Cmd+1..5 switch views. Ctrl+F stays with the
  // browser (native find-in-page); the traffic filter has its own field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key >= '1' && e.key <= '7') {
        e.preventDefault()
        go(VIEWS[Number(e.key) - 1].id)
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        // Ctrl+Shift+F: deep search across traffic + repeater records
        // (plain Ctrl+F stays with the browser's find-in-page)
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('pulse:open-search'))
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'd') {
        // Burp-style Ctrl+Shift+D: send the current text selection to Decoder
        e.preventDefault()
        const sel = window.getSelection()
        const text = sel ? sel.toString() : ''
        if (text) window.dispatchEvent(new CustomEvent('pulse:send-to-decoder', { detail: text }))
      } else if (mod && e.key.toLowerCase() === 'r') {
        // Burp-style Ctrl+R: send the selected flow to Repeater. No jump —
        // the toast confirms, and the next Repeater visit focuses the newest.
        // Fires regardless of focus: users hit it while editing the raw.
        e.preventDefault()
        // every view owns its notion of "current request" and handles the event
        window.dispatchEvent(new CustomEvent('pulse:send-to-repeater'))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tab, go, pulse.selectedId, pulse])

  const view = VIEWS.find((v) => v.id === tab)!
  const repeaterCount = pulse.repeaterTabs.length
  const proxyShort = pulse.status ? pulse.status.proxyAddr.replace('127.0.0.1:', ':') : '…'

  return (
    <div className="shell">
      <nav className={`rail ${railCollapsed ? 'collapsed' : ''}`} aria-label="Views">
        <div className="rail-brand" title="Pulse">
          <span className="mark">
            <Icon name="pulse" size={20} />
          </span>
          <span className="word">
            PULSE<i>.</i>
          </span>
        </div>
        {VIEWS.map((v, i) => (
          <button
            key={v.id}
            className={`rail-item ${tab === v.id ? 'active' : ''}`}
            onClick={() => go(v.id)}
            title={`${v.title} (Ctrl+${i + 1})`}
          >
            <Icon name={v.icon} size={17} />
            <span className="rail-label">{v.label}</span>
            {v.id === 'intercept' && <span className="rail-badge">{(pulse.intercept.pending.length + (pulse.intercept.pendingResp?.length ?? 0)) || ''}</span>}
            {v.id === 'repeater' && repeaterCount > 0 && <span className="rail-badge">{repeaterCount}</span>}
          </button>
        ))}
        <div className="rail-footer">
          <button
            className="rail-theme"
            onClick={() => setTheme((t) => THEMES[(THEMES.findIndex((x) => x.id === t) + 1) % THEMES.length].id)}
            title={`Theme: ${THEMES.find((t) => t.id === theme)!.hint} — click to switch`}
          >
            <span className="swatch" />
            <span className="txt">{THEMES.find((t) => t.id === theme)!.label}</span>
          </button>
          <div className={`rail-status ${pulse.connected ? '' : 'off'}`} title="Event stream / proxy listener">
            <span className="dot" />
            <span className="txt">{pulse.connected ? proxyShort : 'offline'}</span>
          </div>
          <button
            className="rail-collapse"
            onClick={toggleRail}
            aria-label={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!railCollapsed}
          >
            <Icon name="chevronsLeft" size={15} />
            <span className="txt">Collapse</span>
          </button>
        </div>
      </nav>

      <div className="main">
        <header className="topbar">
          <div>
            <div className="title">{view.title}</div>
            <div className="subtitle">{view.subtitle}</div>
          </div>
          <div className="spacer" />
          <button
            className="banner-search"
            aria-label="Search traffic and repeater"
            title="Deep search across traffic + repeater — requests & responses"
            onClick={() => window.dispatchEvent(new CustomEvent('pulse:open-search'))}
          >
            <Icon name="search" size={12} />
            <span className="ph">Search traffic & repeater…</span>
            <kbd>⌃⇧F</kbd>
          </button>
          <label className="switch" title="Hold every request before it reaches the server">
            <input
              type="checkbox"
              checked={pulse.intercept.enabled}
              onChange={(e) => pulse.toggleIntercept(e.target.checked)}
            />
            <span className="track" />
            Intercept {pulse.intercept.enabled ? 'on' : 'off'}
          </label>
          <span className={`status-chip ${pulse.connected ? '' : 'off'}`} title="Proxy listener & event stream">
            <span className="dot" />
            {proxyShort}
          </span>
        </header>
        {sseWarn && !sseWarnDismissed && (
          <div className="sse-warn">
            <Icon name="alert" size={13} />
            <span>
              Live updates are paused — the event stream is blocked while the API answers. This is almost always the
              browser proxy forwarding the panel's own requests (the proxy buffers the stream). Add{' '}
              <code>{sseTargetHost}</code> to the proxy bypass list
              {!getRemoteConfig() && (
                <>
                  {' '}
                  or open the console directly at <a href="http://127.0.0.1:8787">http://127.0.0.1:8787</a>
                </>
              )}
              .
            </span>
            <div className="spacer" />
            <button className="btn ghost sm" onClick={() => setSseWarnDismissed(true)}>
              Dismiss
            </button>
          </div>
        )}
        <div className="view-host">
          {pulse.apiError && !pulse.status && tab !== 'settings' ? (
            <ApiUnreachable />
          ) : (
          <>
          {tab === 'proxy' && <ProxyView pulse={pulse} />}
          {tab === 'intercept' && <InterceptView pulse={pulse} />}
          {tab === 'repeater' && <RepeaterView pulse={pulse} goProxy={() => go('proxy')} />}
          {tab === 'intruder' && <IntruderView pulse={pulse} openSeed={intruderSeed} onSeedConsumed={() => setIntruderSeed(null)} />}
          {tab === 'sitemap' && <SiteMapView pulse={pulse} goProxy={() => go('proxy')} />}
          {tab === 'extensions' && <ExtensionsView notify={pulse.notify} />}
          {tab === 'settings' && <SettingsView pulse={pulse} />}
          </>
          )}
        </div>

        <footer className="footbar">
        <button
          className="foot-tool"
          title="Decoder — encode/decode toolkit (draggable, pinnable)"
          onClick={() => setDecoderOpen(true)}
        >
          <Icon name="terminal" size={13} />
          Decoder
        </button>
        <button
          className="foot-tool"
          title="Comparer — diff two raw messages"
          onClick={() => setComparerOpen(true)}
        >
          <Icon name="arrowDownUp" size={13} />
          Comparer
        </button>
        <span className="foot-sep" />
        <span className="foot-tool ghosted" title="More tools are on the way">
          <Icon name="puzzle" size={13} />
          Tools
        </span>
        {searchHistory.length > 0 && <span className="foot-sep" />}
        {searchHistory.map((k) => (
          <span key={k} className={`foot-search-tab ${activeSearch === k ? 'active' : ''}`} title={`Search again — ${k}`}>
            <button
              className="tab-open"
              onClick={() => window.dispatchEvent(new CustomEvent('pulse:open-search', { detail: { q: k } }))}
            >
              <Icon name="search" size={11} />
              <span className="kw mono">{k}</span>
            </button>
            <button
              className="tab-x"
              title="Remove from history (closes its search window)"
              onClick={() => {
                removeSearchHistory(k)
                window.dispatchEvent(new CustomEvent('pulse:close-search', { detail: { q: k } }))
              }}
            >
              <Icon name="x" size={14} />
            </button>
          </span>
        ))}
        <span className="spacer" />
        <span className={`foot-stat ${pulse.connected ? '' : 'off'}`} title="Proxy listener & event stream">
          <span className="dot" />
          {proxyShort}
        </span>
        <span className="foot-sep" />
        <span className="foot-stat" title="Flows captured (store)">
          <Icon name="waves" size={12} />
          {pulse.total.toLocaleString()}
        </span>
        {pulse.status?.memory && (
          <>
            <span className="foot-sep" />
            <span className="foot-stat" title="Go runtime — total memory obtained from the OS">
              <Icon name="bolt" size={12} />
              MEM {pulse.status.memory.sysMB} MB
            </span>
            <span className="foot-stat" title="Go runtime — live heap">
              HEAP {pulse.status.memory.heapMB} MB
            </span>
            <span className="foot-stat" title="Goroutines" style={{ display: 'none' }} />
          </>
        )}
      </footer>
      </div>

      {decoderOpen && <Decoder onClose={() => setDecoderOpen(false)} seed={decoderSeed} />}
      {comparerOpen && <Comparer onClose={() => setComparerOpen(false)} />}
      {csrfPoc && <CsrfPocDialog key={csrfPoc.n} raw={csrfPoc.raw} fallbackUrl={csrfPoc.url} onClose={() => setCsrfPoc(null)} />}
      <GlobalSearch pulse={pulse} />

      {pulse.toast && (
        <div className={`toast ${pulse.toast.kind === 'err' ? 'err' : ''} ${pulse.toastLeaving ? 'leaving' : ''}`}>
          <Icon name={pulse.toast.kind === 'err' ? 'alert' : 'check'} size={14} />
          {pulse.toast.text}
        </div>
      )}
    </div>
  )
}
