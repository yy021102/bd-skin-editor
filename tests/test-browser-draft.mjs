import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer, preview } from 'vite'

async function poll(page, predicate, argument) {
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate, argument)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out waiting for persisted/restored draft')
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41892, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {})
let production
try {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })
  await context.addInitScript(() => {
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('keyskin-disclaimer-shown', '1')
  })
  const page = await context.newPage()
  page.setDefaultTimeout(45000)
  const errors = []
  page.on('pageerror', error => { errors.push(error.message); console.error(error.stack) })
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()) })
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`
  await page.goto(url)
  console.log('Draft test: homepage loaded')
  await page.locator('#mobile-welcome-new').click()
  await page.locator('#new-project-dialog [data-template="official-android-bds"]').click()
  await page.locator('#new-project-form button[value="create"]').click()
  await page.waitForFunction(() => !document.querySelector('#open').disabled && !document.querySelector('.canvas-wrap').classList.contains('empty')).catch(async error => {
    console.error(await page.locator('body').innerText())
    throw error
  })
  console.log('Draft test: template opened')
  const marker = 'BrowserDraftRegression=kept'
  await page.evaluate(async marker => {
    const { appState } = await import('/src/app/state.ts')
    const { commitText } = await import('/src/app/edit-history.ts')
    const before = appState.archive.getText('Info.txt')
    commitText('Info.txt', before, `${before}\n${marker}\n`)
  }, marker)
  console.log('Draft test: edit committed')
  await poll(page, async marker => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('bd-skin-editor-drafts', 1)
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    try {
      return await new Promise(resolve => {
        const r = db.transaction('drafts').objectStore('drafts').get('current')
        r.onsuccess = () => resolve(r.result?.files.some(f => f.path === 'Info.txt' && new TextDecoder().decode(f.data).includes(marker)))
      })
    } finally { db.close() }
  }, marker)
  console.log('Draft test: snapshot stored')
  await page.reload()
  await poll(page, async marker => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive?.getText('Info.txt').includes(marker) && appState.archive.changed.has('Info.txt') && appState.unsavedNew
  }, marker)
  const draft = await page.evaluate(async () => {
    const db = await new Promise(resolve => { const r = indexedDB.open('bd-skin-editor-drafts', 1); r.onsuccess = () => resolve(r.result) })
    const draft = await new Promise(resolve => { const r = db.transaction('drafts').objectStore('drafts').get('current'); r.onsuccess = () => resolve(r.result) })
    if (!draft) {
      const keys = await new Promise(resolve => { const r = db.transaction('drafts').objectStore('drafts').getAllKeys(); r.onsuccess = () => resolve(r.result) })
      throw new Error(`Draft missing at ${location.href}; keys: ${JSON.stringify(keys)}`)
    }
    db.close()
    return { ...draft, files: draft.files.map(f => ({ path: f.path, data: Array.from(f.data) })) }
  })
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto(url)
  await poll(reopened, async marker => {
    const { appState } = await import('/src/app/state.ts')
    return appState.archive?.getText('Info.txt').includes(marker)
  }, marker)
  assert.deepEqual(errors, [])
  console.log('Mobile draft: unexported changes survive reload and closing/reopening the page.')

  production = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 41893, strictPort: false } })
  const offlineContext = await browser.newContext()
  await offlineContext.addInitScript(() => {
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('keyskin-disclaimer-shown', '1')
  })
  const offline = await offlineContext.newPage()
  offline.setDefaultTimeout(45000)
  const productionUrl = `http://127.0.0.1:${production.httpServer.address().port}/`
  await offline.goto(productionUrl)
  await offline.evaluate(async draft => {
    await navigator.serviceWorker.ready
    const db = await new Promise(resolve => {
      const r = indexedDB.open('bd-skin-editor-drafts', 1)
      r.onupgradeneeded = () => r.result.createObjectStore('drafts')
      r.onsuccess = () => resolve(r.result)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite')
      tx.objectStore('drafts').put({ ...draft, files: draft.files.map(f => ({ path: f.path, data: new Uint8Array(f.data) })) }, 'current')
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, draft)
  await offline.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  await offlineContext.setOffline(true)
  await offline.reload()
  await offline.waitForFunction(name => document.querySelector('#document-name')?.textContent === name && !document.querySelector('.canvas-wrap').classList.contains('empty'), draft.name)
  const manifest = await offline.evaluate(async () => (await fetch('./manifest.webmanifest')).json())
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.name, 'BD皮肤编辑器')
  for (const icon of manifest.icons) {
    assert.equal(await offline.evaluate(async src => (await fetch(src)).ok, icon.src), true)
  }
  console.log('Production PWA: installs service worker, opens offline, restores full skin and serves icons offline.')
} finally {
  await browser.close()
  await server.close()
  if (production) await new Promise(resolve => production.httpServer.close(resolve))
}
