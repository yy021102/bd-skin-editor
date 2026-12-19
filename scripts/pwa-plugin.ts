import type { Plugin } from "vite"

export function pwaPlugin(): Plugin {
  return {
    name: "personal-pwa",
    apply: "build",
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle).filter(name => /\.(?:html|js|css|woff2?|wasm)$/.test(name))
      this.emitFile({ type: "asset", fileName: "sw.js", source: `
const CACHE = 'bd-skin-editor-${Date.now()}';
const ROOT = self.registration.scope;
const FILES = ${JSON.stringify(["./", "manifest.webmanifest", "pwa/icon-192.png", "pwa/icon-512.png", "pwa/apple-touch-icon.png", ...assets])};
const PRECACHE = new Set(FILES.map(file => new URL(file, ROOT).href));
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(file => new URL(file, ROOT).href))));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('bd-skin-editor-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== new URL(ROOT).origin || !url.href.startsWith(ROOT)) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.open(CACHE)).match(request, {ignoreSearch:true}).then(response => response || caches.match(ROOT))));
  } else if (PRECACHE.has(url.href) || ['script','style','font','image'].includes(request.destination) || /\.wasm$/.test(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(async cache => {
      const stored = await cache.match(request);
      if (stored) return stored;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    }));
  }
});` })
    },
  }
}
