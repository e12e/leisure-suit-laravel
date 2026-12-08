/**
 * Shared Zero-Ejection Compose <dialog> Controller
 * Used by Browse (+ New <Kind>, zero-match + Create, [[redlink]]) and Adventure (CREATE verb).
 */

import {
  attachMediaFieldControls,
  buildPropFieldInput,
  defaultTargetRoomForKind,
  filterGuestVisibleThings,
  findAuthUnlockThing,
  getPreferredCreateKinds,
  getRoomRouteMap,
  installDialogLightDismiss,
  readPropInputs,
  resolveCreateVerbForKind,
  slugifyText,
  unlockAuthWithHint,
} from "./modes/helpers.js";

export function createComposeModalController({
  dialogEl,
  titleEl,
  bodyEl,
  closeBtnEl = null,
  app = null,
  onAnnounce = null,
  onCreated = null,
} = {}) {
  const state = {
    selectedKind: "",
    targetRoomId: "",
    draftValues: {},
    slugManuallyEdited: false,
    statusText: "",
    statusOk: true,
    unlockHint: null,
    onCreatedCallback: null,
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

  function captureInputs(inputs) {
    for (const input of inputs) {
      const pName = input?.dataset?.propName;
      if (!pName) continue;
      if (input.dataset.propType === "boolean") {
        state.draftValues[pName] = Boolean(input.checked);
      } else {
        state.draftValues[pName] = String(input.value ?? "");
      }
    }
  }

  function render() {
    if (!dialogEl || !titleEl || !bodyEl) return;
    const doc = bodyEl.ownerDocument || dialogEl.ownerDocument || globalThis.document;
    const scene = app?.getScene?.() || {};
    const blueprint = app?.getBlueprint?.() || null;
    const sitemap = app?.getSitemap?.() || null;
    const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
    const createKinds = getPreferredCreateKinds(scene, blueprint);
    const roomMap = getRoomRouteMap(sitemap, scene);

    if (
      !state.selectedKind ||
      !createKinds.some((k) => k.kind === state.selectedKind || k.name === state.selectedKind)
    ) {
      state.selectedKind =
        createKinds.find((k) => k.isContent)?.kind ||
        createKinds[0]?.kind ||
        createKinds[0]?.name ||
        "thing";
    }

    const activeKindDef =
      createKinds.find((k) => k.kind === state.selectedKind || k.name === state.selectedKind) ||
      { kind: state.selectedKind, label: state.selectedKind, properties: [] };

    if (!state.targetRoomId || !roomMap.has(state.targetRoomId)) {
      state.targetRoomId =
        defaultTargetRoomForKind(activeKindDef.kind, scene, blueprint, sitemap) ||
        scene.room?.id ||
        "";
    }

    const kindLabel = activeKindDef.label || activeKindDef.kind || "Record";
    titleEl.textContent = `New ${kindLabel}`;

    const nodes = [];

    if (state.statusText) {
      const statusP = doc.createElement("p");
      statusP.className = state.statusOk ? "wizard-status-ok" : "dialog-error";
      statusP.textContent = state.statusText;
      nodes.push(statusP);
    }

    const authenticated = Boolean(scene?.flags?.authenticated);
    const authItem = findAuthUnlockThing(scene, blueprint, state.unlockHint);
    if (!authenticated && authItem) {
      const unlockRow = doc.createElement("div");
      unlockRow.className = "dialog-actions";
      const unlockBtn = doc.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.id = "compose-unlock-btn";
      unlockBtn.className = "action-btn primary-btn";
      const vLabel =
        (authItem.unlockVerb || "use").charAt(0).toUpperCase() +
        (authItem.unlockVerb || "use").slice(1);
      unlockBtn.textContent = `${vLabel} ${authItem.name} (Unlock)`;
      unlockBtn.addEventListener("click", async () => {
        captureInputs(inputs);
        const unlockRes = await unlockAuthWithHint(app, state.unlockHint);
        state.statusOk = Boolean(unlockRes?.ok);
        state.statusText = unlockRes?.ok
          ? `${unlockRes.res?.messages?.[0] || "Unlocked."} Ready to submit.`
          : unlockRes?.res?.messages?.[0] || "Unlock failed.";
        if (unlockRes?.ok) {
          state.unlockHint = null;
        }
        render();
        announce(state.statusText);
      });
      unlockRow.append(unlockBtn);
      nodes.push(unlockRow);
    }

    const form = doc.createElement("form");
    form.id = "compose-dialog-form";
    form.className = "wizard-form";

    const topRow = doc.createElement("div");
    topRow.className = "compose-meta-row";

    if (createKinds.length > 0) {
      const kindField = doc.createElement("div");
      kindField.className = "field-group";
      const kindLbl = doc.createElement("label");
      kindLbl.htmlFor = "compose-kind-select";
      kindLbl.textContent = "Kind";
      const kindSelect = doc.createElement("select");
      kindSelect.id = "compose-kind-select";
      kindSelect.name = "kind";
      for (const k of createKinds) {
        const opt = doc.createElement("option");
        opt.value = k.kind;
        opt.textContent = k.label || k.kind;
        if (k.kind === activeKindDef.kind) {
          opt.selected = true;
        }
        kindSelect.append(opt);
      }
      kindSelect.value = activeKindDef.kind;
      kindSelect.addEventListener("change", () => {
        captureInputs(inputs);
        state.selectedKind = kindSelect.value;
        state.targetRoomId =
          defaultTargetRoomForKind(state.selectedKind, scene, blueprint, sitemap) ||
          state.targetRoomId;
        render();
      });
      kindField.append(kindLbl, kindSelect);
      topRow.append(kindField);
    }

    if (roomMap.size > 0) {
      const roomField = doc.createElement("div");
      roomField.className = "field-group";
      const roomLbl = doc.createElement("label");
      roomLbl.htmlFor = "compose-room-select";
      roomLbl.textContent = "Route / Category";
      const roomSelect = doc.createElement("select");
      roomSelect.id = "compose-room-select";
      roomSelect.name = "roomId";
      for (const [rId, info] of roomMap.entries()) {
        const opt = doc.createElement("option");
        opt.value = rId;
        opt.textContent = `${info.name} (${info.route})`;
        if (rId === state.targetRoomId) {
          opt.selected = true;
        }
        roomSelect.append(opt);
      }
      roomSelect.value = state.targetRoomId;
      roomSelect.addEventListener("change", () => {
        state.targetRoomId = roomSelect.value;
      });
      roomField.append(roomLbl, roomSelect);
      topRow.append(roomField);
    }

    if (topRow.children.length > 0) {
      form.append(topRow);
    }

    const kindProps = Array.isArray(activeKindDef.properties)
      ? activeKindDef.properties
      : Array.isArray(scene.kinds?.[activeKindDef.kind]?.properties)
        ? scene.kinds[activeKindDef.kind].properties
        : [];
    const inputs = [];
    let titleInputEl = null;
    let slugInputEl = null;
    let bodyInputEl = null;
    let suggestionsBox = null;

    for (const pd of kindProps) {
      const hasDraft = Object.prototype.hasOwnProperty.call(state.draftValues, pd.name);
      const initVal = hasDraft
        ? state.draftValues[pd.name]
        : pd.default !== undefined && pd.default !== false
          ? pd.default
          : pd.type === "boolean"
            ? true
            : "";
      const { wrapper, input } = buildPropFieldInput(doc, "compose", pd, initVal);
      inputs.push(input);
      attachMediaFieldControls({
        doc,
        app,
        propName: pd.name,
        kindName: activeKindDef.kind,
        inputEl: input,
        wrapperEl: wrapper,
        onChange: (val) => {
          state.draftValues[pd.name] = val;
        },
        labelPrefix: kindLabel,
      });
      form.append(wrapper);

      if (pd.name === "title" || pd.name === "name" || pd.name === "item" || pd.name === "role" || pd.name === "milestone") {
        if (!titleInputEl) titleInputEl = input;
      } else if (pd.name === "slug") {
        slugInputEl = input;
      } else if (pd.name === "body" || pd.name === "summary") {
        bodyInputEl = input;
        suggestionsBox = doc.createElement("div");
        suggestionsBox.className = "wikilink-suggestions";
        suggestionsBox.setAttribute("aria-label", "Wikilink suggestions");
        wrapper.append(suggestionsBox);
      }
    }

    if (!kindProps.some((pd) => pd.name === "description")) {
      const descWrapper = doc.createElement("div");
      descWrapper.className = "field-group";
      const descLabel = doc.createElement("label");
      descLabel.htmlFor = "compose-description";
      descLabel.textContent = "Description";
      const descInput = doc.createElement("textarea");
      descInput.id = "compose-description";
      descInput.name = "description";
      descInput.rows = 2;
      descInput.dataset.propName = "description";
      descInput.dataset.propType = "text";
      descInput.value = Object.prototype.hasOwnProperty.call(state.draftValues, "description")
        ? String(state.draftValues.description ?? "")
        : "";
      descInput.addEventListener("input", () => {
        state.draftValues.description = descInput.value;
      });
      descWrapper.append(descLabel, descInput);
      attachMediaFieldControls({
        doc,
        app,
        propName: "description",
        kindName: activeKindDef.kind,
        inputEl: descInput,
        wrapperEl: descWrapper,
        labelPrefix: kindLabel,
      });
      inputs.push(descInput);
      form.append(descWrapper);
    }

    if (titleInputEl) {
      titleInputEl.autofocus = true;
      titleInputEl.addEventListener("input", () => {
        state.draftValues[titleInputEl.dataset.propName] = titleInputEl.value;
        if (slugInputEl && !state.slugManuallyEdited) {
          const nextSlug = slugifyText(titleInputEl.value);
          slugInputEl.value = nextSlug;
          state.draftValues.slug = nextSlug;
        }
      });
    }

    if (slugInputEl) {
      slugInputEl.addEventListener("input", () => {
        state.slugManuallyEdited = Boolean(slugInputEl.value.trim());
        state.draftValues.slug = slugInputEl.value;
      });
    }

    if (bodyInputEl && suggestionsBox) {
      const updateSuggestions = () => {
        const val = String(bodyInputEl.value ?? "");
        state.draftValues[bodyInputEl.dataset.propName] = val;
        const caret =
          typeof bodyInputEl.selectionStart === "number" ? bodyInputEl.selectionStart : val.length;
        const before = val.slice(0, caret);
        const match = before.match(/\[\[([^\[\]\n]*)$/);
        if (!match) {
          suggestionsBox.replaceChildren();
          return;
        }
        const partial = match[1].trim().toLowerCase();
        const visibleThings = filterGuestVisibleThings(allThings, scene, app);
        const matches = visibleThings
          .filter((t) => t?.isContent !== false || t?.properties?.slug || t?.properties?.title)
          .filter((t) => {
            if (!partial) return true;
            const hay = [t.properties?.title, t.name, t.properties?.slug, t.id]
              .filter(Boolean)
              .join(" ")
              .toLowerCase();
            return hay.includes(partial);
          })
          .slice(0, 6);

        const btns = matches.map((target) => {
          const tTitle = String(target.properties?.title || target.name || target.id);
          const tSlug = String(target.properties?.slug || target.id);
          const b = doc.createElement("button");
          b.type = "button";
          b.className = "action-btn";
          b.textContent = `[[${tTitle}]]`;
          b.addEventListener("click", () => {
            const insertText = `[[${tSlug}|${tTitle}]]`;
            const startIdx = before.length - match[0].length;
            const after = val.slice(caret);
            const nextVal = `${val.slice(0, startIdx)}${insertText}${after}`;
            bodyInputEl.value = nextVal;
            state.draftValues[bodyInputEl.dataset.propName] = nextVal;
            const nextPos = startIdx + insertText.length;
            if (typeof bodyInputEl.setSelectionRange === "function") {
              bodyInputEl.setSelectionRange(nextPos, nextPos);
            }
            suggestionsBox.replaceChildren();
            bodyInputEl.focus?.();
          });
          return b;
        });
        suggestionsBox.replaceChildren(...btns);
      };
      bodyInputEl.addEventListener("input", updateSuggestions);
    }

    const actions = doc.createElement("div");
    actions.className = "dialog-actions";
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.id = "compose-cancel-btn";
    cancelBtn.className = "action-btn";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => close("cancel"));

    const submitBtn = doc.createElement("button");
    submitBtn.type = "submit";
    submitBtn.id = "compose-submit-btn";
    submitBtn.className = "action-btn primary-btn";
    submitBtn.disabled = Boolean(state.submitting);
    submitBtn.textContent = `Create ${kindLabel}`;
    actions.append(cancelBtn, submitBtn);
    form.append(actions);

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (state.submitting) return;
      captureInputs(inputs);
      if (typeof form.checkValidity === "function" && !form.checkValidity()) {
        form.reportValidity?.();
        return;
      }
      const parsed = readPropInputs(inputs);
      if (parsed.error) {
        state.statusOk = false;
        state.statusText = parsed.error;
        render();
        announce(parsed.error);
        return;
      }

      state.submitting = true;
      submitBtn.disabled = true;
      try {
        const createVerb = resolveCreateVerbForKind(activeKindDef.kind, blueprint);
        const curScene = app?.getScene?.() || scene;
        if (
          state.targetRoomId &&
          curScene?.room?.id !== state.targetRoomId &&
          typeof app?.travelTo === "function"
        ) {
          const travelRes = await app.travelTo(state.targetRoomId);
          if (!travelRes?.ok) {
            state.submitting = false;
            state.statusOk = false;
            state.statusText = `HTTP ${travelRes?.status ?? 401}: ${travelRes?.messages?.[0] || "Route requires unlock."}`;
            state.unlockHint = travelRes?.unlockHint || null;
            render();
            announce(state.statusText);
            return;
          }
        }

        const titleHint =
          parsed.payload.name ||
          parsed.payload.title ||
          parsed.payload.item ||
          parsed.payload.role ||
          parsed.payload.milestone ||
          activeKindDef.kind;
        const res = await app?.runAction?.(
          createVerb,
          activeKindDef.kind,
          null,
          parsed.payload,
          `${createVerb.toUpperCase()} ${activeKindDef.kind} "${titleHint}"`,
        );

        state.submitting = false;
        if (res?.ok) {
          state.statusText = "";
          state.statusOk = true;
          state.unlockHint = null;
          state.draftValues = {};
          const cb = state.onCreatedCallback;
          state.onCreatedCallback = null;
          close("created");
          announce(res?.messages?.[0] || `Created ${kindLabel}.`);
          cb?.(res);
          onCreated?.(res);
        } else {
          state.statusOk = false;
          const code = res?.status ? `HTTP ${res.status}: ` : "";
          state.statusText = `${code}${res?.messages?.[0] || "Creation refused."}`;
          state.unlockHint = res?.unlockHint || null;
          render();
          announce(state.statusText);
        }
      } finally {
        state.submitting = false;
        submitBtn.disabled = false;
      }
    });

    nodes.push(form);
    bodyEl.replaceChildren(...nodes);
  }

  function open(opts = {}) {
    const scene = app?.getScene?.() || {};
    const blueprint = app?.getBlueprint?.() || null;
    const createKinds = getPreferredCreateKinds(scene, blueprint);
    const defaultKind =
      (opts.kind &&
      createKinds.some((k) => k.kind === opts.kind || k.name === opts.kind)
        ? opts.kind
        : null) ||
      createKinds.find((k) => k.isContent)?.kind ||
      createKinds[0]?.kind ||
      "thing";

    const sitemap = app?.getSitemap?.();
    state.selectedKind = defaultKind;
    state.targetRoomId =
      opts.roomId ||
      defaultTargetRoomForKind(defaultKind, scene, blueprint, sitemap) ||
      scene.room?.id ||
      "";
    state.draftValues = {};
    if (opts.title) {
      state.draftValues.title = String(opts.title);
      state.draftValues.name = String(opts.title);
    }
    if (opts.slug) {
      state.draftValues.slug = String(opts.slug);
      state.slugManuallyEdited = true;
    } else if (opts.title) {
      state.draftValues.slug = slugifyText(opts.title);
      state.slugManuallyEdited = false;
    } else {
      state.slugManuallyEdited = false;
    }
    if (opts.body !== undefined) {
      state.draftValues.body = String(opts.body);
    }
    if (opts.published !== undefined) {
      state.draftValues.published = Boolean(opts.published);
    }
    state.statusText = "";
    state.statusOk = true;
    state.unlockHint = null;
    state.submitting = false;
    state.onCreatedCallback = typeof opts.onCreated === "function" ? opts.onCreated : null;

    render();
    openDialog();
  }

  return {
    open,
    close,
  };
}
