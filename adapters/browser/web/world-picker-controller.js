/**
 * World Picker, Worlds Dialog, Quick Worlds Bar, and Tutorial Opener controller.
 * Extracted from app.js to keep orchestration cohesive and metadata-driven.
 * Lazy-imports world-browser.js only when #world-browser-slot is present so
 * single-world --target game bundles omit world-browser.js cleanly.
 */

import { readPublishedSiteFromLocation } from "./transport.js";
import { readStandaloneConfig } from "./modes.js";

export function createWorldPickerController({
  dom,
  appState,
  doc = globalThis.document,
  selectWorld,
  getActiveWorldIdFallback,
  closeUtilityDialogIfOpen,
}) {
  function closeWorldsDialogIfOpen() {
    if (dom.worldsDialog?.open && typeof dom.worldsDialog.close === "function") {
      dom.worldsDialog.close("handoff");
    }
  }

  function openWorldsDialog({ focusSearch = true } = {}) {
    if (!dom.worldsDialog) return false;
    closeUtilityDialogIfOpen?.();
    appState.worldBrowserHandle?.refresh?.();
    if (typeof dom.worldsDialog.showModal === "function") {
      if (!dom.worldsDialog.open) {
        dom.worldsDialog.showModal();
      }
    } else {
      dom.worldsDialog.setAttribute?.("open", "");
    }
    if (focusSearch) {
      setTimeout(() => {
        doc?.getElementById?.("world-browser-search")?.focus?.();
      }, 30);
    }
    return true;
  }

  function renderQuickWorldsBar(worlds, activeId, transport) {
    const bar = dom.quickWorldsBar;
    if (!bar) {
      return;
    }
    const featured = Array.isArray(worlds)
      ? worlds.filter((w) => w && w.featured === true && typeof w.id === "string" && w.id)
      : [];
    const surface =
      readStandaloneConfig()?.surface ||
      doc?.documentElement?.dataset?.surface ||
      doc?.body?.dataset?.surface ||
      "";
    const hideBar =
      !transport ||
      transport.mode === "server" ||
      surface === "web-only" ||
      surface === "web" ||
      surface === "game" ||
      Boolean(readPublishedSiteFromLocation()) ||
      featured.length < 2;
    if (hideBar) {
      bar.hidden = true;
      bar.replaceChildren();
      return;
    }
    const items = featured.map((w) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn quick-world-btn";
      btn.dataset.worldId = w.id;
      btn.textContent = w.title || w.id;
      if (w.id === activeId) {
        btn.setAttribute("aria-current", "true");
      }
      btn.addEventListener("click", () => {
        if (w.id !== transport.getWorldId()) {
          selectWorld(w.id);
        }
      });
      return btn;
    });
    const browseWorldsBtn = doc.createElement("button");
    browseWorldsBtn.type = "button";
    browseWorldsBtn.id = "quick-browse-worlds-btn";
    browseWorldsBtn.className = "action-btn quick-world-btn";
    browseWorldsBtn.textContent = "Browse Worlds";
    browseWorldsBtn.addEventListener("click", () => {
      openWorldsDialog({ focusSearch: true });
    });
    bar.replaceChildren(...items, browseWorldsBtn);
    bar.hidden = false;
  }

  function populateWorldPicker(worlds, transport, sceneOverride = null) {
    if (!dom.worldSelect) {
      return;
    }
    const activeId = transport.getWorldId();
    const baseList = Array.isArray(worlds) && worlds.length > 0 ? worlds : [];
    const titleHint = sceneOverride?.title || appState.scene?.title || "Custom Spec";
    const rawList =
      activeId && activeId !== "default" && !baseList.some((w) => w.id === activeId)
        ? [...baseList, { id: activeId, title: titleHint }]
        : baseList;
    const seenIds = new Set();
    const list = rawList.filter((w) => {
      if (!w?.id || seenIds.has(w.id)) return false;
      seenIds.add(w.id);
      return true;
    });
    if (list.length > 0) {
      const opts = list.map((w) => {
        const opt = doc.createElement("option");
        opt.value = w.id;
        opt.textContent = w.title || w.id;
        opt.selected = w.id === activeId;
        return opt;
      });
      dom.worldSelect.replaceChildren(...opts);
    }
    dom.worldSelect.value = activeId;
    dom.worldSelect.disabled = transport.mode === "server";

    renderQuickWorldsBar(list, activeId, transport);

    if (dom.worldBrowserSlot) {
      void import("./world-browser.js")
        .then(({ renderWorldBrowser }) => {
          appState.worldBrowserHandle = renderWorldBrowser(dom.worldBrowserSlot, {
            doc,
            worlds: list,
            activeWorldId: activeId,
            disabled: transport.mode === "server",
            onSelectWorld: (targetWorldId) => {
              closeWorldsDialogIfOpen();
              closeUtilityDialogIfOpen?.();
              if (targetWorldId && targetWorldId !== transport.getWorldId()) {
                selectWorld(targetWorldId);
              }
            },
            onPreviewWorld: (worldMeta) => {
              closeWorldsDialogIfOpen();
              appState.splashController?.previewWorldMeta?.(worldMeta, {
                isCurrent: worldMeta.id === transport.getWorldId(),
                onOpenWorld: (targetWorldId) => {
                  if (targetWorldId && targetWorldId !== transport.getWorldId()) {
                    selectWorld(targetWorldId);
                  }
                },
                onDismiss: (info) => {
                  if (
                    info?.reason !== "preview-open" &&
                    info?.reason !== "world-teleport" &&
                    info?.reason !== "replaced" &&
                    info?.reason !== "world-switch"
                  ) {
                    openWorldsDialog({ focusSearch: false });
                  }
                },
              });
            },
          });
        })
        .catch(() => {
          // Ignore missing optional world-browser module in stripped builds.
        });
    }
  }

  async function openTutorial(opts = {}) {
    appState.splashController?.close?.("open-tutorial");
    const worlds = Array.isArray(appState.worlds) ? appState.worlds : [];
    const tutorialWorld =
      worlds.find(
        (w) =>
          Array.isArray(w?.kinds) &&
          w.kinds.some((k) => String(k || "").trim().toLowerCase() === "lesson"),
      ) || worlds.find((w) => /tutorial/i.test(String(w?.title || w?.id || "")));
    const targetWorldId = tutorialWorld?.id || "";
    if (targetWorldId && targetWorldId !== getActiveWorldIdFallback()) {
      await selectWorld(targetWorldId, { suppressSplash: true });
    }
    await appState.modesController?.setMode?.("browse", { instant: true });
    const explicitSlug = String(opts?.lessonId || "").trim();
    let targetSlug = explicitSlug;
    if (!targetSlug) {
      const things = Array.isArray(appState.scene?.allThings) ? appState.scene.allThings : [];
      const lessons = things
        .filter((t) => String(t?.kind || "").toLowerCase() === "lesson" && t?.properties?.slug)
        .sort((a, b) => {
          const ao = Number(a?.properties?.["lesson-order"]);
          const bo = Number(b?.properties?.["lesson-order"]);
          const aOk = Number.isFinite(ao);
          const bOk = Number.isFinite(bo);
          if (aOk && bOk && ao !== bo) return ao - bo;
          if (aOk && !bOk) return -1;
          if (!aOk && bOk) return 1;
          return 0;
        });
      targetSlug = String(lessons[0]?.properties?.slug || "").trim();
    }
    if (!targetSlug) {
      return false;
    }
    return Boolean(appState.modesController?.openArticle?.(targetSlug));
  }

  return {
    populateWorldPicker,
    renderQuickWorldsBar,
    openWorldsDialog,
    closeWorldsDialogIfOpen,
    openTutorial,
  };
}
