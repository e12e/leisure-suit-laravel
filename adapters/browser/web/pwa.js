/**
 * PWA Service Worker registration, beforeinstallprompt capture,
 * and Background Sync wakeup bridge.
 */

export async function initPwaControls(syncController, options = {}) {
  const win = options.win ?? (typeof window !== "undefined" ? window : null);
  const nav = options.nav ?? (typeof navigator !== "undefined" ? navigator : null);
  if (!win || !nav) {
    return { registered: false };
  }

  if (typeof win.addEventListener === "function") {
    win.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      syncController?.setInstallPrompt?.(event);
    });
  }

  if (win.location?.protocol === "file:" || !nav.serviceWorker?.register) {
    return { registered: false };
  }

  if (typeof nav.serviceWorker.addEventListener === "function") {
    nav.serviceWorker.addEventListener("message", (event) => {
      if (event?.data?.type === "lsl:sync-now") {
        void syncController?.flushOutbox?.();
      }
    });
  }

  try {
    const registration = await nav.serviceWorker.register("./sw.js", { scope: "./" });
    void registration?.update?.()?.catch?.(() => {});
    return { registered: true, registration };
  } catch {
    return { registered: false };
  }
}
