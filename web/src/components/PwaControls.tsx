import { activatePwaUpdate, installPwa, usePwa } from '../pwa'
import Icon from '../ui/Icon'

export function PwaSettings() {
  const pwa = usePwa()
  return (
    <section className="card" aria-labelledby="pwa-heading">
      <h3 id="pwa-heading"><Icon name="download" size={15} /> Install Pulse</h3>
      <p className="sub">Open Pulse in its own window. After the first online visit, the interface can open offline; live traffic and sending requests still need a running Pulse instance.</p>
      {pwa.installed ? <p className="sub">Pulse is running as an installed app.</p> : pwa.support === 'unsupported' ? (
        <p className="sub">This browser does not support service workers. Offline use and app installation are unavailable here. You can continue using Pulse in this browser while connected.</p>
      ) : pwa.support === 'deployment' ? (
        <p className="sub">App installation and offline use require a production build on HTTPS or localhost. You can continue using the web interface while connected.</p>
      ) : pwa.installable ? (
        <button className="btn primary" onClick={() => void installPwa()}>Install Pulse</button>
      ) : (
        <p className="sub">This browser has not offered app installation. If it supports installation, use its install menu; on iPhone or iPad, try Safari → Share → Add to Home Screen. You can keep using Pulse as a web page.</p>
      )}
      <p className="sub" role="status">{pwa.ready ? 'Offline interface ready. Requests, responses and shared traffic are never cached for offline use.' : pwa.support === 'supported' ? 'Offline interface is not ready yet. Stay connected while setup completes.' : 'Offline interface unavailable in this environment.'}</p>
      {pwa.error && <p className="err-inline" role="alert">{pwa.error}</p>}
    </section>
  )
}

export function PwaNotice() {
  const pwa = usePwa()
  if (!pwa.offline && !pwa.updateReady) return null
  return (
    <aside className="pwa-notice" aria-label="Pulse app status">
      <div role="status">
        {pwa.offline && <p>You are offline. The interface is available; live data and sending requests require a connection.</p>}
        {pwa.updateReady && <p>A new Pulse interface is ready. Save your edits before reloading.</p>}
      </div>
      {pwa.updateReady && <button className="btn sm" onClick={activatePwaUpdate}>Reload to update</button>}
    </aside>
  )
}
