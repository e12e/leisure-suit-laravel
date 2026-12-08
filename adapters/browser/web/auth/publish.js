/**
 * Wizard Edge Site Publishing & Loader Actions.
 */

import { isSafeHttpUrl } from "../modes/helpers.js";
import {
  SLUG_RE,
  buildFallbackNoticeChildren,
  buildPublicSiteRelativeUrl,
} from "./webauthn.js";
import {
  deploySite,
  exportStaticArchive,
  listDeployments,
  performStepUp,
} from "./vault.js";
import { loadSiteSyncMeta, saveSiteSyncMeta } from "../storage.js";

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
  const themePreset = publishState?.themePreset || stateMeta.themePreset || "clean-business";
  const brandAccent = publishState?.brandAccent || stateMeta.brandAccent || "";
  const contactEmail = publishState?.contactEmail || stateMeta.contactEmail || "";
  const ctaLabel = publishState?.ctaLabel || stateMeta.ctaLabel || "";
  const ctaUrl = publishState?.ctaUrl || stateMeta.ctaUrl || "";
  const copyrightName = publishState?.copyrightName || stateMeta.copyrightName || "";
  const customDomain = publishState?.customDomain || stateMeta.customDomain || "";
  if (themePreset) fields.themePreset = String(themePreset).trim();
  if (brandAccent) fields.brandAccent = String(brandAccent).trim();
  if (contactEmail) fields.contactEmail = String(contactEmail).trim();
  if (ctaLabel) fields.ctaLabel = String(ctaLabel).trim();
  if (ctaUrl) fields.ctaUrl = String(ctaUrl).trim();
  if (copyrightName) fields.copyrightName = String(copyrightName).trim();
  if (customDomain) fields.customDomain = String(customDomain).trim();
  return fields;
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
      publicOnly: presOpts.sitePresentation === "standard-web",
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
    const notice = doc.createElement("div");
    notice.id = "wizard-publish-fallback";
    notice.className = "auth-notice wizard-publish-notice";
    notice.append(
      ...buildFallbackNoticeChildren(doc, configuredEdgeUrl, fallbackReason),
      createStaticArchiveButton(doc, app, publishState, currentWizardCtx),
    );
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
  const { changed } = syncWorldContext(activeWorldId);
  if (changed) {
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
    "Theme Preset",
    publishState.themePreset || "clean-business",
    [
      ["clean-business", "Clean Business"],
      ["editorial", "Editorial"],
      ["minimal-studio", "Minimal Studio"],
    ],
    (val) => {
      publishState.themePreset = val;
    },
  );
  addBrandInput(
    "wizard-brand-accent",
    "Brand Accent Color",
    publishState.brandAccent || "#1456b8",
    "#1456b8",
    "text",
    (val) => {
      publishState.brandAccent = val;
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
  brandDetails.append(brandSummary, brandGrid);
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
    loadWrap.append(loadLabel, loadSelect, loadBtn);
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

  const deployBtn = doc.createElement("button");
  deployBtn.type = "button";
  deployBtn.id = "wizard-deploy-permanent-btn";
  deployBtn.className = "action-btn primary-btn";
  deployBtn.disabled = publishState.busy;
  deployBtn.textContent = "Deploy Permanently";
  deployBtn.addEventListener("click", async () => {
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
      const chosenTarget = targetSelect.value;
      const res = await deploySite({
        slug,
        target: chosenTarget,
        config:
          chosenTarget === "github-pages"
            ? { includeCloudflareWorkflow: Boolean(publishState.includeCloudflareWorkflow) }
            : {},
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

  deployBar.append(archiveBtn, vaultBtn, targetSelect, cfWrap, deployBtn, historyBtn);
  parts.push(deployBar);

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
      "themePreset",
      "brandAccent",
      "contactEmail",
      "ctaLabel",
      "ctaUrl",
      "copyrightName",
      "customDomain",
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
  publishState.themePreset =
    typeof site.state?.themePreset === "string" ? site.state.themePreset : "clean-business";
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
  publishState.publishedUrl = site.published
    ? buildPublicSiteRelativeUrl(activeHandle || getSessionState().user?.handle, site.slug)
    : "";
  publishState.statusOk = true;
  publishState.statusText = `Loaded "${site.slug}".`;
  renderAll();
  return { ok: true, site };
}
