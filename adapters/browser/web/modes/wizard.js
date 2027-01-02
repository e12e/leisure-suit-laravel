/**
 * Wizard / Build Site View (modes/wizard.js):
 * - Starter Templates, Auth Guard unlock, Live #lang lsl Studio,
 *   Smart Create/Edit/Delete Record forms, Blueprint Inspector, and MCP panel.
 */

import { ROOM_MOTIFS } from "../visuals.js";
import { generateAiDraft, generateAiImage } from "../auth/vault.js";
import { fallbackTokenizeLsl } from "../transport.js";
import { createLslCodeEditor, renderHighlightedLslPre } from "./lsl-editor.js";
import {
  NIGHT_OWL_DINER_STARTER,
  buildPropFieldInput,
  defaultTargetRoomForKind,
  findAuthUnlockThing,
  formatRuleSexpr,
  getPreferredCreateKinds,
  getRoomRouteMap,
  readPropInputs,
  resolveCreateVerbForKind,
  slugifyText,
} from "./helpers.js";

function upsertWorldSplashInLslSource(source, target, mode) {
  const raw = String(source || "");
  const cleanTarget = String(target || "").trim();
  const cleanMode = ["once", "always", "guest"].includes(String(mode || "").trim().toLowerCase())
    ? String(mode || "").trim().toLowerCase()
    : "once";
  const lines = raw.split(/\r?\n/);
  const filtered = lines.filter((line) => {
    const trimmed = line.trim().toLowerCase();
    return !(trimmed.startsWith("splash is ") || trimmed.startsWith("splash mode is "));
  });
  if (!cleanTarget) {
    return filtered.join("\n");
  }
  const escapedTarget = cleanTarget.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const stmt = `Splash is "${escapedTarget}" showing ${cleanMode}.`;
  let insertIdx = 0;
  for (let i = 0; i < filtered.length; i += 1) {
    const t = filtered[i].trim().toLowerCase();
    if (
      t.startsWith("title is ") ||
      t.startsWith("subtitle is ") ||
      t.startsWith("intro is ") ||
      t.startsWith("default mode is ") ||
      t.startsWith("theme is ") ||
      t.startsWith("design is ") ||
      t.startsWith("soundtrack is ")
    ) {
      insertIdx = i + 1;
    } else if (t.startsWith("# ") && insertIdx > 0) {
      break;
    }
  }
  if (insertIdx === 0 && filtered[0]?.trim().toLowerCase().startsWith("#lang ")) {
    insertIdx = 1;
  }
  filtered.splice(insertIdx, 0, stmt);
  return filtered.join("\n");
}

