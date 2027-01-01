# Pulse PWA

Pulse's production frontend includes a standalone web app manifest, 192/512 px
PNG icons, an Apple touch icon, and a versioned service worker. No additional
runtime dependency is required. Existing hash routes, including Repeater links,
continue to work.

## Install and use

Open a production build over HTTPS or a loopback origin such as
`http://localhost`. In Settings, select **Install Pulse** when the browser offers
installation, or use the browser's install menu. On iPhone/iPad, use Safari's
Share → Add to Home Screen. The development server does not register a worker.
Plain HTTP on a LAN address does not support service workers.

After the first successful online load, **Offline interface ready** appears in
Settings. The cached interface can open without the network. Live traffic,
Repeater sends, saved server-side history and other backend actions still require
a reachable Pulse instance. This does not bundle or start a backend or proxy.

Only the exact built HTML, JavaScript, CSS, fonts, manifest and icons are cached.
API calls, event streams, share pages/data, cross-origin requests and mutations
are not intercepted or stored. Existing application preferences remain in
localStorage; PWA support does not change their persistence.

An updated worker waits while the existing app is open. The update notice asks
you to save edits before choosing **Reload to update**. Alternatively close all
Pulse windows/tabs and reopen. There is no automatic reload during editing.
Installing an incomplete download fails without replacing the active worker.

## Verify and build

From `web`, run `npm.cmd run typecheck` and `npm.cmd run test:pwa`.
For a review build without touching the checked-in `web/dist`, use a new external
directory: `npm.cmd exec -- vite build --outDir <absolute-new-temp-directory>`.
The output contains `index.html`, `assets/`, `manifest.webmanifest`, `sw.js`,
`icon-192.png`, `icon-512.png`, and `apple-touch-icon.png`.

Browser verification must serve the static build on an isolated loopback origin
with API/SSE mocks and all external traffic blocked. Allow the real service
worker, visit once online, wait for its cache, then go offline and reload the
root and a `/#/repeater` route. Check that Cache Storage contains only static
assets. Test installation eligibility and update waiting/activation separately.
No real backend or proxy is needed.

Ship the complete build together at the origin root. `sw.js` must be served as
JavaScript with revalidation, HTML must revalidate, and hashed assets may be
immutable. The existing embedded static handler already follows these rules;
the PWA change does not modify or rebuild the backend. A deployed Go binary
needs a separately authorized rebuild to embed the new frontend artifacts.
