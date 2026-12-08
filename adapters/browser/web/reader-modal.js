/**
 * In-world accessible <dialog> Markdown reader, wikilink browser, revision
 * viewer, inline editor, and Archive Shelf drawer for Adventure mode.
 */

import { computeBacklinks, renderMarkdownDom } from "./modes/markdown.js";
import {
  buildPropFieldInput,
  filterGuestVisibleThings,
  findAuthUnlockThing,
  humanizePropName,
  installDialogLightDismiss,
  readPropInputs,
  unlockAuthWithHint,
} from "./modes/helpers.js";

export function createReaderModalController({
  dialogEl,
  titleEl,
  bodyEl,
  closeBtnEl = null,
  app = null,
  onAnnounce = null,
  onCreateMissing = null,
} = {}) {
  const state = {
    currentThingId: "",
    editMode: false,
    statusText: "",
    statusOk: true,
    unlockHint: null,
    draftValues: {},
    submitting: false,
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
    installDialogLightDismiss(dialogEl);
    dialogEl.addEventListener("close", () => {
      if ("returnValue" in dialogEl) {
        dialogEl.returnValue = "";
      }
    });
  }

  function filterVisibleList(items, activeScene) {
    return filterGuestVisibleThings(items, activeScene, app);
  }

  function getVisibleThingsForScene(activeScene) {
    return filterVisibleList(activeScene?.allThings, activeScene);
  }

  function renderThing(thing, scene) {
    if (!dialogEl || !titleEl || !bodyEl || !thing) return;
    const doc = bodyEl.ownerDocument || dialogEl.ownerDocument || globalThis.document;
    const activeScene = scene || app?.getScene?.() || {};
    const blueprint = app?.getBlueprint?.() || null;
    const allThings = getVisibleThingsForScene(activeScene);
    const props = thing.properties && typeof thing.properties === "object" ? thing.properties : {};
    const displayTitle = String(props.title || props.role || props.name || thing.name || thing.id);
    const backlinksMap = computeBacklinks(allThings);
    const inbound = backlinksMap.get(thing.id) || [];
    const revisions = Array.isArray(activeScene.revisions?.[thing.id])
      ? activeScene.revisions[thing.id]
      : [];

    state.currentThingId = thing.id;
    titleEl.textContent = displayTitle;

    const nodes = [];

    const bar = doc.createElement("div");
    bar.className = "section-bar";
    const meta = doc.createElement("span");
    meta.className = "record-meta-line";
    meta.textContent = [
      thing.kind || "content",
      props.slug ? `/${props.slug}` : "",
      typeof props.published === "boolean" ? (props.published ? "Published" : "Draft") : "",
    ]
      .filter(Boolean)
      .join(" · ");

    const editToggleBtn = doc.createElement("button");
    editToggleBtn.type = "button";
    editToggleBtn.id = "reader-edit-toggle-btn";
    editToggleBtn.className = "action-btn";
    editToggleBtn.textContent = state.editMode ? "View Article" : "Edit Inline";
    editToggleBtn.addEventListener("click", () => {
      state.editMode = !state.editMode;
      state.statusText = "";
      state.unlockHint = null;
      if (!state.editMode) {
        state.draftValues = {};
      }
      renderThing(thing, app?.getScene?.() || activeScene);
    });
    bar.append(meta, editToggleBtn);
    nodes.push(bar);

    const authenticated = Boolean(activeScene?.flags?.authenticated);
    const authItem = findAuthUnlockThing(activeScene, blueprint, state.unlockHint);

    if (state.statusText) {
      const statusP = doc.createElement("p");
      statusP.className = state.statusOk ? "wizard-status-ok" : "dialog-error";
      statusP.textContent = state.statusText;
      nodes.push(statusP);
    }

    const showUnlockBtn =
      !authenticated &&
      authItem &&
      (state.editMode || (state.statusText && !state.statusOk));
    if (showUnlockBtn) {
      const unlockRow = doc.createElement("div");
      unlockRow.className = "dialog-actions";
      const unlockBtn = doc.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.id = "reader-unlock-btn";
      unlockBtn.className = "action-btn primary-btn";
      const vLabel =
        (authItem.unlockVerb || "use").charAt(0).toUpperCase() +
        (authItem.unlockVerb || "use").slice(1);
      unlockBtn.textContent = `${vLabel} ${authItem.name} (Unlock)`;
      unlockBtn.addEventListener("click", async () => {
        const unlockRes = await unlockAuthWithHint(app, state.unlockHint);
        state.statusOk = Boolean(unlockRes?.ok);
        state.statusText = unlockRes?.ok
          ? `${unlockRes.res?.messages?.[0] || "Unlocked."} Save your changes below.`
          : unlockRes?.res?.messages?.[0] || "Unlock failed.";
        if (unlockRes?.ok) {
          state.unlockHint = null;
        }
        const nextScene = unlockRes?.scene || app?.getScene?.() || activeScene;
        const refreshed = nextScene.allThings?.find((t) => t.id === thing.id) || thing;
        renderThing(refreshed, nextScene);
        announce(state.statusText);
      });
      unlockRow.append(unlockBtn);
      nodes.push(unlockRow);
    }

    if (state.editMode) {
      const form = doc.createElement("form");
      form.id = "reader-edit-form";
      form.className = "wizard-form";
      const kindDef = activeScene.kinds?.[thing.kind];
      const kindProps = Array.isArray(kindDef?.properties) ? kindDef.properties : [];
      const inputs = [];
      for (const pd of kindProps) {
        const hasDraft = Object.prototype.hasOwnProperty.call(state.draftValues, pd.name);
        const initVal = hasDraft ? state.draftValues[pd.name] : props[pd.name];
        const { wrapper, input } = buildPropFieldInput(doc, "reader-edit", pd, initVal);
        input.addEventListener?.("input", () => {
          state.draftValues[pd.name] =
            input.dataset.propType === "boolean" ? Boolean(input.checked) : String(input.value ?? "");
        });
        input.addEventListener?.("change", () => {
          state.draftValues[pd.name] =
            input.dataset.propType === "boolean" ? Boolean(input.checked) : String(input.value ?? "");
        });
        inputs.push(input);
        form.append(wrapper);
      }
      const saveBtn = doc.createElement("button");
      saveBtn.type = "submit";
      saveBtn.id = "reader-edit-save-btn";
      saveBtn.className = "action-btn primary-btn";
      saveBtn.disabled = Boolean(state.submitting);
      saveBtn.textContent = "Save Revision";
      form.append(saveBtn);

      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (state.submitting) return;
        for (const inp of inputs) {
          const pName = inp.dataset?.propName;
          if (!pName) continue;
          state.draftValues[pName] =
            inp.dataset.propType === "boolean" ? Boolean(inp.checked) : String(inp.value ?? "");
        }
        if (typeof form.checkValidity === "function" && !form.checkValidity()) {
          form.reportValidity?.();
          return;
        }
        const parsed = readPropInputs(inputs);
        if (parsed.error) {
          state.statusOk = false;
          state.statusText = parsed.error;
          renderThing(thing, app?.getScene?.() || activeScene);
          return;
        }
        state.submitting = true;
        saveBtn.disabled = true;
        try {
          const res = await app?.runAction?.(
            "update",
            thing.id,
            null,
            parsed.payload,
            `UPDATE ${thing.name}`,
          );
          state.submitting = false;
          state.statusOk = Boolean(res?.ok);
          state.statusText =
            res?.messages?.[0] || (res?.ok ? "Revision saved." : "Update refused.");
          state.unlockHint = res?.ok ? null : res?.unlockHint || null;
          if (res?.ok) {
            state.editMode = false;
            state.draftValues = {};
          }
          const nextScene = res?.scene || app?.getScene?.() || activeScene;
          const refreshed = nextScene.allThings?.find((t) => t.id === thing.id) || thing;
          renderThing(refreshed, nextScene);
          announce(state.statusText);
        } finally {
          state.submitting = false;
          saveBtn.disabled = false;
        }
      });
      nodes.push(form);
    } else {
      const hiddenMeta = new Set(["slug", "body", "summary", "published", "icon", "sprite", "x", "y"]);
      const metaEntries = Object.entries(props).filter(
        ([k, v]) =>
          !hiddenMeta.has(k) &&
          v !== null &&
          v !== undefined &&
          String(v).trim() !== "",
      );
      if (metaEntries.length > 0) {
        const dl = doc.createElement("dl");
        dl.className = "reader-meta-grid";
        for (const [k, v] of metaEntries) {
          const item = doc.createElement("div");
          item.className = "reader-meta-item";
          const dt = doc.createElement("dt");
          dt.textContent = humanizePropName(k);
          const dd = doc.createElement("dd");
          dd.textContent = typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
          item.append(dt, dd);
          dl.append(item);
        }
        nodes.push(dl);
      }
      const bodyText = String(props.body || props.summary || thing.description || "");
      const prose = renderMarkdownDom(doc, bodyText, allThings, {
        onWorldTeleport: (targetWorldId, roomRoute) => {
          close("teleport");
          app?.teleportToWorldRoute?.(targetWorldId, roomRoute);
        },
        onWikilink: (resolved) => {
          state.editMode = false;
          state.statusText = "";
          state.unlockHint = null;
          state.draftValues = {};
          renderThing(resolved, app?.getScene?.() || activeScene);
          announce(`Opened ${resolved.properties?.title || resolved.name}.`);
        },
        onMissingWikilink: (targetName) => {
          if (typeof onCreateMissing === "function") {
            close();
            onCreateMissing(targetName, thing);
            return;
          }
          state.statusOk = false;
          state.statusText = `Page "${targetName}" does not exist yet.`;
          renderThing(thing, app?.getScene?.() || activeScene);
        },
      });
      nodes.push(prose);
    }

    const backSec = doc.createElement("details");
    backSec.className = "article-subsection article-drawer";
    const backSummary = doc.createElement("summary");
    backSummary.textContent = `Backlinks (${inbound.length})`;
    backSec.append(backSummary);
    if (inbound.length > 0) {
      const ul = doc.createElement("ul");
      ul.className = "backlinks-list";
      for (const ref of inbound) {
        const li = doc.createElement("li");
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "action-btn";
        btn.textContent = ref.title || ref.name;
        btn.addEventListener("click", () => {
          const target = allThings.find((t) => t.id === ref.id);
          if (target) {
            state.editMode = false;
            state.draftValues = {};
            state.unlockHint = null;
            renderThing(target, app?.getScene?.() || activeScene);
          }
        });
        li.append(btn);
        ul.append(li);
      }
      backSec.append(ul);
    } else {
      const p = doc.createElement("p");
      p.className = "hint-text";
      p.textContent = "No incoming links.";
      backSec.append(p);
    }
    nodes.push(backSec);

    const revSec = doc.createElement("details");
    revSec.className = "article-subsection article-drawer";
    const revSummary = doc.createElement("summary");
    revSummary.textContent = `Revision History (${revisions.length})`;
    revSec.append(revSummary);
    if (revisions.length > 0) {
      const ul = doc.createElement("ul");
      ul.className = "revision-list";
      for (let i = 0; i < Math.min(8, revisions.length); i += 1) {
        const rev = revisions[i];
        const li = doc.createElement("li");
        const span = doc.createElement("span");
        span.textContent = `Revision #${rev.version || i + 1}: ${String(rev.properties?.title || rev.name || thing.name)}`;
        li.append(span);
        ul.append(li);
      }
      revSec.append(ul);
    }
    nodes.push(revSec);

    bodyEl.replaceChildren(...nodes);
  }

  function openThing(thing, scene, opts = {}) {
    state.editMode = Boolean(opts.editMode);
    state.statusText = "";
    state.statusOk = true;
    state.unlockHint = null;
    state.draftValues = {};
    state.submitting = false;
    renderThing(thing, scene);
    openDialog();
  }

  function openArchiveShelf(items, scene) {
    if (!dialogEl || !titleEl || !bodyEl) return;
    const doc = bodyEl.ownerDocument || dialogEl.ownerDocument || globalThis.document;
    const activeScene = scene || app?.getScene?.() || {};
    const visibleItems = filterVisibleList(items, activeScene);
    titleEl.textContent = `Archive Shelf (${visibleItems.length} ${visibleItems.length === 1 ? "record" : "records"})`;
    const ul = doc.createElement("ul");
    ul.className = "revision-list";
    for (const item of visibleItems) {
      const li = doc.createElement("li");
      const label = doc.createElement("span");
      label.textContent = String(item.properties?.title || item.name || item.id);
      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.className = "action-btn";
      openBtn.textContent = "Read";
      openBtn.addEventListener("click", () => {
        openThing(item, scene);
      });
      li.append(label, openBtn);
      ul.append(li);
    }
    bodyEl.replaceChildren(ul);
    openDialog();
  }

  return {
    openThing,
    openArchiveShelf,
    close,
    getCurrentThingId: () => state.currentThingId,
  };
}
