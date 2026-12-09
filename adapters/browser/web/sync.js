/**
 * Three-way snapshot merge, IndexedDB offline edit outbox controller,
 * and interactive HTTP 409 conflict resolution dialog.
 */

import { fetchSameOriginJson } from "./transport.js";
import { flushPendingVoiceovers, listPendingVoiceovers } from "./media-capture.js";
import { flushPendingVoteSubmissions, listPendingVoteSubmissions } from "./vote-board.js";
import {
  enqueueOfflineEdit,
  listOfflineEdits,
  updateOfflineEdit,
  removeOfflineEdit,
  saveSiteSyncMeta,
  loadSiteSyncMeta,
} from "./storage.js";

function sortValue(val) {
  if (Array.isArray(val)) {
    return val.map(sortValue);
  }
  if (val && typeof val === "object") {
    const sorted = {};
    for (const key of Object.keys(val).sort()) {
      sorted[key] = sortValue(val[key]);
    }
    return sorted;
  }
  return val;
}

function canonicalJson(val) {
  return JSON.stringify(sortValue(val ?? null));
}

function entityListToMap(entities) {
  const map = new Map();
  if (!Array.isArray(entities)) {
    return map;
  }
  for (const ent of entities) {
    if (ent && typeof ent.id === "string" && ent.id) {
      map.set(ent.id, ent);
    }
  }
  return map;
}

function relationKey(rel) {
  return `${rel?.rel ?? ""}::${rel?.from ?? rel?.fromId ?? ""}::${rel?.to ?? rel?.toId ?? ""}`;
}

function mergeTwoEntitiesDisjoint(baseEnt, localEnt, remoteEnt) {
  const topFields = ["kind", "name", "room", "roomId", "description", "portable", "owner", "backdrop"];
  const fieldConflicts = [];
  const merged = structuredClone(remoteEnt);

  for (const field of topFields) {
    const bVal = baseEnt?.[field];
    const lVal = localEnt?.[field];
    const rVal = remoteEnt?.[field];
    const lChanged = canonicalJson(bVal) !== canonicalJson(lVal);
    const rChanged = canonicalJson(bVal) !== canonicalJson(rVal);
    if (lChanged && !rChanged) {
      if (lVal === undefined) {
        delete merged[field];
      } else {
        merged[field] = structuredClone(lVal);
      }
    } else if (lChanged && rChanged && canonicalJson(lVal) !== canonicalJson(rVal)) {
      fieldConflicts.push({ field, base: bVal ?? null, local: lVal ?? null, server: rVal ?? null });
    }
  }

  const baseProps = baseEnt?.properties && typeof baseEnt.properties === "object" ? baseEnt.properties : {};
  const localProps = localEnt?.properties && typeof localEnt.properties === "object" ? localEnt.properties : {};
  const remoteProps = remoteEnt?.properties && typeof remoteEnt.properties === "object" ? remoteEnt.properties : {};
  const propKeys = new Set([...Object.keys(baseProps), ...Object.keys(localProps), ...Object.keys(remoteProps)]);
  const nextProps = { ...structuredClone(remoteProps) };

  for (const pk of propKeys) {
    const bVal = baseProps[pk];
    const lVal = localProps[pk];
    const rVal = remoteProps[pk];
    const lChanged = canonicalJson(bVal) !== canonicalJson(lVal);
    const rChanged = canonicalJson(bVal) !== canonicalJson(rVal);
    if (lChanged && !rChanged) {
      if (lVal === undefined) {
        delete nextProps[pk];
      } else {
        nextProps[pk] = structuredClone(lVal);
      }
    } else if (lChanged && rChanged && canonicalJson(lVal) !== canonicalJson(rVal)) {
      fieldConflicts.push({
        field: `properties.${pk}`,
        base: bVal ?? null,
        local: lVal ?? null,
        server: rVal ?? null,
      });
    }
  }
  merged.properties = nextProps;
  return { merged, fieldConflicts };
}

/**
 * Deterministic 3-way merge across entities, relations, flags, and active room.
 */
