import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Plugin } from 'vite'

// Emit a self-contained worker after Vite has finalized the hashed app assets.
export function pulsePwa(): Plugin {
  return {
    name: 'pulse-pwa',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const files = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']
        for (const fileName of files) {
          this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(`./pwa-assets/${fileName}`, import.meta.url)) })
        }
        const template = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8')
        const assets = Object.keys(bundle).filter((name) => /\.(?:html|js|css|woff2?|png|webmanifest)$/.test(name)).sort()
        const hash = createHash('sha256').update(template)
        for (const name of assets) {
          const item = bundle[name]
          hash.update(name).update(item.type === 'chunk' ? item.code : item.source)
        }
        const source = template
          .replace('__PULSE_VERSION__', hash.digest('hex').slice(0, 16))
          .replace('__PULSE_ASSETS__', JSON.stringify(assets.map((name) => `/${name}`)))
        this.emitFile({ type: 'asset', fileName: 'sw.js', source })
      },
    },
  }
}
