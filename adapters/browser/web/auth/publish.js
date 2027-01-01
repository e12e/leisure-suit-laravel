/**
 * Wizard Edge Site Publishing & Loader Actions.
 */

import { isSafeHttpUrl } from "../modes/helpers.js";
import { fetchSameOriginJson } from "../transport.js";
import { compileStaticBundle } from "../static-bundle.js";
import { buildFallbackDesignHtml } from "../computer-ui.js";
import {
  SLUG_RE,
  buildFallbackNoticeChildren,
  buildPublicSiteRelativeUrl,
} from "./webauthn.js";
import {
  commitSourcePackToGithub,
  consumePasswordInputValue,
  deploySite,
  exportStaticArchive,
  listDeployments,
  performStepUp,
} from "./vault.js";
import { loadSiteSyncMeta, saveSiteSyncMeta } from "../storage.js";

const LSL_PAGES_REUSABLE_REF =
  "e12e/leisure-suit-laravel/.github/workflows/lsl-pages.yml@0c64cb569078d38dc25dc1ae5c35f045a7436f14fb7afcfbc71f184452826055";

export function buildSourcePackPagesWorkflowYaml({ target = "web", interactive = false } = {}) {
  const safeTarget = target === "game" ? "game" : "web";
  const interactiveLine = safeTarget === "web" && interactive ? "\n      interactive: true" : "";
  return `name: Deploy LSL Site to GitHub Pages

on:
  push:
    branches: [main, gh-pages]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages-\${{ github.ref }}
  cancel-in-progress: false

jobs:
  pages:
    uses: ${LSL_PAGES_REUSABLE_REF}
    with:
      world_file: 'world.lsl'
      target: '${safeTarget}'${interactiveLine}
`;
}