export function renderWizardView(ctx) {
  const { wizardView, app, wizardState, setMode, onWorldSwitch, onWizardRender, announce } =
    ctx;
  if (!wizardView) {
    return;
  }
  const scene = app?.getScene?.();
  if (!scene) {
    return;
  }
  const doc = wizardView.ownerDocument || document;
  const rawWorlds = app?.getWorlds?.();
  const initialBlueprint = app?.getBlueprint?.() || null;
  const worldId =
    app?.getWorldId?.() ||
    initialBlueprint?.worldId ||
    (Array.isArray(rawWorlds) && rawWorlds[0]?.id) ||
    "custom";
  const transport = app?.getTransport?.();
  const isServer = transport?.mode === "server";
  const sitemap = app?.getSitemap?.();
  const roomMap = getRoomRouteMap(sitemap, scene);
  const blueprint = initialBlueprint || {
    worldId,
    title: scene.title || worldId,
    intro: scene.intro || "",
    initialRoom: scene.room?.id || null,
    routes: sitemap?.rooms || [],
    models: Object.values(scene.kinds || {}),
    relations: [],
    rules: [],
    lslSource: "",
  };
  const worlds =
    Array.isArray(rawWorlds) && rawWorlds.length > 0
      ? rawWorlds
      : [{ id: worldId, title: scene.title || worldId }];
  const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
  const authenticated = Boolean(scene?.flags?.authenticated);
  const authItem = findAuthUnlockThing(scene, blueprint, app?.getLastResponse?.()?.unlockHint);
  const createKinds = getPreferredCreateKinds(scene, blueprint);
  if (!createKinds.some((k) => k.name === wizardState.createKind)) {
    wizardState.createKind = createKinds[0]?.name || "thing";
  }
  if (!allThings.some((t) => t.id === wizardState.editThingId)) {
    wizardState.editThingId = allThings[0]?.id || "";
  }

  const blocks = [];

  // 1. Starter Template Switcher + Auth Guard + Publish Hook
  const topPanel = doc.createElement("section");
  topPanel.className = "panel wizard-header";
  topPanel.setAttribute("aria-labelledby", "wizard-heading");

  const topBar = doc.createElement("div");
  topBar.className = "section-bar";
  const h2 = doc.createElement("h2");
  h2.id = "wizard-heading";
  h2.textContent = "Build";
  const routePill = doc.createElement("span");
  routePill.className = "route-pill";
  routePill.textContent = `${scene.title || worldId} (${scene.room?.route || "/"})`;
  topBar.append(h2, routePill);
  topPanel.append(topBar);

  const tmplSection = doc.createElement("div");
  tmplSection.className = "wizard-template-bar";
  const tmplLabel = doc.createElement("h3");
  tmplLabel.textContent = "Starter Site Template";
  tmplSection.append(tmplLabel);

  const tmplBtns = doc.createElement("div");
  tmplBtns.className = "template-buttons";
  const starterList = worlds;

  for (const w of starterList) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "action-btn template-btn";
    btn.dataset.worldId = w.id;
    btn.setAttribute("aria-pressed", String(w.id === worldId));
    btn.textContent = w.title || w.id;
    if (isServer && w.id !== worldId) {
      btn.disabled = true;
      btn.title = "Switch starter templates from a local session.";
    }
    btn.addEventListener("click", () => {
      if (typeof onWorldSwitch === "function") {
        wizardState.specWorldKey = "";
        onWorldSwitch(w.id);
      }
    });
    tmplBtns.append(btn);
  }

  if (!isServer) {
    const dinerBtn = doc.createElement("button");
    dinerBtn.type = "button";
    dinerBtn.id = "wizard-diner-starter-btn";
    dinerBtn.className = "action-btn template-btn";
    dinerBtn.setAttribute(
      "aria-pressed",
      String(worldId === "custom" && (scene.title || "").includes("Night Owl Diner")),
    );
    dinerBtn.textContent = "Night Owl Diner (Custom Starter)";
    dinerBtn.addEventListener("click", async () => {
      wizardState.specDraft = NIGHT_OWL_DINER_STARTER;
      wizardState.specWorldKey = "custom";
      if (typeof app?.loadCustomWorld === "function") {
        const res = await app.loadCustomWorld(NIGHT_OWL_DINER_STARTER, "custom");
        wizardState.compileErrors = Array.isArray(res?.errors) ? res.errors : [];
        wizardState.compileStatusOk = Boolean(res?.ok);
        wizardState.compileStatusText =
          res?.messages?.[0] || "Compiled Night Owl Diner starter.";
      }
      renderWizardView(ctx);
    });
    tmplBtns.append(dinerBtn);
  }
  const zgBtn = doc.createElement("button");
  zgBtn.type = "button";
  zgBtn.id = "wizard-zengarden-themes-btn";
  zgBtn.className = "action-btn template-btn";
  zgBtn.textContent = "Zen Garden Themes";
  zgBtn.addEventListener("click", async () => {
    const dlg = doc.getElementById("zengarden-dialog");
    const slot = doc.getElementById("zengarden-browser-slot");
    const closeBtn = doc.getElementById("zengarden-close-btn");
    if (!dlg || !slot) {
      return;
    }
    const { renderZenGardenBrowser } = await import("../zengarden-browser.js");
    renderZenGardenBrowser(slot, {
      doc,
      onClose: () => dlg.close?.(),
      onApplyTheme: async (theme) => {
        const cssPath =
          theme.bundled && theme.cssUrl
            ? theme.cssUrl.replace(/^\.\//, "")
            : `theme/${String(theme.id || "style").replace(/[^a-z0-9_-]+/gi, "-")}.css`;
        const escapedCss = cssPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const nextLine = `Design is "zengarden" using "${escapedCss}".`;
        const raw = String(wizardState.specDraft || blueprint.lslSource || "");
        const lines = raw.split(/\r?\n/);
        const withoutDesign = lines.filter((ln) => !ln.trim().toLowerCase().startsWith("design is "));
        const insertAt = withoutDesign[0]?.trim().toLowerCase().startsWith("#lang ") ? 1 : 0;
        withoutDesign.splice(insertAt, 0, nextLine);
        wizardState.specDraft = withoutDesign.join("\n");
        wizardState.statusOk = true;
        wizardState.statusText = `Selected Zen Garden theme "${theme.design}". ${theme.attribution?.text || ""}`.trim();
        dlg.close?.();
        renderWizardView(ctx);
        if (typeof announce === "function") {
          announce(wizardState.statusText);
        }
      },
    });
    if (closeBtn && !closeBtn.dataset.zgWired) {
      closeBtn.dataset.zgWired = "1";
      closeBtn.addEventListener("click", () => dlg.close?.());
    }
    if (typeof dlg.showModal === "function" && !dlg.open) {
      dlg.showModal();
    }
  });
  tmplBtns.append(zgBtn);
  tmplSection.append(tmplBtns);
  if (isServer) {
    const serverNote = doc.createElement("p");
    serverNote.className = "hint-text";
    serverNote.textContent =
      "Native server mode runs one --world at a time; template switching is disabled.";
    tmplSection.append(serverNote);
  }
  topPanel.append(tmplSection);

  const authRow = doc.createElement("div");
  authRow.className = "wizard-auth-row";
  const authStatus = doc.createElement("span");
  authStatus.className = "status-badge";
  authStatus.dataset.auth = String(authenticated);
  authStatus.textContent = `Edit Access: ${authenticated ? "unlocked" : "pass required"}`;
  authRow.append(authStatus);

  const authCtrlState = app?.getAuthController?.()?.getState?.();
  if (!isServer && !(authCtrlState?.edgeAvailable && authCtrlState?.authenticated)) {
    const storageNotice = doc.createElement("p");
    storageNotice.id = "wizard-storage-notice";
    storageNotice.className = "hint-text storage-notice";
    storageNotice.textContent =
      "Edits stay in this browser until you export JSON, download a Website ZIP, or publish to an account.";
    topPanel.append(storageNotice);
  }

  if (!authenticated && authItem) {
    const unlockVerb = authItem.unlockVerb || "use";
    const unlockVerbLabel = unlockVerb.charAt(0).toUpperCase() + unlockVerb.slice(1);
    const authBtn = doc.createElement("button");
    authBtn.type = "button";
    authBtn.id = "wizard-auth-btn";
    authBtn.className = "action-btn";
    authBtn.textContent = `${unlockVerbLabel} ${authItem.name} (Unlock Auth)`;
    authBtn.addEventListener("click", async () => {
      const currentScene = app?.getScene?.();
      const isVisible =
        currentScene?.things?.some((t) => t.id === authItem.id) ||
        currentScene?.inventory?.some((t) => t.id === authItem.id);
      if (!isVisible && authItem.roomId && authItem.roomId !== currentScene?.room?.id) {
        const tRes = await app.runAction("travel", authItem.roomId, null, {}, `TRAVEL ${authItem.roomId}`);
        if (!tRes?.ok) {
          wizardState.statusText = tRes?.messages?.[0] || "Could not travel to auth item.";
          wizardState.statusOk = false;
          wizardState.statusCode = tRes?.status ?? 401;
          renderWizardView(ctx);
          return;
        }
      }
      const res = await app.runAction(
        unlockVerb,
        authItem.id,
        null,
        {},
        `${unlockVerb.toUpperCase()} ${authItem.name}`,
      );
      wizardState.statusText = res?.messages?.[0] || "Updated auth status.";
      wizardState.statusOk = Boolean(res?.ok);
      wizardState.statusCode = res?.status ?? 200;
      renderWizardView(ctx);
      announce(wizardState.statusText);
    });
    authRow.append(authBtn);
  }

  const publishSlot = doc.createElement("div");
  publishSlot.id = "wizard-publish-slot";
  publishSlot.className = "wizard-publish-slot";
  publishSlot.dataset.slot = "wizard-publish";
  authRow.append(publishSlot);
  topPanel.append(authRow);

  const statusLine = doc.createElement("p");
  statusLine.id = "wizard-crud-status";
  statusLine.className = wizardState.statusOk ? "wizard-status-ok" : "dialog-error";
  statusLine.textContent = wizardState.statusText
    ? `HTTP ${wizardState.statusCode}: ${wizardState.statusText}`
    : "";
  topPanel.append(statusLine);

  const assistDetails = doc.createElement("details");
  assistDetails.id = "wizard-author-assistant";
  assistDetails.className = "article-drawer wizard-assist-drawer";
  const assistSummary = doc.createElement("summary");
  assistSummary.textContent = "Authoring Assistant & ARIA Audit";
  assistDetails.append(assistSummary);
  const assistSlot = doc.createElement("div");
  assistSlot.id = "wizard-author-assistant-slot";
  assistDetails.append(assistSlot);
  assistDetails.addEventListener("toggle", async () => {
    if (!assistDetails.open || assistSlot.dataset.mounted === "1") {
      return;
    }
    assistSlot.dataset.mounted = "1";
    const { renderAuthorAssistantPanel } = await import("../author-assistant.js");
    renderAuthorAssistantPanel(assistSlot, {
      doc,
      getSource: () => String(wizardState.specDraft || blueprint.lslSource || ""),
      onApplySource: async (nextSrc, summary) => {
        wizardState.specDraft = nextSrc;
        if (typeof app?.loadCustomWorld === "function") {
          const res = await app.loadCustomWorld(nextSrc, "custom");
          wizardState.compileErrors = Array.isArray(res?.errors) ? res.errors : [];
          wizardState.compileStatusOk = Boolean(res?.ok);
          wizardState.compileStatusText = summary || res?.messages?.[0] || "Applied validated patch.";
        }
        renderWizardView(ctx);
      },
      compileLsl: (src) => app?.compileLsl?.(src) || { ok: false, errors: ["Compiler unavailable."] },
      formatLsl: (src) => app?.formatLsl?.(src) || { ok: true, formatted: src },
      getAuditRoot: () => doc.getElementById("browse-view") || doc.body,
      speakText: (text) => announce?.(text),
    });
  });
  topPanel.append(assistDetails);

  const ticketsDetails = doc.createElement("details");
  ticketsDetails.id = "wizard-tickets-drawer";
  ticketsDetails.className = "article-drawer wizard-tickets-drawer";
  const ticketsSummary = doc.createElement("summary");
  ticketsSummary.textContent = "Halted Sessions & Remote Repair (Tickets)";
  ticketsDetails.append(ticketsSummary);
  const ticketsSlot = doc.createElement("div");
  ticketsSlot.id = "wizard-tickets-slot";
  ticketsDetails.append(ticketsSlot);
  ticketsDetails.addEventListener("toggle", async () => {
    if (!ticketsDetails.open || ticketsSlot.dataset.mounted === "1") {
      return;
    }
    ticketsSlot.dataset.mounted = "1";
    const { renderTicketsPanel } = await import("../tickets-panel.js");
    renderTicketsPanel(ticketsSlot, {
      doc,
      tickets: [],
      onAnnounce: (msg) => announce?.(msg),
    });
  });
  topPanel.append(ticketsDetails);
  blocks.push(topPanel);

  // 1.5 Side-by-Side Live Spec Studio
  const specStudioKey = `${worldId}:${blueprint.title || ""}:${(blueprint.routes || []).length}`;
  if (
    wizardState.specWorldKey !== specStudioKey &&
    typeof blueprint.lslSource === "string" &&
    blueprint.lslSource.trim()
  ) {
    wizardState.specDraft = blueprint.lslSource;
    wizardState.specWorldKey = specStudioKey;
    wizardState.compileErrors = [];
  }

  const studioPanel = doc.createElement("section");
  studioPanel.className = "panel wizard-studio-panel";
  studioPanel.setAttribute("aria-labelledby", "wizard-studio-heading");

  const studioBar = doc.createElement("div");
  studioBar.className = "section-bar";
  const studioH3 = doc.createElement("h3");
  studioH3.id = "wizard-studio-heading";
  studioH3.textContent = "Live #lang lsl Studio";
  const studioJumpRow = doc.createElement("div");
  studioJumpRow.className = "source-actions";

  const playAdvBtn = doc.createElement("button");
  playAdvBtn.type = "button";
  playAdvBtn.id = "wizard-jump-adventure-btn";
  playAdvBtn.className = "action-btn";
  playAdvBtn.textContent = "Open in Game";
  playAdvBtn.addEventListener("click", () => setMode("adventure"));

  const openBrowseBtn = doc.createElement("button");
  openBrowseBtn.type = "button";
  openBrowseBtn.id = "wizard-jump-browse-btn";
  openBrowseBtn.className = "action-btn";
  openBrowseBtn.textContent = "Open in Web";
  openBrowseBtn.addEventListener("click", () => setMode("browse"));

  const openSpecBtn = doc.createElement("button");
  openSpecBtn.type = "button";
  openSpecBtn.id = "wizard-open-spec-terminal-btn";
  openSpecBtn.className = "action-btn";
  openSpecBtn.dataset.action = "open-card-spec";
  openSpecBtn.textContent = "Terminal (Spec)";
  openSpecBtn.addEventListener("click", () => {
    app?.openComputerScreen?.({ tab: "spec" });
  });

  const forkWorldBtn = doc.createElement("button");
  forkWorldBtn.type = "button";
  forkWorldBtn.id = "wizard-fork-world-btn";
  forkWorldBtn.className = "action-btn";
  forkWorldBtn.dataset.action = "fork-world";
  forkWorldBtn.textContent = "Fork This World";
  forkWorldBtn.addEventListener("click", async () => {
    const res = await app?.forkCurrentWorld?.({ specSource: specEditor?.getValue?.() || "" });
    if (res && !res.ok && res.error) {
      announce?.(res.error);
    }
  });

  studioJumpRow.append(playAdvBtn, openBrowseBtn, openSpecBtn, forkWorldBtn);
  studioBar.append(studioH3, studioJumpRow);
  studioPanel.append(studioBar);

  const studioGrid = doc.createElement("div");
  studioGrid.className = "live-spec-grid";

  const editorCol = doc.createElement("div");
  editorCol.className = "studio-editor-col";

  const motifRow = doc.createElement("div");
  motifRow.className = "studio-motif-row";
  const motifLabel = doc.createElement("label");
  motifLabel.htmlFor = "wizard-motif-select";
  motifLabel.textContent = "Visual Motif";
  const motifSelect = doc.createElement("select");
  motifSelect.id = "wizard-motif-select";
  for (const m of ROOM_MOTIFS) {
    const opt = doc.createElement("option");
    opt.value = m;
    opt.textContent = `motif:${m}`;
    motifSelect.append(opt);
  }
  const insertMotifBtn = doc.createElement("button");
  insertMotifBtn.type = "button";
  insertMotifBtn.id = "wizard-insert-motif-btn";
  insertMotifBtn.className = "action-btn";
  insertMotifBtn.textContent = "Append Motif Backdrop";
  motifRow.append(motifLabel, motifSelect, insertMotifBtn);

  const specLabel = doc.createElement("label");
  specLabel.htmlFor = "lsl-spec-editor";
  specLabel.textContent = "Edit natural-language #lang lsl prose";

  const tokenizeFn =
    typeof app?.tokenizeLsl === "function" ? app.tokenizeLsl : fallbackTokenizeLsl;

  let specEditor =
    wizardState._specEditor && wizardState._specEditor.doc === doc
      ? wizardState._specEditor.editor
      : null;

  const compileSpec = async () => {
    const draft = specEditor.getValue();
    wizardState.specDraft = draft;
    if (typeof app?.loadCustomWorld !== "function") {
      return;
    }
    const res = await app.loadCustomWorld(draft, "custom", {
      preserveRoom: true,
      preserveMode: true,
    });
    if (res?.ok) {
      const nextBp = app?.getBlueprint?.() || blueprint;
      const nextWorld = app?.getWorldId?.() || "custom";
      wizardState.specWorldKey = `${nextWorld}:${nextBp?.title || ""}:${(nextBp?.routes || []).length}`;
      wizardState.compileErrors = [];
      wizardState.compileStatusOk = true;
      wizardState.compileStatusText = res.messages?.[0] || "Compiled & running live.";
    } else {
      wizardState.compileErrors = Array.isArray(res?.errors) ? res.errors : [];
      wizardState.compileStatusOk = false;
      wizardState.compileStatusText =
        res?.messages?.[0] || "Compilation failed. Check syntax diagnostics below.";
    }
    renderWizardView(ctx);
    announce(wizardState.compileStatusText);
  };

  const formatSpec = () => {
    const draft = specEditor.getValue();
    if (typeof app?.formatLsl !== "function") {
      return;
    }
    const fmt = app.formatLsl(draft);
    if (fmt?.ok && typeof fmt.text === "string") {
      wizardState.specDraft = fmt.text;
      specEditor.setValue(fmt.text);
      wizardState.compileErrors = [];
      wizardState.compileStatusOk = true;
      wizardState.compileStatusText = "Formatted #lang lsl prose.";
    } else {
      wizardState.compileErrors = Array.isArray(fmt?.errors) ? fmt.errors : [];
      wizardState.compileStatusOk = false;
      wizardState.compileStatusText = fmt?.error || "Could not format syntax errors.";
    }
    renderWizardView(ctx);
    announce(wizardState.compileStatusText);
  };

  const desiredDraft = wizardState.specDraft ?? blueprint.lslSource ?? "";
  if (specEditor && typeof specEditor.update === "function") {
    specEditor.update({
      value: desiredDraft,
      tokenize: tokenizeFn,
      errors: wizardState.compileErrors || [],
      onInput: (val) => {
        wizardState.specDraft = val;
      },
      onCompile: compileSpec,
      onFormat: formatSpec,
    });
  } else {
    specEditor = createLslCodeEditor({
      doc,
      id: "lsl-spec-editor",
      initialValue: desiredDraft,
      tokenize: tokenizeFn,
      errors: wizardState.compileErrors || [],
      onInput: (val) => {
        wizardState.specDraft = val;
      },
      onCompile: compileSpec,
      onFormat: formatSpec,
    });
    wizardState._specEditor = { doc, editor: specEditor };
  }

  insertMotifBtn.addEventListener("click", () => {
    const activeRoomName = scene.room?.name || "The Room";
    const snippet = `\nThe backdrop of ${activeRoomName} is "motif:${motifSelect.value}".\n`;
    const nextVal = `${specEditor.getValue()}${snippet}`;
    specEditor.setValue(nextVal);
    wizardState.specDraft = nextVal;
    specEditor.textarea.focus();
  });

  const studioActions = doc.createElement("div");
  studioActions.className = "source-actions";
  const compileBtn = doc.createElement("button");
  compileBtn.type = "button";
  compileBtn.id = "wizard-compile-lsl-btn";
  compileBtn.className = "action-btn primary-btn";
  compileBtn.textContent = "Compile & Run Live";
  compileBtn.disabled = isServer || typeof app?.loadCustomWorld !== "function";
  compileBtn.addEventListener("click", compileSpec);

  const formatBtn = doc.createElement("button");
  formatBtn.type = "button";
  formatBtn.id = "wizard-format-lsl-btn";
  formatBtn.className = "action-btn";
  formatBtn.textContent = "Format";
  formatBtn.disabled = typeof app?.formatLsl !== "function";
  formatBtn.addEventListener("click", formatSpec);

  const resetSpecBtn = doc.createElement("button");
  resetSpecBtn.type = "button";
  resetSpecBtn.id = "wizard-reset-spec-btn";
  resetSpecBtn.className = "action-btn";
  resetSpecBtn.textContent = "Reset Editor to Active Spec";
  resetSpecBtn.addEventListener("click", () => {
    wizardState.specDraft = blueprint.lslSource || "";
    wizardState.specWorldKey = specStudioKey;
    wizardState.splashTargetDraft = undefined;
    wizardState.splashModeDraft = undefined;
    wizardState.compileErrors = [];
    wizardState.compileStatusOk = true;
    wizardState.compileStatusText = "Editor reset to active blueprint source.";
    renderWizardView(ctx);
  });

  studioActions.append(compileBtn, formatBtn, resetSpecBtn);

  const compileStatusEl = doc.createElement("p");
  compileStatusEl.id = "wizard-compile-status";
  compileStatusEl.className = wizardState.compileStatusOk ? "wizard-status-ok" : "dialog-error";
  compileStatusEl.textContent = wizardState.compileStatusText;

  const diagList = doc.createElement("ul");
  diagList.id = "wizard-compile-errors";
  diagList.className = "studio-compile-errors";
  for (const err of wizardState.compileErrors || []) {
    const li = doc.createElement("li");
    li.className = "dialog-error";
    const jumpBtn = doc.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "action-btn lsl-err-jump-btn";
    jumpBtn.textContent = `Line ${err.line}:${err.column} — ${err.message}`;
    jumpBtn.addEventListener("click", () => specEditor.focusLine(err.line));
    li.append(jumpBtn);
    diagList.append(li);
  }

  const aiDrawer = doc.createElement("details");
  aiDrawer.id = "wizard-ai-drawer";
  aiDrawer.className = "wizard-ai-drawer";
  const aiSummary = doc.createElement("summary");
  aiSummary.textContent = "Generate Visuals & Drafts (BYOK AI)";
  aiDrawer.append(aiSummary);

  const selectedThingForAi = allThings.find((t) => t.id === wizardState.editThingId) || null;
  const activeVisualPrompt =
    (typeof scene.room?.visualPrompt === "string" && scene.room.visualPrompt) ||
    (typeof selectedThingForAi?.visualPrompt === "string" && selectedThingForAi.visualPrompt) ||
    "";

  const aiBody = doc.createElement("div");
  aiBody.className = "wizard-ai-body";

  const aiStatus = doc.createElement("p");
  aiStatus.id = "wizard-ai-status";
  aiStatus.className = "hint-text";
  aiStatus.textContent = wizardState.aiStatusText || "";

  const visField = doc.createElement("div");
  visField.className = "field-group";
  const visLabel = doc.createElement("label");
  visLabel.htmlFor = "wizard-ai-visual-prompt";
  visLabel.textContent = "Room / Entity Visual Prompt (Gemini Image -> asset:<id>)";
  const visInput = doc.createElement("input");
  visInput.id = "wizard-ai-visual-prompt";
  visInput.type = "text";
  visInput.value = wizardState.aiVisualPrompt ?? activeVisualPrompt;
  visInput.placeholder = "Describe 16:9 room plate...";
  visInput.addEventListener("input", () => {
    wizardState.aiVisualPrompt = visInput.value;
  });
  visField.append(visLabel, visInput);

  const visActions = doc.createElement("div");
  visActions.className = "source-actions";
  const visModelSelect = doc.createElement("select");
  visModelSelect.id = "wizard-ai-image-model";
  visModelSelect.setAttribute("aria-label", "Gemini image model");
  for (const m of ["gemini-3.1-flash-image", "gemini-3-pro-image"]) {
    const opt = doc.createElement("option");
    opt.value = m;
    opt.textContent = m;
    visModelSelect.append(opt);
  }
  const visBtn = doc.createElement("button");
  visBtn.type = "button";
  visBtn.id = "wizard-ai-generate-image-btn";
  visBtn.className = "action-btn";
  visBtn.textContent = "Generate Plate";
  visBtn.addEventListener("click", async () => {
    const authState = app?.getAuthController?.()?.getState?.();
    const siteSlug = String(authState?.publish?.slug || "").trim().toLowerCase();
    const prompt = visInput.value.trim();
    if (!siteSlug) {
      aiStatus.className = "dialog-error";
      aiStatus.textContent = "Publish or select a site slug before generating R2 plate assets.";
      return;
    }
    if (!prompt) {
      aiStatus.className = "dialog-error";
      aiStatus.textContent = "Enter a visual prompt first.";
      return;
    }
    visBtn.disabled = true;
    aiStatus.className = "hint-text";
    aiStatus.textContent = "Generating raster plate via Gemini...";
    try {
      const res = await generateAiImage({
        siteSlug,
        roomId: scene.room?.id || "",
        assetKind: "plate",
        model: visModelSelect.value,
        prompt,
      });
      if (!res.ok || !res.json?.asset?.id) {
        aiStatus.className = "dialog-error";
        aiStatus.textContent = res.error || "Image generation failed.";
        return;
      }
      const activeRoomName = scene.room?.name || "The Room";
      const snippet = `\nThe backdrop of ${activeRoomName} is "asset:${res.json.asset.id}".\n`;
      const nextVal = `${specEditor.getValue()}${snippet}`;
      specEditor.setValue(nextVal);
      wizardState.specDraft = nextVal;
      aiStatus.className = "wizard-status-ok";
      aiStatus.textContent = `Generated asset:${res.json.asset.id} and staged declaration in editor. Compile & Run Live to apply.`;
      announce?.(aiStatus.textContent);
    } finally {
      visBtn.disabled = false;
    }
  });
  const uploadPlateBtn = doc.createElement("button");
  uploadPlateBtn.type = "button";
  uploadPlateBtn.id = "wizard-upload-backdrop-btn";
  uploadPlateBtn.className = "action-btn";
  uploadPlateBtn.textContent = "Upload Backdrop Photo";
  uploadPlateBtn.addEventListener("click", () => {
    app?.openPhotoCapture?.({
      title: `Upload Backdrop — ${scene.room?.name || "Room"}`,
      defaultSquare: false,
      assetKind: "plate",
      onSelected: (url) => {
        if (!url) return;
        const activeRoomName = scene.room?.name || "The Room";
        const snippet = `\nThe backdrop of ${activeRoomName} is "${url}".\n`;
        const nextVal = `${specEditor.getValue()}${snippet}`;
        specEditor.setValue(nextVal);
        wizardState.specDraft = nextVal;
        aiStatus.className = "wizard-status-ok";
        aiStatus.textContent = url.startsWith("./") || url.startsWith("https://")
          ? "Staged backdrop declaration in editor. Compile & Run Live to apply."
          : "Photo captured locally. Sign in with a hosted site slug to upload custom room plates.";
        announce?.(aiStatus.textContent);
      },
    });
  });

  visActions.append(visModelSelect, visBtn, uploadPlateBtn);

  const draftField = doc.createElement("div");
  draftField.className = "field-group";
  const draftLabel = doc.createElement("label");
  draftLabel.htmlFor = "wizard-ai-draft-prompt";
  draftLabel.textContent = "Draft #lang lsl Spec (untrusted editor buffer)";
  const draftInput = doc.createElement("input");
  draftInput.id = "wizard-ai-draft-prompt";
  draftInput.type = "text";
  draftInput.value = wizardState.aiDraftPrompt || "";
  draftInput.placeholder = "Describe rooms, items, or rules to draft...";
  draftInput.addEventListener("input", () => {
    wizardState.aiDraftPrompt = draftInput.value;
  });
  draftField.append(draftLabel, draftInput);

  const draftActions = doc.createElement("div");
  draftActions.className = "source-actions";
  const draftProviderSelect = doc.createElement("select");
  draftProviderSelect.id = "wizard-ai-draft-provider";
  draftProviderSelect.setAttribute("aria-label", "AI draft provider");
  for (const [val, label] of [
    ["gemini", "Gemini (gemini-4-hydrogen)"],
    ["openrouter", "OpenRouter (claude-3.5-sonnet)"],
  ]) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = label;
    draftProviderSelect.append(opt);
  }
  const draftBtn = doc.createElement("button");
  draftBtn.type = "button";
  draftBtn.id = "wizard-ai-generate-draft-btn";
  draftBtn.className = "action-btn";
  draftBtn.textContent = "Generate LSL Draft";
  draftBtn.addEventListener("click", async () => {
    const prompt = draftInput.value.trim();
    if (!prompt) {
      aiStatus.className = "dialog-error";
      aiStatus.textContent = "Enter a draft prompt first.";
      return;
    }
    const authState = app?.getAuthController?.()?.getState?.();
    const siteSlug = String(authState?.publish?.slug || "").trim().toLowerCase();
    draftBtn.disabled = true;
    aiStatus.className = "hint-text";
    aiStatus.textContent = "Generating untrusted #lang lsl draft...";
    try {
      const res = await generateAiDraft({
        siteSlug,
        provider: draftProviderSelect.value,
        mode: "lsl",
        prompt,
      });
      if (!res.ok || !res.json?.content) {
        aiStatus.className = "dialog-error";
        aiStatus.textContent = res.error || "Draft generation failed.";
        return;
      }
      const nextDraft = res.json.content;
      specEditor.setValue(nextDraft);
      wizardState.specDraft = nextDraft;
      aiStatus.className = "wizard-status-ok";
      aiStatus.textContent = "Loaded AI draft into editor buffer. Review and click Compile & Run Live.";
      announce?.(aiStatus.textContent);
    } finally {
      draftBtn.disabled = false;
    }
  });
  draftActions.append(draftProviderSelect, draftBtn);

  aiBody.append(visField, visActions, draftField, draftActions, aiStatus);

  const roomThings = Array.isArray(scene.things) ? scene.things : [];
  const roomPosters = roomThings.filter((t) => Boolean(t?.properties?.poster || t?.props?.poster));
  const posterCandidates =
    roomPosters.length > 0
      ? roomPosters
      : allThings.filter((t) => Boolean(t?.properties?.poster || t?.props?.poster));
  if (posterCandidates.length > 0) {
    const posterSection = doc.createElement("div");
    posterSection.className = "field-group";
    const posterLbl = doc.createElement("label");
    posterLbl.textContent = "Room Posters & Signage (Upload Photo or AI Regenerate)";
    const posterRow = doc.createElement("div");
    posterRow.className = "source-actions";
    for (const pt of posterCandidates) {
      const pBtn = doc.createElement("button");
      pBtn.type = "button";
      pBtn.className = "action-btn";
      pBtn.textContent = `Change ${pt.name}`;
      pBtn.addEventListener("click", () => {
        app?.openPosterCustomizer?.(pt);
      });
      posterRow.append(pBtn);
    }
    posterSection.append(posterLbl, posterRow);
    aiBody.append(posterSection);
  }
  aiDrawer.append(aiBody);

  const splashSettingsBox = doc.createElement("div");
  splashSettingsBox.className = "field-group wizard-splash-settings";
  const splashSectionTitle = doc.createElement("label");
  splashSectionTitle.htmlFor = "wizard-splash-target";
  splashSectionTitle.textContent = "World Splash Settings (target entity/slug or /route)";

  const splashRow = doc.createElement("div");
  splashRow.className = "source-actions wizard-splash-row";

  const activeSplash = scene?.splash || blueprint?.splash || null;
  const splashTargetInput = doc.createElement("input");
  splashTargetInput.id = "wizard-splash-target";
  splashTargetInput.type = "text";
  splashTargetInput.setAttribute("list", "wizard-splash-suggestions");
  splashTargetInput.placeholder = 'e.g. "welcome-splash" or "/about"';
  splashTargetInput.value = wizardState.splashTargetDraft ?? activeSplash?.target ?? "";
  splashTargetInput.addEventListener("input", () => {
    wizardState.splashTargetDraft = splashTargetInput.value;
  });

  const splashDatalist = doc.createElement("datalist");
  splashDatalist.id = "wizard-splash-suggestions";
  for (const r of blueprint.routes || []) {
    if (r?.route) {
      const opt = doc.createElement("option");
      opt.value = r.route;
      splashDatalist.append(opt);
    }
  }
  for (const t of allThings) {
    const slug = t?.properties?.slug;
    if (slug) {
      const opt = doc.createElement("option");
      opt.value = String(slug);
      splashDatalist.append(opt);
    }
  }

  const splashModeSelect = doc.createElement("select");
  splashModeSelect.id = "wizard-splash-mode";
  splashModeSelect.setAttribute("aria-label", "Splash display mode");
  const curSplashMode = wizardState.splashModeDraft ?? activeSplash?.mode ?? "once";
  for (const [mVal, mLabel] of [
    ["once", "Mode: once (first visit)"],
    ["always", "Mode: always (every entry)"],
    ["guest", "Mode: guest (unauthenticated only)"],
  ]) {
    const opt = doc.createElement("option");
    opt.value = mVal;
    opt.textContent = mLabel;
    if (mVal === curSplashMode) opt.selected = true;
    splashModeSelect.append(opt);
  }
  splashModeSelect.addEventListener("change", () => {
    wizardState.splashModeDraft = splashModeSelect.value;
  });

  const applySplashBtn = doc.createElement("button");
  applySplashBtn.type = "button";
  applySplashBtn.id = "wizard-apply-splash-btn";
  applySplashBtn.className = "action-btn";
  applySplashBtn.textContent = "Apply Splash";
  applySplashBtn.addEventListener("click", async () => {
    const nextTarget = splashTargetInput.value.trim();
    const nextMode = splashModeSelect.value || "once";
    const nextSource = upsertWorldSplashInLslSource(specEditor.getValue(), nextTarget, nextMode);
    specEditor.setValue(nextSource);
    wizardState.specDraft = nextSource;
    wizardState.splashTargetDraft = nextTarget;
    wizardState.splashModeDraft = nextMode;
    if (!isServer && typeof app?.loadCustomWorld === "function") {
      await compileSpec();
    } else {
      wizardState.compileStatusOk = true;
      wizardState.compileStatusText = "Updated Splash declaration in source buffer.";
      renderWizardView(ctx);
    }
  });

  const previewSplashBtn = doc.createElement("button");
  previewSplashBtn.type = "button";
  previewSplashBtn.id = "wizard-preview-splash-btn";
  previewSplashBtn.className = "action-btn";
  previewSplashBtn.textContent = "Preview Splash";
  previewSplashBtn.disabled = typeof app?.showSplash !== "function";
  previewSplashBtn.addEventListener("click", () => {
    app?.showSplash?.({ force: true });
  });

  splashRow.append(
    splashTargetInput,
    splashDatalist,
    splashModeSelect,
    applySplashBtn,
    previewSplashBtn,
  );
  splashSettingsBox.append(splashSectionTitle, splashRow);

  editorCol.append(motifRow, splashSettingsBox, aiDrawer, specLabel, specEditor.el, studioActions, compileStatusEl, diagList);

  const previewCol = doc.createElement("div");
  previewCol.className = "studio-preview-col";

  const tabBar = doc.createElement("div");
  tabBar.className = "studio-preview-tabs";
  for (const [tabId, tabLabel] of [
    ["routes", `Routes (${(blueprint.routes || []).length})`],
    ["models", `Models (${(blueprint.models || []).length})`],
    ["rules", `Rules (${(blueprint.rules || []).length})`],
  ]) {
    const tBtn = doc.createElement("button");
    tBtn.type = "button";
    tBtn.className = "action-btn mode-btn";
    tBtn.setAttribute("aria-pressed", String(wizardState.studioTab === tabId));
    tBtn.textContent = tabLabel;
    tBtn.addEventListener("click", () => {
      wizardState.studioTab = tabId;
      renderWizardView(ctx);
    });
    tabBar.append(tBtn);
  }

  const tabBody = doc.createElement("div");
  tabBody.className = "blueprint-box studio-preview-body";
  const tabList = doc.createElement("ul");
  tabList.className = "blueprint-list";
  if (wizardState.studioTab === "models") {
    for (const m of blueprint.models || []) {
      const li = doc.createElement("li");
      const cols = Array.isArray(m.properties)
        ? m.properties.map((p) => `${p.name}:${p.type}`).join(", ")
        : "";
      li.textContent = `${m.name} -> lsl_${m.name}s (${cols || "base"})`;
      tabList.append(li);
    }
  } else if (wizardState.studioTab === "rules") {
    for (const rule of blueprint.rules || []) {
      const li = doc.createElement("li");
      li.textContent = `[${rule.phase}] ${rule.verb || "*"} ${formatRuleSexpr(rule.targetSpec)} -> ${formatRuleSexpr(rule.effect)}`;
      tabList.append(li);
    }
  } else {
    for (const r of blueprint.routes || []) {
      const li = doc.createElement("li");
      li.textContent = `GET ${r.route || "/"} -> ${r.name || r.id}${r.backdrop ? ` [${r.backdrop}]` : ""}`;
      tabList.append(li);
    }
  }
  tabBody.append(tabList);
  previewCol.append(tabBar, tabBody);

  studioGrid.append(editorCol, previewCol);
  studioPanel.append(studioGrid);
  blocks.push(studioPanel);

  // 2. Live CRUD Forms (Create + Edit/Delete)
  const editorGrid = doc.createElement("div");
  editorGrid.className = "wizard-editor-grid";

  const createPanel = doc.createElement("section");
  createPanel.className = "panel";
  createPanel.setAttribute("aria-labelledby", "wizard-create-heading");
  const createH3 = doc.createElement("h3");
  createH3.id = "wizard-create-heading";
  createH3.textContent = "Create Record";
  createPanel.append(createH3);

  const createForm = doc.createElement("form");
  createForm.id = "wizard-create-form";
  createForm.className = "wizard-form";

  const kindGroup = doc.createElement("div");
  kindGroup.className = "field-group";
  const kindLabel = doc.createElement("label");
  kindLabel.htmlFor = "wizard-create-kind";
  kindLabel.textContent = "Record kind";
  const kindSelect = doc.createElement("select");
  kindSelect.id = "wizard-create-kind";
  for (const k of createKinds) {
    const opt = doc.createElement("option");
    opt.value = k.name;
    opt.textContent = k.name;
    if (k.name === wizardState.createKind) {
      opt.selected = true;
    }
    kindSelect.append(opt);
  }
  kindSelect.addEventListener("change", () => {
    wizardState.createKind = kindSelect.value;
    wizardState.createPrefill = null;
    renderWizardView(ctx);
  });
  kindGroup.append(kindLabel, kindSelect);
  createForm.append(kindGroup);

  const activeKindDef =
    createKinds.find((k) => k.name === wizardState.createKind) || createKinds[0];
  const activeKindProps = Array.isArray(activeKindDef?.properties)
    ? activeKindDef.properties
    : [];
  const hasNameProp = activeKindProps.some((p) => p.name === "name");

  const prefill = wizardState.createPrefill || {};
  let createNameInput = null;
  if (!hasNameProp) {
    const nGroup = doc.createElement("div");
    nGroup.className = "field-group";
    const nLabel = doc.createElement("label");
    nLabel.htmlFor = "wizard-create-name";
    nLabel.textContent = "Record name";
    createNameInput = doc.createElement("input");
    createNameInput.id = "wizard-create-name";
    createNameInput.type = "text";
    createNameInput.placeholder = `New ${wizardState.createKind}`;
    if (prefill.title) createNameInput.value = prefill.title;
    nGroup.append(nLabel, createNameInput);
    createForm.append(nGroup);
  }

  const dGroup = doc.createElement("div");
  dGroup.className = "field-group";
  const dLabel = doc.createElement("label");
  dLabel.htmlFor = "wizard-create-description";
  dLabel.textContent = "Description";
  const createDescInput = doc.createElement("input");
  createDescInput.id = "wizard-create-description";
  createDescInput.type = "text";
  createDescInput.placeholder = "Optional description";
  dGroup.append(dLabel, createDescInput);
  createForm.append(dGroup);

  const createPropInputs = [];
  for (const propDef of activeKindProps) {
    const preVal = prefill[propDef.name];
    const defVal =
      preVal !== undefined
        ? preVal
        : propDef.default !== undefined
          ? propDef.default
          : propDef.type === "number"
            ? 0
            : propDef.type === "boolean"
              ? false
              : "";
    const { wrapper, input } = buildPropFieldInput(doc, "wizard-create", propDef, defVal);
    createPropInputs.push(input);
    createForm.append(wrapper);
  }

  const createVerb =
    activeKindDef?.primaryVerb ||
    resolveCreateVerbForKind(worldId, wizardState.createKind, blueprint);
  const targetRoomId =
    activeKindDef?.defaultRoomId ||
    defaultTargetRoomForKind(wizardState.createKind, scene, blueprint);
  const targetRoomInfo = roomMap.get(targetRoomId) || {
    route: scene.room?.route || "/",
  };
  const routeHint = doc.createElement("p");
  routeHint.className = "hint-text";
  routeHint.textContent = `Creates in target route (${targetRoomInfo.route || "/"}) using verb '${createVerb}'.`;
  createForm.append(routeHint);

  const createSubmit = doc.createElement("button");
  createSubmit.type = "submit";
  createSubmit.id = "wizard-create-submit-btn";
  createSubmit.className = "action-btn primary-btn";
  createSubmit.textContent =
    createVerb === "order"
      ? `Order ${wizardState.createKind}`
      : `Create ${wizardState.createKind}`;
  createForm.append(createSubmit);

  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const parsed = readPropInputs(createPropInputs);
    if (parsed.error) {
      wizardState.statusText = parsed.error;
      wizardState.statusOk = false;
      wizardState.statusCode = 422;
      renderWizardView(ctx);
      announce(parsed.error);
      return;
    }
    const payload = { ...parsed.payload };
    if (createNameInput && createNameInput.value.trim()) {
      payload.name = createNameInput.value.trim();
    } else if (!payload.name && typeof payload.title === "string" && payload.title.trim()) {
      payload.name = payload.title.trim();
    } else if (!payload.name && typeof payload.item === "string" && payload.item.trim()) {
      payload.name = payload.item.trim();
    } else if (!payload.name && typeof payload.role === "string" && payload.role.trim()) {
      payload.name = payload.role.trim();
    } else if (!payload.name && typeof payload.milestone === "string" && payload.milestone.trim()) {
      payload.name = payload.milestone.trim();
    }
    if (!payload.slug && (payload.title || payload.name) && activeKindProps.some((p) => p.name === "slug")) {
      const derived = slugifyText(payload.title || payload.name);
      if (derived) payload.slug = derived;
    }
    if (createDescInput.value.trim()) {
      payload.description = createDescInput.value.trim();
    }

    if (
      createVerb === "create" &&
      targetRoomId &&
      targetRoomId !== scene.room?.id
    ) {
      const tRes = await app.runAction("travel", targetRoomId, null, {}, `TRAVEL ${targetRoomId}`);
      if (!tRes?.ok) {
        wizardState.statusText = tRes?.messages?.[0] || "Cannot enter target route to create.";
        wizardState.statusOk = false;
        wizardState.statusCode = tRes?.status ?? 401;
        renderWizardView(ctx);
        announce(wizardState.statusText);
        return;
      }
    }

    const res = await app.runAction(
      createVerb,
      wizardState.createKind,
      null,
      payload,
      `[${createVerb.toUpperCase()}] ${wizardState.createKind}`,
    );
    wizardState.statusText = res?.messages?.[0] || "Action completed.";
    wizardState.statusOk = Boolean(res?.ok);
    wizardState.statusCode = res?.status ?? 200;
    const createdDiff = Array.isArray(res?.diffs)
      ? res.diffs.find((d) => d?.type === "create" && d.id)
      : null;
    if (createdDiff) {
      wizardState.editThingId = createdDiff.id;
      wizardState.createPrefill = null;
    }
    renderWizardView(ctx);
    announce(wizardState.statusText);
  });

  createPanel.append(createForm);
  editorGrid.append(createPanel);

  // Edit / Delete Panel
  const editPanel = doc.createElement("section");
  editPanel.className = "panel";
  editPanel.setAttribute("aria-labelledby", "wizard-edit-heading");
  const editH3 = doc.createElement("h3");
  editH3.id = "wizard-edit-heading";
  editH3.textContent = "Edit or Delete Record";
  editPanel.append(editH3);

  const editForm = doc.createElement("form");
  editForm.id = "wizard-edit-form";
  editForm.className = "wizard-form";

  const selectGroup = doc.createElement("div");
  selectGroup.className = "field-group";
  const selectLabel = doc.createElement("label");
  selectLabel.htmlFor = "wizard-edit-select";
  selectLabel.textContent = "Select record";
  const editSelect = doc.createElement("select");
  editSelect.id = "wizard-edit-select";
  for (const thing of allThings) {
    const opt = doc.createElement("option");
    opt.value = thing.id;
    const locText = thing.roomId || (thing.ownerId ? `owner:${thing.ownerId}` : "world");
    opt.textContent = `${thing.name} (${thing.kind} · ${locText})`;
    if (thing.id === wizardState.editThingId) {
      opt.selected = true;
    }
    editSelect.append(opt);
  }
  editSelect.addEventListener("change", () => {
    wizardState.editThingId = editSelect.value;
    renderWizardView(ctx);
  });
  selectGroup.append(selectLabel, editSelect);
  editForm.append(selectGroup);

  const selectedThing = allThings.find((t) => t.id === wizardState.editThingId) || null;
  if (selectedThing) {
    const kindDef = scene.kinds?.[selectedThing.kind];
    const kindProps = Array.isArray(kindDef?.properties) ? kindDef.properties : [];
    const hasEditNameProp = kindProps.some((p) => p.name === "name");

    let editNameInput = null;
    if (!hasEditNameProp) {
      const enGroup = doc.createElement("div");
      enGroup.className = "field-group";
      const enLabel = doc.createElement("label");
      enLabel.htmlFor = "wizard-edit-name";
      enLabel.textContent = "Record name";
      editNameInput = doc.createElement("input");
      editNameInput.id = "wizard-edit-name";
      editNameInput.type = "text";
      editNameInput.value = selectedThing.name || "";
      enGroup.append(enLabel, editNameInput);
      editForm.append(enGroup);
    }

    const edGroup = doc.createElement("div");
    edGroup.className = "field-group";
    const edLabel = doc.createElement("label");
    edLabel.htmlFor = "wizard-edit-description";
    edLabel.textContent = "Description";
    const editDescInput = doc.createElement("input");
    editDescInput.id = "wizard-edit-description";
    editDescInput.type = "text";
    editDescInput.value = selectedThing.description || "";
    edGroup.append(edLabel, editDescInput);
    editForm.append(edGroup);

    const roomGroup = doc.createElement("div");
    roomGroup.className = "field-group";
    const roomLabel = doc.createElement("label");
    roomLabel.htmlFor = "wizard-edit-room";
    roomLabel.textContent = "Route / Room";
    const roomSelect = doc.createElement("select");
    roomSelect.id = "wizard-edit-room";
    if (!selectedThing.roomId) {
      const invOpt = doc.createElement("option");
      invOpt.value = "";
      invOpt.textContent = "In Player Inventory (keep)";
      invOpt.selected = true;
      roomSelect.append(invOpt);
    }
    const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
    for (const r of rooms) {
      const opt = doc.createElement("option");
      opt.value = r.id;
      opt.textContent = `${r.name} (${r.route})`;
      if (selectedThing.roomId === r.id) {
        opt.selected = true;
      }
      roomSelect.append(opt);
    }
    roomGroup.append(roomLabel, roomSelect);
    editForm.append(roomGroup);

    const portWrap = doc.createElement("div");
    portWrap.className = "field-checkbox";
    const portInput = doc.createElement("input");
    portInput.id = "wizard-edit-portable";
    portInput.type = "checkbox";
    portInput.checked = Boolean(selectedThing.portable);
    const portLabel = doc.createElement("label");
    portLabel.htmlFor = "wizard-edit-portable";
    portLabel.textContent = "Portable";
    portWrap.append(portInput, portLabel);
    editForm.append(portWrap);

    const editPropInputs = [];
    for (const propDef of kindProps) {
      const curVal = selectedThing.properties?.[propDef.name];
      const { wrapper, input } = buildPropFieldInput(doc, "wizard-edit", propDef, curVal);
      editPropInputs.push(input);
      editForm.append(wrapper);
    }

    const editActions = doc.createElement("div");
    editActions.className = "wizard-edit-actions";

    const saveBtn = doc.createElement("button");
    saveBtn.type = "submit";
    saveBtn.id = "wizard-save-btn";
    saveBtn.className = "action-btn primary-btn";
    saveBtn.textContent = "Save Changes";

    const deleteBtn = doc.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.id = "wizard-delete-btn";
    deleteBtn.className = "action-btn danger-btn";
    deleteBtn.textContent = "Delete Record";

    deleteBtn.addEventListener("click", async () => {
      const curScene = app?.getScene?.();
      const needsRoomTravel =
        selectedThing.roomId &&
        selectedThing.roomId !== curScene?.room?.id &&
        selectedThing.ownerId !== "player";

      if (needsRoomTravel) {
        const travelRes = await app.runAction(
          "travel",
          selectedThing.roomId,
          null,
          {},
          `TRAVEL ${selectedThing.roomId}`,
        );
        if (!travelRes?.ok) {
          wizardState.statusText = travelRes?.messages?.[0] || "Cannot enter target room to delete.";
          wizardState.statusOk = false;
          wizardState.statusCode = travelRes?.status ?? 401;
          renderWizardView(ctx);
          announce(wizardState.statusText);
          return;
        }
      }

      const delRes = await app.runAction(
        "delete",
        selectedThing.id,
        null,
        {},
        `DELETE ${selectedThing.name}`,
      );
      wizardState.statusText = delRes?.messages?.[0] || "Delete processed.";
      wizardState.statusOk = Boolean(delRes?.ok);
      wizardState.statusCode = delRes?.status ?? 200;
      renderWizardView(ctx);
      announce(wizardState.statusText);
    });

    editActions.append(saveBtn, deleteBtn);
    editForm.append(editActions);

    editForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const parsed = readPropInputs(editPropInputs);
      if (parsed.error) {
        wizardState.statusText = parsed.error;
        wizardState.statusOk = false;
        wizardState.statusCode = 422;
        renderWizardView(ctx);
        announce(parsed.error);
        return;
      }
      const payload = {
        ...parsed.payload,
        description: String(editDescInput.value ?? ""),
        portable: Boolean(portInput.checked),
      };
      if (editNameInput && editNameInput.value.trim()) {
        payload.name = editNameInput.value.trim();
      }
      if (roomSelect.value && roomSelect.value !== (selectedThing.roomId || "")) {
        payload.roomId = roomSelect.value;
      }
      const res = await app.runAction(
        "update",
        selectedThing.id,
        null,
        payload,
        `UPDATE ${selectedThing.name}`,
      );
      wizardState.statusText = res?.messages?.[0] || "Updated record.";
      wizardState.statusOk = Boolean(res?.ok);
      wizardState.statusCode = res?.status ?? 200;
      renderWizardView(ctx);
      announce(wizardState.statusText);
    });
  }

  editPanel.append(editForm);
  editorGrid.append(editPanel);
  blocks.push(editorGrid);

  // 3. Site Blueprint Inspector & .lsl Source Export
  const bpPanel = doc.createElement("section");
  bpPanel.className = "panel wizard-blueprint";
  bpPanel.setAttribute("aria-labelledby", "wizard-blueprint-heading");

  const bpBar = doc.createElement("div");
  bpBar.className = "section-bar";
  const bpH3 = doc.createElement("h3");
  bpH3.id = "wizard-blueprint-heading";
  bpH3.textContent = "Site Blueprint & Generated Schema";
  const bpPill = doc.createElement("span");
  bpPill.className = "route-pill";
  bpPill.textContent = `${(blueprint.models || []).length} models · ${(blueprint.routes || []).length} routes · ${(blueprint.rules || []).length} rules`;
  bpBar.append(bpH3, bpPill);
  bpPanel.append(bpBar);

  const crosswalkGrid = doc.createElement("div");
  crosswalkGrid.className = "blueprint-crosswalk";

  const modelsCard = doc.createElement("div");
  modelsCard.className = "blueprint-box";
  const mTitle = doc.createElement("h4");
  mTitle.textContent = "Models -> SQLite Tables";
  modelsCard.append(mTitle);
  const mList = doc.createElement("ul");
  mList.className = "blueprint-list";
  for (const m of blueprint.models || []) {
    const li = doc.createElement("li");
    const cols = Array.isArray(m.properties)
      ? m.properties.map((p) => `${p.name}:${p.type}`).join(", ")
      : "";
    li.textContent = `${m.name} -> lsl_${m.name}s (${cols || "base fields"})`;
    mList.append(li);
  }
  modelsCard.append(mList);
  crosswalkGrid.append(modelsCard);

  const routesCard = doc.createElement("div");
  routesCard.className = "blueprint-box";
  const rTitle = doc.createElement("h4");
  rTitle.textContent = "Rooms -> HTTP Routes";
  routesCard.append(rTitle);
  const rList = doc.createElement("ul");
  rList.className = "blueprint-list";
  for (const r of blueprint.routes || []) {
    const li = doc.createElement("li");
    li.textContent = `GET ${r.route || "/"} -> ${r.name || r.id}`;
    rList.append(li);
  }
  routesCard.append(rList);
  crosswalkGrid.append(routesCard);

  const rulesCard = doc.createElement("div");
  rulesCard.className = "blueprint-box";
  const ruTitle = doc.createElement("h4");
  ruTitle.textContent = "Rules -> Auth & Middleware";
  rulesCard.append(ruTitle);
  const rulesArr = Array.isArray(blueprint.rules) ? blueprint.rules : [];
  if (rulesArr.length === 0) {
    const emptyRules = doc.createElement("p");
    emptyRules.className = "hint-text";
    emptyRules.textContent = isServer
      ? "Rulebook introspection requires /api/blueprint or Local ES6 bundle mode."
      : "No custom rules declared.";
    rulesCard.append(emptyRules);
  } else {
    const ruList = doc.createElement("ul");
    ruList.className = "blueprint-list";
    for (const rule of rulesArr) {
      const li = doc.createElement("li");
      li.textContent = `[${rule.phase}] ${rule.verb || "*"} ${formatRuleSexpr(rule.targetSpec)} -> ${formatRuleSexpr(rule.effect)}`;
      ruList.append(li);
    }
    rulesCard.append(ruList);
  }
  crosswalkGrid.append(rulesCard);

  const relsCard = doc.createElement("div");
  relsCard.className = "blueprint-box";
  const relTitle = doc.createElement("h4");
  relTitle.textContent = "Relations";
  relsCard.append(relTitle);
  const relsArr = Array.isArray(blueprint.relations) ? blueprint.relations : [];
  if (relsArr.length === 0) {
    const emptyRels = doc.createElement("p");
    emptyRels.className = "hint-text";
    emptyRels.textContent = "No relations declared.";
    relsCard.append(emptyRels);
  } else {
    const relList = doc.createElement("ul");
    relList.className = "blueprint-list";
    for (const rel of relsArr) {
      const li = doc.createElement("li");
      li.textContent = `${rel.name}: ${rel.fromKind} -> ${rel.toKind} (${rel.cardinality})`;
      relList.append(li);
    }
    relsCard.append(relList);
  }
  crosswalkGrid.append(relsCard);
  bpPanel.append(crosswalkGrid);

  const sourceWrap = doc.createElement("div");
  sourceWrap.className = "lsl-source-wrap";
  const sourceHead = doc.createElement("div");
  sourceHead.className = "section-bar";
  const sourceTitle = doc.createElement("h4");
  sourceTitle.textContent = `${worldId}.lsl Source`;

  const sourceActions = doc.createElement("div");
  sourceActions.className = "source-actions";
  const hasSource = typeof blueprint.lslSource === "string" && blueprint.lslSource.trim().length > 0;

  const copyBtn = doc.createElement("button");
  copyBtn.type = "button";
  copyBtn.id = "wizard-copy-lsl-btn";
  copyBtn.className = "action-btn";
  copyBtn.textContent = "Copy .lsl";
  copyBtn.disabled = !hasSource;
  copyBtn.addEventListener("click", async () => {
    if (!hasSource) return;
    try {
      await globalThis.navigator?.clipboard?.writeText(blueprint.lslSource);
      wizardState.sourceStatusText = `Copied ${worldId}.lsl to clipboard.`;
    } catch {
      wizardState.sourceStatusText = "Clipboard unavailable in this environment.";
    }
    renderWizardView(ctx);
    announce(wizardState.sourceStatusText);
  });

  const downloadBtn = doc.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.id = "wizard-download-lsl-btn";
  downloadBtn.className = "action-btn primary-btn";
  downloadBtn.textContent = `Download ${worldId}.lsl`;
  downloadBtn.disabled = !hasSource;
  downloadBtn.addEventListener("click", () => {
    if (!hasSource) return;
    const blob = new Blob([blueprint.lslSource], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement("a");
    a.href = url;
    a.download = `${worldId}.lsl`;
    doc.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    wizardState.sourceStatusText = `Downloaded ${worldId}.lsl.`;
    renderWizardView(ctx);
    announce(wizardState.sourceStatusText);
  });

  sourceActions.append(copyBtn, downloadBtn);
  sourceHead.append(sourceTitle, sourceActions);

  const pre = hasSource
    ? renderHighlightedLslPre(doc, blueprint.lslSource, tokenizeFn, {
        id: "lsl-source-preview",
        className: "lsl-source-preview lsl-highlighted-pre",
      })
    : (() => {
        const plain = doc.createElement("pre");
        plain.id = "lsl-source-preview";
        plain.className = "lsl-source-preview";
        const code = doc.createElement("code");
        code.textContent =
          "Raw .lsl source export is available in Local ES6 bundle mode (the native server executes the compiled world directly).";
        plain.append(code);
        return plain;
      })();

  const srcStatus = doc.createElement("p");
  srcStatus.className = "hint-text";
  srcStatus.textContent = wizardState.sourceStatusText;

  sourceWrap.append(sourceHead, pre, srcStatus);
  bpPanel.append(sourceWrap);
  blocks.push(bpPanel);

  // 4. AI / MCP Access Panel
  const mcpPanel = doc.createElement("section");
  mcpPanel.id = "wizard-mcp-panel";
  mcpPanel.className = "panel wizard-mcp-panel";
  mcpPanel.setAttribute("aria-labelledby", "wizard-mcp-heading");

  const mcpBar = doc.createElement("div");
  mcpBar.className = "section-bar";
  const mcpH3 = doc.createElement("h3");
  mcpH3.id = "wizard-mcp-heading";
  mcpH3.textContent = "AI / MCP Access (JSON-RPC 2.0 & Stdio)";
  const mcpPill = doc.createElement("span");
  mcpPill.className = "route-pill";
  mcpPill.textContent = "MCP 2024-11-05";
  mcpBar.append(mcpH3, mcpPill);

  const mcpDesc = doc.createElement("p");
  mcpDesc.className = "hint-text";
  mcpDesc.textContent =
    "Connect AI assistants over HTTP/JSON-RPC 2.0 (/api/mcp and /u/<handle>/<slug>/mcp) or local stdio (mise run mcp-stdio).";

  const originUrl =
    typeof globalThis.location?.origin === "string" &&
    globalThis.location.origin.startsWith("http")
      ? globalThis.location.origin
      : "https://lsl.updraft.work";
  const mainMcpUrl = `${originUrl}/api/mcp`;
  const authState = app?.getAuthController?.()?.getState?.();
  const activeHandle = authState?.user?.handle || "<handle>";
  const activeSlug = authState?.publish?.slug || "<slug>";
  const siteMcpUrl = `${originUrl}/u/${encodeURIComponent(activeHandle)}/${encodeURIComponent(activeSlug)}/mcp`;

  const mcpConfigSample = JSON.stringify(
    {
      mcpServers: {
        "leisure-suit-laravel": {
          command: "node",
          args: ["scripts/mcp_stdio_server.mjs", "--url", mainMcpUrl],
          env: { LSL_MCP_TOKEN: "<paste-lsl_mcp_token>" },
        },
        "my-generated-site": {
          command: "node",
          args: ["scripts/mcp_stdio_server.mjs", "--url", siteMcpUrl],
          env: { LSL_MCP_TOKEN: "<paste-lsl_mcp_token>" },
        },
      },
    },
    null,
    2,
  );

  const mcpCode = doc.createElement("pre");
  mcpCode.id = "wizard-mcp-config";
  mcpCode.className = "lsl-source-preview";
  const mcpCodeInner = doc.createElement("code");
  mcpCodeInner.textContent = mcpConfigSample;
  mcpCode.append(mcpCodeInner);

  const mcpSlot = doc.createElement("div");
  mcpSlot.id = "wizard-mcp-tokens-slot";
  mcpSlot.className = "mcp-tokens-slot";

  mcpPanel.append(mcpBar, mcpDesc, mcpCode, mcpSlot);
  blocks.push(mcpPanel);

  const editorHadFocus = doc.activeElement === specEditor?.textarea;
  const selStart = editorHadFocus ? specEditor.textarea.selectionStart : null;
  const selEnd = editorHadFocus ? specEditor.textarea.selectionEnd : null;
  wizardView.replaceChildren(...blocks);
  if (editorHadFocus && specEditor?.textarea) {
    specEditor.textarea.focus?.({ preventScroll: true });
    if (typeof selStart === "number" && typeof selEnd === "number") {
      specEditor.textarea.setSelectionRange?.(selStart, selEnd);
    }
  }

  const wizardRenderHook =
    typeof onWizardRender === "function" ? onWizardRender : app?.onWizardRender;
  if (typeof wizardRenderHook === "function") {
    wizardRenderHook(publishSlot, { worldId, scene, blueprint, mcpSlot });
  }
}
