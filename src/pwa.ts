if (import.meta.env.PROD && "serviceWorker" in navigator && !("__TAURI_INTERNALS__" in window)) {
  window.addEventListener("load", () => {
    const url = new URL(`${import.meta.env.BASE_URL}sw.js`, location.href)
    void navigator.serviceWorker.register(url).catch(error => console.error("离线缓存启动失败", error))
  })
}