export function buildSourcePackFiles(bundle, opts = {}) {
  const sourceFiles = bundle?.files instanceof Map ? Object.fromEntries(bundle.files) : bundle?.files || {};
  const out = {};

  if (typeof sourceFiles["world.lsl"] === "string" && sourceFiles["world.lsl"].trim()) {
    out["world.lsl"] = sourceFiles["world.lsl"];
  } else if (typeof opts.lslSource === "string" && opts.lslSource.trim()) {
    out["world.lsl"] = opts.lslSource;
  } else {
    const safeTitle = String(opts.title || "LSL Site").replace(/"/g, "'");
    out["world.lsl"] = `#lang lsl\nTitle is "${safeTitle}".\n`;
  }

  if (typeof sourceFiles["snapshot.json"] === "string") {
    out["snapshot.json"] = sourceFiles["snapshot.json"];
  } else {
    out["snapshot.json"] = `${JSON.stringify(opts.snapshot || {}, null, 2)}\n`;
  }

  if (typeof sourceFiles["manifest.json"] === "string") {
    out["manifest.json"] = sourceFiles["manifest.json"];
  } else if (typeof sourceFiles["manifest.webmanifest"] === "string") {
    out["manifest.json"] = sourceFiles["manifest.webmanifest"];
  } else if (bundle?.manifest && typeof bundle.manifest === "object") {
    out["manifest.json"] = `${JSON.stringify(bundle.manifest, null, 2)}\n`;
  } else {
    out["manifest.json"] = `${JSON.stringify({ name: opts.title || "LSL Site", start_url: "./" }, null, 2)}\n`;
  }

  out[".github/workflows/pages.yml"] = buildSourcePackPagesWorkflowYaml({
    target: opts.deploySurface === "game" ? "game" : "web",
    interactive: Boolean(opts.interactive),
  });
  out[".nojekyll"] = "";

  if (typeof sourceFiles[".github/workflows/deploy-cloudflare.yml"] === "string") {
    out[".github/workflows/deploy-cloudflare.yml"] = sourceFiles[".github/workflows/deploy-cloudflare.yml"];
  }

  for (const [relPath, content] of Object.entries(sourceFiles)) {
    if (relPath.startsWith("assets/")) {
      out[relPath] = content;
    }
  }

  return out;
}

function isWebsiteStarterSchema(scene, blueprint) {
  const rawModels = Array.isArray(blueprint?.models)
    ? blueprint.models
    : Object.values(scene?.kinds || {});
  return rawModels.some((model) => {
    const props = Array.isArray(model?.properties) ? model.properties : [];
    return props.some((p) => p?.name === "nav-label" || p?.name === "nav-order" || p?.name === "price-note");
  });
}

function resolvePresentationOptions(publishState, scene, blueprint, snapshot = null) {
  const stateMeta = snapshot && typeof snapshot === "object" ? snapshot : {};
  const explicit =
    typeof publishState?.sitePresentation === "string" && publishState.sitePresentation.trim()
      ? publishState.sitePresentation.trim()
      : typeof stateMeta.sitePresentation === "string" && stateMeta.sitePresentation.trim()
        ? stateMeta.sitePresentation.trim()
        : "";
  const resolvedPresentation =
    explicit || (isWebsiteStarterSchema(scene, blueprint) ? "standard-web" : "");
  const fields = {};
  if (resolvedPresentation) fields.sitePresentation = resolvedPresentation;
  const themePreset = publishState?.themePreset || stateMeta.themePreset || scene?.design || blueprint?.design || "swiss-business";
  const brandAccent = publishState?.brandAccent || stateMeta.brandAccent || "";
  const contactEmail = publishState?.contactEmail || stateMeta.contactEmail || "";
  const ctaLabel = publishState?.ctaLabel || stateMeta.ctaLabel || "";
  const ctaUrl = publishState?.ctaUrl || stateMeta.ctaUrl || "";
  const copyrightName = publishState?.copyrightName || stateMeta.copyrightName || "";
  const customDomain = publishState?.customDomain || stateMeta.customDomain || "";
  const heroImageUrl = publishState?.heroImageUrl || stateMeta.heroImageUrl || "";
  const design = publishState?.design || stateMeta.design || scene?.design || blueprint?.design || "";
  const rawSurface =
    typeof publishState?.deploySurface === "string" && publishState.deploySurface.trim()
      ? publishState.deploySurface.trim().toLowerCase()
      : typeof stateMeta.deploySurface === "string" && stateMeta.deploySurface.trim()
        ? stateMeta.deploySurface.trim().toLowerCase()
        : typeof scene?.deploySurface === "string" && scene.deploySurface.trim()
          ? scene.deploySurface.trim().toLowerCase()
          : typeof blueprint?.deploySurface === "string" && blueprint.deploySurface.trim()
            ? blueprint.deploySurface.trim().toLowerCase()
            : "";
  const deploySurface =
    rawSurface === "web" || rawSurface === "game" || rawSurface === "hybrid"
      ? rawSurface
      : "";
  const customTemplateHtml =
    typeof publishState?.customTemplateHtml === "string"
      ? publishState.customTemplateHtml
      : typeof stateMeta.customTemplateHtml === "string"
        ? stateMeta.customTemplateHtml
        : typeof stateMeta.templates?.page === "string"
          ? stateMeta.templates.page
          : "";
  if (themePreset) fields.themePreset = String(themePreset).trim();
  if (brandAccent) fields.brandAccent = String(brandAccent).trim();
  if (contactEmail) fields.contactEmail = String(contactEmail).trim();
  if (ctaLabel) fields.ctaLabel = String(ctaLabel).trim();
  if (ctaUrl) fields.ctaUrl = String(ctaUrl).trim();
  if (copyrightName) fields.copyrightName = String(copyrightName).trim();
  if (customDomain) fields.customDomain = String(customDomain).trim();
  if (heroImageUrl) fields.heroImageUrl = String(heroImageUrl).trim();
  if (design) fields.design = String(design).trim();
  if (deploySurface) fields.deploySurface = deploySurface;
  if (customTemplateHtml.trim()) fields.customTemplateHtml = customTemplateHtml;
  return fields;
}

const STARTER_HERO_IMAGES = [
  ["", "Monogram Only (No Hero Photo)"],
  ["./assets/starters/studio-desk.webp", "Studio Desk (Swiss Business)"],
  ["./assets/starters/editorial-table.webp", "Editorial Table (Classic Editorial)"],
  ["./assets/starters/craft-workshop.webp", "Craft Workshop (Warm Craft)"],
  ["./assets/starters/minimal-office.webp", "Minimal Office (Minimal Studio)"],
];

function computeHexContrastRatio(fgHex, bgHex = "#ffffff") {
  const parseHex = (h) => {
    const clean = String(h || "").trim();
    const m = clean.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return null;
    const hex = m[1].length === 3 ? m[1].replace(/(.)/g, "$1$1") : m[1];
    return [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ];
  };
  const lum = (rgb) => {
    const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const a = parseHex(fgHex);
  const b = parseHex(bgHex);
  if (!a || !b) return null;
  const l1 = lum(a);
  const l2 = lum(b);
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  return Math.round(ratio * 100) / 100;
}

function createStaticArchiveButton(doc, app, publishState, currentWizardCtx) {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.id = "wizard-download-archive-btn";
  btn.className = "action-btn";
  const sceneInit = app?.getScene?.() || {};
  const bpInit = app?.getBlueprint?.() || {};
  const isClientSite =
    resolvePresentationOptions(publishState, sceneInit, bpInit).sitePresentation === "standard-web";
  btn.textContent = isClientSite
    ? "Download Clean Website ZIP"
    : "Download Static Archive (No Key Needed)";
  btn.addEventListener("click", async () => {
    const transport = app?.getTransport?.();
    let snapshot = null;
    if (transport && typeof transport.exportState === "function") {
      try {
        snapshot = await transport.exportState();
      } catch {
        snapshot = null;
      }
    }
    const scene = app?.getScene?.() || {};
    const blueprint = app?.getBlueprint?.() || {};
    const slug =
      publishState?.slug ||
      currentWizardCtx?.worldId ||
      app?.getWorldId?.() ||
      "lsl-site";
    const presOpts = resolvePresentationOptions(publishState, scene, blueprint, snapshot);
    const { filename, zipBytes } = exportStaticArchive({
      worldId: currentWizardCtx?.worldId || app?.getWorldId?.() || slug,
      slug,
      title: scene.title || blueprint.title || slug,
      subtitle: scene.subtitle || blueprint.subtitle || "",
      intro: scene.intro || blueprint.intro || "",
      lslSource: snapshot?.lslSource || blueprint.lslSource || "",
      sponsorUrl:
        (typeof publishState?.sponsorUrl === "string" && publishState.sponsorUrl.trim()) ||
        (typeof snapshot?.sponsorUrl === "string" && snapshot.sponsorUrl.trim()) ||
        "",
      includeWorkflows: true,
      includeLslSource: true,
      publicOnly:
        presOpts.deploySurface === "web" || presOpts.sitePresentation === "standard-web",
      ...presOpts,
      scene,
      blueprint,
      snapshot: snapshot || {},
      markdownExcerpt: app?.markdownExcerpt,
      markdownToc: app?.markdownToc,
    });
    const blob = new Blob([zipBytes], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement("a");
    a.href = url;
    a.download = filename;
    doc.body?.append?.(a);
    a.click();
    a.remove?.();
    URL.revokeObjectURL(url);
    publishState.statusOk = true;
    publishState.statusText = `Downloaded zero-key static archive (${filename}).`;
    app?.announce?.(publishState.statusText);
  });
  return btn;
}

export function renderWizardPublishSlotView(ctx) {
  const {
    currentWizardSlot,
    doc,
    edgeAvailable,
    configuredEdgeUrl,
    fallbackReason,
    authenticated,
    user,
    currentWizardCtx,
    app,
    publishState,
    openDialog,
    syncWorldContext,
    renderAuthSlot,
    renderWizardPublishSlot,
    renderMcpTokenSlot,
    publishCurrentSite,
    loadPublishedSite,
  } = ctx;

  if (!currentWizardSlot || !doc) {
    return;
  }

  if (!edgeAvailable) {
    const activeWorldId =
      currentWizardCtx?.worldId ||
      app?.getWorldId?.() ||
      app?.getWorlds?.()?.[0]?.id ||
      "custom";
    const notice = doc.createElement("div");
    notice.id = "wizard-publish-fallback";
    notice.className = "auth-notice wizard-publish-notice";
    const noticeChildren = [
      ...buildFallbackNoticeChildren(
        doc,
        configuredEdgeUrl,
        fallbackReason,
        typeof ctx.probeSession === "function" ? () => ctx.probeSession() : null,
      ),
    ];

    const syncCtrl = app?.getSyncController?.();
    if (fallbackReason === "network-unavailable" && syncCtrl && typeof syncCtrl.syncSiteSave === "function") {
      const offlineBox = doc.createElement("div");
      offlineBox.className = "wizard-offline-queue";
      const slugLbl = doc.createElement("label");
      slugLbl.htmlFor = "wizard-offline-slug";
      slugLbl.textContent = "Offline queue slug";
      const slugInput = doc.createElement("input");
      slugInput.id = "wizard-offline-slug";
      slugInput.type = "text";
      slugInput.maxLength = 49;
      slugInput.value =
        publishState.slug || ctx.offlineHint?.lastSlug || activeWorldId;
      slugInput.addEventListener("input", () => {
        publishState.slug = slugInput.value;
      });

      const queueBtn = doc.createElement("button");
      queueBtn.type = "button";
      queueBtn.id = "wizard-queue-offline-btn";
      queueBtn.className = "action-btn";
      queueBtn.textContent = "Queue Publish for Sync";
      queueBtn.addEventListener("click", async () => {
        const cleanSlug = String(slugInput.value || "").trim().toLowerCase();
        if (!SLUG_RE.test(cleanSlug)) {
          publishState.statusOk = false;
          publishState.statusText = "Slug must be 2–49 lowercase letters, digits, or hyphens.";
          renderWizardPublishSlot();
          return;
        }
        const transport = app?.getTransport?.();
        let stateJson = null;
        if (transport && typeof transport.exportState === "function") {
          try {
            stateJson = await transport.exportState();
          } catch {
            stateJson = null;
          }
        }
        if (!stateJson || typeof stateJson.currentRoom !== "string" || !stateJson.currentRoom) {
          publishState.statusOk = false;
          publishState.statusText = "Offline queue requires a local world snapshot with currentRoom.";
          renderWizardPublishSlot();
          return;
        }
        const worldTemplate =
          (typeof stateJson.worldId === "string" && stateJson.worldId) || activeWorldId;
        const lslSource =
          (typeof stateJson.lslSource === "string" && stateJson.lslSource.trim()) ||
          (typeof app?.getBlueprint?.()?.lslSource === "string" &&
            app.getBlueprint().lslSource.trim()) ||
          "";
        const title = app?.getScene?.()?.title || worldTemplate;
        const presOpts = resolvePresentationOptions(
          publishState,
          app?.getScene?.() || {},
          app?.getBlueprint?.() || {},
          stateJson,
        );
        const nextStateJson = { ...stateJson };
        const trimmedSponsor =
          typeof publishState?.sponsorUrl === "string"
            ? publishState.sponsorUrl.trim().slice(0, 512)
            : "";
        if (trimmedSponsor && isSafeHttpUrl(trimmedSponsor)) {
          nextStateJson.sponsorUrl = trimmedSponsor;
        }
        for (const key of [
          "sitePresentation",
          "deploySurface",
          "themePreset",
          "design",
          "heroImageUrl",
          "brandAccent",
          "contactEmail",
          "ctaLabel",
          "ctaUrl",
          "copyrightName",
          "customDomain",
          "customTemplateHtml",
        ]) {
          if (presOpts[key]) {
            nextStateJson[key] = presOpts[key];
          }
        }
        const syncMeta = await loadSiteSyncMeta(cleanSlug);
        await syncCtrl.syncSiteSave({
          slug: cleanSlug,
          title,
          worldTemplate,
          stateJson: nextStateJson,
          lslSource,
          published: Boolean(publishState.published),
          expectedVersion: syncMeta?.baseVersion,
          baseState: syncMeta?.baseState || null,
          isExisting: syncMeta?.baseVersion !== undefined,
        });
        publishState.slug = cleanSlug;
        publishState.statusOk = true;
        publishState.statusText = `Offline: queued "${cleanSlug}" for sync when online.`;
        renderWizardPublishSlot();
      });

      offlineBox.append(slugLbl, slugInput, queueBtn);
      noticeChildren.push(offlineBox);
    }

    noticeChildren.push(
      createStaticArchiveButton(doc, app, publishState, currentWizardCtx),
    );
    if (Array.isArray(publishState.patches) && publishState.patches.length > 0) {
    const patchInbox = doc.createElement("section");
    patchInbox.id = "wizard-patch-inbox";
    patchInbox.className = "wizard-patch-inbox";
    const patchTitle = doc.createElement("h4");
    patchTitle.textContent = `Patch Inbox (${publishState.patches.length})`;
    patchInbox.append(patchTitle);

    for (const patch of publishState.patches) {
      const card = doc.createElement("article");
      card.className = "wizard-patch-card";
      card.dataset.patchId = String(patch.id || "");
      const heading = doc.createElement("strong");
      heading.textContent = `${patch.title || "Patch"} [${patch.status || "pending"}]`;
      const meta = doc.createElement("span");
      meta.className = "hint-text";
      meta.textContent = `by @${patch.authorHandle || patch.author_handle || "contributor"} · ${patch.patchKind || patch.patch_kind || "patch"}`;
      const diffPre = doc.createElement("pre");
      diffPre.className = "wizard-patch-diff";
      diffPre.textContent = String(
        patch?.diff?.unified_diff || patch.lslPatchSource || patch.lsl_patch_source || "",
      );
      const actionRow = doc.createElement("div");
      actionRow.className = "wizard-deploy-panel";

      const prevBtn = doc.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "action-btn";
      prevBtn.textContent = "Preview Patch in Sandbox";
      prevBtn.addEventListener("click", async () => {
        const res = await app?.previewPatchInSandbox?.(patch);
        publishState.statusOk = Boolean(res?.ok);
        publishState.statusText = res?.ok
          ? `Sandbox preview compiled cleanly (${patch.id}).`
          : res?.error || "Sandbox preview failed.";
        renderWizardPublishSlot();
      });
      actionRow.append(prevBtn);

      if (patch.status !== "merged") {
        const mergeBtn = doc.createElement("button");
        mergeBtn.type = "button";
        mergeBtn.className = "action-btn primary-btn";
        mergeBtn.textContent = "Approve & Merge";
        mergeBtn.addEventListener("click", async () => {
          const targetSiteId = publishState.siteId || app?.getActiveSiteMeta?.()?.id || "";
          const res = await app?.mergePatchForSite?.(patch, targetSiteId);
          if (res?.ok && res?.patch) {
            publishState.patches = publishState.patches.map((p) => (p.id === patch.id ? res.patch : p));
            publishState.statusOk = true;
            publishState.statusText = `Merged patch ${patch.id}.`;
          } else {
            publishState.statusOk = false;
            publishState.statusText = res?.error || "Merge gate failed.";
          }
          renderWizardPublishSlot();
        });
        actionRow.append(mergeBtn);
      } else {
        const rbBtn = doc.createElement("button");
        rbBtn.type = "button";
        rbBtn.className = "action-btn";
        rbBtn.textContent = "Rollback";
        rbBtn.addEventListener("click", async () => {
          const targetSiteId = publishState.siteId || app?.getActiveSiteMeta?.()?.id || "";
          const res = await app?.rollbackPatchForSite?.(patch, targetSiteId);
          if (res?.ok && res?.patch) {
            publishState.patches = publishState.patches.map((p) => (p.id === patch.id ? res.patch : p));
            publishState.statusOk = true;
            publishState.statusText = `Rolled back patch ${patch.id}.`;
          } else {
            publishState.statusOk = false;
            publishState.statusText = res?.error || "Rollback failed.";
          }
          renderWizardPublishSlot();
        });
        actionRow.append(rbBtn);
      }

      const expBtn = doc.createElement("button");
      expBtn.type = "button";
      expBtn.className = "action-btn";
      expBtn.textContent = "Export Git PR";
      expBtn.addEventListener("click", async () => {
        const targetSiteId = publishState.siteId || app?.getActiveSiteMeta?.()?.id || "";
        const res = await app?.exportPatchForSite?.(patch, targetSiteId);
        publishState.patchExportText = res?.ok ? JSON.stringify(res, null, 2) : "";
        publishState.statusOk = Boolean(res?.ok);
        publishState.statusText = res?.ok
          ? `Exported Git PR payload (${res.branch_suggestion || "branch"}).`
          : res?.error || "Export failed.";
        renderWizardPublishSlot();
      });
      actionRow.append(expBtn);

      card.append(heading, meta, diffPre, actionRow);
      patchInbox.append(card);
    }

    if (publishState.patchExportText) {
      const expPre = doc.createElement("pre");
      expPre.className = "wizard-patch-diff";
      expPre.textContent = publishState.patchExportText;
      patchInbox.append(expPre);
    }
    noticeChildren.push(patchInbox);
  }

  if (publishState.statusText) {
      const statusP = doc.createElement("p");
      statusP.id = "wizard-offline-status";
      statusP.className = publishState.statusOk ? "wizard-status-ok" : "wizard-status-err";
      statusP.textContent = publishState.statusText;
      noticeChildren.push(statusP);
    }
    notice.append(...noticeChildren);
    currentWizardSlot.replaceChildren(notice);
    return;
  }

  if (!authenticated || !user) {
    const wrap = doc.createElement("div");
    wrap.className = "wizard-publish-unauth";

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.id = "wizard-publish-signin-btn";
    btn.className = "action-btn";
    btn.textContent = "Sign in with Passkey to Publish";
    btn.addEventListener("click", () => {
      openDialog();
    });
    wrap.append(btn, createStaticArchiveButton(doc, app, publishState, currentWizardCtx));
    currentWizardSlot.replaceChildren(wrap);
    return;
  }

  const activeWorldId =
    currentWizardCtx?.worldId ||
    app?.getWorldId?.() ||
    app?.getWorlds?.()?.[0]?.id ||
    "custom";
  if (typeof publishState.customTemplateHtml !== "string") {
    publishState.customTemplateHtml = "";
  }
  const { changed } = syncWorldContext(activeWorldId);
  if (changed) {
    publishState.customTemplateHtml = "";
    renderAuthSlot();
  }

  const form = doc.createElement("form");
  form.id = "wizard-publish-form";
  form.className = "wizard-publish-form";

  const slugWrap = doc.createElement("div");
  slugWrap.className = "wizard-publish-field";
  const slugLabel = doc.createElement("label");
  slugLabel.htmlFor = "wizard-publish-slug";
  slugLabel.textContent = "Publish slug";
  const slugInput = doc.createElement("input");
  slugInput.id = "wizard-publish-slug";
  slugInput.name = "slug";
  slugInput.type = "text";
  slugInput.value = publishState.slug;
  slugInput.placeholder = activeWorldId;
  slugInput.maxLength = 49;
  slugInput.addEventListener("input", () => {
    publishState.slug = slugInput.value;
    publishState.slugDirty = true;
  });
  slugWrap.append(slugLabel, slugInput);
  form.append(slugWrap);

  const pubWrap = doc.createElement("div");
  pubWrap.className = "field-checkbox";
  const pubCheck = doc.createElement("input");
  pubCheck.id = "wizard-publish-public";
  pubCheck.type = "checkbox";
  pubCheck.checked = Boolean(publishState.published);
  pubCheck.addEventListener("change", () => {
    publishState.published = Boolean(pubCheck.checked);
  });
  const pubLabel = doc.createElement("label");
  pubLabel.htmlFor = "wizard-publish-public";
  pubLabel.textContent = "Published";
  pubWrap.append(pubCheck, pubLabel);
  form.append(pubWrap);

  const sponsorWrap = doc.createElement("div");
  sponsorWrap.className = "wizard-publish-field";
  const sponsorLabel = doc.createElement("label");
  sponsorLabel.htmlFor = "wizard-publish-sponsor-url";
  sponsorLabel.textContent = "Project Support / Sponsor URL (optional)";
  const sponsorInput = doc.createElement("input");
  sponsorInput.id = "wizard-publish-sponsor-url";
  sponsorInput.name = "sponsorUrl";
  sponsorInput.type = "url";
  sponsorInput.value = publishState.sponsorUrl || "";
  sponsorInput.placeholder = "https://github.com/sponsors/your-handle";
  sponsorInput.maxLength = 512;
  sponsorInput.addEventListener("input", () => {
    publishState.sponsorUrl = sponsorInput.value;
  });
  const sponsorHint = doc.createElement("p");
  sponsorHint.className = "hint-text";
  sponsorHint.textContent =
    "Optional: add your own GitHub Sponsors or support link to your published site and static exports. 100% goes to your project — we take nothing.";
  sponsorWrap.append(sponsorLabel, sponsorInput, sponsorHint);
  form.append(sponsorWrap);

  const sceneForBranding = currentWizardCtx?.scene || app?.getScene?.() || {};
  const bpForBranding = currentWizardCtx?.blueprint || app?.getBlueprint?.() || {};
  const brandDetails = doc.createElement("details");
  brandDetails.id = "wizard-branding-details";
  brandDetails.className = "pub-drawer wizard-branding-details";
  if (isWebsiteStarterSchema(sceneForBranding, bpForBranding) || publishState.sitePresentation === "standard-web") {
    brandDetails.open = true;
  }
  const brandSummary = doc.createElement("summary");
  brandSummary.textContent = "Website Presentation & Branding";
  const brandGrid = doc.createElement("div");
  brandGrid.className = "wizard-branding-grid";

  const addBrandSelect = (id, labelText, currentVal, options, onChange) => {
    const wrap = doc.createElement("div");
    wrap.className = "wizard-publish-field";
    const lbl = doc.createElement("label");
    lbl.htmlFor = id;
    lbl.textContent = labelText;
    const sel = doc.createElement("select");
    sel.id = id;
    for (const [val, txt] of options) {
      const opt = doc.createElement("option");
      opt.value = val;
      opt.textContent = txt;
      if (val === currentVal) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener("change", () => onChange(sel.value));
    wrap.append(lbl, sel);
    brandGrid.append(wrap);
  };

  const addBrandInput = (id, labelText, currentVal, placeholder, type = "text", onInput) => {
    const wrap = doc.createElement("div");
    wrap.className = "wizard-publish-field";
    const lbl = doc.createElement("label");
    lbl.htmlFor = id;
    lbl.textContent = labelText;
    const inp = doc.createElement("input");
    inp.id = id;
    inp.type = type;
    inp.value = currentVal || "";
    inp.placeholder = placeholder || "";
    inp.addEventListener("input", () => onInput(inp.value));
    wrap.append(lbl, inp);
    brandGrid.append(wrap);
  };

  addBrandSelect(
    "wizard-deploy-surface",
    "Target surface",
    publishState.deploySurface || "hybrid",
    [
      ["web", "Web App"],
      ["game", "Standalone Game"],
      ["hybrid", "Full Studio"],
    ],
    (val) => {
      publishState.deploySurface = val;
    },
  );
  addBrandSelect(
    "wizard-site-presentation",
    "Site Presentation",
    publishState.sitePresentation || "",
    [
      ["", "Auto (Match Starter)"],
      ["standard-web", "Standard Client Website"],
      ["editorial-wiki", "Editorial Reader / Wiki"],
      ["hybrid-app", "Interactive Hybrid App"],
    ],
    (val) => {
      publishState.sitePresentation = val;
    },
  );
  addBrandSelect(
    "wizard-theme-preset",
    "Design / Theme Preset",
    publishState.design || publishState.themePreset || "swiss-business",
    [
      ["swiss-business", "Swiss Business (Crisp Grid)"],
      ["classic-editorial", "Classic Editorial (Warm Serif)"],
      ["warm-craft", "Warm Craft (Artisan Studio)"],
      ["minimal-studio", "Minimal Studio (Monochrome)"],
      ["wikipedia", "Wikipedia (Reference Encyclopedia)"],
      ["dokuwiki", "DokuWiki (Structured Docs)"],
      ["c2wiki", "C2Wiki (Portland Classic)"],
      ["vintage-web-1996", "Vintage Web 1996 (Netscape Grey)"],
      ["vintage-crt", "Vintage CRT (Connection Machine)"],
      ["clean-business", "Clean Business (Legacy Alias)"],
      ["editorial", "Editorial (Legacy Alias)"],
    ],
    (val) => {
      publishState.themePreset = val;
      publishState.design = val;
      if (["wikipedia", "dokuwiki", "c2wiki", "vintage-web-1996", "vintage-crt"].includes(val)) {
        publishState.sitePresentation = "editorial-wiki";
      } else if (["swiss-business", "classic-editorial", "warm-craft", "minimal-studio", "clean-business", "editorial"].includes(val)) {
        if (!publishState.sitePresentation) publishState.sitePresentation = "standard-web";
      }
    },
  );
  addBrandSelect(
    "wizard-hero-starter-select",
    "Starter Hero Photo",
    STARTER_HERO_IMAGES.some(([u]) => u === (publishState.heroImageUrl || ""))
      ? publishState.heroImageUrl || ""
      : "",
    STARTER_HERO_IMAGES,
    (val) => {
      publishState.heroImageUrl = val;
      const customHeroEl = doc.getElementById("wizard-hero-image-url");
      if (customHeroEl) customHeroEl.value = val;
    },
  );
  addBrandInput(
    "wizard-hero-image-url",
    "Hero Image URL (./assets/... or https://)",
    publishState.heroImageUrl || "",
    "./assets/starters/studio-desk.webp",
    "text",
    (val) => {
      publishState.heroImageUrl = val;
    },
  );
  const heroCaptureGroup = doc.createElement("div");
  heroCaptureGroup.className = "field-group";
  const heroCaptureRow = doc.createElement("div");
  heroCaptureRow.className = "media-action-row";
  const uploadHeroBtn = doc.createElement("button");
  uploadHeroBtn.type = "button";
  uploadHeroBtn.id = "wizard-upload-hero-btn";
  uploadHeroBtn.className = "action-btn";
  uploadHeroBtn.textContent = "Upload Hero Photo";
  uploadHeroBtn.addEventListener("click", () => {
    app?.openPhotoCapture?.({
      title: "Upload or Capture Hero Photo",
      defaultSquare: false,
      initialUrl: publishState.heroImageUrl || "",
      assetKind: "plate",
      onSelected: (url) => {
        publishState.heroImageUrl = url;
        const customHeroEl = doc.getElementById("wizard-hero-image-url");
        if (customHeroEl) customHeroEl.value = url;
        renderWizardPublishSlot();
      },
    });
  });
  const cameraHeroBtn = doc.createElement("button");
  cameraHeroBtn.type = "button";
  cameraHeroBtn.id = "wizard-camera-hero-btn";
  cameraHeroBtn.className = "action-btn";
  cameraHeroBtn.textContent = "Take Photo (Camera)";
  cameraHeroBtn.addEventListener("click", () => {
    app?.openPhotoCapture?.({
      title: "Take Camera Photo for Homepage",
      defaultSquare: false,
      initialUrl: publishState.heroImageUrl || "",
      assetKind: "plate",
      onSelected: (url) => {
        publishState.heroImageUrl = url;
        const customHeroEl = doc.getElementById("wizard-hero-image-url");
        if (customHeroEl) customHeroEl.value = url;
        renderWizardPublishSlot();
      },
    });
  });
  heroCaptureRow.append(uploadHeroBtn, cameraHeroBtn);
  heroCaptureGroup.append(heroCaptureRow);
  if (publishState.heroImageUrl) {
    const heroThumb = doc.createElement("img");
    heroThumb.id = "wizard-hero-thumb";
    heroThumb.className = "media-thumb-preview";
    heroThumb.src = publishState.heroImageUrl;
    heroThumb.alt = "Selected hero photo preview";
    heroCaptureGroup.append(heroThumb);
  }
  brandGrid.append(heroCaptureGroup);
  addBrandInput(
    "wizard-brand-accent",
    "Brand Accent Color",
    publishState.brandAccent || "#1456b8",
    "#1456b8",
    "text",
    (val) => {
      publishState.brandAccent = val;
      const badgeEl = doc.getElementById("wizard-contrast-status");
      if (badgeEl) {
        const r = computeHexContrastRatio(val, "#ffffff");
        badgeEl.textContent = r === null
          ? "Invalid hex color (use #rrggbb)."
          : r >= 4.5
            ? `WCAG AA contrast OK (${r}:1 on white).`
            : `Low contrast (${r}:1 on white — aim for >= 4.5:1).`;
      }
    },
  );
  addBrandInput(
    "wizard-cta-label",
    "Hero CTA Button Label",
    publishState.ctaLabel || "",
    "Book a Consult",
    "text",
    (val) => {
      publishState.ctaLabel = val;
    },
  );
  addBrandInput(
    "wizard-cta-url",
    "Hero CTA Link / Email URL",
    publishState.ctaUrl || "",
    "mailto:hello@example.com or ./contact.html",
    "text",
    (val) => {
      publishState.ctaUrl = val;
    },
  );
  addBrandInput(
    "wizard-contact-email",
    "Footer Contact Email",
    publishState.contactEmail || "",
    "hello@clientstudio.com",
    "email",
    (val) => {
      publishState.contactEmail = val;
    },
  );
  addBrandInput(
    "wizard-custom-domain",
    "Export Custom Domain (CNAME only)",
    publishState.customDomain || "",
    "www.clientdomain.com",
    "text",
    (val) => {
      publishState.customDomain = val;
    },
  );
  const brandContrastVal = computeHexContrastRatio(publishState.brandAccent || "#1456b8", "#ffffff");
  const contrastNote = doc.createElement("p");
  contrastNote.id = "wizard-contrast-status";
  contrastNote.className = "hint-text";
  contrastNote.textContent =
    brandContrastVal === null
      ? "Enter a #rrggbb hex accent color."
      : brandContrastVal >= 4.5
        ? `WCAG AA contrast OK (${brandContrastVal}:1 on white).`
        : `Low contrast (${brandContrastVal}:1 on white — aim for >= 4.5:1).`;

  const previewToolbar = doc.createElement("div");
  previewToolbar.className = "utility-row";

  const previewToggleBtn = doc.createElement("button");
  previewToggleBtn.type = "button";
  previewToggleBtn.id = "wizard-live-preview-btn";
  previewToggleBtn.className = "action-btn";
  previewToggleBtn.textContent = publishState.previewOpen ? "Hide Live Preview" : "Live Preview";

  const desktopBtn = doc.createElement("button");
  desktopBtn.type = "button";
  desktopBtn.id = "wizard-preview-desktop-btn";
  desktopBtn.className = "action-btn mode-btn";
  desktopBtn.setAttribute("aria-pressed", String((publishState.previewViewport || "desktop") === "desktop"));
  desktopBtn.textContent = "Desktop";

  const mobileBtn = doc.createElement("button");
  mobileBtn.type = "button";
  mobileBtn.id = "wizard-preview-mobile-btn";
  mobileBtn.className = "action-btn mode-btn";
  mobileBtn.setAttribute("aria-pressed", String(publishState.previewViewport === "mobile"));
  mobileBtn.textContent = "Mobile";

  const recordVoiceBtn = doc.createElement("button");
  recordVoiceBtn.type = "button";
  recordVoiceBtn.id = "wizard-record-voice-btn";
  recordVoiceBtn.className = "action-btn";
  recordVoiceBtn.textContent = "Record Human Voiceover";
  recordVoiceBtn.addEventListener("click", () => {
    const curScene = currentWizardCtx?.scene || app?.getScene?.() || {};
    const curBp = currentWizardCtx?.blueprint || app?.getBlueprint?.() || {};
    const narration = curScene.intro || curScene.room?.description || curScene.title || curBp.title || "";
    app?.openVoiceoverRecorder?.({
      text: narration,
      speaker: "narrator",
      label: `${curScene.title || curBp.title || "Site"} Intro`,
      onSaved: () => {
        publishState.statusOk = true;
        publishState.statusText = "Saved human voiceover override for this site.";
        renderWizardPublishSlot();
      },
    });
  });

  previewToolbar.append(previewToggleBtn, desktopBtn, mobileBtn, recordVoiceBtn);

  const previewContainer = doc.createElement("div");
  previewContainer.className = "wizard-live-preview-panel";
  previewContainer.hidden = !publishState.previewOpen;

  const renderIframePreview = () => {
    const curScene = currentWizardCtx?.scene || app?.getScene?.() || {};
    const curBp = currentWizardCtx?.blueprint || app?.getBlueprint?.() || {};
    const pres = resolvePresentationOptions(publishState, curScene, curBp);
    const talRenderFn =
      typeof app?.renderSiteWithTalMetal === "function"
        ? app.renderSiteWithTalMetal
        : typeof globalThis.__lslTalMetalRenderer === "function"
          ? globalThis.__lslTalMetalRenderer
          : null;
    const talContextFn =
      typeof app?.buildTalMetalContext === "function"
        ? app.buildTalMetalContext
        : typeof globalThis.__lslTalMetalContextBuilder === "function"
          ? globalThis.__lslTalMetalContextBuilder
          : null;

    let rawHtml = "";
    if (typeof talRenderFn === "function") {
      try {
        const allThings = Array.isArray(curScene.allThings)
          ? curScene.allThings
          : Array.isArray(curScene.things)
            ? curScene.things
            : [];
        const talData =
          typeof talContextFn === "function"
            ? talContextFn({
                title: curScene.title || curBp.title || "Site Preview",
                subtitle: curScene.subtitle || curBp.subtitle || "",
                intro: curScene.intro || curBp.intro || "",
                things: allThings,
                allThings,
                routes: Array.isArray(curBp?.routes) ? curBp.routes : [],
                revisions: [],
                siteVersion: 1,
                sponsorUrl: publishState.sponsorUrl || "",
                slotOverrides: curBp?.slotOverrides || {},
                layoutBindings: curBp?.layoutBindings || {},
                staticMode: true,
                isHome: true,
              })
            : null;
        rawHtml = talRenderFn({
          templateName: curBp?.template || curScene?.template || "",
          customTemplateHtml: publishState.customTemplateHtml || "",
          designKey: pres.design || pres.themePreset || curScene?.design || curBp?.design || "",
          layoutName: talData?.layoutName || "landing",
          context: talData?.context || {
            site: {
              title: curScene.title || curBp.title || "Site Preview",
              subtitle: curScene.subtitle || curBp.subtitle || "",
              intro: curScene.intro || curBp.intro || "",
            },
          },
          slotOverrides: curBp?.slotOverrides || {},
          layoutBindings: curBp?.layoutBindings || {},
        });
      } catch {
        rawHtml = "";
      }
    }
    if (!rawHtml) {
      rawHtml = buildFallbackDesignHtml(curScene, {
        mode: pres.design || pres.themePreset || "modern",
      });
    }
    const safeSrcdoc = String(rawHtml || "<p>No preview output available.</p>").replace(
      /<script\b[^>]*>[\s\S]*?<\/script>/gi,
      "",
    );
    const frame = doc.createElement("iframe");
    frame.id = "wizard-live-preview-iframe";
    frame.className = "wizard-live-preview-frame";
    frame.title = "Live website preview";
    frame.setAttribute("sandbox", "");
    frame.dataset.viewport = publishState.previewViewport || "desktop";
    frame.srcdoc = safeSrcdoc;
    previewContainer.replaceChildren(frame);
  };

  const customTemplateDrawer = doc.createElement("details");
  customTemplateDrawer.className = "pub-drawer wizard-custom-template-drawer";
  const customTemplateSummary = doc.createElement("summary");
  customTemplateSummary.textContent = "Custom HTML5 TAL/METAL Template";

  const customTemplateBody = doc.createElement("div");
  customTemplateBody.className = "wizard-publish-field";

  const customTemplateFileLabel = doc.createElement("label");
  customTemplateFileLabel.htmlFor = "wizard-custom-template-file";
  customTemplateFileLabel.textContent = "Upload HTML5 template (.html)";
  const customTemplateFileInput = doc.createElement("input");
  customTemplateFileInput.type = "file";
  customTemplateFileInput.id = "wizard-custom-template-file";
  customTemplateFileInput.accept = ".html,text/html";

  const customTemplateTextLabel = doc.createElement("label");
  customTemplateTextLabel.htmlFor = "wizard-custom-template-html";
  customTemplateTextLabel.textContent = "Template HTML (TAL/METAL)";
  const customTemplateTextarea = doc.createElement("textarea");
  customTemplateTextarea.id = "wizard-custom-template-html";
  customTemplateTextarea.rows = 6;
  customTemplateTextarea.placeholder = "Paste standalone <!doctype html> TAL/METAL template...";
  customTemplateTextarea.value = publishState.customTemplateHtml || "";

  const applyCustomTemplateHtml = (nextHtml) => {
    publishState.customTemplateHtml = String(nextHtml || "");
    if (customTemplateTextarea.value !== publishState.customTemplateHtml) {
      customTemplateTextarea.value = publishState.customTemplateHtml;
    }
    if (publishState.previewOpen) {
      renderIframePreview();
    }
  };

  customTemplateFileInput.addEventListener("change", async () => {
    const file = customTemplateFileInput.files?.[0];
    if (!file) return;
    if (typeof file.text === "function") {
      applyCustomTemplateHtml(await file.text());
    } else if (typeof globalThis.FileReader === "function") {
      const reader = new globalThis.FileReader();
      reader.onload = () => applyCustomTemplateHtml(reader.result);
      reader.readAsText(file);
    }
  });

  customTemplateTextarea.addEventListener("input", () => {
    publishState.customTemplateHtml = customTemplateTextarea.value;
    if (publishState.previewOpen) {
      renderIframePreview();
    }
  });

  customTemplateBody.append(
    customTemplateFileLabel,
    customTemplateFileInput,
    customTemplateTextLabel,
    customTemplateTextarea,
  );
  customTemplateDrawer.append(customTemplateSummary, customTemplateBody);

  previewToggleBtn.addEventListener("click", () => {
    publishState.previewOpen = !publishState.previewOpen;
    previewToggleBtn.textContent = publishState.previewOpen ? "Hide Live Preview" : "Live Preview";
    previewContainer.hidden = !publishState.previewOpen;
    if (publishState.previewOpen) {
      renderIframePreview();
    }
  });
  desktopBtn.addEventListener("click", () => {
    publishState.previewViewport = "desktop";
    publishState.previewOpen = true;
    previewToggleBtn.textContent = "Hide Live Preview";
    desktopBtn.setAttribute("aria-pressed", "true");
    mobileBtn.setAttribute("aria-pressed", "false");
    previewContainer.hidden = false;
    renderIframePreview();
  });
  mobileBtn.addEventListener("click", () => {
    publishState.previewViewport = "mobile";
    publishState.previewOpen = true;
    previewToggleBtn.textContent = "Hide Live Preview";
    desktopBtn.setAttribute("aria-pressed", "false");
    mobileBtn.setAttribute("aria-pressed", "true");
    previewContainer.hidden = false;
    renderIframePreview();
  });
  if (publishState.previewOpen) {
    renderIframePreview();
  }

  brandDetails.append(
    brandSummary,
    brandGrid,
    contrastNote,
    customTemplateDrawer,
    previewToolbar,
    previewContainer,
  );
  form.append(brandDetails);

  const isExisting = publishState.sites.some(
    (s) => s.slug === publishState.slug.trim().toLowerCase(),
  );
  const submitBtn = doc.createElement("button");
  submitBtn.type = "submit";
  submitBtn.id = "wizard-publish-btn";
  submitBtn.className = "action-btn primary-btn";
  submitBtn.disabled = publishState.busy;
  submitBtn.textContent = publishState.busy
    ? "Publishing..."
    : isExisting
      ? "Update Published Site"
      : "Publish Site";
  form.append(submitBtn);

  if (publishState.sites.length > 0) {
    const loadWrap = doc.createElement("div");
    loadWrap.className = "wizard-publish-field";
    const loadLabel = doc.createElement("label");
    loadLabel.htmlFor = "wizard-publish-existing";
    loadLabel.textContent = "Saved sites";
    const loadSelect = doc.createElement("select");
    loadSelect.id = "wizard-publish-existing";
    for (const site of publishState.sites) {
      const opt = doc.createElement("option");
      opt.value = site.slug;
      opt.textContent = `${site.slug} (${site.published ? "public" : "draft"})`;
      if (site.slug === publishState.slug.trim().toLowerCase()) {
        opt.selected = true;
      }
      loadSelect.append(opt);
    }
    const loadBtn = doc.createElement("button");
    loadBtn.type = "button";
    loadBtn.id = "wizard-publish-load-btn";
    loadBtn.className = "action-btn";
    loadBtn.textContent = "Load";
    loadBtn.addEventListener("click", () => {
      loadPublishedSite(loadSelect.value);
    });
    const deleteSiteBtn = doc.createElement("button");
    deleteSiteBtn.type = "button";
    deleteSiteBtn.id = "wizard-publish-delete-btn";
    deleteSiteBtn.className = "action-btn danger-btn";
    deleteSiteBtn.disabled = publishState.busy;
    deleteSiteBtn.textContent = "Delete";
    deleteSiteBtn.addEventListener("click", async () => {
      const targetSlug = String(loadSelect.value || "").trim().toLowerCase();
      if (!targetSlug) return;
      const confirmed =
        typeof globalThis.confirm === "function"
          ? globalThis.confirm(`Delete published site "${targetSlug}" permanently?`)
          : true;
      if (!confirmed) return;
      publishState.busy = true;
      renderWizardPublishSlot();
      try {
        const delRes = await fetchSameOriginJson(
          `./api/sites/${encodeURIComponent(targetSlug)}`,
          { method: "DELETE", fetchImpl: ctx.fetchImpl || globalThis.fetch },
        );
        if (!delRes.ok) {
          publishState.statusOk = false;
          publishState.statusText = delRes.json?.error || `Failed to delete "${targetSlug}".`;
          return;
        }
        publishState.sites = publishState.sites.filter((s) => s.slug !== targetSlug);
        if (publishState.slug.trim().toLowerCase() === targetSlug) {
          publishState.publishedUrl = "";
        }
        publishState.statusOk = true;
        publishState.statusText = `Deleted site "${targetSlug}".`;
        app?.announce?.(publishState.statusText);
      } finally {
        publishState.busy = false;
        ctx.renderAll?.();
      }
    });
    loadWrap.append(loadLabel, loadSelect, loadBtn, deleteSiteBtn);
    form.append(loadWrap);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await publishCurrentSite();
  });

  const parts = [form];

  const deployBar = doc.createElement("div");
  deployBar.className = "wizard-deploy-panel";

  const archiveBtn = createStaticArchiveButton(doc, app, publishState, currentWizardCtx);
  const vaultBtn = doc.createElement("button");
  vaultBtn.type = "button";
  vaultBtn.id = "wizard-open-vault-btn";
  vaultBtn.className = "action-btn";
  vaultBtn.textContent = "BYOK Vault & Keys";
  vaultBtn.addEventListener("click", () => {
    void app?.openVault?.();
  });

  const targetSelect = doc.createElement("select");
  targetSelect.id = "wizard-deploy-target";
  targetSelect.setAttribute("aria-label", "Permanent deployment target");
  for (const [val, label] of [
    ["github-pages", "GitHub Pages"],
    ["cloudflare-pages", "Cloudflare Pages"],
    ["neocities", "Neocities"],
  ]) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = label;
    if ((publishState.deployTarget || "github-pages") === val) opt.selected = true;
    targetSelect.append(opt);
  }
  targetSelect.addEventListener("change", () => {
    publishState.deployTarget = targetSelect.value;
    renderWizardPublishSlot();
  });

  const cfWrap = doc.createElement("div");
  cfWrap.className = "field-checkbox";
  const cfCheck = doc.createElement("input");
  cfCheck.id = "wizard-deploy-cf-workflow";
  cfCheck.type = "checkbox";
  cfCheck.checked = Boolean(publishState.includeCloudflareWorkflow);
  cfCheck.addEventListener("change", () => {
    publishState.includeCloudflareWorkflow = Boolean(cfCheck.checked);
  });
  const cfLabel = doc.createElement("label");
  cfLabel.htmlFor = "wizard-deploy-cf-workflow";
  cfLabel.textContent = "Include Cloudflare workflow";
  cfWrap.append(cfCheck, cfLabel);
  cfWrap.hidden = targetSelect.value !== "github-pages";

  const ghDirectPanel = doc.createElement("div");
  ghDirectPanel.id = "wizard-github-direct-panel";
  ghDirectPanel.className = "wizard-branding-grid";
  ghDirectPanel.hidden = targetSelect.value !== "github-pages";

  const addGhInput = (id, labelText, initialVal, placeholder, type, onInput) => {
    const wrap = doc.createElement("div");
    wrap.className = "wizard-publish-field";
    const lbl = doc.createElement("label");
    lbl.htmlFor = id;
    lbl.textContent = labelText;
    const inp = doc.createElement("input");
    inp.id = id;
    inp.type = type;
    inp.autocomplete = "off";
    inp.spellcheck = false;
    inp.placeholder = placeholder;
    if (type !== "password") {
      inp.value = initialVal || "";
    }
    if (onInput) {
      inp.addEventListener("input", () => onInput(inp.value));
    }
    wrap.append(lbl, inp);
    ghDirectPanel.append(wrap);
    return inp;
  };

  const ghOwnerInput = addGhInput(
    "wizard-github-owner",
    "GitHub Owner / Org",
    publishState.githubOwner || "",
    "e.g. ada",
    "text",
    (val) => {
      publishState.githubOwner = val;
    },
  );
  const ghRepoInput = addGhInput(
    "wizard-github-repo",
    "GitHub Repository",
    publishState.githubRepo || "",
    "my-lsl-site",
    "text",
    (val) => {
      publishState.githubRepo = val;
    },
  );
  const ghBranchInput = addGhInput(
    "wizard-github-branch",
    "Branch",
    publishState.githubBranch || "main",
    "main",
    "text",
    (val) => {
      publishState.githubBranch = val;
    },
  );
  const ghPatInput = addGhInput(
    "wizard-github-pat",
    "Fine-Grained GitHub PAT (in-memory only)",
    "",
    "github_pat_...",
    "password",
    null,
  );

  const deployBtn = doc.createElement("button");
  deployBtn.type = "button";
  deployBtn.id = "wizard-deploy-permanent-btn";
  deployBtn.className = "action-btn primary-btn";
  deployBtn.disabled = publishState.busy;
  deployBtn.textContent =
    targetSelect.value === "github-pages" ? "Commit Source-Pack to GitHub" : "Deploy Permanently";
  deployBtn.addEventListener("click", async () => {
    const chosenTarget = targetSelect.value;
    if (chosenTarget === "github-pages") {
      const ghToken = consumePasswordInputValue(ghPatInput);
      const owner = String(ghOwnerInput.value || publishState.githubOwner || "").trim();
      const repo = String(ghRepoInput.value || publishState.githubRepo || "").trim();
      const branch = String(ghBranchInput.value || publishState.githubBranch || "main").trim() || "main";
      if (!owner || !repo) {
        publishState.statusOk = false;
        publishState.statusText = "Enter GitHub Owner and Repository before committing.";
        renderWizardPublishSlot();
        return;
      }
      if (!ghToken) {
        publishState.statusOk = false;
        publishState.statusText =
          "Enter a fine-grained GitHub PAT (Contents R/W, Workflows R/W, Pages R/W). Token stays in memory only.";
        renderWizardPublishSlot();
        return;
      }
      publishState.githubOwner = owner;
      publishState.githubRepo = repo;
      publishState.githubBranch = branch;
      publishState.busy = true;
      publishState.statusOk = true;
      publishState.statusText = `Committing Source-Pack directly to ${owner}/${repo}@${branch}...`;
      renderWizardPublishSlot();
      try {
        const transport = app?.getTransport?.();
        let snapshot = null;
        if (transport && typeof transport.exportState === "function") {
          try {
            snapshot = await transport.exportState();
          } catch {
            snapshot = null;
          }
        }
        const scene = app?.getScene?.() || {};
        const blueprint = app?.getBlueprint?.() || {};
        const slug =
          publishState?.slug ||
          currentWizardCtx?.worldId ||
          app?.getWorldId?.() ||
          "lsl-site";
        const presOpts = resolvePresentationOptions(publishState, scene, blueprint, snapshot);
        const bundle = compileStaticBundle({
          worldId: currentWizardCtx?.worldId || app?.getWorldId?.() || slug,
          slug,
          title: scene.title || blueprint.title || slug,
          subtitle: scene.subtitle || blueprint.subtitle || "",
          intro: scene.intro || blueprint.intro || "",
          lslSource: snapshot?.lslSource || blueprint.lslSource || "",
          sponsorUrl:
            (typeof publishState?.sponsorUrl === "string" && publishState.sponsorUrl.trim()) ||
            (typeof snapshot?.sponsorUrl === "string" && snapshot.sponsorUrl.trim()) ||
            "",
          includeWorkflows: true,
          includeLslSource: true,
          includeCloudflareWorkflow: Boolean(publishState.includeCloudflareWorkflow),
          cloudflareProjectName: repo,
          publicOnly:
            presOpts.deploySurface === "web" || presOpts.sitePresentation === "standard-web",
          ...presOpts,
          scene,
          blueprint,
          snapshot: snapshot || {},
          markdownExcerpt: app?.markdownExcerpt,
          markdownToc: app?.markdownToc,
        });
        const sourcePackFiles = buildSourcePackFiles(bundle, {
          title: scene.title || blueprint.title || slug,
          lslSource: snapshot?.lslSource || blueprint.lslSource || "",
          snapshot: snapshot || {},
          deploySurface: presOpts.deploySurface,
          interactive: presOpts.deploySurface === "hybrid",
        });
        const res = await commitSourcePackToGithub({
          owner,
          repo,
          branch,
          token: ghToken,
          files: sourcePackFiles,
          message: `Publish ${slug} LSL source pack`,
          fetchImpl: ctx.fetchImpl || globalThis.fetch,
        });
        if (!res.ok) {
          publishState.statusOk = false;
          publishState.statusText = res.error || "Direct GitHub commit failed.";
          return;
        }
        publishState.statusOk = true;
        publishState.publishedUrl = res.destinationUrl;
        publishState.statusText = `Committed Source-Pack (${res.fileCount} files) to ${owner}/${repo}@${branch}. Pages build triggered at ${res.destinationUrl}`;
        app?.announce?.(publishState.statusText);
      } finally {
        publishState.busy = false;
        renderWizardPublishSlot();
      }
      return;
    }

    const slug = String(publishState.slug || "").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      publishState.statusOk = false;
      publishState.statusText = "Enter a valid site slug and Publish Site first.";
      renderWizardPublishSlot();
      return;
    }
    publishState.busy = true;
    publishState.statusOk = true;
    publishState.statusText = "Waiting for passkey step-up (deploy)...";
    renderWizardPublishSlot();
    try {
      const step = await performStepUp({
        scope: "deploy",
        fetchImpl: ctx.fetchImpl || globalThis.fetch,
      });
      if (!step.ok) {
        publishState.statusOk = false;
        publishState.statusText = step.error || "Passkey step-up failed.";
        return;
      }
      const res = await deploySite({
        slug,
        target: chosenTarget,
        config: {},
        grantToken: step.grantToken,
        fetchImpl: ctx.fetchImpl || globalThis.fetch,
      });
      if (!res.ok) {
        publishState.statusOk = false;
        publishState.statusText = res.error || "Permanent deploy failed.";
        return;
      }
      const dep = res.json?.deployment;
      publishState.statusOk = true;
      publishState.statusText = dep?.destinationUrl
        ? `Deployed to ${dep.destinationUrl}`
        : "Permanent deployment succeeded.";
      if (dep?.destinationUrl) {
        publishState.publishedUrl = dep.destinationUrl;
      }
      const hist = await listDeployments({ slug, fetchImpl: ctx.fetchImpl || globalThis.fetch });
      if (hist.ok && Array.isArray(hist.json?.deployments)) {
        publishState.deployments = hist.json.deployments;
      }
      app?.announce?.(publishState.statusText);
    } finally {
      publishState.busy = false;
      renderWizardPublishSlot();
    }
  });

  const historyBtn = doc.createElement("button");
  historyBtn.type = "button";
  historyBtn.id = "wizard-deployments-refresh-btn";
  historyBtn.className = "action-btn";
  historyBtn.textContent = "Deployments";
  historyBtn.addEventListener("click", async () => {
    const slug = String(publishState.slug || "").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) return;
    const hist = await listDeployments({ slug, fetchImpl: ctx.fetchImpl || globalThis.fetch });
    if (hist.ok && Array.isArray(hist.json?.deployments)) {
      publishState.deployments = hist.json.deployments;
      renderWizardPublishSlot();
    }
  });

  const forkBtn = doc.createElement("button");
  forkBtn.type = "button";
  forkBtn.id = "wizard-publish-fork-btn";
  forkBtn.className = "action-btn";
  forkBtn.dataset.action = "fork-world";
  forkBtn.textContent = "Fork This World";
  forkBtn.addEventListener("click", async () => {
    const res = await app?.forkCurrentWorld?.();
    publishState.statusOk = Boolean(res?.ok);
    publishState.statusText = res?.message || res?.error || "Fork finished.";
    renderWizardPublishSlot();
  });

  const patchesBtn = doc.createElement("button");
  patchesBtn.type = "button";
  patchesBtn.id = "wizard-patches-refresh-btn";
  patchesBtn.className = "action-btn";
  patchesBtn.textContent = "Patch Inbox";
  patchesBtn.addEventListener("click", async () => {
    const targetSiteId = publishState.siteId || app?.getActiveSiteMeta?.()?.id || "";
    const res = await app?.fetchPatchesForSite?.(targetSiteId);
    publishState.patches = Array.isArray(res?.patches) ? res.patches : [];
    publishState.statusOk = Boolean(res?.ok);
    publishState.statusText = res?.ok
      ? `Loaded ${publishState.patches.length} patch(es).`
      : res?.error || "Could not load patches.";
    renderWizardPublishSlot();
  });

  deployBar.append(archiveBtn, vaultBtn, targetSelect, cfWrap, deployBtn, historyBtn, forkBtn, patchesBtn);
  parts.push(deployBar);
  if (targetSelect.value === "github-pages") {
    parts.push(ghDirectPanel);
  }

  if (Array.isArray(publishState.deployments) && publishState.deployments.length > 0) {
    const histList = doc.createElement("ul");
    histList.id = "wizard-deployments-list";
    histList.className = "wizard-deployments-list";
    for (const d of publishState.deployments.slice(0, 5)) {
      const li = doc.createElement("li");
      li.textContent = `${d.target} · ${d.status}${d.destinationUrl ? ` · ${d.destinationUrl}` : ""}`;
      histList.append(li);
    }
    parts.push(histList);
  }

  if (Array.isArray(publishState.patches) && publishState.patches.length > 0) {
    const patchInbox = doc.createElement("section");
    patchInbox.id = "wizard-patch-inbox";
    patchInbox.className = "wizard-patch-inbox";
    const patchTitle = doc.createElement("h4");
    patchTitle.textContent = `Patch Inbox (${publishState.patches.length})`;
    patchInbox.append(patchTitle);

    for (const patch of publishState.patches) {
      const card = doc.createElement("article");
      card.className = "wizard-patch-card";
      card.dataset.patchId = String(patch.id || "");
      const heading = doc.createElement("strong");
      heading.textContent = `${patch.title || "Patch"} [${patch.status || "pending"}]`;
      const meta = doc.createElement("span");
      meta.className = "hint-text";
      meta.textContent = `by @${patch.authorHandle || patch.author_handle || "contributor"} · ${patch.patchKind || patch.patch_kind || "patch"}`;
      const diffPre = doc.createElement("pre");
      diffPre.className = "wizard-patch-diff";
      diffPre.textContent = String(
        patch?.diff?.unified_diff || patch.lslPatchSource || patch.lsl_patch_source || "",
      );
      const actionRow = doc.createElement("div");
      actionRow.className = "wizard-deploy-panel";

      const prevBtn = doc.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "action-btn";
      prevBtn.textContent = "Preview Patch in Sandbox";
      prevBtn.addEventListener("click", async () => {
        const res = await app?.previewPatchInSandbox?.(patch);
        publishState.statusOk = Boolean(res?.ok);
        publishState.statusText = res?.ok
          ? `Sandbox preview compiled cleanly (${patch.id}).`
          : res?.error || "Sandbox preview failed.";
        renderWizardPublishSlot();
      });
      actionRow.append(prevBtn);

      if (patch.status !== "merged") {
        const mergeBtn = doc.createElement("button");
        mergeBtn.type = "button";
        mergeBtn.className = "action-btn primary-btn";
        mergeBtn.textContent = "Approve & Merge";
        mergeBtn.addEventListener("click", async () => {
          const targetSiteId = publishState.siteId || app?.getActiveSiteMeta?.()?.id || "";
          const res = await app?.mergePatchForSite?.(patch, targetSiteId);
          if (res?.ok && res?.patch) {
            publishState.patches = publishState.patches.map((p) => (p.id === patch.id ? res.patch : p));
            publishState.statusOk = true;
            publishState.statusText = `Merged patch ${patch.id}.`;
          } else {
            publishState.statusOk = false;
            publishState.statusText = res?.error || "Merge gate failed.";
          }
          renderWizardPublishSlot();
        });
        actionRow.append(mergeBtn);
      } else {
        const rbBtn = doc.createElement("button");
        rbBtn.type = "button";
        rbBtn.className = "action-btn";
        rbBtn.textContent = "Rollback";
        rbBtn.addEventListener("click", async () => {
          const targetSiteId = publishState.siteId || app?.getActiveSiteMeta?.()?.id || "";
          const res = await app?.rollbackPatchForSite?.(patch, targetSiteId);
          if (res?.ok && res?.patch) {
            publishState.patches = publishState.patches.map((p) => (p.id === patch.id ? res.patch : p));
            publishState.statusOk = true;
            publishState.statusText = `Rolled back patch ${patch.id}.`;
          } else {
            publishState.statusOk = false;
            publishState.statusText = res?.error || "Rollback failed.";
          }
          renderWizardPublishSlot();
        });
        actionRow.append(rbBtn);
      }

      const expBtn = doc.createElement("button");
      expBtn.type = "button";
      expBtn.className = "action-btn";
      expBtn.textContent = "Export Git PR";
      expBtn.addEventListener("click", async () => {
        const targetSiteId = publishState.siteId || app?.getActiveSiteMeta?.()?.id || "";
        const res = await app?.exportPatchForSite?.(patch, targetSiteId);
        publishState.patchExportText = res?.ok ? JSON.stringify(res, null, 2) : "";
        publishState.statusOk = Boolean(res?.ok);
        publishState.statusText = res?.ok
          ? `Exported Git PR payload (${res.branch_suggestion || "branch"}).`
          : res?.error || "Export failed.";
        renderWizardPublishSlot();
      });
      actionRow.append(expBtn);

      card.append(heading, meta, diffPre, actionRow);
      patchInbox.append(card);
    }

    if (publishState.patchExportText) {
      const expPre = doc.createElement("pre");
      expPre.className = "wizard-patch-diff";
      expPre.textContent = publishState.patchExportText;
      patchInbox.append(expPre);
    }
    parts.push(patchInbox);
  }

  if (publishState.statusText) {
    const statusEl = doc.createElement("span");
    statusEl.id = "wizard-publish-status";
    statusEl.className = publishState.statusOk
      ? "wizard-publish-status wizard-status-ok"
      : "wizard-publish-status dialog-error";
    statusEl.textContent = publishState.statusText;
    parts.push(statusEl);
  }

  if (publishState.publishedUrl) {
    const link = doc.createElement("a");
    link.id = "wizard-publish-link";
    link.className = "wizard-publish-link";
    link.href = publishState.publishedUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = `Open ${publishState.publishedUrl.replace(/^\./, "")}`;
    parts.push(link);
  }

  currentWizardSlot.replaceChildren(...parts);
  renderMcpTokenSlot();
}

