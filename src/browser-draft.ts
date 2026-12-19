import type { ExportFormat } from "./export"
import { appState } from "./app/state"

type Draft = {
  version: 1
  files: Array<{ path: string; data: Uint8Array }>
  format: ExportFormat
  name: string
  path: string
  layout: string
  changed: string[]
  unsavedNew: boolean
}
let database: Promise<IDBDatabase> | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let restoring = false
let ready = false
let writes = Promise.resolve()
let lastArchive: typeof appState.archive
let lastRevision = -1
let lastMetadata = ""
let failedRestoreArchive: typeof appState.archive

function metadataKey(): string {
  return JSON.stringify([appState.currentPath, appState.layoutPath, appState.unsavedNew,
    document.querySelector("#document-name")?.textContent, [...(appState.archive?.changed ?? [])]])
}

function openDatabase(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("bd-skin-editor-drafts", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("drafts")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { database = undefined; reject(request.error) }
  })
}

async function writeDraft(draft: Draft): Promise<void> {
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("drafts", "readwrite")
    transaction.objectStore("drafts").put(draft, "current")
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

function flushDraft(): void {
  if (timer) clearTimeout(timer)
  timer = undefined
  const archive = appState.archive
  if (!ready || restoring || !archive || archive === failedRestoreArchive || "__TAURI_INTERNALS__" in window) return
  const metadata = metadataKey()
  if (archive === lastArchive && archive.revision === lastRevision && metadata === lastMetadata) return
  const revision = archive.revision
  const draft: Draft = {
    version: 1, files: archive.sourceFiles(), format: archive.format,
    name: document.querySelector("#document-name")?.textContent || "恢复的皮肤",
    path: appState.currentPath, layout: appState.layoutPath,
    changed: [...archive.changed], unsavedNew: appState.unsavedNew,
  }
  writes = writes.then(() => writeDraft(draft)).then(() => {
    lastArchive = archive
    lastRevision = revision
    lastMetadata = metadata
  }).catch(error => console.error("本机草稿保存失败，请及时导出皮肤。", error))
}

export function scheduleBrowserDraft(): void {
  if (!ready || restoring || "__TAURI_INTERNALS__" in window) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(flushDraft, 350)
}

export async function initializeBrowserDraft(): Promise<void> {
  if ("__TAURI_INTERNALS__" in window || !window.indexedDB) return
  try {
    const db = await openDatabase()
    const draft = await new Promise<Draft | undefined>((resolve, reject) => {
      const transaction = db.transaction("drafts", "readonly")
      const request = transaction.objectStore("drafts").get("current")
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
    })
    if (draft?.version === 1 && !appState.archive) {
      restoring = true
      const [{ loadEditor }, { SkinArchive }] = await Promise.all([import("./app/editor-loader"), import("./skin")])
      await loadEditor()
      if (!appState.archive) {
        const { loadArchive } = await import("./app/archive-io")
        const archive = SkinArchive.fromSourceFiles(draft.files, draft.format)
        appState.layoutPath = draft.layout
        await loadArchive(archive, draft.path, false, "", draft.name)
        if (draft.layout && archive.hasFile(draft.layout) && draft.layout !== appState.layoutPath) {
          const { selectFile } = await import("./app/navigation")
          appState.layoutPath = draft.layout
          await selectFile(draft.layout)
        }
        for (const path of draft.changed) archive.changed.add(path)
        appState.unsavedNew = draft.unsavedNew
        const { updateDirty } = await import("./app/edit-history")
        updateDirty()
        lastArchive = archive
        lastRevision = archive.revision
        lastMetadata = metadataKey()
      }
    }
    void navigator.storage?.persist?.().catch(() => false)
  } catch (error) {
    failedRestoreArchive = appState.archive
    console.error("本机草稿恢复失败；原草稿仍保留。", error)
  } finally {
    restoring = false
    ready = true
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) flushDraft() })
  // Opening, renaming and exporting a document also change draft metadata.
  const observer = new MutationObserver(scheduleBrowserDraft)
  for (const selector of ["#document-name", "#share-document-status"]) {
    const element = document.querySelector(selector)
    if (element) observer.observe(element, { childList: true, characterData: true, subtree: true })
  }
  window.addEventListener("pagehide", flushDraft)
  document.addEventListener("pointerup", () => { void navigator.storage?.persist?.().catch(() => false) }, { once: true })
  scheduleBrowserDraft()
}