export function mergeSiteStates(baseState = null, localState = {}, remoteState = {}) {
  const safeBase = baseState && typeof baseState === "object" ? baseState : { entities: [], relations: [], flags: {} };
  const safeLocal = localState && typeof localState === "object" ? localState : { entities: [], relations: [], flags: {} };
  const safeRemote = remoteState && typeof remoteState === "object" ? remoteState : { entities: [], relations: [], flags: {} };

  const baseMap = entityListToMap(safeBase.entities || safeBase.things);
  const localMap = entityListToMap(safeLocal.entities || safeLocal.things);
  const remoteMap = entityListToMap(safeRemote.entities || safeRemote.things);

  const orderedIds = [];
  const seen = new Set();
  for (const srcMap of [remoteMap, localMap, baseMap]) {
    for (const id of srcMap.keys()) {
      if (!seen.has(id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
  }

  const mergedEntities = [];
  const conflicts = [];
  let autoMergedCount = 0;

  for (const id of orderedIds) {
    const bEnt = baseMap.get(id) ?? null;
    const lEnt = localMap.get(id) ?? null;
    const rEnt = remoteMap.get(id) ?? null;

    if (!bEnt) {
      if (lEnt && !rEnt) {
        mergedEntities.push(structuredClone(lEnt));
        autoMergedCount += 1;
      } else if (!lEnt && rEnt) {
        mergedEntities.push(structuredClone(rEnt));
        autoMergedCount += 1;
      } else if (lEnt && rEnt) {
        if (canonicalJson(lEnt) === canonicalJson(rEnt)) {
          mergedEntities.push(structuredClone(rEnt));
        } else {
          const { fieldConflicts } = mergeTwoEntitiesDisjoint({}, lEnt, rEnt);
          mergedEntities.push(structuredClone(rEnt));
          conflicts.push({
            entityId: id,
            name: lEnt.name || rEnt.name || id,
            base: null,
            local: structuredClone(lEnt),
            remote: structuredClone(rEnt),
            fieldConflicts,
          });
        }
      }
      continue;
    }

    const lSame = canonicalJson(bEnt) === canonicalJson(lEnt);
    const rSame = canonicalJson(bEnt) === canonicalJson(rEnt);

    if (lSame && rSame) {
      if (rEnt) mergedEntities.push(structuredClone(rEnt));
    } else if (!lSame && rSame) {
      if (lEnt) mergedEntities.push(structuredClone(lEnt));
      autoMergedCount += 1;
    } else if (lSame && !rSame) {
      if (rEnt) mergedEntities.push(structuredClone(rEnt));
      autoMergedCount += 1;
    } else if (!lEnt && !rEnt) {
      autoMergedCount += 1;
    } else if (!lEnt || !rEnt) {
      if (rEnt) mergedEntities.push(structuredClone(rEnt));
      conflicts.push({
        entityId: id,
        name: bEnt.name || lEnt?.name || rEnt?.name || id,
        base: structuredClone(bEnt),
        local: lEnt ? structuredClone(lEnt) : null,
        remote: rEnt ? structuredClone(rEnt) : null,
        fieldConflicts: [{ field: "existence", base: "present", local: lEnt ? "modified" : "deleted", server: rEnt ? "modified" : "deleted" }],
      });
    } else if (canonicalJson(lEnt) === canonicalJson(rEnt)) {
      mergedEntities.push(structuredClone(rEnt));
    } else {
      const { merged, fieldConflicts } = mergeTwoEntitiesDisjoint(bEnt, lEnt, rEnt);
      mergedEntities.push(merged);
      if (fieldConflicts.length === 0) {
        autoMergedCount += 1;
      } else {
        conflicts.push({
          entityId: id,
          name: lEnt.name || rEnt.name || id,
          base: structuredClone(bEnt),
          local: structuredClone(lEnt),
          remote: structuredClone(rEnt),
          fieldConflicts,
        });
      }
    }
  }

  // Merge relations cleanly using base deletions + remote/local additions
  const baseRels = new Map((safeBase.relations || []).map((r) => [relationKey(r), r]));
  const localRels = new Map((safeLocal.relations || []).map((r) => [relationKey(r), r]));
  const remoteRels = new Map((safeRemote.relations || []).map((r) => [relationKey(r), r]));
  const mergedRels = [];
  for (const rk of new Set([...remoteRels.keys(), ...localRels.keys()])) {
    const inBase = baseRels.has(rk);
    const inLocal = localRels.has(rk);
    const inRemote = remoteRels.has(rk);
    if ((inLocal && inRemote) || (!inBase && (inLocal || inRemote))) {
      mergedRels.push(structuredClone(remoteRels.get(rk) || localRels.get(rk)));
    }
  }

  // Merge flags (non-conflicting deltas)
  const mergedFlags = {
    ...(safeRemote.flags && typeof safeRemote.flags === "object" ? safeRemote.flags : {}),
  };
  const bFlags = safeBase.flags || {};
  const lFlags = safeLocal.flags || {};
  const rFlags = safeRemote.flags || {};
  for (const fk of new Set([...Object.keys(bFlags), ...Object.keys(lFlags)])) {
    if (canonicalJson(bFlags[fk]) !== canonicalJson(lFlags[fk]) && canonicalJson(bFlags[fk]) === canonicalJson(rFlags[fk])) {
      if (lFlags[fk] === undefined) {
        delete mergedFlags[fk];
      } else {
        mergedFlags[fk] = structuredClone(lFlags[fk]);
      }
    }
  }

  // Preserve revisions map union
  const mergedRevisions = {
    ...(safeRemote.revisions && typeof safeRemote.revisions === "object" ? structuredClone(safeRemote.revisions) : {}),
  };
  if (safeLocal.revisions && typeof safeLocal.revisions === "object") {
    for (const [k, list] of Object.entries(safeLocal.revisions)) {
      if (!Array.isArray(mergedRevisions[k]) && Array.isArray(list)) {
        mergedRevisions[k] = structuredClone(list);
      }
    }
  }

  const mergedState = {
    ...structuredClone(safeRemote),
    worldId: safeLocal.worldId || safeRemote.worldId || safeBase.worldId,
    currentRoom:
      safeBase.currentRoom !== safeLocal.currentRoom && safeBase.currentRoom === safeRemote.currentRoom
        ? safeLocal.currentRoom
        : safeRemote.currentRoom || safeLocal.currentRoom,
    entities: mergedEntities,
    ...(Array.isArray(safeRemote.things) ? { things: structuredClone(mergedEntities) } : {}),
    relations: mergedRels,
    flags: mergedFlags,
    ...(Object.keys(mergedRevisions).length > 0 ? { revisions: mergedRevisions } : {}),
  };

  return { mergedState, autoMergedCount, conflicts };
}

/**
 * Apply per-entity resolution choices ("local" | "server") on top of mergedState.
 */
export function applyConflictResolutions(mergeResult, choices = {}) {
  const next = structuredClone(mergeResult.mergedState);
  const byId = entityListToMap(next.entities);

  for (const c of mergeResult.conflicts || []) {
    const pick = choices[c.entityId] === "local" ? c.local : c.remote;
    if (pick) {
      byId.set(c.entityId, structuredClone(pick));
    } else {
      byId.delete(c.entityId);
    }
  }

  next.entities = Array.from(byId.values());
  if (Array.isArray(next.things)) {
    next.things = structuredClone(next.entities);
  }
  return next;
}

function formatConflictValue(v) {
  if (v === null || v === undefined) return "(empty)";
  if (typeof v === "string") return v.length > 140 ? `${v.slice(0, 140)}...` : v;
  return JSON.stringify(v);
}

/**
 * Create controller managing PWA status badge, offline outbox queue, auto-sync,
 * and interactive HTTP 409 conflict resolution modal.
 */
export function createSyncController(options = {}) {
  const {
    doc = typeof document !== "undefined" ? document : null,
    statusSlotEl = null,
    dialogEl = null,
    app = null,
    fetchImpl = typeof fetch !== "undefined" ? fetch : null,
    isOnline = () => (typeof navigator !== "undefined" ? navigator.onLine !== false : true),
    getMediaSyncContext = null,
    uploadMediaImpl = undefined,
  } = options;

  let installPromptEvent = null;
  let syncing = false;
  let wired = false;

  const closeBtnEl = dialogEl?.querySelector?.("#conflict-close-btn") || null;
  const bodyEl = dialogEl?.querySelector?.("#conflict-dialog-body") || dialogEl;

  function resolveMediaSyncContext() {
    if (typeof getMediaSyncContext === "function") {
      return getMediaSyncContext() || {};
    }
    const auth = app?.getAuthController?.()?.getState?.() || {};
    return {
      apiBase: auth.edgeUrl || "./",
      siteSlug: auth.publish?.slug || auth.offlineHint?.lastSlug || "",
      signedIn: Boolean(auth.authenticated && auth.user),
    };
  }

  async function requestBackgroundSync() {
    try {
      const reg = await globalThis.navigator?.serviceWorker?.ready;
      if (reg && typeof reg.sync?.register === "function") {
        await reg.sync.register("lsl-sync-outbox");
      }
    } catch {
      // Optional Background Sync API
    }
  }

  async function refreshStatus() {
    const items = await listOfflineEdits();
    const pendingMedia = await listPendingVoiceovers().catch(() => []);
    const pendingVotes = await listPendingVoteSubmissions().catch(() => []);
    const conflicts = items.filter((i) => i.status === "conflict");
    const pending = items.filter((i) => i.status !== "conflict");
    const totalPending = pending.length + pendingMedia.length + pendingVotes.length;
    const online = Boolean(isOnline());
    if (!statusSlotEl || !doc) {
      return {
        online,
        pending: totalPending,
        pendingEdits: pending.length,
        pendingMedia: pendingMedia.length,
        pendingVotes: pendingVotes.length,
        conflicts: conflicts.length,
      };
    }
    const parts = [];

    const pill = doc.createElement("span");
    pill.id = "pwa-sync-badge";
    pill.className = "status-badge pwa-sync-badge";
    if (conflicts.length > 0) {
      pill.dataset.syncState = "conflict";
      pill.textContent = `Conflict (${conflicts.length})`;
    } else if (!online) {
      pill.dataset.syncState = "offline";
      pill.textContent = totalPending ? `Offline · ${totalPending} pending` : "Offline";
    } else if (totalPending > 0) {
      pill.dataset.syncState = "pending";
      pill.textContent = syncing ? "Syncing..." : `Pending (${totalPending})`;
    } else {
      pill.dataset.syncState = "online";
      pill.textContent = "Online";
      if (globalThis.navigator?.serviceWorker?.controller) {
        pill.dataset.offlineReady = "true";
        pill.title = "Cached for offline use";
      }
    }
    parts.push(pill);

    if (conflicts.length > 0) {
      const resolveBtn = doc.createElement("button");
      resolveBtn.type = "button";
      resolveBtn.id = "pwa-conflict-open-btn";
      resolveBtn.className = "action-btn danger-btn";
      resolveBtn.textContent = `Resolve (${conflicts.length})`;
      resolveBtn.addEventListener("click", () => openConflictDialog(conflicts[0]));
      parts.push(resolveBtn);
    } else if (online && totalPending > 0) {
      const syncBtn = doc.createElement("button");
      syncBtn.type = "button";
      syncBtn.id = "pwa-sync-now-btn";
      syncBtn.className = "action-btn";
      syncBtn.textContent = "Sync Now";
      syncBtn.disabled = syncing;
      syncBtn.addEventListener("click", () => flushOutbox());
      parts.push(syncBtn);
    }

    if (installPromptEvent) {
      const instBtn = doc.createElement("button");
      instBtn.type = "button";
      instBtn.id = "pwa-install-btn";
      instBtn.className = "action-btn primary-btn";
      instBtn.textContent = "Install App";
      instBtn.addEventListener("click", async () => {
        if (!installPromptEvent) return;
        try {
          await installPromptEvent.prompt();
          await installPromptEvent.userChoice;
        } catch {
          // User dismissed install prompt
        }
        installPromptEvent = null;
        await refreshStatus();
      });
      parts.push(instBtn);
    }

    statusSlotEl.replaceChildren(...parts);
    return {
      online,
      pending: totalPending,
      pendingEdits: pending.length,
      pendingMedia: pendingMedia.length,
      pendingVotes: pendingVotes.length,
      conflicts: conflicts.length,
    };
  }

  async function applyResolvedStateToServer(entry, resolvedState, serverVersion) {
    const res = await fetchSameOriginJson(
      `./api/sites/${encodeURIComponent(entry.slug)}/action`,
      {
        method: "PUT",
        body: {
          ...entry.payload,
          state_json: resolvedState,
          expectedVersion: serverVersion,
        },
        fetchImpl,
      },
    );
    if (res.ok && res.json?.ok) {
      const savedSite = res.json.site;
      await removeOfflineEdit(entry.id);
      if (savedSite?.slug) {
        await saveSiteSyncMeta(savedSite.slug, {
          slug: savedSite.slug,
          baseVersion: Number(savedSite.version ?? serverVersion + 1),
          baseState: structuredClone(res.json.state || savedSite.state || resolvedState),
        });
      }
      if (typeof app?.importPublishedState === "function") {
        await app.importPublishedState(res.json.state || resolvedState);
      }
      app?.announce?.(`Synced resolved edits for ${entry.slug}.`);
      dialogEl?.close?.("resolved");
      await refreshStatus();
      return { ok: true, site: savedSite };
    }
    return { ok: false, status: res.status, json: res.json };
  }

  function openConflictDialog(entry) {
    if (!dialogEl || !doc || !entry) {
      return;
    }
    if (!wired) {
      wired = true;
      closeBtnEl?.addEventListener("click", () => dialogEl.close?.("later"));
      dialogEl.addEventListener("close", () => {
        if ("returnValue" in dialogEl) {
          dialogEl.returnValue = "";
        }
      });
    }

    const mergeRes = entry.mergeResult || { mergedState: entry.payload?.state_json, conflicts: [] };
    const remoteVersion = Number(entry.remoteSite?.version ?? entry.expectedVersion ?? 1);
    const serverState = entry.remoteSite?.state || mergeRes.mergedState;
    const choices = Object.create(null);
    for (const c of mergeRes.conflicts || []) {
      choices[c.entityId] = "local";
    }

    const parts = [];
    const intro = doc.createElement("p");
    intro.className = "dialog-copy";
    intro.textContent = `Site "${entry.slug}" changed on the server (v${remoteVersion}) while offline edits existed (base v${entry.expectedVersion ?? "?"}). Choose which version to keep per conflicted record.`;
    parts.push(intro);

    const statusMsg = doc.createElement("p");
    statusMsg.id = "conflict-dialog-status";
    statusMsg.className = "dialog-error";

    for (const c of mergeRes.conflicts || []) {
      const card = doc.createElement("div");
      card.className = "conflict-card";
      const h3 = doc.createElement("h3");
      h3.textContent = c.name || c.entityId;
      card.append(h3);

      for (const fc of c.fieldConflicts || []) {
        const diff = doc.createElement("div");
        diff.className = "conflict-diff";
        const fName = doc.createElement("strong");
        fName.textContent = `${fc.field}: `;
        const fLocal = doc.createElement("div");
        fLocal.textContent = `Local: ${formatConflictValue(fc.local)}`;
        const fSrv = doc.createElement("div");
        fSrv.textContent = `Server: ${formatConflictValue(fc.server)}`;
        diff.append(fName, fLocal, fSrv);
        card.append(diff);
      }

      const pickRow = doc.createElement("div");
      pickRow.className = "conflict-pick-row";

      const lblLocal = doc.createElement("label");
      const rLocal = doc.createElement("input");
      rLocal.type = "radio";
      rLocal.name = `conflict-${c.entityId}`;
      rLocal.value = "local";
      rLocal.checked = true;
      rLocal.addEventListener("change", () => {
        if (rLocal.checked) choices[c.entityId] = "local";
      });
      lblLocal.append(rLocal, doc.createElement("span"));
      lblLocal.children[1].textContent = "Keep Local";

      const lblServer = doc.createElement("label");
      const rServer = doc.createElement("input");
      rServer.type = "radio";
      rServer.name = `conflict-${c.entityId}`;
      rServer.value = "server";
      rServer.addEventListener("change", () => {
        if (rServer.checked) choices[c.entityId] = "server";
      });
      lblServer.append(rServer, doc.createElement("span"));
      lblServer.children[1].textContent = "Keep Server";

      pickRow.append(lblLocal, lblServer);
      card.append(pickRow);
      parts.push(card);
    }

    const actions = doc.createElement("div");
    actions.className = "dialog-actions";

    const laterBtn = doc.createElement("button");
    laterBtn.type = "button";
    laterBtn.id = "conflict-later-btn";
    laterBtn.className = "action-btn";
    laterBtn.textContent = "Decide Later";
    laterBtn.addEventListener("click", () => dialogEl.close?.("later"));

    const keepServerBtn = doc.createElement("button");
    keepServerBtn.type = "button";
    keepServerBtn.id = "conflict-keep-server-btn";
    keepServerBtn.className = "action-btn";
    keepServerBtn.textContent = "Keep Server (Discard Local)";
    keepServerBtn.addEventListener("click", async () => {
      await removeOfflineEdit(entry.id);
      if (serverState) {
        await saveSiteSyncMeta(entry.slug, {
          slug: entry.slug,
          baseVersion: remoteVersion,
          baseState: structuredClone(serverState),
        });
        if (typeof app?.importPublishedState === "function") {
          await app.importPublishedState(serverState);
        }
      }
      app?.announce?.(`Discarded offline changes and restored server version for ${entry.slug}.`);
      dialogEl.close?.("keep-server");
      await refreshStatus();
    });

    const keepLocalBtn = doc.createElement("button");
    keepLocalBtn.type = "button";
    keepLocalBtn.id = "conflict-keep-local-btn";
    keepLocalBtn.className = "action-btn";
    keepLocalBtn.textContent = "Force Keep All Local";
    keepLocalBtn.addEventListener("click", async () => {
      const res = await applyResolvedStateToServer(entry, entry.payload.state_json, remoteVersion);
      if (!res.ok) {
        statusMsg.textContent = res.json?.error || "Could not overwrite server state.";
      }
    });

    const applyMergeBtn = doc.createElement("button");
    applyMergeBtn.type = "button";
    applyMergeBtn.id = "conflict-apply-merge-btn";
    applyMergeBtn.className = "action-btn primary-btn";
    applyMergeBtn.textContent = "Apply Selected Merge";
    applyMergeBtn.addEventListener("click", async () => {
      const resolvedState = applyConflictResolutions(mergeRes, choices);
      const res = await applyResolvedStateToServer(entry, resolvedState, remoteVersion);
      if (!res.ok) {
        statusMsg.textContent = res.json?.error || "Could not apply merged state.";
      }
    });

    actions.append(laterBtn, keepServerBtn, keepLocalBtn, applyMergeBtn);
    parts.push(statusMsg, actions);

    bodyEl.replaceChildren(...parts);
    dialogEl.showModal?.();
  }

  async function dispatchSaveRequest({ slug, payload, isExisting, expectedVersion }) {
    if (isExisting) {
      const body = expectedVersion !== undefined ? { ...payload, expectedVersion } : payload;
      let res = await fetchSameOriginJson(`./api/sites/${encodeURIComponent(slug)}/action`, {
        method: "PUT",
        body,
        fetchImpl,
      });
      if (!res.ok && res.status === 404) {
        res = await fetchSameOriginJson("./api/sites", {
          method: "POST",
          body: { slug, ...payload },
          fetchImpl,
        });
      }
      return res;
    }
    let res = await fetchSameOriginJson("./api/sites", {
      method: "POST",
      body: { slug, ...payload },
      fetchImpl,
    });
    if (!res.ok && res.status === 409) {
      const retryBody = expectedVersion !== undefined ? { ...payload, expectedVersion } : payload;
      res = await fetchSameOriginJson(`./api/sites/${encodeURIComponent(slug)}/action`, {
        method: "PUT",
        body: retryBody,
        fetchImpl,
      });
    }
    return res;
  }

  async function syncSiteSave({
    slug,
    title,
    worldTemplate,
    stateJson,
    lslSource = "",
    published = true,
    expectedVersion = undefined,
    baseState = null,
    isExisting = false,
  }) {
    const meta = await loadSiteSyncMeta(slug);
    const effectiveVersion = expectedVersion ?? meta?.baseVersion;
    const effectiveBase = baseState || meta?.baseState || null;
    const payload = {
      title,
      world_template: worldTemplate,
      state_json: stateJson,
      published: Boolean(published),
      ...(worldTemplate === "custom" && lslSource ? { lsl_source: lslSource } : {}),
    };

    if (!isOnline()) {
      const entry = await enqueueOfflineEdit({
        slug,
        isExisting,
        expectedVersion: effectiveVersion,
        baseState: effectiveBase,
        payload,
      });
      await requestBackgroundSync();
      await refreshStatus();
      app?.announce?.(`Offline: queued edits for "${slug}" to sync when online.`);
      return { ok: true, queued: true, entry };
    }

    const res = await dispatchSaveRequest({
      slug,
      payload,
      isExisting,
      expectedVersion: effectiveVersion,
    });

    if (res.networkError || res.status === 0) {
      const entry = await enqueueOfflineEdit({
        slug,
        isExisting,
        expectedVersion: effectiveVersion,
        baseState: effectiveBase,
        payload,
      });
      await requestBackgroundSync();
      await refreshStatus();
      app?.announce?.(`Connection lost: queued edits for "${slug}".`);
      return { ok: true, queued: true, entry };
    }

    if (res.status === 409 && res.json?.site) {
      const remoteSite = res.json.site;
      const remoteVersion = Number(res.json.version ?? remoteSite.version ?? 1);
      const mergeRes = mergeSiteStates(effectiveBase, stateJson, remoteSite.state);

      if (mergeRes.conflicts.length === 0) {
        const retryRes = await fetchSameOriginJson(
          `./api/sites/${encodeURIComponent(slug)}/action`,
          {
            method: "PUT",
            body: {
              ...payload,
              state_json: mergeRes.mergedState,
              expectedVersion: remoteVersion,
            },
            fetchImpl,
          },
        );
        if (retryRes.ok && retryRes.json?.ok) {
          const savedSite = retryRes.json.site;
          await saveSiteSyncMeta(slug, {
            slug,
            baseVersion: Number(savedSite?.version ?? remoteVersion + 1),
            baseState: structuredClone(retryRes.json.state || savedSite?.state || mergeRes.mergedState),
          });
          if (typeof app?.importPublishedState === "function") {
            await app.importPublishedState(retryRes.json.state || mergeRes.mergedState);
          }
          await refreshStatus();
          app?.announce?.(`Auto-merged concurrent updates for "${slug}" cleanly.`);
          return { ok: true, status: 200, autoMerged: true, site: savedSite };
        }
      }

      const conflictEntry = await enqueueOfflineEdit({
        slug,
        isExisting: true,
        expectedVersion: effectiveVersion,
        baseState: effectiveBase,
        payload,
        status: "conflict",
        remoteSite,
        mergeResult: mergeRes,
      });
      await refreshStatus();
      openConflictDialog(conflictEntry);
      return {
        ok: false,
        status: 409,
        conflict: true,
        conflicts: mergeRes.conflicts,
        entry: conflictEntry,
      };
    }

    if (res.ok && res.json?.ok) {
      const savedSite = res.json.site;
      if (savedSite?.slug) {
        await saveSiteSyncMeta(savedSite.slug, {
          slug: savedSite.slug,
          baseVersion: Number(savedSite.version ?? 1),
          baseState: structuredClone(res.json.state || savedSite.state || stateJson),
        });
      }
      await refreshStatus();
      return { ok: true, status: res.status, site: savedSite };
    }

    await refreshStatus();
    return {
      ok: false,
      status: res.status,
      message: res.json?.error || `Sync failed (${res.status || "error"}).`,
    };
  }

  async function notifyMediaQueued() {
    await requestBackgroundSync();
    return refreshStatus();
  }

  async function flushOutbox() {
    if (syncing || !isOnline()) {
      return { syncedCount: 0, syncedMediaCount: 0, conflictCount: 0 };
    }
    const authCtrl = app?.getAuthController?.();
    if (authCtrl && !authCtrl.getState?.()?.edgeAvailable && typeof authCtrl.probeSession === "function") {
      await authCtrl.probeSession().catch(() => null);
    }
    syncing = true;
    await refreshStatus();
    let syncedCount = 0;
    let syncedMediaCount = 0;
    let syncedVotesCount = 0;
    let conflictCount = 0;
    try {
      const items = await listOfflineEdits();
      for (const item of items) {
        if (item.status === "conflict") {
          conflictCount += 1;
          continue;
        }
        const res = await dispatchSaveRequest({
          slug: item.slug,
          payload: item.payload,
          isExisting: item.isExisting !== false,
          expectedVersion: item.expectedVersion,
        });
        if (res.networkError || res.status === 0 || res.status === 401) {
          break;
        }
        if (res.status === 409 && res.json?.site) {
          const remoteSite = res.json.site;
          const remoteVersion = Number(res.json.version ?? remoteSite.version ?? 1);
          const mergeRes = mergeSiteStates(item.baseState, item.payload?.state_json, remoteSite.state);
          if (mergeRes.conflicts.length === 0) {
            const retryRes = await fetchSameOriginJson(
              `./api/sites/${encodeURIComponent(item.slug)}/action`,
              {
                method: "PUT",
                body: {
                  ...item.payload,
                  state_json: mergeRes.mergedState,
                  expectedVersion: remoteVersion,
                },
                fetchImpl,
              },
            );
            if (retryRes.ok && retryRes.json?.ok) {
              await removeOfflineEdit(item.id);
              const savedSite = retryRes.json.site;
              await saveSiteSyncMeta(item.slug, {
                slug: item.slug,
                baseVersion: Number(savedSite?.version ?? remoteVersion + 1),
                baseState: structuredClone(retryRes.json.state || savedSite?.state || mergeRes.mergedState),
              });
              if (typeof app?.importPublishedState === "function") {
                await app.importPublishedState(retryRes.json.state || mergeRes.mergedState);
              }
              syncedCount += 1;
              continue;
            }
          }
          const updated = {
            ...item,
            status: "conflict",
            remoteSite,
            mergeResult: mergeRes,
          };
          await updateOfflineEdit(updated);
          conflictCount += 1;
          openConflictDialog(updated);
          continue;
        }
        if (res.ok && res.json?.ok) {
          await removeOfflineEdit(item.id);
          const savedSite = res.json.site;
          await saveSiteSyncMeta(item.slug, {
            slug: item.slug,
            baseVersion: Number(savedSite?.version ?? (item.expectedVersion || 0) + 1),
            baseState: structuredClone(res.json.state || savedSite?.state || item.payload?.state_json),
          });
          syncedCount += 1;
        }
      }
      const mediaRes = await flushPendingVoiceovers({
        getContext: resolveMediaSyncContext,
        ...(uploadMediaImpl ? { uploadImpl: uploadMediaImpl } : {}),
        fetchImpl,
        isOnline,
      });
      syncedMediaCount = Number(mediaRes?.syncedMediaCount || 0);
      if (syncedMediaCount > 0) {
        app?.announce?.(`Synced ${syncedMediaCount} offline voiceover(s).`);
      }
      const voteRes = await flushPendingVoteSubmissions({
        fetchImpl,
        isOnline,
      });
      syncedVotesCount = Number(voteRes?.syncedVotesCount || 0);
      if (syncedVotesCount > 0) {
        app?.announce?.(`Synced ${syncedVotesCount} offline suggestion(s).`);
      }
    } finally {
      syncing = false;
      await refreshStatus();
    }
    return { syncedCount, syncedMediaCount, syncedVotesCount, conflictCount };
  }

  function setInstallPrompt(event) {
    installPromptEvent = event || null;
    void refreshStatus();
  }

  async function init() {
    if (typeof globalThis.window?.addEventListener === "function") {
      globalThis.window.addEventListener("online", () => {
        void flushOutbox();
      });
      globalThis.window.addEventListener("offline", () => {
        void refreshStatus();
      });
    }
    return refreshStatus();
  }

  return {
    init,
    refreshStatus,
    setInstallPrompt,
    notifyMediaQueued,
    syncSiteSave,
    flushOutbox,
    openConflictDialog,
  };
}