export async function publishSiteAction(ctx) {
  const {
    publishState,
    app,
    fetchImpl,
    fetchSameOriginJson,
    renderWizardPublishSlot,
    renderAll,
    getSessionState,
  } = ctx;

  const snap = getSessionState();
  if (publishState.busy) {
    return { ok: false, status: 409, error: "Publish already in progress." };
  }
  if (!snap.edgeAvailable || !snap.authenticated || !snap.user) {
    publishState.statusText = "Sign in with a passkey on the Edge Worker first.";
    publishState.statusOk = false;
    renderWizardPublishSlot();
    return { ok: false, status: 401, error: publishState.statusText };
  }

  const slug = String(publishState.slug || "").trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    publishState.statusText = "Slug must be 2–49 lowercase letters, digits, or hyphens.";
    publishState.statusOk = false;
    renderWizardPublishSlot();
    return { ok: false, status: 400, error: publishState.statusText };
  }
  publishState.slug = slug;

  const authGen = snap.sessionGeneration;
  const activeHandle = snap.user?.handle;
  publishState.busy = true;
  renderWizardPublishSlot();

  try {
    const transport = app?.getTransport?.();
    let stateJson = null;
    if (transport && typeof transport.exportState === "function") {
      try {
        stateJson = await transport.exportState();
      } catch {
        stateJson = null;
      }
    }

    const cur = getSessionState();
    if (authGen !== cur.sessionGeneration || !cur.authenticated || !cur.user) {
      if (!cur.authenticated || !cur.user) {
        publishState.publishedUrl = "";
      }
      return { ok: false, status: 401, error: "Signed out while publishing." };
    }

    if (!stateJson || typeof stateJson.currentRoom !== "string" || !stateJson.currentRoom) {
      publishState.statusText = "Publishing requires a local world snapshot with currentRoom.";
      publishState.statusOk = false;
      return { ok: false, status: 400, error: publishState.statusText };
    }

    const worldTemplate =
      (typeof stateJson.worldId === "string" && stateJson.worldId) ||
      app?.getWorldId?.() ||
      app?.getWorlds?.()?.[0]?.id ||
      "custom";
    const lslSource =
      (typeof stateJson.lslSource === "string" && stateJson.lslSource.trim()) ||
      (typeof app?.getBlueprint?.()?.lslSource === "string" &&
        app.getBlueprint().lslSource.trim()) ||
      "";
    const title = app?.getScene?.()?.title || worldTemplate;
    const isPublished = Boolean(publishState.published);
    const trimmedSponsor =
      typeof publishState.sponsorUrl === "string"
        ? publishState.sponsorUrl.trim().slice(0, 512)
        : "";
    if (trimmedSponsor && !isSafeHttpUrl(trimmedSponsor)) {
      publishState.statusText = "Support URL must start with https:// or http://.";
      publishState.statusOk = false;
      return { ok: false, status: 400, error: publishState.statusText };
    }
    const presOpts = resolvePresentationOptions(
      publishState,
      app?.getScene?.() || {},
      app?.getBlueprint?.() || {},
      stateJson,
    );
    const nextStateJson = { ...stateJson };
    if (trimmedSponsor) {
      nextStateJson.sponsorUrl = trimmedSponsor;
    } else {
      delete nextStateJson.sponsorUrl;
    }
    for (const key of [
      "sitePresentation",
      "deploySurface",
      "themePreset",
      "design",
      "heroImageUrl",
      "brandAccent",
      "contactEmail",
      "ctaLabel",
      "ctaUrl",
      "copyrightName",
      "customDomain",
      "customTemplateHtml",
    ]) {
      if (presOpts[key]) {
        nextStateJson[key] = presOpts[key];
      } else {
        delete nextStateJson[key];
      }
    }

    const sitePayload = {
      title,
      world_template: worldTemplate,
      state_json: nextStateJson,
      published: isPublished,
      ...(worldTemplate === "custom" && lslSource ? { lsl_source: lslSource } : {}),
    };

    const slugExists = publishState.sites.some((s) => s.slug === slug);
    const syncMeta = await loadSiteSyncMeta(slug);
    const syncCtrl = app?.getSyncController?.();
    let res;
    if (syncCtrl && typeof syncCtrl.syncSiteSave === "function") {
      const syncRes = await syncCtrl.syncSiteSave({
        slug,
        title,
        worldTemplate,
        stateJson: nextStateJson,
        lslSource,
        published: isPublished,
        expectedVersion: syncMeta?.baseVersion,
        baseState: syncMeta?.baseState || null,
        isExisting: slugExists,
      });
      if (syncRes?.queued) {
        publishState.statusOk = true;
        publishState.statusText = `Offline: queued "${slug}" for sync when online.`;
        return syncRes;
      }
      if (syncRes?.conflict) {
        publishState.statusOk = false;
        publishState.statusText = `Sync conflict on "${slug}": choose Local or Server.`;
        return syncRes;
      }
      res = {
        ok: Boolean(syncRes?.ok),
        status: syncRes?.status || (syncRes?.ok ? 200 : 400),
        json: syncRes?.ok ? { ok: true, site: syncRes.site } : { ok: false, error: syncRes?.message },
      };
    } else if (slugExists) {
      const putPayload =
        syncMeta?.baseVersion !== undefined
          ? { ...sitePayload, expectedVersion: syncMeta.baseVersion }
          : sitePayload;
      res = await fetchSameOriginJson(
        `./api/sites/${encodeURIComponent(slug)}/action`,
        {
          method: "PUT",
          body: putPayload,
          fetchImpl,
        },
      );
      const afterPut = getSessionState();
      if (authGen !== afterPut.sessionGeneration || !afterPut.authenticated || !afterPut.user) {
        if (!afterPut.authenticated || !afterPut.user) {
          publishState.publishedUrl = "";
        }
        return { ok: false, status: 401, error: "Signed out while publishing." };
      }
      if (!res.ok && res.status === 404) {
        res = await fetchSameOriginJson("./api/sites", {
          method: "POST",
          body: {
            slug,
            ...sitePayload,
          },
          fetchImpl,
        });
      }
    } else {
      res = await fetchSameOriginJson("./api/sites", {
        method: "POST",
        body: {
          slug,
          ...sitePayload,
        },
        fetchImpl,
      });
      const afterPost = getSessionState();
      if (authGen !== afterPost.sessionGeneration || !afterPost.authenticated || !afterPost.user) {
        if (!afterPost.authenticated || !afterPost.user) {
          publishState.publishedUrl = "";
        }
        return { ok: false, status: 401, error: "Signed out while publishing." };
      }
      if (!res.ok && res.status === 409) {
        const retryPayload =
          syncMeta?.baseVersion !== undefined
            ? { ...sitePayload, expectedVersion: syncMeta.baseVersion }
            : sitePayload;
        res = await fetchSameOriginJson(
          `./api/sites/${encodeURIComponent(slug)}/action`,
          {
            method: "PUT",
            body: retryPayload,
            fetchImpl,
          },
        );
      }
    }

    const endCur = getSessionState();
    if (authGen !== endCur.sessionGeneration || !endCur.authenticated || !endCur.user) {
      if (!endCur.authenticated || !endCur.user) {
        publishState.publishedUrl = "";
      }
      return { ok: false, status: 401, error: "Signed out while publishing." };
    }

    if (!res.ok || !res.json?.ok) {
      publishState.statusText = res.json?.error || `Publish failed (${res.status || "network"}).`;
      publishState.statusOk = false;
      return { ok: false, status: res.status, message: publishState.statusText };
    }

    const savedSite = res.json.site || {
      slug,
      title,
      worldTemplate,
      published: isPublished,
    };
    await saveSiteSyncMeta(savedSite.slug || slug, {
      slug: savedSite.slug || slug,
      baseVersion: Number(savedSite.version ?? (syncMeta?.baseVersion ? syncMeta.baseVersion + 1 : 1)),
      baseState: structuredClone(savedSite.state || stateJson),
    });
    const otherSites = publishState.sites.filter((s) => s.slug !== savedSite.slug);
    publishState.sites = [savedSite, ...otherSites];
    if (!publishState.lastWorldId) {
      publishState.lastWorldId = worldTemplate;
    }
    publishState.publishedUrl = savedSite.published
      ? buildPublicSiteRelativeUrl(activeHandle || endCur.user.handle, savedSite.slug)
      : "";
    publishState.statusOk = true;
    publishState.statusText = savedSite.published
      ? `Published to ${publishState.publishedUrl}`
      : `Saved draft "${savedSite.slug}".`;
    app?.announce?.(publishState.statusText);
    return { ok: true, status: res.status, site: savedSite, url: publishState.publishedUrl };
  } finally {
    publishState.busy = false;
    renderAll();
  }
}

