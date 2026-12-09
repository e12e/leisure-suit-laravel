/**
 * Community Suggestion & Vote Board UI + Offline Queue Controller.
 *
 * - Players walking through any game/world can submit change suggestions and upvote items.
 * - Most-voted / prioritized suggestions rise to the top.
 * - Admins (and local offline fallback) can consolidate duplicate clusters, run digests,
 *   prioritize, mark implemented, or ignore items.
 * - Strictly builds DOM with createElement/textContent (zero innerHTML).
 */

import { installDialogLightDismiss } from "./modes/helpers.js";
import { fetchSameOriginJson } from "./transport.js";
import {
  deleteUserMedia,
  listUserMedia,
  loadSiteSyncMeta,
  saveSiteSyncMeta,
  saveUserMedia,
} from "./storage.js";

const PENDING_VOTE_KIND = "vote-submission";
const LOCAL_VOTE_KIND = "local-vote";
const VOTER_META_KEY = "__vote_voter_id__";
const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "to",
  "of",
  "in",
  "on",
  "for",
  "and",
  "or",
  "with",
  "be",
  "is",
  "it",
  "this",
  "that",
  "we",
  "should",
  "could",
  "would",
  "make",
  "add",
  "please",
]);

function generateId(prefix = "id") {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function resolveClientVoterId() {
  const existing = await loadSiteSyncMeta(VOTER_META_KEY).catch(() => null);
  if (existing?.voterId) {
    return String(existing.voterId);
  }
  const voterId = generateId("voter");
  await saveSiteSyncMeta(VOTER_META_KEY, { voterId }).catch(() => {});
  return voterId;
}

export function parseVoteCommand(rawCommand) {
  const clean = String(rawCommand || "").trim();
  if (!clean) {
    return { matched: false, action: "", title: "" };
  }
  if (/^(?:open\s+|show\s+|view\s+)?(?:the\s+)?(?:vote\s*board|votes?|suggestions?)$/i.test(clean)) {
    return { matched: true, action: "open", title: "" };
  }
  const stripped = clean
    .replace(/^(?:well\s*,?\s*|so\s*,?\s*)+/i, "")
    .replace(/^(?:i\s+(?:want\s+to|would\s+like\s+to|'d\s+like\s+to)\s+|i\s+|please\s+)+/i, "")
    .trim();
  const sugMatch = stripped.match(/^(?:suggest|propose|feedback)(?:\s+(?:change|feature|that))?\s*:?\s+(.+)$/i);
  if (sugMatch) {
    return {
      matched: true,
      action: "suggest",
      title: sugMatch[1].trim().slice(0, 140),
    };
  }
  return { matched: false, action: "", title: "" };
}

function tokenizeTitle(title) {
  const words = String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  return Array.from(new Set(words));
}

function titleSimilarity(aTokens, bTokens, aNorm, bNorm) {
  if (aNorm && bNorm && aNorm === bNorm) return 1;
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const setA = new Set(aTokens);
  let shared = 0;
  for (const tok of bTokens) {
    if (setA.has(tok)) shared += 1;
  }
  if (shared < 2) return 0;
  const union = new Set([...aTokens, ...bTokens]).size;
  return union > 0 ? shared / union : 0;
}

export function clusterSuggestionDuplicates(items = []) {
  const sorted = [...(Array.isArray(items) ? items : [])]
    .filter((it) => it && it.id && (it.status === "open" || it.status === "prioritized"))
    .sort((a, b) => {
      if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
      if ((b.votesCount || 0) !== (a.votesCount || 0)) return (b.votesCount || 0) - (a.votesCount || 0);
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    });

  const meta = sorted.map((item) => ({
    item,
    norm: String(item.title || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    tokens: tokenizeTitle(item.title),
  }));

  const assigned = new Set();
  const clusters = [];
  for (let i = 0; i < meta.length; i += 1) {
    const seed = meta[i];
    if (assigned.has(seed.item.id)) continue;
    const members = [seed.item];
    for (let j = i + 1; j < meta.length; j += 1) {
      const cand = meta[j];
      if (assigned.has(cand.item.id)) continue;
      if (titleSimilarity(seed.tokens, cand.tokens, seed.norm, cand.norm) >= 0.45) {
        members.push(cand.item);
      }
    }
    if (members.length >= 2) {
      for (const m of members) assigned.add(m.id);
      clusters.push({
        canonicalId: seed.item.id,
        canonicalTitle: seed.item.title,
        totalVotes: members.reduce((sum, m) => sum + Number(m.votesCount || 0), 0),
        duplicateIds: members.slice(1).map((m) => m.id),
        members,
      });
    }
  }
  return clusters;
}

export async function listPendingVoteSubmissions(options = {}) {
  const lister = typeof options.listMedia === "function" ? options.listMedia : listUserMedia;
  const rows = await lister(PENDING_VOTE_KIND);
  return (Array.isArray(rows) ? rows : []).filter((r) => r && r.pendingSync === true && r.payload?.title);
}

export async function enqueuePendingVoteSubmission(payload, options = {}) {
  const saver = typeof options.saveMedia === "function" ? options.saveMedia : saveUserMedia;
  const voterId = await resolveClientVoterId();
  const id = `vote_pending:${generateId("vp")}`;
  return saver({
    id,
    kind: PENDING_VOTE_KIND,
    pendingSync: true,
    payload: {
      title: String(payload?.title || "").trim().slice(0, 140),
      details: String(payload?.details || "").trim().slice(0, 1500),
      worldId: String(payload?.worldId || "").trim().slice(0, 80),
      roomId: String(payload?.roomId || "").trim().slice(0, 80),
      roomName: String(payload?.roomName || "").trim().slice(0, 120),
      voterId,
    },
    createdAt: new Date().toISOString(),
  });
}

export async function flushPendingVoteSubmissions({
  fetchImpl = globalThis.fetch,
  isOnline = undefined,
  listMedia = undefined,
  deleteMedia = undefined,
} = {}) {
  const pending = await listPendingVoteSubmissions({ listMedia });
  if (typeof isOnline === "function" && !isOnline()) {
    return { syncedVotesCount: 0, remainingVotesCount: pending.length };
  }
  if (pending.length === 0 || typeof fetchImpl !== "function") {
    return { syncedVotesCount: 0, remainingVotesCount: pending.length };
  }
  const remover = typeof deleteMedia === "function" ? deleteMedia : deleteUserMedia;
  let syncedVotesCount = 0;

  for (const item of pending) {
    const res = await fetchSameOriginJson("./api/votes", {
      method: "POST",
      body: item.payload,
      fetchImpl,
    });
    if (res?.networkError || res?.status === 0) {
      break;
    }
    if ((res?.ok && res?.json?.ok) || res?.status === 400) {
      await remover(item.id);
      if (res?.ok) syncedVotesCount += 1;
    }
  }

  return {
    syncedVotesCount,
    remainingVotesCount: Math.max(0, pending.length - syncedVotesCount),
  };
}

export function createVoteBoardController({
  dialogEl = null,
  titleEl = null,
  bodyEl = null,
  closeBtnEl = null,
  app = null,
  fetchImpl = globalThis.fetch,
  onAnnounce = null,
  onSyncChange = null,
} = {}) {
  const state = {
    statusFilter: "active",
    worldOnly: false,
    suggestions: [],
    votedIds: new Set(),
    counts: { open: 0, prioritized: 0, implemented: 0, ignored: 0, merged: 0, total: 0 },
    latestDigest: null,
    draftTitle: "",
    draftDetails: "",
    statusText: "",
    statusOk: true,
    busy: false,
    edgeAvailable: false,
  };

  function announce(msg) {
    if (typeof onAnnounce === "function" && msg) {
      onAnnounce(msg);
    }
  }

  function close() {
    if (!dialogEl) return;
    if (typeof dialogEl.close === "function" && dialogEl.open) {
      dialogEl.close("close");
    } else {
      dialogEl.open = false;
    }
  }

  if (closeBtnEl) {
    closeBtnEl.addEventListener("click", close);
  }
  if (dialogEl) {
    installDialogLightDismiss(dialogEl, close);
    dialogEl.addEventListener("close", () => {
      if ("returnValue" in dialogEl) {
        dialogEl.returnValue = "";
      }
    });
  }

  function isAdminUser() {
    const auth = app?.getAuthController?.()?.getState?.() || {};
    const role = auth?.user?.role || "";
    return Boolean(auth.authenticated && (role === "admin" || role === "super_admin"));
  }

  function activeLocationContext() {
    const scene = app?.getScene?.() || {};
    return {
      worldId: app?.getWorldId?.() || scene.worldId || "",
      roomId: scene.room?.id || "",
      roomName: scene.room?.name || "",
    };
  }

  async function loadLocalFallbackBoard() {
    const rows = await listUserMedia(LOCAL_VOTE_KIND);
    const items = (Array.isArray(rows) ? rows : [])
      .filter((r) => r && r.id && r.title)
      .sort((a, b) => (b.priority || 0) - (a.priority || 0) || (b.votesCount || 0) - (a.votesCount || 0));
    const filtered = items.filter((it) => {
      if (state.worldOnly && it.worldId !== activeLocationContext().worldId) return false;
      if (state.statusFilter === "active") return it.status === "open" || it.status === "prioritized";
      if (state.statusFilter !== "all") return it.status === state.statusFilter;
      return true;
    });
    state.suggestions = filtered;
    state.edgeAvailable = false;
  }

  async function refreshBoard() {
    const voterId = await resolveClientVoterId();
    const loc = activeLocationContext();
    const online = typeof globalThis.navigator !== "undefined" ? globalThis.navigator.onLine !== false : true;
    const auth = app?.getAuthController?.()?.getState?.() || {};
    const isSandbox = auth.fallbackReason === "github-pages" || auth.fallbackReason === "file-protocol";

    if (!online || isSandbox) {
      await loadLocalFallbackBoard();
      render();
      return;
    }

    const qs = new URLSearchParams({
      status: state.statusFilter,
      voterId,
    });
    if (state.worldOnly && loc.worldId) {
      qs.set("world", loc.worldId);
    }
    const res = await fetchSameOriginJson(`./api/votes?${qs.toString()}`, {
      method: "GET",
      fetchImpl,
      timeoutMs: 6000,
    });
    if (res.ok && res.json?.ok) {
      state.edgeAvailable = true;
      state.suggestions = Array.isArray(res.json.suggestions) ? res.json.suggestions : [];
      state.votedIds = new Set(Array.isArray(res.json.votedIds) ? res.json.votedIds : []);
      state.counts = res.json.counts || state.counts;
      state.latestDigest = res.json.latestDigest || null;
      render();
      return;
    }
    await loadLocalFallbackBoard();
    render();
  }

  async function submitSuggestion() {
    const title = state.draftTitle.trim();
    const details = state.draftDetails.trim();
    if (title.length < 3 || title.length > 140) {
      state.statusOk = false;
      state.statusText = "Suggestion title must be 3 to 140 characters.";
      render();
      return;
    }
    const loc = activeLocationContext();
    const voterId = await resolveClientVoterId();
    const payload = {
      title,
      details,
      worldId: loc.worldId,
      roomId: loc.roomId,
      roomName: loc.roomName,
      voterId,
    };

    const online = typeof globalThis.navigator !== "undefined" ? globalThis.navigator.onLine !== false : true;
    state.busy = true;
    render();
    try {
      if (online && state.edgeAvailable) {
        const res = await fetchSameOriginJson("./api/votes", {
          method: "POST",
          body: payload,
          fetchImpl,
        });
        if (res.ok && res.json?.ok) {
          state.draftTitle = "";
          state.draftDetails = "";
          state.statusOk = true;
          state.statusText = `Submitted "${res.json.suggestion?.title || title}" to the Vote Board.`;
          await refreshBoard();
          announce(state.statusText);
          return;
        }
        if (!res.networkError && res.status !== 0) {
          state.statusOk = false;
          state.statusText = res.json?.error || "Could not submit suggestion.";
          render();
          return;
        }
      }

      const auth = app?.getAuthController?.()?.getState?.() || {};
      const isSandbox = auth.fallbackReason === "github-pages" || auth.fallbackReason === "file-protocol";
      if (!isSandbox) {
        await enqueuePendingVoteSubmission(payload);
        onSyncChange?.();
      }
      const localId = generateId("sug_local");
      await saveUserMedia({
        id: localId,
        kind: LOCAL_VOTE_KIND,
        ...payload,
        authorHandle: "local",
        status: "open",
        priority: 0,
        votesCount: 1,
        adminNote: "",
        createdAt: new Date().toISOString(),
      });
      state.votedIds.add(localId);
      state.draftTitle = "";
      state.draftDetails = "";
      state.statusOk = true;
      state.statusText = isSandbox
        ? "Saved suggestion locally (IndexedDB)."
        : "Saved locally and queued to sync with the Vote Board when online.";
      await loadLocalFallbackBoard();
      render();
      announce(state.statusText);
    } finally {
      state.busy = false;
    }
  }

  async function toggleUpvote(item) {
    if (!item?.id) return;
    if (state.edgeAvailable && !String(item.id).startsWith("sug_local")) {
      const voterId = await resolveClientVoterId();
      const res = await fetchSameOriginJson(
        `./api/votes/${encodeURIComponent(item.id)}/upvote`,
        {
          method: "POST",
          body: { voterId },
          fetchImpl,
        },
      );
      if (res.ok && res.json?.ok) {
        await refreshBoard();
        announce(`${res.json.voted ? "Upvoted" : "Removed upvote for"} ${item.title}.`);
        return;
      }
      state.statusOk = false;
      state.statusText = res.json?.error || "Could not toggle vote.";
      render();
      return;
    }
    const currentlyVoted = state.votedIds.has(item.id);
    const nextCount = Math.max(0, Number(item.votesCount || 0) + (currentlyVoted ? -1 : 1));
    if (currentlyVoted) state.votedIds.delete(item.id);
    else state.votedIds.add(item.id);
    await saveUserMedia({
      ...item,
      kind: LOCAL_VOTE_KIND,
      votesCount: nextCount,
      updatedAt: new Date().toISOString(),
    });
    await loadLocalFallbackBoard();
    render();
  }

  async function adminTriage(item, bodyPayload, label) {
    if (!item?.id) return;
    if (state.edgeAvailable && isAdminUser()) {
      const res = await fetchSameOriginJson(
        `./api/admin/votes/${encodeURIComponent(item.id)}`,
        {
          method: "PATCH",
          body: bodyPayload,
          fetchImpl,
        },
      );
      if (res.ok && res.json?.ok) {
        state.statusOk = true;
        state.statusText = `${label}: "${item.title}".`;
        await refreshBoard();
        announce(state.statusText);
        return;
      }
      state.statusOk = false;
      state.statusText = res.json?.error || "Admin triage update failed.";
      render();
      return;
    }
    if (!state.edgeAvailable) {
      await saveUserMedia({
        ...item,
        kind: LOCAL_VOTE_KIND,
        ...(bodyPayload.status ? { status: bodyPayload.status } : {}),
        ...(bodyPayload.priority !== undefined ? { priority: bodyPayload.priority } : {}),
        ...(bodyPayload.mergedIntoId ? { status: "merged", mergedIntoId: bodyPayload.mergedIntoId } : {}),
      });
      await loadLocalFallbackBoard();
      render();
    }
  }

  async function runManualConsolidate() {
    if (state.edgeAvailable && isAdminUser()) {
      const res = await fetchSameOriginJson("./api/admin/votes/consolidate", {
        method: "POST",
        body: { cadence: "manual" },
        fetchImpl,
      });
      if (res.ok && res.json?.ok) {
        state.latestDigest = res.json.digest || null;
        state.statusOk = true;
        state.statusText = `Consolidated ${state.latestDigest?.activeCount ?? 0} active suggestion(s) (${state.latestDigest?.duplicateClusterCount ?? 0} duplicate cluster(s)).`;
        render();
        announce(state.statusText);
        return;
      }
      state.statusOk = false;
      state.statusText = res.json?.error || "Consolidation failed.";
      render();
    }
  }

  function render() {
    if (!bodyEl) return;
    const doc = bodyEl.ownerDocument || dialogEl?.ownerDocument || globalThis.document;
    const loc = activeLocationContext();
    const wrap = doc.createElement("div");
    wrap.className = "vote-board-stack";

    const intro = doc.createElement("p");
    intro.className = "hint-text";
    intro.textContent = loc.roomName
      ? `Suggest changes while playing in ${loc.worldId || "this world"} (${loc.roomName}). Top-voted suggestions rise to the top; duplicates are consolidated hourly and triaged by admins.`
      : "Suggest changes and vote on ideas across any world. Top-voted items rise to the top for hourly consolidation and triage.";
    wrap.append(intro);

    const form = doc.createElement("form");
    form.id = "vote-submit-form";
    form.className = "vote-submit-form";

    const tInput = doc.createElement("input");
    tInput.id = "vote-title-input";
    tInput.type = "text";
    tInput.maxLength = 140;
    tInput.required = true;
    tInput.placeholder = "Suggest a change (e.g., Add keyboard shortcut for hints)...";
    tInput.value = state.draftTitle;
    tInput.addEventListener("input", () => {
      state.draftTitle = tInput.value;
    });

    const dInput = doc.createElement("textarea");
    dInput.id = "vote-details-input";
    dInput.rows = 2;
    dInput.maxLength = 1500;
    dInput.placeholder = "Optional details or room context...";
    dInput.value = state.draftDetails;
    dInput.addEventListener("input", () => {
      state.draftDetails = dInput.value;
    });

    const submitRow = doc.createElement("div");
    submitRow.className = "media-action-row";
    const submitBtn = doc.createElement("button");
    submitBtn.id = "vote-submit-btn";
    submitBtn.type = "submit";
    submitBtn.className = "action-btn primary-btn";
    submitBtn.disabled = state.busy;
    submitBtn.textContent = "Submit & Upvote";
    submitRow.append(submitBtn);
    form.append(tInput, dInput, submitRow);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void submitSuggestion();
    });
    wrap.append(form);

    if (state.statusText) {
      const statusP = doc.createElement("p");
      statusP.id = "vote-status-line";
      statusP.className = state.statusOk ? "wizard-status-ok" : "dialog-error";
      statusP.setAttribute("role", "status");
      statusP.textContent = state.statusText;
      wrap.append(statusP);
    }

    const filterRow = doc.createElement("div");
    filterRow.className = "vote-filter-row";
    for (const [fKey, fLabel] of [
      ["active", "Top Open"],
      ["prioritized", "Prioritized"],
      ["implemented", "Implemented"],
      ["ignored", "Ignored"],
      ["all", "All"],
    ]) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn mode-btn";
      btn.setAttribute("aria-pressed", String(state.statusFilter === fKey));
      btn.textContent = fLabel;
      btn.addEventListener("click", () => {
        state.statusFilter = fKey;
        void refreshBoard();
      });
      filterRow.append(btn);
    }
    const worldBtn = doc.createElement("button");
    worldBtn.type = "button";
    worldBtn.className = "action-btn";
    worldBtn.setAttribute("aria-pressed", String(state.worldOnly));
    worldBtn.textContent = state.worldOnly ? "This World Only" : "All Worlds";
    worldBtn.addEventListener("click", () => {
      state.worldOnly = !state.worldOnly;
      void refreshBoard();
    });
    filterRow.append(worldBtn);
    wrap.append(filterRow);

    const adminMode = isAdminUser() || !state.edgeAvailable;
    const clusters = clusterSuggestionDuplicates(state.suggestions);
    if (adminMode) {
      const triageBox = doc.createElement("div");
      triageBox.className = "vote-triage-panel";
      const tHead = doc.createElement("div");
      tHead.className = "vote-triage-header";
      const tTitle = doc.createElement("strong");
      tTitle.textContent = "Triage & Consolidation Digest";
      tHead.append(tTitle);
      if (state.edgeAvailable && isAdminUser()) {
        const consBtn = doc.createElement("button");
        consBtn.type = "button";
        consBtn.id = "vote-consolidate-btn";
        consBtn.className = "action-btn";
        consBtn.textContent = "Consolidate & Digest Now";
        consBtn.addEventListener("click", () => void runManualConsolidate());
        tHead.append(consBtn);
      }
      triageBox.append(tHead);

      if (state.latestDigest) {
        const digMeta = doc.createElement("p");
        digMeta.className = "hint-text";
        digMeta.textContent = `Last ${state.latestDigest.cadence} digest (${state.latestDigest.createdAt || "recent"}): ${state.latestDigest.activeCount ?? 0} active, ${state.latestDigest.duplicateClusterCount ?? 0} duplicate cluster(s).`;
        triageBox.append(digMeta);
      }

      if (clusters.length > 0) {
        for (const cl of clusters) {
          const clRow = doc.createElement("div");
          clRow.className = "vote-cluster-row";
          const clText = doc.createElement("span");
          clText.textContent = `Possible duplicates for "${cl.canonicalTitle}" (${cl.memberCount} items, ${cl.totalVotes} combined votes)`;
          clRow.append(clText);
          if (state.edgeAvailable && isAdminUser()) {
            const mergeBtn = doc.createElement("button");
            mergeBtn.type = "button";
            mergeBtn.className = "action-btn";
            mergeBtn.textContent = "Merge Duplicates into Top";
            mergeBtn.addEventListener("click", async () => {
              for (const dupId of cl.duplicateIds) {
                const dupItem = state.suggestions.find((s) => s.id === dupId) || { id: dupId, title: dupId };
                await adminTriage(dupItem, { mergedIntoId: cl.canonicalId }, "Merged");
              }
            });
            clRow.append(mergeBtn);
          }
          triageBox.append(clRow);
        }
      }
      wrap.append(triageBox);
    }

    const listEl = doc.createElement("div");
    listEl.className = "vote-list";
    if (state.suggestions.length === 0) {
      const emptyP = doc.createElement("p");
      emptyP.className = "hint-text";
      emptyP.textContent = "No suggestions in this view yet. Submit the first idea above.";
      listEl.append(emptyP);
    } else {
      for (const item of state.suggestions) {
        const card = doc.createElement("article");
        card.className = "vote-card";

        const voteCol = doc.createElement("div");
        voteCol.className = "vote-card-score";
        const upBtn = doc.createElement("button");
        upBtn.type = "button";
        upBtn.className = "action-btn vote-upvote-btn";
        upBtn.setAttribute("aria-pressed", String(state.votedIds.has(item.id)));
        upBtn.textContent = `▲ ${Number(item.votesCount || 0)}`;
        upBtn.addEventListener("click", () => void toggleUpvote(item));
        voteCol.append(upBtn);

        const bodyCol = doc.createElement("div");
        bodyCol.className = "vote-card-main";
        const h3 = doc.createElement("h3");
        h3.className = "vote-card-title";
        h3.textContent = item.title;

        const meta = doc.createElement("div");
        meta.className = "vote-card-meta";
        const stPill = doc.createElement("span");
        stPill.className = "route-pill";
        stPill.textContent = item.priority > 0 ? `${item.status} · P${item.priority}` : item.status;
        meta.append(stPill);
        if (item.worldId || item.roomName) {
          const locSpan = doc.createElement("span");
          locSpan.className = "hint-text";
          locSpan.textContent = [item.worldId, item.roomName].filter(Boolean).join(" / ");
          meta.append(locSpan);
        }
        const bySpan = doc.createElement("span");
        bySpan.className = "hint-text";
        bySpan.textContent = `by @${item.authorHandle || "guest"}`;
        meta.append(bySpan);

        bodyCol.append(h3, meta);
        if (item.details) {
          const detP = doc.createElement("p");
          detP.className = "vote-card-details";
          detP.textContent = item.details;
          bodyCol.append(detP);
        }
        if (item.adminNote) {
          const noteP = doc.createElement("p");
          noteP.className = "hint-text";
          noteP.textContent = `Note: ${item.adminNote}`;
          bodyCol.append(noteP);
        }

        if (adminMode) {
          const actRow = doc.createElement("div");
          actRow.className = "media-action-row";
          for (const [stVal, stLbl, extra] of [
            ["prioritized", "Prioritize", { priority: Math.max(10, Number(item.priority || 0)) }],
            ["implemented", "Implemented", {}],
            ["ignored", "Ignore", {}],
            ["open", "Reopen", { priority: 0 }],
          ]) {
            if (item.status === stVal) continue;
            const aBtn = doc.createElement("button");
            aBtn.type = "button";
            aBtn.className = "action-btn";
            aBtn.textContent = stLbl;
            aBtn.addEventListener("click", () =>
              void adminTriage(item, { status: stVal, ...extra }, stLbl),
            );
            actRow.append(aBtn);
          }
          bodyCol.append(actRow);
        }

        card.append(voteCol, bodyCol);
        listEl.append(card);
      }
    }
    wrap.append(listEl);

    bodyEl.replaceChildren(wrap);
  }

  async function openDialog(opts = {}) {
    if (!dialogEl) return;
    if (titleEl) {
      titleEl.textContent = "Community Vote & Suggestions";
    }
    if (typeof opts.title === "string" && opts.title.trim()) {
      state.draftTitle = opts.title.trim().slice(0, 140);
    }
    if (typeof opts.statusText === "string") {
      state.statusText = opts.statusText;
      state.statusOk = true;
    } else {
      state.statusText = "";
    }
    if (typeof dialogEl.showModal === "function" && !dialogEl.open) {
      dialogEl.showModal();
    } else {
      dialogEl.open = true;
    }
    render();
    await refreshBoard();
    if (state.draftTitle) {
      const inp = dialogEl.querySelector?.("#vote-title-input");
      inp?.focus?.();
    }
  }

  return {
    openDialog,
    refreshBoard,
    submitSuggestion,
    close,
  };
}
