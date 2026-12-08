/**
 * Shared Search & Adventure Card Catalog <dialog> Controller.
 * Triggered from both the compact top header Search button and Adventure SEARCH verb.
 */

import {
  filterGuestSearchHits as filterGuestSearchHitsShared,
  filterGuestVisibleThings,
  filterSelectableKinds,
  findAuthUnlockThing,
  getRoomRouteMap,
  installDialogLightDismiss,
  unlockAuthWithHint,
} from "./modes/helpers.js";
import { fallbackMarkdownExcerpt } from "./modes/markdown.js";

export function createSearchModalController({
  dialogEl,
  titleEl,
  bodyEl,
  closeBtnEl = null,
  app = null,
  onOpenReader = null,
  onOpenInWiki = null,
  onCreateMissing = null,
  onAnnounce = null,
} = {}) {
  const state = {
    query: "",
    kind: "",
    modeContext: "header",
    results: [],
    statusText: "",
    statusOk: true,
    unlockHint: null,
    searchSeq: 0,
  };

  function announce(msg) {
    if (typeof onAnnounce === "function" && msg) {
      onAnnounce(msg);
    }
  }

  function openDialog() {
    if (!dialogEl) return;
    if (typeof dialogEl.showModal === "function" && !dialogEl.open) {
      dialogEl.showModal();
    } else {
      dialogEl.open = true;
    }
  }

  function close(reason = "close") {
    if (!dialogEl) return;
    if (typeof dialogEl.close === "function" && dialogEl.open) {
      dialogEl.close(reason);
    } else {
      dialogEl.open = false;
    }
  }

  if (closeBtnEl) {
    closeBtnEl.addEventListener("click", () => close("close"));
  }
  if (dialogEl) {
    installDialogLightDismiss(dialogEl);
    dialogEl.addEventListener("close", () => {
      if ("returnValue" in dialogEl) {
        dialogEl.returnValue = "";
      }
    });
  }

  function formatExcerpt(rawText, maxLen = 120) {
    if (typeof app?.markdownExcerpt === "function") {
      return app.markdownExcerpt(String(rawText ?? ""), maxLen);
    }
    return fallbackMarkdownExcerpt(String(rawText ?? ""), maxLen);
  }

  function defaultCatalogEntries(scene, kindFilter) {
    const visible = filterGuestVisibleThings(scene?.allThings, scene, app);
    const filtered = kindFilter ? visible.filter((t) => t?.kind === kindFilter) : visible;
    const sorted = [...filtered].sort((a, b) => Number(Boolean(b?.isContent)) - Number(Boolean(a?.isContent)));
    return sorted.slice(0, 12).map((t) => ({
      id: t.id,
      kind: t.kind,
      title: String(t.properties?.title || t.properties?.role || t.name || t.id),
      slug: t.properties?.slug || "",
      roomId: t.roomId || null,
      snippet: String(t.properties?.body || t.properties?.summary || t.description || ""),
      isContent: Boolean(t.isContent),
    }));
  }

  function filterGuestSearchHits(hits, scene) {
    return filterGuestSearchHitsShared(hits, scene, app);
  }

  async function executeSearch(queryText, kindFilter) {
    const seq = ++state.searchSeq;
    const cleanQ = String(queryText ?? "").trim();
    const cleanKind = String(kindFilter ?? "").trim();
    state.query = cleanQ;
    state.kind = cleanKind;
    state.statusText = "";
    state.statusOk = true;
    state.unlockHint = null;

    const scene = app?.getScene?.() || {};
    if (!cleanQ) {
      state.results = defaultCatalogEntries(scene, cleanKind);
      return { results: state.results, stale: false };
    }

    if (typeof app?.runAction === "function") {
      const payload = cleanKind ? { kind: cleanKind } : {};
      const res = await app.runAction("search", cleanQ, null, payload, `SEARCH "${cleanQ}"`);
      if (seq !== state.searchSeq) {
        return { results: state.results, stale: true };
      }
      if (Array.isArray(res?.results)) {
        state.results = filterGuestSearchHits(res.results, scene);
        return { results: state.results, stale: false };
      }
    }

    const transport = app?.getTransport?.();
    if (typeof transport?.search === "function") {
      const hits = await transport.search(cleanQ, cleanKind || null);
      if (seq !== state.searchSeq) {
        return { results: state.results, stale: true };
      }
      state.results = filterGuestSearchHits(hits, scene);
      return { results: state.results, stale: false };
    }

    if (seq !== state.searchSeq) {
      return { results: state.results, stale: true };
    }
    state.results = [];
    return { results: state.results, stale: false };
  }

  function renderResultsInto(resultsEl) {
    if (!resultsEl) return;
    const doc = resultsEl.ownerDocument || dialogEl?.ownerDocument || globalThis.document;
    const scene = app?.getScene?.() || {};
    const blueprint = app?.getBlueprint?.() || null;
    const sitemap = app?.getSitemap?.() || null;
    const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
    const roomMap = getRoomRouteMap(sitemap, scene);
    const nodes = [];

    if (state.statusText) {
      const errP = doc.createElement("p");
      errP.className = state.statusOk ? "wizard-status-ok" : "dialog-error";
      errP.textContent = state.statusText;
      nodes.push(errP);

      const authenticated = Boolean(scene?.flags?.authenticated);
      const authItem = findAuthUnlockThing(scene, blueprint, state.unlockHint);
      if (!state.statusOk && !authenticated && authItem) {
        const unlockBtn = doc.createElement("button");
        unlockBtn.type = "button";
        unlockBtn.id = "search-dialog-unlock-btn";
        unlockBtn.className = "action-btn primary-btn";
        const vLabel =
          (authItem.unlockVerb || "use").charAt(0).toUpperCase() +
          (authItem.unlockVerb || "use").slice(1);
        unlockBtn.textContent = `${vLabel} ${authItem.name} (Unlock)`;
        unlockBtn.addEventListener("click", async () => {
          const unlockRes = await unlockAuthWithHint(app, state.unlockHint);
          state.statusOk = Boolean(unlockRes?.ok);
          state.statusText = unlockRes?.ok
            ? unlockRes.res?.messages?.[0] || "Unlocked."
            : unlockRes?.res?.messages?.[0] || "Unlock failed.";
          if (unlockRes?.ok) {
            state.unlockHint = null;
          }
          renderResultsInto(resultsEl);
          announce(state.statusText);
        });
        nodes.push(unlockBtn);
      }
    }

    if (state.results.length === 0) {
      const emptyP = doc.createElement("p");
      emptyP.className = "empty-note";
      emptyP.textContent = state.query
        ? `No matches for "${state.query}".`
        : "No records in this world yet.";
      nodes.push(emptyP);

      if (state.query && typeof onCreateMissing === "function") {
        const createBtn = doc.createElement("button");
        createBtn.type = "button";
        createBtn.className = "action-btn primary-btn";
        createBtn.textContent = `+ Create "${state.query}"`;
        createBtn.addEventListener("click", () => {
          const q = state.query;
          close("create");
          onCreateMissing({ title: q, kind: state.kind || "" });
        });
        nodes.push(createBtn);
      }
      resultsEl.replaceChildren(...nodes);
      return;
    }

    const list = doc.createElement("div");
    list.className = "catalog-results";

    for (const hit of state.results) {
      const matched = allThings.find((t) => t.id === hit.id) || null;
      const card = doc.createElement("article");
      card.className = "record-card search-hit-card";

      const head = doc.createElement("div");
      head.className = "record-card-header";
      const hTitle = doc.createElement("h3");
      hTitle.className = "record-card-title";
      hTitle.textContent = String(hit.title || matched?.name || hit.id);
      const hKind = doc.createElement("span");
      hKind.className = "route-pill";
      hKind.textContent = String(hit.kind || matched?.kind || "record");
      head.append(hTitle, hKind);

      const excerptText = formatExcerpt(
        hit.snippet || matched?.properties?.body || matched?.properties?.summary || matched?.description || "",
        120,
      );
      const snipP = doc.createElement("p");
      snipP.className = "record-body";
      snipP.textContent = excerptText;

      const locP = doc.createElement("p");
      locP.className = "record-provenance";
      if (!hit.roomId) {
        locP.textContent = "Inventory";
      } else {
        const info = roomMap.get(hit.roomId);
        locP.textContent = info?.name ? `${info.name} (${info.route})` : hit.roomId;
      }

      const actions = doc.createElement("div");
      actions.className = "record-actions";

      const targetThing = matched || {
        id: hit.id,
        kind: hit.kind,
        name: hit.title,
        roomId: hit.roomId,
        isContent: Boolean(hit.isContent),
        properties: { title: hit.title, slug: hit.slug, body: hit.snippet },
      };

      const readBtn = doc.createElement("button");
      readBtn.type = "button";
      readBtn.className = "action-btn primary-btn";
      readBtn.textContent = "Read";
      readBtn.addEventListener("click", () => {
        close("read");
        if (typeof onOpenReader === "function") {
          onOpenReader(targetThing, { editMode: false });
        } else if (typeof onOpenInWiki === "function") {
          onOpenInWiki(targetThing);
        }
      });
      actions.append(readBtn);

      if (targetThing.isContent || targetThing.kind) {
        const editBtn = doc.createElement("button");
        editBtn.type = "button";
        editBtn.className = "action-btn";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", () => {
          close("edit");
          if (typeof onOpenReader === "function") {
            onOpenReader(targetThing, { editMode: true });
          }
        });
        actions.append(editBtn);
      }

      if (typeof onOpenInWiki === "function") {
        const wikiBtn = doc.createElement("button");
        wikiBtn.type = "button";
        wikiBtn.className = "action-btn";
        wikiBtn.textContent = "Open in Web";
        wikiBtn.addEventListener("click", () => {
          close("wiki");
          onOpenInWiki(targetThing);
        });
        actions.append(wikiBtn);
      }

      if (hit.roomId && hit.roomId !== scene.room?.id && typeof app?.travelTo === "function") {
        const goBtn = doc.createElement("button");
        goBtn.type = "button";
        goBtn.className = "action-btn";
        goBtn.textContent = "Go to room";
        goBtn.addEventListener("click", async () => {
          const res = await app.travelTo(hit.roomId);
          if (res?.ok) {
            close("travel");
            announce(`Traveled to ${res.scene?.room?.name || hit.roomId}.`);
          } else {
            state.statusOk = false;
            state.statusText = `HTTP ${res?.status ?? 401}: ${res?.messages?.[0] || "Travel refused."}`;
            state.unlockHint = res?.unlockHint || null;
            renderResultsInto(resultsEl);
            announce(state.statusText);
          }
        });
        actions.append(goBtn);
      }

      card.append(head, snipP, locP, actions);
      list.append(card);
    }

    nodes.push(list);
    resultsEl.replaceChildren(...nodes);
  }

  function renderShell() {
    if (!dialogEl || !titleEl || !bodyEl) return null;
    const doc = bodyEl.ownerDocument || dialogEl.ownerDocument || globalThis.document;
    const scene = app?.getScene?.() || {};
    const blueprint = app?.getBlueprint?.() || null;

    titleEl.textContent =
      state.modeContext === "adventure" ? "Card Catalog & Search" : "Quick Search";

    const form = doc.createElement("form");
    form.id = "quick-search-form";
    form.className = "browse-search-form";

    const qField = doc.createElement("div");
    qField.className = "field-group";
    const qLbl = doc.createElement("label");
    qLbl.htmlFor = "quick-search-input";
    qLbl.textContent = "Search pages, records, or rooms";
    const qInput = doc.createElement("input");
    qInput.id = "quick-search-input";
    qInput.type = "search";
    qInput.value = state.query;
    qInput.placeholder = "Type a title, topic, or keyword...";
    qInput.autofocus = true;
    qField.append(qLbl, qInput);

    const kField = doc.createElement("div");
    kField.className = "field-group";
    const kLbl = doc.createElement("label");
    kLbl.htmlFor = "quick-search-kind";
    kLbl.textContent = "Kind";
    const kSelect = doc.createElement("select");
    kSelect.id = "quick-search-kind";
    const allOpt = doc.createElement("option");
    allOpt.value = "";
    allOpt.textContent = "All kinds";
    kSelect.append(allOpt);
    const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
    for (const kName of filterSelectableKinds(scene, blueprint, allThings)) {
      const opt = doc.createElement("option");
      opt.value = kName;
      opt.textContent = kName;
      if (kName === state.kind) opt.selected = true;
      kSelect.append(opt);
    }
    kSelect.value = state.kind;
    kField.append(kLbl, kSelect);

    const submitBtn = doc.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "action-btn primary-btn";
    submitBtn.textContent = "Search";

    form.append(qField, kField, submitBtn);

    const resultsEl = doc.createElement("div");
    resultsEl.id = "quick-search-results";

    const runLive = async () => {
      const res = await executeSearch(qInput.value, kSelect.value);
      if (res?.stale) return;
      renderResultsInto(resultsEl);
    };

    qInput.addEventListener("input", () => {
      void runLive();
    });
    kSelect.addEventListener("change", () => {
      void runLive();
    });
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void runLive();
    });

    bodyEl.replaceChildren(form, resultsEl);
    renderResultsInto(resultsEl);
    return { qInput, resultsEl };
  }

  async function open(opts = {}) {
    state.modeContext = opts.modeContext || "header";
    state.query = String(opts.initialQuery ?? "");
    state.kind = String(opts.initialKind ?? "");
    state.statusText = "";
    state.statusOk = true;
    state.unlockHint = null;
    const res = await executeSearch(state.query, state.kind);
    if (res?.stale) return;
    const refs = renderShell();
    openDialog();
    refs?.qInput?.focus?.();
  }

  return {
    open,
    close,
  };
}