export async function loadPublishedSiteAction(ctx, slug) {
  const {
    publishState,
    app,
    fetchImpl,
    fetchSameOriginJson,
    renderWizardPublishSlot,
    renderAll,
    getSessionState,
    nextLoadGeneration,
    getLoadGeneration,
  } = ctx;

  const snap = getSessionState();
  const clean = String(slug || "").trim().toLowerCase();
  if (!snap.edgeAvailable || !snap.authenticated || !snap.user || !clean) {
    return { ok: false };
  }
  const myLoadGen = nextLoadGeneration();
  const authGen = snap.sessionGeneration;
  const expectedUserId = snap.user?.id;
  const activeHandle = snap.user?.handle;

  const getInvalidation = () => {
    const cur = getSessionState();
    if (
      authGen !== cur.sessionGeneration ||
      !cur.authenticated ||
      !cur.user ||
      cur.user.id !== expectedUserId
    ) {
      return { ok: false, status: 401, cancelled: true, error: "Session changed while loading site." };
    }
    if (myLoadGen !== getLoadGeneration()) {
      return { ok: false, status: 409, cancelled: true, error: "Superseded by newer site load." };
    }
    return null;
  };

  const res = await fetchSameOriginJson(
    `./api/sites/${encodeURIComponent(clean)}`,
    { method: "GET", fetchImpl },
  );
  const afterFetchInvalid = getInvalidation();
  if (afterFetchInvalid) {
    return afterFetchInvalid;
  }
  if (!res.ok || !res.json?.site?.state) {
    publishState.statusText = res.json?.error || "Could not load saved site.";
    publishState.statusOk = false;
    renderWizardPublishSlot();
    return { ok: false, status: res.status };
  }

  const site = res.json.site;
  let importRes;
  try {
    if (typeof app?.importPublishedState === "function") {
      importRes = await app.importPublishedState(site.state);
    } else if (typeof app?.getTransport === "function") {
      importRes = await app.getTransport()?.importState?.(site.state);
    }
  } catch (err) {
    const afterImportErrInvalid = getInvalidation();
    if (afterImportErrInvalid) {
      return afterImportErrInvalid;
    }
    publishState.statusText = err?.message || "Could not import saved site.";
    publishState.statusOk = false;
    renderWizardPublishSlot();
    return { ok: false, status: 500 };
  }

  const afterImportInvalid = getInvalidation();
  if (afterImportInvalid) {
    return afterImportInvalid;
  }
  if (importRes === null || (importRes && importRes.ok === false)) {
    publishState.statusText = importRes?.messages?.[0] || "Could not import saved site.";
    publishState.statusOk = false;
    renderWizardPublishSlot();
    return { ok: false, status: importRes?.status || 400 };
  }

  await saveSiteSyncMeta(site.slug, {
    slug: site.slug,
    baseVersion: Number(site.version ?? 1),
    baseState: structuredClone(site.state),
  });

  publishState.slug = site.slug;
  publishState.slugDirty = true;
  publishState.published = Boolean(site.published);
  publishState.sponsorUrl =
    typeof site.state?.sponsorUrl === "string" ? site.state.sponsorUrl : "";
  publishState.sitePresentation =
    typeof site.state?.sitePresentation === "string" ? site.state.sitePresentation : "";
  publishState.deploySurface =
    typeof site.state?.deploySurface === "string" ? site.state.deploySurface : "hybrid";
  publishState.themePreset =
    typeof site.state?.themePreset === "string" ? site.state.themePreset : "swiss-business";
  publishState.design =
    typeof site.state?.design === "string" ? site.state.design : "";
  publishState.heroImageUrl =
    typeof site.state?.heroImageUrl === "string" ? site.state.heroImageUrl : "";
  publishState.brandAccent =
    typeof site.state?.brandAccent === "string" ? site.state.brandAccent : "#1456b8";
  publishState.contactEmail =
    typeof site.state?.contactEmail === "string" ? site.state.contactEmail : "";
  publishState.ctaLabel =
    typeof site.state?.ctaLabel === "string" ? site.state.ctaLabel : "";
  publishState.ctaUrl =
    typeof site.state?.ctaUrl === "string" ? site.state.ctaUrl : "";
  publishState.copyrightName =
    typeof site.state?.copyrightName === "string" ? site.state.copyrightName : "";
  publishState.customDomain =
    typeof site.state?.customDomain === "string" ? site.state.customDomain : "";
  publishState.customTemplateHtml =
    typeof site.state?.customTemplateHtml === "string"
      ? site.state.customTemplateHtml
      : typeof site.state?.templates?.page === "string"
        ? site.state.templates.page
        : "";
  publishState.publishedUrl = site.published
    ? buildPublicSiteRelativeUrl(activeHandle || getSessionState().user?.handle, site.slug)
    : "";
  publishState.statusOk = true;
  publishState.statusText = `Loaded "${site.slug}".`;
  renderAll();
  return { ok: true, site };
}
