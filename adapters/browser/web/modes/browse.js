/**
 * Browse / Wiki Reader View (modes/browse.js):
 * - Driven 100% by compiled #lang lsl IR (defaultScope, createKinds, markdownExcerpt, markdownToc).
 * - Zero-ejection Wiki directory, live instant search, + New <Kind>, inline [[redlink]] creation,
 *   65ch Article Reader, collapsible On This Page TOC, Backlinks/Revisions <details> drawers,
 *   and history.pushState / popstate navigation.
 */

import {
  buildOpmlXml,
  isFeedWorld,
  parseOpmlXml,
  refreshAllFeedsInApp,
  resolveFeedSchemaKinds,
  syncFeedIntoApp,
} from "../rss-client.js";
import {
  buildCatalogPackSection,
  findCatalogPackUrl,
} from "./catalog-pack.js";
import { getMapThemeForWorld } from "../map.js";
import {
  computeBacklinks,
  fallbackMarkdownExcerpt,
  fallbackMarkdownToc,
  normalizeLookupKey,
  renderMarkdownDom,
} from "./markdown.js";
import {
  attachMediaFieldControls,
  buildPropFieldInput,
  filterGuestSearchHits,
  filterGuestVisibleThings,
  filterSelectableKinds,
  findAuthUnlockThing,
  getPreferredCreateKinds,
  getRoomRouteMap,
  humanizePropName,
  isSafeHttpUrl,
  isSafeMailto,
  isSafeMediaImageUrl,
  readPropInputs,
  readWikiSlugFromLocation,
  slugifyText,
  unlockAuthWithHint,
  writeWikiLocation,
} from "./helpers.js";

function getExcerpt(app, text, maxLen = 160) {
  const raw = String(text ?? "");
  if (!raw.trim()) return "";
  if (typeof app?.markdownExcerpt === "function") {
    return app.markdownExcerpt(raw, maxLen);
  }
  return fallbackMarkdownExcerpt(raw, maxLen);
}

function getToc(app, text) {
  const raw = String(text ?? "");
  if (!raw.trim()) return [];
  if (typeof app?.markdownToc === "function") {
    return app.markdownToc(raw);
  }
  return fallbackMarkdownToc(raw);
}

function buildArticleHref(worldId, thing) {
  const slug = encodeURIComponent(String(thing?.properties?.slug || thing?.id || ""));
  const wid = worldId ? `world=${encodeURIComponent(worldId)}&` : "";
  return `#${wid}mode=browse&wiki=${slug}`;
}

function isModifiedClick(ev) {
  return Boolean(
    ev?.metaKey ||
      ev?.ctrlKey ||
      ev?.shiftKey ||
      (typeof ev?.button === "number" && ev.button !== 0),
  );
}

function openComposeOrFallback(ctx, opts) {
  if (typeof ctx?.openComposeModal === "function") {
    ctx.openComposeModal(opts);
    return;
  }
  if (typeof ctx?.app?.openCompose === "function") {
    ctx.app.openCompose(opts);
    return;
  }
  ctx?.prefillWizardCreate?.(opts?.kind, opts);
}

function navigateToArticle(ctx, thing, opts = {}) {
  if (typeof ctx?.openArticle === "function") {
    ctx.openArticle(thing, opts);
    return;
  }
  const { browseState } = ctx;
  const slug = String(thing?.properties?.slug || thing?.id || "");
  const worldId = ctx?.app?.getWorldId?.() || "";
  browseState.lastTriggerThingId = opts.triggerThingId || thing.id;
  browseState.selectedThingId = thing.id;
  browseState.inlineEdit = Boolean(opts.editMode);
  browseState.inlineSubmitting = false;
  browseState.inlineDraftValues = {};
  browseState.inlineUnlockHint = null;
  browseState.readerStatus = "";
  browseState.readerOk = true;
  browseState.pendingFocusTarget = "article";
  if (opts.pushHistory !== false) {
    browseState.historyDepth = (browseState.historyDepth || 0) + 1;
    writeWikiLocation(slug, {
      push: true,
      worldId,
      stateObj: {
        mode: "browse",
        worldId,
        wikiSlug: slug,
        thingId: thing.id,
        depth: browseState.historyDepth,
      },
    });
  }
  renderBrowseView(ctx);
}

function goBackToDirectory(ctx) {
  if (typeof ctx?.goBackFromArticle === "function") {
    ctx.goBackFromArticle();
    return;
  }
  const { browseState } = ctx;
  const worldId = ctx?.app?.getWorldId?.() || "";
  if (
    browseState.historyDepth > 0 &&
    typeof globalThis.window?.history?.back === "function"
  ) {
    globalThis.window.history.back();
    return;
  }
  browseState.selectedThingId = "";
  browseState.inlineEdit = false;
  browseState.inlineSubmitting = false;
  browseState.inlineDraftValues = {};
  browseState.inlineUnlockHint = null;
  browseState.readerStatus = "";
  browseState.pendingFocusTarget = "index";
  writeWikiLocation("", {
    push: true,
    worldId,
    stateObj: { mode: "browse", worldId, wikiSlug: "", depth: 0 },
  });
  renderBrowseView(ctx);
}

function resolveBrowseArchetype(scene, blueprint, visibleThings, designView) {
  const effectiveDesign = String(
    designView || scene?.design || blueprint?.design || "",
  )
    .trim()
    .toLowerCase();
  const sitePresentation = String(
    scene?.designPreset?.sitePresentation ||
      blueprint?.designPreset?.sitePresentation ||
      "",
  )
    .trim()
    .toLowerCase();

  if (
    effectiveDesign === "catalog-store" ||
    effectiveDesign === "workgroups-catalog" ||
    effectiveDesign === "storefront" ||
    sitePresentation === "catalog-store"
  ) {
    return "catalog-store";
  }
  const pricedCount = (visibleThings || []).filter(
    (t) =>
      t?.properties &&
      t.properties.price !== undefined &&
      t.properties.price !== null &&
      String(t.properties.price).trim() !== "" &&
      (t.properties.image || t.properties.category),
  ).length;
  if (pricedCount >= 3) {
    return "catalog-store";
  }
  if (isFeedWorld(scene, blueprint)) {
    return "feed";
  }
  if (
    sitePresentation === "standard-web" ||
    effectiveDesign === "swiss-business" ||
    effectiveDesign === "classic-editorial" ||
    effectiveDesign === "warm-craft" ||
    effectiveDesign === "minimal-studio"
  ) {
    return "standard-web";
  }
  if (
    sitePresentation === "wiki-design" ||
    sitePresentation === "corporate-wiki" ||
    effectiveDesign === "wikipedia" ||
    effectiveDesign === "dokuwiki" ||
    effectiveDesign === "c2wiki" ||
    effectiveDesign === "corporate-wiki" ||
    effectiveDesign === "docs-handbook"
  ) {
    return "wiki";
  }
  const hasStreamKind = (visibleThings || []).some((t) => {
    const k = String(t?.kind || "").toLowerCase();
    return k === "chirp" || k === "post" || k === "article";
  });
  if (hasStreamKind && !effectiveDesign) {
    return "feed";
  }
  return "editorial";
}

function renderBrowseRecordCard(doc, thing, scene, roomMap, worldId, ctx, archetype = "editorial") {
  const card = doc.createElement("article");
  card.className = "record-card";
  card.dataset.kind = thing.kind || "thing";
  card.dataset.entityId = thing.id || "";

  const props =
    thing.properties && typeof thing.properties === "object" ? thing.properties : {};
  const titleText = String(
    props.title || props.role || props.name || thing.name || thing.id,
  );
  const readable = Boolean(thing.isContent || props.body || props.summary);
  const photoUrl = [props.photo, props.avatar, props.image]
    .find((candidate) => isSafeMediaImageUrl(candidate));
  const priceText =
    typeof props.price === "number"
      ? `$${props.price}`
      : typeof props.price === "string" && props.price.trim()
        ? props.price.trim()
        : "";
  const isProductCard =
    archetype === "catalog-store" && Boolean(priceText || props.category || photoUrl);
  const authenticated = Boolean(scene?.flags?.authenticated);

  if (isProductCard) {
    card.classList.add("is-product-card");
    if (photoUrl) {
      const mediaLink = doc.createElement("a");
      mediaLink.href = buildArticleHref(worldId, thing);
      mediaLink.className = "product-card-media";
      mediaLink.dataset.readThingId = thing.id;
      mediaLink.addEventListener("click", (ev) => {
        if (isModifiedClick(ev)) return;
        ev?.preventDefault?.();
        navigateToArticle(ctx, thing, { triggerThingId: thing.id });
        ctx.announce?.(`Opened ${titleText}.`);
      });
      const thumb = doc.createElement("img");
      thumb.src = photoUrl;
      thumb.alt = titleText;
      thumb.loading = "lazy";
      thumb.decoding = "async";
      mediaLink.append(thumb);
      card.append(mediaLink);
    }

    const bodyWrap = doc.createElement("div");
    bodyWrap.className = "product-card-body";

    if (props.category) {
      const catEl = doc.createElement("span");
      catEl.className = "product-card-eyebrow";
      catEl.textContent = String(props.category);
      bodyWrap.append(catEl);
    }

    const titleEl = doc.createElement("h4");
    titleEl.className = "record-card-title";
    const titleLink = doc.createElement("a");
    titleLink.href = buildArticleHref(worldId, thing);
    titleLink.className = "record-card-title-link";
    titleLink.dataset.readThingId = thing.id;
    titleLink.textContent = titleText;
    titleLink.addEventListener("click", (ev) => {
      if (isModifiedClick(ev)) return;
      ev?.preventDefault?.();
      navigateToArticle(ctx, thing, { triggerThingId: thing.id });
      ctx.announce?.(`Opened ${titleText}.`);
    });
    titleEl.append(titleLink);
    bodyWrap.append(titleEl);

    if (priceText) {
      const priceEl = doc.createElement("div");
      priceEl.className = "product-card-price";
      priceEl.textContent = priceText;
      bodyWrap.append(priceEl);
    }

    const excerptSource =
      props.summary || props.body || props.description || thing.description || "";
    if (excerptSource) {
      const bodyP = doc.createElement("p");
      bodyP.className = "record-body";
      bodyP.textContent = getExcerpt(ctx.app, excerptSource, 120);
      bodyWrap.append(bodyP);
    }

    card.append(bodyWrap);

    const footer = doc.createElement("div");
    footer.className = "record-card-footer";
    const locSpan = doc.createElement("span");
    locSpan.className = "record-provenance";
    const roomInfo = roomMap.get(thing.roomId);
    locSpan.textContent = roomInfo?.name || roomInfo?.route || "";
    const actions = doc.createElement("div");
    actions.className = "record-actions";
    const readBtn = doc.createElement("button");
    readBtn.type = "button";
    readBtn.className = "action-btn primary-btn";
    readBtn.dataset.readThingId = thing.id;
    readBtn.textContent = "Details";
    readBtn.addEventListener("click", () => {
      navigateToArticle(ctx, thing, { triggerThingId: thing.id });
      ctx.announce?.(`Opened ${titleText}.`);
    });
    actions.append(readBtn);
    footer.append(locSpan, actions);
    card.append(footer);
    return card;
  }

  const top = doc.createElement("div");
  top.className = "record-card-header";

  if (photoUrl) {
    const thumb = doc.createElement("img");
    thumb.className = "record-card-thumb";
    thumb.src = photoUrl;
    thumb.alt = `${titleText} illustration`;
    card.append(thumb);
  }

  const titleEl = doc.createElement("h4");
  titleEl.className = "record-card-title";
  if (readable) {
    const titleLink = doc.createElement("a");
    titleLink.href = buildArticleHref(worldId, thing);
    titleLink.className = "record-card-title-link";
    titleLink.dataset.readThingId = thing.id;
    titleLink.textContent = titleText;
    titleLink.addEventListener("click", (ev) => {
      if (isModifiedClick(ev)) return;
      ev?.preventDefault?.();
      navigateToArticle(ctx, thing, { triggerThingId: thing.id });
      ctx.announce?.(`Opened ${titleText}.`);
    });
    titleEl.append(titleLink);
  } else {
    titleEl.textContent = titleText;
  }

  const showAdminBadges =
    authenticated || (archetype !== "standard-web" && archetype !== "catalog-store");
  const badges = doc.createElement("div");
  badges.className = "record-badges";

  if (showAdminBadges) {
    const kindBadge = doc.createElement("span");
    kindBadge.className = "route-pill";
    kindBadge.textContent = String(thing.kind || "thing");
    badges.append(kindBadge);

    if (typeof props.published === "boolean") {
      const pubBadge = doc.createElement("span");
      pubBadge.className = "status-badge";
      pubBadge.dataset.statusKind = props.published ? "ok" : "err";
      pubBadge.textContent = props.published ? "Published" : "Draft";
      badges.append(pubBadge);
    }
  }

  if (typeof props.vip === "boolean") {
    const vipBadge = doc.createElement("span");
    vipBadge.className = "status-badge";
    vipBadge.dataset.auth = String(props.vip);
    vipBadge.textContent = props.vip ? "VIP" : "Regular";
    badges.append(vipBadge);
  }

  if (priceText) {
    const priceBadge = doc.createElement("span");
    priceBadge.className = "route-pill";
    priceBadge.textContent = priceText;
    badges.append(priceBadge);
  }

  if (typeof props.years === "number") {
    const yearsBadge = doc.createElement("span");
    yearsBadge.className = "route-pill";
    yearsBadge.textContent = `${props.years} yrs`;
    badges.append(yearsBadge);
  }

  if (badges.children.length > 0) {
    top.append(titleEl, badges);
  } else {
    top.append(titleEl);
  }
  card.append(top);

  if (props.headline || props.company) {
    const subP = doc.createElement("p");
    subP.className = "record-subtitle";
    subP.textContent = [props.headline, props.company].filter(Boolean).join(" @ ");
    card.append(subP);
  }

  const excerptSource =
    props.body || props.summary || props.description || thing.description || "";
  if (excerptSource) {
    const bodyP = doc.createElement("p");
    bodyP.className = "record-body";
    bodyP.textContent = getExcerpt(ctx.app, excerptSource, 160);
    card.append(bodyP);
  }

  if (props.skills) {
    const skillsP = doc.createElement("p");
    skillsP.className = "record-meta-line";
    skillsP.textContent = `Skills: ${props.skills}`;
    card.append(skillsP);
  }

  const rawUrl = props.website || props.url;
  if (isSafeHttpUrl(rawUrl) || isSafeMailto(props.email)) {
    const linksRow = doc.createElement("div");
    linksRow.className = "record-links";
    if (isSafeHttpUrl(rawUrl)) {
      const a = doc.createElement("a");
      a.href = rawUrl.trim();
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.className = "record-link";
      a.textContent = `Open Page (${rawUrl.trim()})`;
      linksRow.append(a);
    }
    if (isSafeMailto(props.email)) {
      const mail = doc.createElement("a");
      mail.href = `mailto:${props.email.trim()}`;
      mail.className = "record-link";
      mail.textContent = props.email.trim();
      linksRow.append(mail);
    }
    card.append(linksRow);
  }

  const tabLinks = Array.isArray(scene?.relations?.tab) ? scene.relations.tab : [];
  if (thing.kind === "guest") {
    const guestDrinks = tabLinks
      .filter(([fromId]) => fromId === thing.id)
      .map(([, toId]) => toId);
    const tabP = doc.createElement("p");
    tabP.className = "record-meta-line";
    tabP.textContent =
      guestDrinks.length > 0
        ? `Active tab: ${guestDrinks.join(", ")}`
        : "Active tab: empty";
    card.append(tabP);
  }

  const footer = doc.createElement("div");
  footer.className = "record-card-footer";

  const locSpan = doc.createElement("span");
  locSpan.className = "record-provenance";
  if (thing.ownerId === "player" || !thing.roomId) {
    locSpan.textContent = "Inventory";
  } else {
    const roomInfo = roomMap.get(thing.roomId);
    locSpan.textContent = roomInfo?.name || roomInfo?.route || thing.roomId;
  }

  const actions = doc.createElement("div");
  actions.className = "record-actions";

  if (readable) {
    const readBtn = doc.createElement("button");
    readBtn.type = "button";
    readBtn.className = "action-btn primary-btn";
    readBtn.dataset.readThingId = thing.id;
    readBtn.textContent = "Read Article";
    readBtn.addEventListener("click", () => {
      navigateToArticle(ctx, thing, { triggerThingId: thing.id });
      ctx.announce?.(`Opened ${titleText}.`);
    });
    actions.append(readBtn);
  } else {
    const viewBtn = doc.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "action-btn primary-btn";
    viewBtn.dataset.readThingId = thing.id;
    viewBtn.textContent = "View";
    viewBtn.addEventListener("click", () => {
      navigateToArticle(ctx, thing, { triggerThingId: thing.id });
      ctx.announce?.(`Opened ${titleText}.`);
    });

    const editBtn = doc.createElement("button");
    editBtn.type = "button";
    editBtn.className = "action-btn";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => {
      navigateToArticle(ctx, thing, { triggerThingId: thing.id, editMode: true });
      ctx.announce?.(`Editing ${titleText}.`);
    });

    actions.append(viewBtn, editBtn);
  }

  if (readable && (typeof props.read === "boolean" || typeof props.starred === "boolean")) {
    if (typeof props.read === "boolean") {
      const readToggleBtn = doc.createElement("button");
      readToggleBtn.type = "button";
      readToggleBtn.className = "action-btn";
      readToggleBtn.setAttribute("aria-pressed", String(Boolean(props.read)));
      readToggleBtn.textContent = props.read ? "Read" : "Mark Read";
      readToggleBtn.addEventListener("click", async () => {
        const res = await ctx.app?.runAction?.(
          "update",
          thing.id,
          null,
          { read: !props.read },
          `UPDATE ${thing.name || thing.id}`,
        );
        ctx.browseState.rssOk = res?.ok !== false;
        ctx.browseState.rssStatus =
          res?.ok === false
            ? res?.messages?.[0] || "Sign in or unlock Reader Pass to update articles."
            : !props.read
              ? `Marked "${titleText}" read.`
              : `Marked "${titleText}" unread.`;
        ctx.announce?.(ctx.browseState.rssStatus);
        renderBrowseView(ctx);
      });
      actions.append(readToggleBtn);
    }
    if (typeof props.starred === "boolean") {
      const starBtn = doc.createElement("button");
      starBtn.type = "button";
      starBtn.className = "action-btn";
      starBtn.setAttribute("aria-pressed", String(Boolean(props.starred)));
      starBtn.textContent = props.starred ? "Starred" : "Star";
      starBtn.addEventListener("click", async () => {
        const res = await ctx.app?.runAction?.(
          "update",
          thing.id,
          null,
          { starred: !props.starred },
          `UPDATE ${thing.name || thing.id}`,
        );
        ctx.browseState.rssOk = res?.ok !== false;
        ctx.browseState.rssStatus =
          res?.ok === false
            ? res?.messages?.[0] || "Sign in or unlock Reader Pass to star articles."
            : !props.starred
              ? `Starred "${titleText}".`
              : `Unstarred "${titleText}".`;
        ctx.announce?.(ctx.browseState.rssStatus);
        renderBrowseView(ctx);
      });
      actions.append(starBtn);
    }
  }

  footer.append(locSpan, actions);
  card.append(footer);
  return card;
}

function isCommentRecord(thing) {
  if (!thing || typeof thing !== "object") return false;
  const k = String(thing.kind || "").trim().toLowerCase();
  if (k === "comment" || k === "reply") return true;
  const p = thing.properties || thing.props || {};
  const hasTarget = Boolean(
    p["target-slug"] || p.targetSlug || p["post-slug"] || p.postSlug,
  );
  return hasTarget && k !== "post" && k !== "article" && k !== "wikipage" && k !== "page";
}

function findCommentCreateKind(scene, blueprint) {
  const cks = Array.isArray(blueprint?.createKinds)
    ? blueprint.createKinds
    : Array.isArray(scene?.createKinds)
      ? scene.createKinds
      : [];
  return (
    cks.find((ck) => String(ck?.kind || "").toLowerCase() === "comment") ||
    cks.find((ck) =>
      Array.isArray(ck?.properties) &&
      ck.properties.some((p) =>
        ["target-slug", "post-slug", "parent-slug"].includes(String(p?.name || "").toLowerCase()),
      ),
    ) ||
    null
  );
}

function collectArticleComments(allThings, targetThing) {
  if (!Array.isArray(allThings) || !targetThing) return [];
  const p0 = targetThing.properties || targetThing.props || {};
  const targets = new Set(
    [p0.slug, targetThing.slug, targetThing.id, p0.title, targetThing.name]
      .map((v) => normalizeLookupKey(v))
      .filter(Boolean),
  );
  if (targets.size === 0) return [];
  return allThings.filter((item) => {
    if (!item || !isCommentRecord(item)) return false;
    const p = item.properties || item.props || {};
    if (p.published === false) return false;
    const ref = normalizeLookupKey(
      p["target-slug"] || p.targetSlug || p["post-slug"] || p.postSlug || p["parent-slug"] || p.parentSlug || "",
    );
    return Boolean(ref && targets.has(ref));
  });
}

function renderArticleReaderPanel(doc, thing, scene, blueprint, roomMap, allThings, worldId, ctx) {
  const { app, browseState, announce } = ctx;
  const props =
    thing.properties && typeof thing.properties === "object" ? thing.properties : {};
  const titleText = String(
    props.title || props.role || props.name || thing.name || thing.id,
  );
  const backlinksMap = computeBacklinks(allThings);
  const inbound = backlinksMap.get(thing.id) || [];
  const revisions = Array.isArray(scene?.revisions?.[thing.id])
    ? scene.revisions[thing.id]
    : [];

  doc.title = `${titleText} — ${scene?.title || "Wiki"} | Leisure Suit Laravel`;

  const panel = doc.createElement("article");
  panel.id = "browse-article-reader";
  panel.className = "panel article-reader";
  panel.setAttribute("aria-labelledby", "article-reader-title");

  const topBar = doc.createElement("div");
  topBar.className = "section-bar";

  const backBtn = doc.createElement("button");
  backBtn.type = "button";
  backBtn.id = "article-back-btn";
  backBtn.className = "action-btn";
  const stackLen = Array.isArray(browseState.articleStack) ? browseState.articleStack.length : 0;
  backBtn.textContent = stackLen > 1 || browseState.historyDepth > 1 ? "Back" : "Back to Directory";
  backBtn.addEventListener("click", () => {
    goBackToDirectory(ctx);
  });

  const actionGroup = doc.createElement("div");
  actionGroup.className = "record-actions";

  const inlineEditBtn = doc.createElement("button");
  inlineEditBtn.type = "button";
  inlineEditBtn.id = "article-inline-edit-btn";
  inlineEditBtn.className = "action-btn";
  inlineEditBtn.textContent = browseState.inlineEdit ? "Cancel Edit" : "Edit Inline";
  inlineEditBtn.addEventListener("click", () => {
    browseState.inlineEdit = !browseState.inlineEdit;
    browseState.readerStatus = "";
    browseState.inlineUnlockHint = null;
    if (!browseState.inlineEdit) {
      browseState.inlineDraftValues = {};
    }
    renderBrowseView(ctx);
  });

  const moreMenu = doc.createElement("details");
  moreMenu.className = "article-more-menu";
  const moreSummary = doc.createElement("summary");
  moreSummary.className = "action-btn";
  moreSummary.setAttribute("aria-label", "More article actions");
  moreSummary.textContent = "⋯";
  const moreList = doc.createElement("div");
  moreList.className = "article-more-actions";

  const advBtn = doc.createElement("button");
  advBtn.type = "button";
  advBtn.className = "action-btn";
  advBtn.textContent = "Open in Game";
  advBtn.addEventListener("click", () => {
    ctx.inspectThingInAdventure(thing.id, thing.roomId || null);
  });

  const wizBtn = doc.createElement("button");
  wizBtn.type = "button";
  wizBtn.className = "action-btn";
  wizBtn.textContent = "Edit in Build";
  wizBtn.addEventListener("click", () => {
    ctx.openThingInWizard(thing.id);
  });

  moreList.append(advBtn, wizBtn);
  moreMenu.append(moreSummary, moreList);

  const recVoiceBtn = doc.createElement("button");
  recVoiceBtn.type = "button";
  recVoiceBtn.id = "article-record-voiceover-btn";
  recVoiceBtn.className = "action-btn";
  recVoiceBtn.textContent = "Record Voiceover";
  recVoiceBtn.addEventListener("click", () => {
    const voText = String(props.body || props.summary || thing.description || titleText);
    app?.openVoiceoverRecorder?.({
      text: voText,
      speaker: "narrator",
      label: titleText,
    });
  });

  actionGroup.append(recVoiceBtn, inlineEditBtn, moreMenu);
  topBar.append(backBtn, actionGroup);
  panel.append(topBar);

  const h3 = doc.createElement("h3");
  h3.id = "article-reader-title";
  h3.className = "article-reader-heading";
  h3.tabIndex = -1;
  h3.textContent = titleText;
  panel.append(h3);

  const readerPhotoUrl = [props.photo, props.avatar, props.image]
    .find((candidate) => isSafeMediaImageUrl(candidate));
  if (readerPhotoUrl && !browseState.inlineEdit) {
    const photoWrap = doc.createElement("div");
    photoWrap.className = "article-headshot-wrap";
    const img = doc.createElement("img");
    img.id = "article-headshot-img";
    img.className =
      thing.kind === "contact" || thing.kind === "person"
        ? "article-headshot-img is-portrait"
        : "article-headshot-img";
    img.src = readerPhotoUrl;
    img.alt = `${titleText} photo`;
    photoWrap.append(img);
    panel.append(photoWrap);
  }

  const metaLine = doc.createElement("p");
  metaLine.className = "record-meta-line";
  const rInfo = roomMap.get(thing.roomId);
  metaLine.textContent = [
    thing.kind,
    props.slug ? `/${props.slug}` : "",
    rInfo?.name || rInfo?.route || "",
    typeof props.published === "boolean"
      ? props.published
        ? "Published"
        : "Draft"
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  panel.append(metaLine);

  const authenticated = Boolean(scene?.flags?.authenticated);
  const authItem = findAuthUnlockThing(scene, blueprint, browseState.inlineUnlockHint);

  if (browseState.readerStatus) {
    const statusP = doc.createElement("p");
    statusP.className = browseState.readerOk ? "wizard-status-ok" : "dialog-error";
    statusP.textContent = browseState.readerStatus;
    panel.append(statusP);
  }

  const showUnlockBtn =
    !authenticated &&
    authItem &&
    (browseState.inlineEdit || (browseState.readerStatus && !browseState.readerOk));
  if (showUnlockBtn) {
    const unlockBtn = doc.createElement("button");
    unlockBtn.type = "button";
    unlockBtn.id = "article-inline-unlock-btn";
    unlockBtn.className = "action-btn primary-btn";
    const vLabel =
      (authItem.unlockVerb || "use").charAt(0).toUpperCase() +
      (authItem.unlockVerb || "use").slice(1);
    unlockBtn.textContent = `${vLabel} ${authItem.name} (Unlock)`;
    unlockBtn.addEventListener("click", async () => {
      const unlockRes = await unlockAuthWithHint(app, browseState.inlineUnlockHint);
      browseState.readerOk = Boolean(unlockRes?.ok);
      browseState.readerStatus = unlockRes?.ok
        ? `${unlockRes.res?.messages?.[0] || "Unlocked."} Click Save Revision to apply.`
        : unlockRes?.res?.messages?.[0] || "Unlock failed.";
      if (unlockRes?.ok) {
        browseState.inlineUnlockHint = null;
      }
      renderBrowseView(ctx);
      announce?.(browseState.readerStatus);
    });
    panel.append(unlockBtn);
  }

  const bodyText = String(props.body || props.summary || thing.description || "");

  if (browseState.inlineEdit) {
    const editForm = doc.createElement("form");
    editForm.id = "article-inline-edit-form";
    editForm.className = "wizard-form";
    const kindDef = scene.kinds?.[thing.kind];
    const kindProps = Array.isArray(kindDef?.properties) ? kindDef.properties : [];
    const propInputs = [];
    for (const pd of kindProps) {
      const hasDraft = Object.prototype.hasOwnProperty.call(
        browseState.inlineDraftValues || {},
        pd.name,
      );
      const initVal = hasDraft ? browseState.inlineDraftValues[pd.name] : props[pd.name];
      const { wrapper, input } = buildPropFieldInput(
        doc,
        "article-edit",
        pd,
        initVal,
      );
      input.addEventListener?.("input", () => {
        browseState.inlineDraftValues[pd.name] =
          input.dataset.propType === "boolean" ? Boolean(input.checked) : String(input.value ?? "");
      });
      input.addEventListener?.("change", () => {
        browseState.inlineDraftValues[pd.name] =
          input.dataset.propType === "boolean" ? Boolean(input.checked) : String(input.value ?? "");
      });
      attachMediaFieldControls({
        doc,
        app,
        propName: pd.name,
        kindName: thing.kind,
        inputEl: input,
        wrapperEl: wrapper,
        onChange: (val) => {
          browseState.inlineDraftValues[pd.name] = val;
        },
        labelPrefix: titleText,
      });
      propInputs.push(input);
      editForm.append(wrapper);
    }
    const saveBtn = doc.createElement("button");
    saveBtn.type = "submit";
    saveBtn.id = "article-inline-save-btn";
    saveBtn.className = "action-btn primary-btn";
    saveBtn.disabled = Boolean(browseState.inlineSubmitting);
    saveBtn.textContent = "Save Revision";
    editForm.append(saveBtn);

    editForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (browseState.inlineSubmitting) return;
      for (const inp of propInputs) {
        const pName = inp.dataset?.propName;
        if (!pName) continue;
        browseState.inlineDraftValues[pName] =
          inp.dataset.propType === "boolean" ? Boolean(inp.checked) : String(inp.value ?? "");
      }
      if (typeof editForm.checkValidity === "function" && !editForm.checkValidity()) {
        editForm.reportValidity?.();
        return;
      }
      const parsed = readPropInputs(propInputs);
      if (parsed.error) {
        browseState.readerOk = false;
        browseState.readerStatus = parsed.error;
        renderBrowseView(ctx);
        announce?.(parsed.error);
        return;
      }
      browseState.inlineSubmitting = true;
      saveBtn.disabled = true;
      try {
        const res = await app.runAction(
          "update",
          thing.id,
          null,
          parsed.payload,
          `UPDATE ${thing.name}`,
        );
        browseState.inlineSubmitting = false;
        browseState.readerOk = Boolean(res?.ok);
        browseState.readerStatus =
          res?.messages?.[0] || (res?.ok ? "Revision saved." : "Update refused.");
        browseState.inlineUnlockHint = res?.ok ? null : res?.unlockHint || null;
        if (res?.ok) {
          browseState.inlineEdit = false;
          browseState.inlineDraftValues = {};
        }
        renderBrowseView(ctx);
        announce?.(browseState.readerStatus);
      } finally {
        browseState.inlineSubmitting = false;
        saveBtn.disabled = false;
      }
    });
    panel.append(editForm);
  } else {
    const toc = getToc(app, bodyText);
    if (toc.length > 0) {
      const tocDetails = doc.createElement("details");
      tocDetails.className = "article-subsection article-toc article-drawer";
      const tocSummary = doc.createElement("summary");
      tocSummary.textContent = `On This Page (${toc.length})`;
      tocDetails.append(tocSummary);

      const nav = doc.createElement("nav");
      nav.setAttribute("aria-label", "On this page");
      const ul = doc.createElement("ul");
      ul.className = "toc-list";
      for (const entry of toc) {
        const li = doc.createElement("li");
        li.className = `toc-level-${entry.level}`;
        const a = doc.createElement("a");
        a.href = `#${entry.anchor}`;
        a.textContent = entry.text;
        a.addEventListener("click", (ev) => {
          ev?.preventDefault?.();
          let targetHeading = null;
          if (typeof doc.getElementById === "function") {
            const byId = doc.getElementById(entry.anchor);
            if (byId && (!panel.contains || panel.contains(byId))) {
              targetHeading = byId;
            }
          }
          if (!targetHeading && typeof panel.querySelector === "function") {
            const escaped =
              typeof globalThis.CSS?.escape === "function"
                ? globalThis.CSS.escape(entry.anchor)
                : entry.anchor;
            targetHeading = panel.querySelector(`#${escaped}`);
          }
          targetHeading?.scrollIntoView?.({ block: "start" });
          targetHeading?.focus?.({ preventScroll: true });
        });
        li.append(a);
        ul.append(li);
      }
      nav.append(ul);
      tocDetails.append(nav);
      panel.append(tocDetails);
    }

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
      panel.append(dl);
    }

    const prose = renderMarkdownDom(doc, bodyText, allThings, {
      buildWikiHref: (resolved) => buildArticleHref(worldId, resolved),
      onWorldTeleport: async (targetWorldId, roomRoute) => {
        const res = await app?.teleportToWorldRoute?.(targetWorldId, roomRoute);
        if (res && res.ok === false) {
          browseState.readerOk = false;
          browseState.readerStatus = res.messages?.[0] || "Unknown teleport target.";
          announce?.(browseState.readerStatus);
          renderBrowseView(ctx);
        }
      },
      onStageLink: async (stageRef) => {
        const res = await app?.enterStagePortal?.(stageRef);
        if (res && res.ok === false) {
          browseState.readerOk = false;
          browseState.readerStatus = res.error || "Stage portal unavailable.";
          announce?.(browseState.readerStatus);
        }
        renderBrowseView(ctx);
      },
      onWikilink: (resolved) => {
        navigateToArticle(ctx, resolved);
        announce?.(`Navigated to ${resolved.properties?.title || resolved.name}.`);
      },
      onMissingWikilink: (targetName) => {
        openComposeOrFallback(ctx, {
          kind: thing.kind,
          title: targetName,
          slug: slugifyText(targetName),
          onCreated: () => {
            renderBrowseView(ctx);
          },
        });
        announce?.(`Creating missing page "${targetName}".`);
      },
    });
    panel.append(prose);
    void app?.hydrateXanaduTransclusions?.(prose);
  }

  // Collapsible Backlinks drawer
  const backSec = doc.createElement("details");
  backSec.className = "article-subsection article-drawer";
  const backSummary = doc.createElement("summary");
  backSummary.textContent = `Backlinks (${inbound.length})`;
  backSec.append(backSummary);
  if (inbound.length === 0) {
    const noneP = doc.createElement("p");
    noneP.className = "hint-text";
    noneP.textContent = "No incoming [[wikilinks]] yet.";
    backSec.append(noneP);
  } else {
    const ul = doc.createElement("ul");
    ul.className = "backlinks-list";
    for (const ref of inbound) {
      const li = doc.createElement("li");
      const linkBtn = doc.createElement("button");
      linkBtn.type = "button";
      linkBtn.className = "action-btn";
      linkBtn.textContent = ref.title || ref.name;
      linkBtn.addEventListener("click", () => {
        const target = allThings.find((t) => t.id === ref.id);
        if (target) {
          navigateToArticle(ctx, target);
        }
      });
      li.append(linkBtn);
      ul.append(li);
    }
    backSec.append(ul);
  }
  panel.append(backSec);

  // Collapsible Revision History drawer
  const revSec = doc.createElement("details");
  revSec.className = "article-subsection article-drawer";
  const revSummary = doc.createElement("summary");
  revSummary.textContent = `Revision History (${revisions.length})`;
  revSec.append(revSummary);
  if (revisions.length === 0) {
    const noneR = doc.createElement("p");
    noneR.className = "hint-text";
    noneR.textContent = "No saved revisions yet. Edit and save to record a snapshot.";
    revSec.append(noneR);
  } else {
    const ul = doc.createElement("ul");
    ul.className = "revision-list";
    const recentRevisions = [...revisions].reverse().slice(0, 10);
    recentRevisions.forEach((rev, idx) => {
      const li = doc.createElement("li");
      const label = doc.createElement("span");
      label.textContent = `Revision #${rev.version || revisions.length - idx}: ${String(rev.properties?.title || rev.name || thing.name)}`;
      const restoreBtn = doc.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "action-btn";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", async () => {
        const res = await app.runAction(
          "update",
          thing.id,
          null,
          rev.properties || {},
          `RESTORE ${thing.name} rev ${rev.version || revisions.length - idx}`,
        );
        browseState.readerOk = Boolean(res?.ok);
        browseState.readerStatus =
          res?.messages?.[0] || (res?.ok ? "Revision restored." : "Restore refused.");
        browseState.inlineUnlockHint = res?.ok ? null : res?.unlockHint || null;
        renderBrowseView(ctx);
        announce?.(browseState.readerStatus);
      });
      li.append(label, restoreBtn);
      ul.append(li);
    });
    revSec.append(ul);
  }
  panel.append(revSec);

  // Comment Thread & Inline Reply Form (ADR 0017 schema-driven)
  const commentCk = findCommentCreateKind(scene, blueprint);
  const matchingComments = collectArticleComments(allThings, thing);
  if (commentCk || matchingComments.length > 0) {
    const commentsSec = doc.createElement("section");
    commentsSec.id = "article-comments";
    commentsSec.className = "article-subsection article-comments";
    commentsSec.setAttribute("aria-labelledby", "article-comments-heading");

    const commentsH4 = doc.createElement("h4");
    commentsH4.id = "article-comments-heading";
    commentsH4.textContent = `Comments (${matchingComments.length})`;
    commentsSec.append(commentsH4);

    if (matchingComments.length === 0) {
      const noComments = doc.createElement("p");
      noComments.className = "hint-text";
      noComments.textContent = "No comments yet. Be the first to reply.";
      commentsSec.append(noComments);
    } else {
      const commentList = doc.createElement("ul");
      commentList.className = "comments-list";
      for (const c of matchingComments) {
        const cp = c.properties || c.props || {};
        const li = doc.createElement("li");
        const authorStrong = doc.createElement("strong");
        authorStrong.textContent = String(cp.author || "Reader").trim();
        const sep = doc.createTextNode(": ");
        const bodySpan = doc.createElement("span");
        bodySpan.textContent = String(cp.body || c.description || "").trim();
        li.append(authorStrong, sep, bodySpan);
        commentList.append(li);
      }
      commentsSec.append(commentList);
    }

    if (commentCk) {
      const form = doc.createElement("form");
      form.id = "article-comment-form";
      form.className = "inline-edit-form";

      const authorLabel = doc.createElement("label");
      authorLabel.htmlFor = "comment-author-input";
      authorLabel.textContent = "Name";
      const authorInput = doc.createElement("input");
      authorInput.id = "comment-author-input";
      authorInput.type = "text";
      authorInput.placeholder = "Reader";
      authorInput.maxLength = 80;

      const bodyLabel = doc.createElement("label");
      bodyLabel.htmlFor = "comment-body-input";
      bodyLabel.textContent = "Add a comment";
      const bodyInput = doc.createElement("textarea");
      bodyInput.id = "comment-body-input";
      bodyInput.rows = 3;
      bodyInput.required = true;
      bodyInput.placeholder = "Write a concise reply...";

      const submitBtn = doc.createElement("button");
      submitBtn.type = "submit";
      submitBtn.id = "comment-submit-btn";
      submitBtn.className = "action-btn primary-btn";
      submitBtn.textContent = "Post Comment";

      form.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const text = bodyInput.value.trim();
        if (!text) return;
        const author = authorInput.value.trim() || "Reader";
        const propNames = new Set(
          (commentCk.properties || []).map((p) => String(p?.name || "").toLowerCase()),
        );
        const targetField = propNames.has("target-slug")
          ? "target-slug"
          : propNames.has("post-slug")
            ? "post-slug"
            : "target-slug";
        const articleSlug = String(props.slug || thing.slug || thing.id || "").trim();
        const payload = {
          ...(propNames.has("title") ? { title: `Comment by ${author}` } : {}),
          author,
          [targetField]: articleSlug,
          body: text,
          ...(propNames.has("published") ? { published: true } : {}),
        };
        const res = await app.runAction(
          "create",
          commentCk.kind,
          null,
          payload,
          `COMMENT on ${articleSlug}`,
        );
        browseState.readerOk = Boolean(res?.ok);
        browseState.readerStatus =
          res?.messages?.[0] || (res?.ok ? "Comment posted." : "Comment refused.");
        browseState.inlineUnlockHint = res?.ok ? null : res?.unlockHint || null;
        renderBrowseView(ctx);
        announce?.(browseState.readerStatus);
      });

      form.append(authorLabel, authorInput, bodyLabel, bodyInput, submitBtn);
      commentsSec.append(form);
    }
    panel.append(commentsSec);
  }

  return panel;
}

function matchesPrimaryQuery(thing, queryText, kindFilter, roomMap) {
  if (kindFilter && thing?.kind !== kindFilter) {
    return false;
  }
  const q = String(queryText || "").trim().toLowerCase();
  if (!q) return true;
  const props = thing?.properties && typeof thing.properties === "object" ? thing.properties : {};
  const roomInfo = thing?.roomId ? roomMap?.get?.(thing.roomId) : null;
  const haystack = [
    thing?.name,
    thing?.kind,
    thing?.description,
    props.title,
    props.slug,
    props.headline,
    props.company,
    props.skills,
    props.role,
    roomInfo?.name,
    roomInfo?.route,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function matchesLiveQuery(thing, queryText, kindFilter, roomMap) {
  if (matchesPrimaryQuery(thing, queryText, kindFilter, roomMap)) {
    return true;
  }
  if (kindFilter && thing?.kind !== kindFilter) {
    return false;
  }
  const q = String(queryText || "").trim().toLowerCase();
  if (!q) return true;
  const props = thing?.properties && typeof thing.properties === "object" ? thing.properties : {};
  const haystack = [props.body, props.summary]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

export function renderBrowseView(ctx) {
  const {
    browseView,
    browseContentEl,
    browseSidebarEl,
    mapController,
    app,
    browseState,
    searchState,
    announce,
  } = ctx;
  if (!browseView || !browseContentEl) {
    return;
  }
  const scene = app?.getScene?.();
  if (!scene) {
    return;
  }
  const doc = browseContentEl.ownerDocument || document;
  const sitemap = app?.getSitemap?.();
  const blueprint = app?.getBlueprint?.() || null;
  const worldId =
    app?.getWorldId?.() ||
    blueprint?.worldId ||
    app?.getWorlds?.()?.[0]?.id ||
    "";
  const room = scene.room || {};
  const roomMap = getRoomRouteMap(sitemap, scene);
  const authenticated = Boolean(scene?.flags?.authenticated);
  const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
  const roomThings = Array.isArray(scene.things) ? scene.things : [];
  const visibleThings = filterGuestVisibleThings(allThings, scene, app);
  const visibleRoomThings = filterGuestVisibleThings(roomThings, scene, app);
  const hasContentKinds = allThings.some((t) => t.isContent === true);
  const isContentWorld = Boolean(hasContentKinds || blueprint?.defaultMode === "browse");
  browseView.dataset.worldLens = isContentWorld ? "wiki" : "webapp";
  const initialDesignView =
    typeof browseState.designView === "string"
      ? browseState.designView
      : String(scene?.design || blueprint?.design || "").trim();
  browseState.designView = initialDesignView;
  browseView.dataset.designView = initialDesignView || "default";
  const archetype = resolveBrowseArchetype(
    scene,
    blueprint,
    visibleThings,
    initialDesignView,
  );
  browseView.dataset.archetype = archetype;
  if (typeof browseState.categoryFilter !== "string") {
    browseState.categoryFilter = "";
  }
  const createKinds = getPreferredCreateKinds(scene, blueprint);
  const primaryCreateKind =
    createKinds.find((k) => k.isContent) || createKinds[0] || null;
  const primaryKindLabel = primaryCreateKind?.label || primaryCreateKind?.kind || "Page";

  if (!browseState.scope) {
    browseState.scope =
      scene.defaultScope ||
      blueprint?.defaultScope ||
      (hasContentKinds ? "all" : "room");
  }

  if (!browseState.initialWikiSeeded) {
    browseState.initialWikiSeeded = true;
    const urlSlug = readWikiSlugFromLocation();
    if (urlSlug && !browseState.selectedThingId) {
      const matched = visibleThings.find(
        (t) =>
          t.id === urlSlug ||
          t.properties?.slug === urlSlug ||
          slugifyText(t.properties?.title || t.name) === urlSlug,
      );
      if (matched) {
        browseState.selectedThingId = matched.id;
        if (!Array.isArray(browseState.articleStack) || browseState.articleStack.length === 0) {
          browseState.articleStack = [
            {
              thingId: matched.id,
              slug: String(matched.properties?.slug || matched.id),
              depth: 0,
              entrySeq: 0,
            },
          ];
          browseState.hasDirectoryBehind = false;
        }
      }
    }
  }

  const selectedThing = browseState.selectedThingId
    ? visibleThings.find((t) => t.id === browseState.selectedThingId)
    : null;

  if (selectedThing) {
    const readerPanel = renderArticleReaderPanel(
      doc,
      selectedThing,
      scene,
      blueprint,
      roomMap,
      visibleThings,
      worldId,
      ctx,
    );
    browseContentEl.replaceChildren(readerPanel);
    if (browseState.pendingFocusTarget === "article") {
      browseState.pendingFocusTarget = "";
      const focusTarget =
        readerPanel.querySelector("#article-back-btn") ||
        readerPanel.querySelector("#article-reader-title");
      focusTarget?.focus?.({ preventScroll: true });
    }
    if (mapController && browseSidebarEl) {
      const theme = getMapThemeForWorld(worldId, scene);
      mapController.renderSidebar(sitemap, theme, browseSidebarEl);
    }
    return;
  }

  doc.title = `${scene.title || "Web"} | Leisure Suit Laravel`;

  const authItem = findAuthUnlockThing(
    scene,
    blueprint,
    app?.getLastResponse?.()?.unlockHint,
  );
  const authVisible =
    authItem &&
    (roomThings.some((t) => t.id === authItem.id) ||
      (Array.isArray(scene.inventory) && scene.inventory.some((t) => t.id === authItem.id)));

  // 1. Site-Native Navigation Header & Collapsible Site Tools
  const headerPanel = doc.createElement("header");
  headerPanel.className = "site-nav-header browse-header";
  headerPanel.setAttribute("aria-labelledby", "browse-heading");

  const titleBar = doc.createElement("div");
  titleBar.className = "site-header-bar";
  const brandBlock = doc.createElement("div");
  brandBlock.className = "site-brand-block";
  const h2 = doc.createElement("h2");
  h2.id = "browse-heading";
  h2.className = "site-brand-title";
  h2.tabIndex = -1;
  h2.textContent =
    browseState.scope === "all" && !browseState.roomFilter
      ? scene.title || room.name || "Web Directory"
      : room.name || scene.title || "Web";
  h2.addEventListener("click", () => {
    browseState.scope = "all";
    browseState.roomFilter = "";
    browseState.categoryFilter = "";
    browseState.selectedThingId = "";
    renderBrowseView(ctx);
  });
  brandBlock.append(h2);

  const headerRight = doc.createElement("div");
  headerRight.className = "site-header-actions";

  if (primaryCreateKind) {
    const newBtn = doc.createElement("button");
    newBtn.type = "button";
    newBtn.id = "browse-new-record-btn";
    newBtn.className = "action-btn primary-btn";
    newBtn.textContent = `+ New ${primaryKindLabel}`;
    newBtn.addEventListener("click", () => {
      openComposeOrFallback(ctx, {
        kind: primaryCreateKind.kind,
        onCreated: () => renderBrowseView(ctx),
      });
    });
    headerRight.append(newBtn);
  }

  const toolsMenu = doc.createElement("details");
  toolsMenu.className = "site-tools-menu";
  toolsMenu.id = "browse-tools-menu";
  const toolsSummary = doc.createElement("summary");
  toolsSummary.textContent = "Site Tools";
  toolsSummary.setAttribute("aria-label", "Site display, game mode, and account tools");

  const toolsPanel = doc.createElement("div");
  toolsPanel.className = "site-tools-panel";

  const toolsTopRow = doc.createElement("div");
  toolsTopRow.className = "site-tools-row";
  const routePill = doc.createElement("span");
  routePill.className = "route-pill";
  routePill.textContent = room.route || "/";
  const authBadge = doc.createElement("span");
  authBadge.className = "status-badge";
  authBadge.dataset.auth = String(authenticated);
  authBadge.textContent = authenticated ? "AUTH: authenticated" : "AUTH: guest";
  toolsTopRow.append(routePill, authBadge);

  const toolsActionRow = doc.createElement("div");
  toolsActionRow.className = "site-tools-row";
  const switchAdvBtn = doc.createElement("button");
  switchAdvBtn.type = "button";
  switchAdvBtn.id = "browse-switch-adventure-btn";
  switchAdvBtn.className = "action-btn browse-lens-btn";
  switchAdvBtn.textContent = isContentWorld ? "Open in Game" : "Return to Game";
  switchAdvBtn.addEventListener("click", () => {
    const switchFn = ctx.setMode || ctx.app?.setMode;
    switchFn?.("adventure");
  });

  const computerBtn = doc.createElement("button");
  computerBtn.type = "button";
  computerBtn.id = "browse-computer-btn";
  computerBtn.className = "action-btn";
  computerBtn.textContent = "Computer Screen";
  computerBtn.addEventListener("click", () => {
    app?.openComputerScreen?.({ tab: "modern", mode: "browse" });
  });
  const forkBtn = doc.createElement("button");
  forkBtn.type = "button";
  forkBtn.id = "browse-fork-btn";
  forkBtn.className = "action-btn";
  forkBtn.dataset.action = "fork-world";
  forkBtn.textContent = "Fork This World";
  forkBtn.addEventListener("click", async () => {
    const res = await app?.forkCurrentWorld?.();
    if (res && !res.ok && res.error) {
      announce?.(res.error);
    }
  });
  toolsActionRow.append(switchAdvBtn, computerBtn, forkBtn);

  const designSelect = doc.createElement("select");
  designSelect.id = "browse-design-select";
  designSelect.setAttribute("aria-label", "Web design preset");
  for (const [val, label] of [
    ["", "Auto Design"],
    ["catalog-store", "Catalog Store"],
    ["wikipedia", "Wikipedia"],
    ["dokuwiki", "DokuWiki"],
    ["c2wiki", "C2Wiki"],
    ["vintage-web-1996", "Vintage Web 1996"],
    ["vintage-crt", "Vintage CRT"],
    ["swiss-business", "Swiss Business"],
    ["classic-editorial", "Classic Editorial"],
    ["warm-craft", "Warm Craft"],
    ["minimal-studio", "Minimal Studio"],
  ]) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = label;
    if (val === (browseState.designView || "")) opt.selected = true;
    designSelect.append(opt);
  }
  designSelect.addEventListener("change", () => {
    browseState.designView = designSelect.value;
    browseView.dataset.designView = designSelect.value || "default";
    announce?.(`Design view set to ${designSelect.value || "Auto"}.`);
    renderBrowseView(ctx);
  });

  toolsPanel.append(toolsTopRow, toolsActionRow, designSelect);

  if (!authenticated && authItem) {
    const unlockRow = doc.createElement("div");
    unlockRow.className = "site-tools-row";
    const unlockVerb = authItem.unlockVerb || "use";
    const unlockVerbLabel = unlockVerb.charAt(0).toUpperCase() + unlockVerb.slice(1);
    const unlockBtn = doc.createElement("button");
    unlockBtn.type = "button";
    unlockBtn.className = "action-btn";
    unlockBtn.textContent = `${unlockVerbLabel} ${authItem.name} (Unlock)`;
    unlockBtn.addEventListener("click", async () => {
      const unlockRes = await unlockAuthWithHint(app, null);
      announce?.(unlockRes?.res?.messages?.[0] || "Authenticated.");
      renderBrowseView(ctx);
    });
    unlockRow.append(unlockBtn);
    if (!authVisible) {
      const hintSpan = doc.createElement("span");
      hintSpan.className = "hint-text";
      const locInfo = roomMap.get(authItem.roomId);
      hintSpan.textContent = `(${locInfo?.route || authItem.roomId || "world"})`;
      unlockRow.append(hintSpan);
    }
    toolsPanel.append(unlockRow);
  }

  toolsMenu.append(toolsSummary, toolsPanel);
  headerRight.append(toolsMenu);
  titleBar.append(brandBlock, headerRight);

  const heroBand = doc.createElement("section");
  heroBand.className = "site-hero-band";
  const descP = doc.createElement("p");
  descP.className = "site-hero-subtitle browse-description";
  descP.textContent =
    browseState.scope === "all"
      ? scene.subtitle || scene.intro || room.description || ""
      : room.description || scene.intro || "";
  if (descP.textContent) {
    heroBand.append(descP);
  }
  if (!isContentWorld) {
    const lensCallout = doc.createElement("p");
    lensCallout.className = "browse-lens-callout";
    lensCallout.textContent =
      "Web View — Every room, character, and item in this world is also a live route and editable record (switch back to Game anytime).";
    heroBand.append(lensCallout);
  }

  const worldLinks = Array.isArray(scene.worldLinks) ? scene.worldLinks : [];
  if (worldLinks.length > 0) {
    const linksBar = doc.createElement("div");
    linksBar.className = "site-tools-row browse-world-links";
    for (const wl of worldLinks) {
      if (!wl || !wl.worldId) continue;
      const routePath =
        wl.roomRoute && wl.roomRoute !== "/"
          ? wl.roomRoute.startsWith("/")
            ? wl.roomRoute
            : `/${wl.roomRoute}`
          : "";
      const wlLink = doc.createElement("a");
      wlLink.href = `lsl://world/${encodeURIComponent(wl.worldId)}${routePath}`;
      wlLink.className = "action-btn world-teleport-link";
      wlLink.dataset.teleportWorld = wl.worldId;
      wlLink.dataset.teleportRoom = wl.roomRoute || "/";
      wlLink.textContent = wl.label || `${wl.worldId}${wl.roomRoute || ""}`;
      wlLink.addEventListener("click", async (ev) => {
        if (isModifiedClick(ev)) return;
        ev?.preventDefault?.();
        const res = await app?.teleportToWorldRoute?.(wl.worldId, wl.roomRoute || "/");
        if (res && res.ok === false) {
          browseState.readerOk = false;
          browseState.readerStatus = res.messages?.[0] || "Unknown teleport target.";
          announce?.(browseState.readerStatus);
          renderBrowseView(ctx);
        }
      });
      linksBar.append(wlLink);
    }
    if (linksBar.children.length > 0) {
      heroBand.append(linksBar);
    }
  }

  const portalStack = app?.getPortalReturnStack?.() || [];
  if (portalStack.length > 0) {
    const topPortal = portalStack[portalStack.length - 1];
    const portalBar = doc.createElement("div");
    portalBar.className = "site-tools-row browse-portal-return-bar";
    const returnBtn = doc.createElement("button");
    returnBtn.type = "button";
    returnBtn.className = "action-btn stage-portal-return-btn";
    returnBtn.dataset.action = "portal-return";
    returnBtn.textContent = `Return to ${topPortal?.worldTitle || topPortal?.slug || "Source World"}`;
    returnBtn.addEventListener("click", async () => {
      await app?.returnFromStagePortal?.();
      renderBrowseView(ctx);
    });
    portalBar.append(returnBtn);
    heroBand.append(portalBar);
  }

  const bpStageLinks = Array.isArray(blueprint?.stageLinks) ? blueprint.stageLinks : [];
  if (bpStageLinks.length > 0) {
    const stageLinksBar = doc.createElement("div");
    stageLinksBar.className = "site-tools-row browse-stage-links";
    for (const sl of bpStageLinks) {
      if (!sl || (!sl.handle && !sl.target)) continue;
      const slBtn = doc.createElement("button");
      slBtn.type = "button";
      slBtn.className = "action-btn stage-portal-link";
      slBtn.dataset.stagePortal = sl.target || `@${sl.handle}/${sl.slug}/${sl.room || ""}`;
      slBtn.textContent = sl.label || `Enter @${sl.handle}/${sl.slug}${sl.room ? `/${sl.room}` : ""}`;
      slBtn.addEventListener("click", async () => {
        await app?.enterStagePortal?.(
          sl.target ? sl.target : { handle: sl.handle, slug: sl.slug, room: sl.room || "" },
        );
        renderBrowseView(ctx);
      });
      stageLinksBar.append(slBtn);
    }
    if (stageLinksBar.firstChild) {
      heroBand.append(stageLinksBar);
    }
  }

  const bpTransclusions = Array.isArray(blueprint?.transclusions) ? blueprint.transclusions : [];
  const roomTransclusions = bpTransclusions.filter(
    (tr) => !tr.roomId || tr.roomId === room.id,
  );
  if (roomTransclusions.length > 0) {
    const transHost = doc.createElement("div");
    transHost.className = "browse-xanadu-list";
    for (const tr of roomTransclusions) {
      const slot = doc.createElement("div");
      slot.className = "xanadu-transclusion";
      slot.dataset.handle = String(tr.handle || "");
      slot.dataset.slug = String(tr.slug || "");
      slot.dataset.recordSlug = String(tr.record || tr.recordSlug || "");
      if (tr.version) slot.dataset.version = String(tr.version);
      if (tr.sha256) slot.dataset.sha256 = String(tr.sha256);
      slot.textContent = `Loading transclusion @${tr.handle}/${tr.slug}/${tr.record || tr.recordSlug}...`;
      transHost.append(slot);
    }
    heroBand.append(transHost);
    void app?.hydrateXanaduTransclusions?.(transHost);
  }

  // 2. Search & Category Filter Controls (kept mounted while #browse-records-container updates live)
  const searchPanel = doc.createElement("section");
  searchPanel.className = "panel browse-controls";
  searchPanel.setAttribute("aria-label", "Search and filter records");

  const searchForm = doc.createElement("form");
  searchForm.id = "browse-search-form";
  searchForm.className = "browse-search-form";

  const qField = doc.createElement("div");
  qField.className = "field-group";
  const qLabel = doc.createElement("label");
  qLabel.htmlFor = "browse-search-input";
  qLabel.textContent = "Search records";
  const qInput = doc.createElement("input");
  qInput.id = "browse-search-input";
  qInput.type = "search";
  qInput.value = searchState.query || browseState.filterQuery || "";
  qInput.placeholder =
    archetype === "catalog-store" ? "Search catalog SKUs..." : "Search this site...";
  qField.append(qLabel, qInput);

  const kField = doc.createElement("div");
  kField.className = "field-group browse-kind-field";
  const kLabel = doc.createElement("label");
  kLabel.htmlFor = "browse-search-kind";
  kLabel.textContent = "Kind";
  const kSelect = doc.createElement("select");
  kSelect.id = "browse-search-kind";
  const allOpt = doc.createElement("option");
  allOpt.value = "";
  allOpt.textContent = "All kinds";
  kSelect.append(allOpt);
  for (const kindKey of filterSelectableKinds(scene, blueprint, visibleThings)) {
    const opt = doc.createElement("option");
    opt.value = kindKey;
    opt.textContent = kindKey;
    if (kindKey === searchState.kind) {
      opt.selected = true;
    }
    kSelect.append(opt);
  }
  kSelect.value = searchState.kind || "";
  kField.append(kLabel, kSelect);

  const btnGroup = doc.createElement("div");
  btnGroup.className = "browse-search-actions";
  const searchBtn = doc.createElement("button");
  searchBtn.type = "submit";
  searchBtn.id = "browse-search-btn";
  searchBtn.className = "action-btn primary-btn";
  searchBtn.textContent = "Search";

  const clearBtn = doc.createElement("button");
  clearBtn.type = "button";
  clearBtn.id = "browse-search-clear-btn";
  clearBtn.className = "action-btn";
  clearBtn.textContent = "Clear";

  btnGroup.append(searchBtn, clearBtn);
  searchForm.append(qField, kField, btnGroup);

  const scopeBar = doc.createElement("nav");
  scopeBar.className = "site-nav-strip browse-scope-bar";
  scopeBar.setAttribute("aria-label", "Site sections");

  const recordsContainer = doc.createElement("div");
  recordsContainer.id = "browse-records-container";
  recordsContainer.className = "browse-records-container";

  const pillButtons = [];
  const updatePillAria = () => {
    for (const p of pillButtons) {
      const isActive =
        p.dataset.pillType === "room"
          ? browseState.roomFilter === p.dataset.roomId
          : !browseState.roomFilter && browseState.scope === p.dataset.scope;
      p.setAttribute("aria-pressed", String(Boolean(isActive)));
    }
  };

  const renderRecordsRegion = () => {
    const regionNodes = [];

    if (searchState.active) {
      const resultsPanel = doc.createElement("section");
      resultsPanel.className = "panel browse-search-results";
      resultsPanel.setAttribute("aria-labelledby", "browse-search-heading");

      const rBar = doc.createElement("div");
      rBar.className = "section-bar";
      const rH3 = doc.createElement("h3");
      rH3.id = "browse-search-heading";
      rH3.textContent = `Search Results for "${searchState.submittedQuery || searchState.query}"`;
      const rCount = doc.createElement("span");
      rCount.className = "route-pill";
      const hitCount = searchState.hits.length;
      rCount.textContent = `${hitCount} ${hitCount === 1 ? "hit" : "hits"}`;
      rBar.append(rH3, rCount);
      resultsPanel.append(rBar);

      if (searchState.error) {
        const errP = doc.createElement("p");
        errP.className = "dialog-error";
        errP.textContent = searchState.error;
        resultsPanel.append(errP);

        if (!authenticated && (searchState.unlockHint || authItem)) {
          const unlockBtn = doc.createElement("button");
          unlockBtn.type = "button";
          unlockBtn.className = "action-btn primary-btn";
          const targetAuth = authItem || searchState.unlockHint;
          const vLabel =
            (targetAuth.unlockVerb || targetAuth.verb || "use").charAt(0).toUpperCase() +
            (targetAuth.unlockVerb || targetAuth.verb || "use").slice(1);
          unlockBtn.textContent = `${vLabel} ${targetAuth.name} (Unlock)`;
          unlockBtn.addEventListener("click", async () => {
            const unlockRes = await unlockAuthWithHint(app, searchState.unlockHint);
            if (unlockRes?.ok) {
              searchState.error = "";
              searchState.unlockHint = null;
            }
            renderBrowseView(ctx);
          });
          resultsPanel.append(unlockBtn);
        }
      }

      if (searchState.hits.length === 0) {
        if (!searchState.error) {
          const emptyP = doc.createElement("p");
          emptyP.className = "empty-note";
          emptyP.textContent = `No matching records for "${searchState.query}".`;
          resultsPanel.append(emptyP);

          if (primaryCreateKind && searchState.query) {
            const createHitBtn = doc.createElement("button");
            createHitBtn.type = "button";
            createHitBtn.className = "action-btn primary-btn";
            createHitBtn.textContent = `+ Create ${primaryKindLabel} "${searchState.query}"`;
            createHitBtn.addEventListener("click", () => {
              openComposeOrFallback(ctx, {
                kind: searchState.kind || primaryCreateKind.kind,
                title: searchState.query,
                slug: slugifyText(searchState.query),
                onCreated: () => renderBrowseView(ctx),
              });
            });
            resultsPanel.append(createHitBtn);
          }
        }
      } else {
        const hitList = doc.createElement("div");
        hitList.className = "records-grid";
        for (const hit of searchState.hits) {
          const matchedThing = visibleThings.find((t) => t.id === hit.id);
          const hitCard = doc.createElement("article");
          hitCard.className = "record-card search-hit-card";

          const hTop = doc.createElement("div");
          hTop.className = "record-card-header";
          const hTitle = doc.createElement("h4");
          hTitle.className = "record-card-title";
          hTitle.textContent = String(
            hit.title ||
              matchedThing?.properties?.title ||
              matchedThing?.properties?.role ||
              matchedThing?.properties?.name ||
              matchedThing?.name ||
              hit.id,
          );
          const hKind = doc.createElement("span");
          hKind.className = "route-pill";
          hKind.textContent = String(hit.kind || matchedThing?.kind || "thing");
          hTop.append(hTitle, hKind);

          const snipP = doc.createElement("p");
          snipP.className = "record-body";
          snipP.textContent = getExcerpt(
            ctx.app,
            hit.snippet ||
              matchedThing?.properties?.body ||
              matchedThing?.properties?.summary ||
              matchedThing?.properties?.description ||
              matchedThing?.description ||
              "",
            140,
          );

          const hitLoc = doc.createElement("p");
          hitLoc.className = "record-provenance";
          if (!hit.roomId) {
            hitLoc.textContent = "Inventory";
          } else {
            const rInfo = roomMap.get(hit.roomId);
            hitLoc.textContent = rInfo?.name || rInfo?.route || hit.roomId;
          }

          const hitActions = doc.createElement("div");
          hitActions.className = "record-actions";
          if (hit.roomId && hit.roomId !== room.id) {
            const goBtn = doc.createElement("button");
            goBtn.type = "button";
            goBtn.className = "action-btn";
            goBtn.textContent = "Go to Route";
            goBtn.addEventListener("click", async () => {
              searchState.error = "";
              searchState.unlockHint = null;
              const res = await app.travelTo(hit.roomId);
              if (!res?.ok) {
                const status = res?.status ?? 401;
                const reason = res?.messages?.[0] || "Travel refused.";
                searchState.error = `HTTP ${status}: ${reason}`;
                searchState.unlockHint = res?.unlockHint || null;
                renderBrowseView(ctx);
                announce?.(reason);
              }
            });
            hitActions.append(goBtn);
          }

          if (matchedThing) {
            const isArticle = Boolean(
              matchedThing.isContent ||
                matchedThing.properties?.body ||
                matchedThing.properties?.summary,
            );
            const openHitBtn = doc.createElement("button");
            openHitBtn.type = "button";
            openHitBtn.className = "action-btn primary-btn";
            openHitBtn.dataset.readThingId = hit.id;
            openHitBtn.textContent = isArticle ? "Read Article" : "View";
            openHitBtn.addEventListener("click", () => {
              navigateToArticle(ctx, matchedThing);
            });

            const editHitBtn = doc.createElement("button");
            editHitBtn.type = "button";
            editHitBtn.className = "action-btn";
            editHitBtn.textContent = "Edit";
            editHitBtn.addEventListener("click", () => {
              navigateToArticle(ctx, matchedThing, { editMode: true });
            });
            hitActions.append(openHitBtn, editHitBtn);
          }

          hitCard.append(hTop, snipP, hitLoc, hitActions);
          hitList.append(hitCard);
        }
        resultsPanel.append(hitList);
      }

      regionNodes.push(resultsPanel);
    }

    if (!searchState.active) {
      const baseList = browseState.roomFilter
        ? visibleThings.filter((t) => t.roomId === browseState.roomFilter)
        : browseState.scope === "all"
          ? visibleThings
          : visibleRoomThings;
      const contentFiltered = (hasContentKinds
        ? baseList.filter((t) => t.isContent !== false)
        : baseList
      ).filter((t) => searchState.kind === "comment" || !isCommentRecord(t));
      const feedModeActive = isFeedWorld(scene, blueprint);
      const feedFiltered =
        feedModeActive && browseState.feedFilter === "unread"
          ? contentFiltered.filter((t) => t?.properties?.read !== true)
          : feedModeActive && browseState.feedFilter === "starred"
            ? contentFiltered.filter((t) => t?.properties?.starred === true)
            : contentFiltered;
      const categoryFiltered = browseState.categoryFilter
        ? feedFiltered.filter(
            (t) =>
              String(t?.properties?.category || "").trim().toLowerCase() ===
              browseState.categoryFilter.toLowerCase(),
          )
        : feedFiltered;
      const primaryMatches = categoryFiltered.filter((t) =>
        matchesPrimaryQuery(t, browseState.filterQuery, searchState.kind, roomMap),
      );
      const listToShow =
        browseState.filterQuery.trim() && primaryMatches.length > 0
          ? primaryMatches
          : categoryFiltered.filter((t) =>
              matchesLiveQuery(t, browseState.filterQuery, searchState.kind, roomMap),
            );

      const recordsPanel = doc.createElement("section");
      recordsPanel.className = "panel browse-records";
      recordsPanel.setAttribute("aria-labelledby", "browse-records-heading");

      const recBar = doc.createElement("div");
      recBar.className = "section-bar";
      const recH3 = doc.createElement("h3");
      recH3.id = "browse-records-heading";
      if (browseState.categoryFilter) {
        recH3.textContent = browseState.categoryFilter;
      } else if (browseState.roomFilter) {
        const rInfo = roomMap.get(browseState.roomFilter);
        recH3.textContent = `${rInfo?.name || browseState.roomFilter}`;
      } else {
        recH3.textContent =
          browseState.scope === "all"
            ? archetype === "catalog-store"
              ? "Featured Catalog"
              : archetype === "standard-web"
                ? "Overview"
                : "All Pages"
            : `${room.name || "Route"}`;
      }
      const recCount = doc.createElement("span");
      recCount.className = "route-pill";
      recCount.textContent = `${listToShow.length} ${listToShow.length === 1 ? "item" : "items"}`;
      recBar.append(recH3, recCount);
      recordsPanel.append(recBar);

      if (listToShow.length === 0) {
        const activeQ = (browseState.filterQuery || searchState.query || "").trim();
        const emptyP = doc.createElement("p");
        emptyP.className = "empty-note";
        emptyP.textContent = activeQ
          ? `No matching records found for "${activeQ}".`
          : "No content articles in this section yet.";
        recordsPanel.append(emptyP);

        if (primaryCreateKind) {
          const createEmptyBtn = doc.createElement("button");
          createEmptyBtn.type = "button";
          createEmptyBtn.className = "action-btn primary-btn";
          createEmptyBtn.textContent = activeQ
            ? `+ Create ${primaryKindLabel} "${activeQ}"`
            : `+ New ${primaryKindLabel}`;
          createEmptyBtn.addEventListener("click", () => {
            openComposeOrFallback(ctx, {
              kind: searchState.kind || primaryCreateKind.kind,
              title: activeQ,
              slug: slugifyText(activeQ),
              roomId: browseState.roomFilter || undefined,
              onCreated: () => renderBrowseView(ctx),
            });
          });
          recordsPanel.append(createEmptyBtn);
        }
      } else {
        const grid = doc.createElement("div");
        grid.className = "records-grid";
        for (const thing of listToShow) {
          grid.append(
            renderBrowseRecordCard(doc, thing, scene, roomMap, worldId, ctx, archetype),
          );
        }
        recordsPanel.append(grid);
      }
      regionNodes.push(recordsPanel);
    }

    recordsContainer.replaceChildren(...regionNodes);
  };

  // Build scope & room/category filter pills
  const contentAllCount = (hasContentKinds
    ? visibleThings.filter((t) => t.isContent !== false && !isCommentRecord(t))
    : visibleThings.filter((t) => !isCommentRecord(t))
  ).length;
  const contentRoomCount = (hasContentKinds
    ? visibleRoomThings.filter((t) => t.isContent !== false && !isCommentRecord(t))
    : visibleRoomThings.filter((t) => !isCommentRecord(t))
  ).length;

  const clearBrowseSearchState = () => {
    qInput.value = "";
    browseState.filterQuery = "";
    searchState.requestSeq = (searchState.requestSeq || 0) + 1;
    searchState.query = "";
    searchState.submittedQuery = "";
    searchState.submittedKind = "";
    searchState.pendingQuery = "";
    searchState.pendingKind = "";
    searchState.active = false;
    searchState.hits = [];
    searchState.error = "";
    searchState.unlockHint = null;
  };

  const allScopeBtn = doc.createElement("button");
  allScopeBtn.type = "button";
  allScopeBtn.className = "action-btn";
  allScopeBtn.dataset.pillType = "scope";
  allScopeBtn.dataset.scope = "all";
  allScopeBtn.textContent = `All (${contentAllCount})`;
  allScopeBtn.addEventListener("click", () => {
    browseState.scope = "all";
    browseState.roomFilter = "";
    browseState.selectedThingId = "";
    clearBrowseSearchState();
    updatePillAria();
    renderRecordsRegion();
  });
  pillButtons.push(allScopeBtn);
  scopeBar.append(allScopeBtn);

  const roomScopeBtn = doc.createElement("button");
  roomScopeBtn.type = "button";
  roomScopeBtn.className = "action-btn";
  roomScopeBtn.dataset.pillType = "scope";
  roomScopeBtn.dataset.scope = "room";
  roomScopeBtn.textContent = `Current route (${contentRoomCount})`;
  roomScopeBtn.addEventListener("click", () => {
    browseState.scope = "room";
    browseState.roomFilter = "";
    browseState.selectedThingId = "";
    clearBrowseSearchState();
    updatePillAria();
    renderRecordsRegion();
  });
  pillButtons.push(roomScopeBtn);
  scopeBar.append(roomScopeBtn);

  const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
  for (const r of rooms) {
    const count = visibleThings.filter(
      (t) => t.roomId === r.id && (!hasContentKinds || t.isContent !== false),
    ).length;
    const rPill = doc.createElement("button");
    rPill.type = "button";
    rPill.className = "action-btn";
    rPill.dataset.pillType = "room";
    rPill.dataset.roomId = r.id;
    rPill.textContent = `${r.name || r.id} (${count})`;
    rPill.addEventListener("click", () => {
      browseState.scope = "all";
      browseState.roomFilter = r.id;
      browseState.selectedThingId = "";
      clearBrowseSearchState();
      updatePillAria();
      renderRecordsRegion();
    });
    pillButtons.push(rPill);
    scopeBar.append(rPill);
  }
  updatePillAria();

  const runServerSearch = async (q, k) => {
    const seq = (searchState.requestSeq = (searchState.requestSeq || 0) + 1);
    if (!q) {
      searchState.pendingQuery = "";
      searchState.pendingKind = "";
      searchState.active = false;
      searchState.hits = [];
      searchState.error = "";
      searchState.unlockHint = null;
      searchState.submittedQuery = "";
      searchState.submittedKind = "";
      renderRecordsRegion();
      return;
    }
    searchState.pendingQuery = q;
    searchState.pendingKind = k || "";
    try {
      const transport = app?.getTransport?.();
      const hits = await transport.search(q, k || null);
      if (seq !== searchState.requestSeq) return;
      searchState.pendingQuery = "";
      searchState.pendingKind = "";
      searchState.active = true;
      searchState.submittedQuery = q;
      searchState.submittedKind = k || "";
      const rawHits = Array.isArray(hits) ? hits : [];
      searchState.hits = filterGuestSearchHits(rawHits, scene, app);
      searchState.error = "";
      searchState.unlockHint = null;
      renderRecordsRegion();
      announce?.(`Found ${searchState.hits.length} search results for ${q}.`);
    } catch (err) {
      if (seq !== searchState.requestSeq) return;
      searchState.pendingQuery = "";
      searchState.pendingKind = "";
      searchState.active = true;
      searchState.submittedQuery = q;
      searchState.submittedKind = k || "";
      searchState.hits = [];
      searchState.error = err?.message || "Search failed.";
      renderRecordsRegion();
      announce?.(searchState.error);
    }
  };

  qInput.addEventListener("input", () => {
    const val = String(qInput.value ?? "");
    const trimmed = val.trim();
    browseState.filterQuery = val;
    searchState.query = trimmed;
    const isPending = Boolean(searchState.pendingQuery);
    const matchesSubmitted =
      !isPending && searchState.active && trimmed === (searchState.submittedQuery || "");
    const matchesPending =
      isPending && trimmed === searchState.pendingQuery;
    if (!trimmed || (!matchesSubmitted && !matchesPending)) {
      searchState.requestSeq = (searchState.requestSeq || 0) + 1;
      searchState.pendingQuery = "";
      searchState.pendingKind = "";
      searchState.active = false;
      searchState.hits = [];
      searchState.error = "";
      searchState.unlockHint = null;
      searchState.submittedQuery = "";
      searchState.submittedKind = "";
    }
    renderRecordsRegion();
  });

  kSelect.addEventListener("change", () => {
    searchState.kind = kSelect.value.trim();
    const isPending = Boolean(searchState.pendingQuery);
    const matchesSubmitted =
      !isPending && searchState.active && searchState.kind === (searchState.submittedKind || "");
    const matchesPending =
      isPending && searchState.kind === (searchState.pendingKind || "");
    if (!matchesSubmitted && !matchesPending) {
      searchState.requestSeq = (searchState.requestSeq || 0) + 1;
      searchState.pendingQuery = "";
      searchState.pendingKind = "";
      searchState.active = false;
      searchState.hits = [];
      searchState.error = "";
      searchState.unlockHint = null;
      searchState.submittedQuery = "";
      searchState.submittedKind = "";
    }
    renderRecordsRegion();
  });

  clearBtn.addEventListener("click", () => {
    qInput.value = "";
    kSelect.value = "";
    browseState.filterQuery = "";
    searchState.requestSeq = (searchState.requestSeq || 0) + 1;
    searchState.query = "";
    searchState.kind = "";
    searchState.submittedQuery = "";
    searchState.submittedKind = "";
    searchState.pendingQuery = "";
    searchState.pendingKind = "";
    searchState.active = false;
    searchState.hits = [];
    searchState.error = "";
    searchState.unlockHint = null;
    renderRecordsRegion();
    announce?.("Search cleared.");
  });

  searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const q = qInput.value.trim();
    const k = kSelect.value.trim();
    browseState.filterQuery = q;
    searchState.query = q;
    searchState.kind = k;
    await runServerSearch(q, k);
  });

  headerPanel.append(titleBar, scopeBar);

  searchPanel.append(searchForm);
  const distinctCategories = Array.from(
    new Set(
      visibleThings
        .map((t) => String(t?.properties?.category || "").trim())
        .filter(Boolean),
    ),
  );
  if (archetype === "catalog-store" && distinctCategories.length > 0) {
    const catStrip = doc.createElement("div");
    catStrip.className = "site-category-strip";
    catStrip.setAttribute("role", "group");
    catStrip.setAttribute("aria-label", "Product categories");
    const catChips = [];
    const syncCatAria = () => {
      for (const chip of catChips) {
        chip.setAttribute(
          "aria-pressed",
          String(chip.dataset.category === (browseState.categoryFilter || "")),
        );
      }
    };
    for (const catName of ["", ...distinctCategories]) {
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = "site-category-chip";
      chip.dataset.category = catName;
      chip.textContent = catName || "All Categories";
      chip.addEventListener("click", () => {
        browseState.categoryFilter = catName;
        browseState.roomFilter = "";
        browseState.scope = "all";
        syncCatAria();
        updatePillAria();
        renderRecordsRegion();
      });
      catChips.push(chip);
      catStrip.append(chip);
    }
    syncCatAria();
    searchPanel.append(catStrip);
  }
  renderRecordsRegion();

  const browsePanels = heroBand.children.length > 0 ? [headerPanel, heroBand] : [headerPanel];
  if (isFeedWorld(scene, blueprint)) {
    const feedPanel = doc.createElement("section");
    feedPanel.id = "browse-feed-reader-bar";
    feedPanel.className = "panel browse-feed-bar";
    feedPanel.setAttribute("aria-label", "Blog subscriptions and RSS controls");

    const feedForm = doc.createElement("form");
    feedForm.id = "browse-feed-follow-form";
    feedForm.className = "browse-search-form";

    const feedUrlField = doc.createElement("div");
    feedUrlField.className = "field-group";
    const feedUrlLabel = doc.createElement("label");
    feedUrlLabel.htmlFor = "browse-feed-url-input";
    feedUrlLabel.textContent = "Follow Blog or Feed URL";
    const feedUrlInput = doc.createElement("input");
    feedUrlInput.id = "browse-feed-url-input";
    feedUrlInput.type = "url";
    feedUrlInput.placeholder = "https://blog.example.org/";
    feedUrlInput.autocomplete = "off";
    feedUrlField.append(feedUrlLabel, feedUrlInput);

    const feedFormBtns = doc.createElement("div");
    feedFormBtns.className = "browse-search-actions";
    const followBtn = doc.createElement("button");
    followBtn.type = "submit";
    followBtn.id = "browse-feed-follow-btn";
    followBtn.className = "action-btn primary-btn";
    followBtn.disabled = Boolean(browseState.rssBusy);
    followBtn.textContent = browseState.rssBusy ? "Subscribing..." : "Follow Blog";

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.id = "browse-feed-refresh-btn";
    refreshBtn.className = "action-btn";
    refreshBtn.disabled = Boolean(browseState.rssBusy);
    refreshBtn.textContent = "Refresh Feeds";

    feedFormBtns.append(followBtn, refreshBtn);
    feedForm.append(feedUrlField, feedFormBtns);

    const feedToolsRow = doc.createElement("div");
    feedToolsRow.className = "browse-scope-bar";
    feedToolsRow.setAttribute("role", "group");
    feedToolsRow.setAttribute("aria-label", "Feed filters and OPML");

    for (const [filterKey, filterLabel] of [
      ["all", "All Posts"],
      ["unread", "Unread"],
      ["starred", "Starred"],
    ]) {
      const fBtn = doc.createElement("button");
      fBtn.type = "button";
      fBtn.id = `browse-feed-filter-${filterKey}`;
      fBtn.className = "action-btn";
      fBtn.setAttribute("aria-pressed", String((browseState.feedFilter || "all") === filterKey));
      fBtn.textContent = filterLabel;
      fBtn.addEventListener("click", () => {
        browseState.feedFilter = filterKey;
        renderBrowseView(ctx);
      });
      feedToolsRow.append(fBtn);
    }

    const opmlImportBtn = doc.createElement("button");
    opmlImportBtn.type = "button";
    opmlImportBtn.id = "browse-feed-import-opml-btn";
    opmlImportBtn.className = "action-btn";
    opmlImportBtn.textContent = "Import OPML";

    const opmlFileInput = doc.createElement("input");
    opmlFileInput.id = "browse-feed-opml-file";
    opmlFileInput.type = "file";
    opmlFileInput.accept = ".opml,.xml,text/xml,application/xml";
    opmlFileInput.className = "visually-hidden";

    const opmlExportBtn = doc.createElement("button");
    opmlExportBtn.type = "button";
    opmlExportBtn.id = "browse-feed-export-opml-btn";
    opmlExportBtn.className = "action-btn";
    opmlExportBtn.textContent = "Export OPML";

    const clearSamplesBtn = doc.createElement("button");
    clearSamplesBtn.type = "button";
    clearSamplesBtn.id = "browse-feed-clear-samples-btn";
    clearSamplesBtn.className = "action-btn";
    clearSamplesBtn.textContent = "Clear Samples";

    feedToolsRow.append(opmlImportBtn, opmlFileInput, opmlExportBtn, clearSamplesBtn);

    const rssStatusEl = doc.createElement("p");
    rssStatusEl.id = "browse-feed-status";
    rssStatusEl.className = browseState.rssOk === false ? "dialog-error" : "hint-text";
    rssStatusEl.textContent = browseState.rssStatus || "";

    feedForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const rawUrl = feedUrlInput.value.trim();
      if (!rawUrl || browseState.rssBusy) return;
      browseState.rssBusy = true;
      browseState.rssOk = true;
      browseState.rssStatus = `Fetching feed from ${rawUrl}...`;
      renderBrowseView(ctx);
      try {
        const res = await syncFeedIntoApp(app, rawUrl);
        browseState.rssOk = true;
        browseState.rssStatus = `Subscribed to ${res.feedTitle} (${res.articlesAdded} new articles).`;
      } catch (err) {
        browseState.rssOk = false;
        browseState.rssStatus = err?.message || "Could not follow feed URL.";
      } finally {
        browseState.rssBusy = false;
        announce?.(browseState.rssStatus);
        renderBrowseView(ctx);
      }
    });

    refreshBtn.addEventListener("click", async () => {
      if (browseState.rssBusy) return;
      browseState.rssBusy = true;
      browseState.rssOk = true;
      browseState.rssStatus = "Refreshing subscribed feeds...";
      renderBrowseView(ctx);
      try {
        const authPublish = app?.getAuthController?.()?.getState?.()?.publish;
        const syncRes = await refreshAllFeedsInApp(app, {
          siteSlug: authPublish?.publishedUrl ? authPublish.slug : "",
        });
        browseState.rssOk = syncRes.errors.length === 0 || syncRes.articlesAdded > 0;
        browseState.rssStatus = `Checked ${syncRes.feedsChecked} feeds (${syncRes.articlesAdded} new articles)${
          syncRes.errors.length > 0 ? `. Note: ${syncRes.errors[0]}` : "."
        }`;
      } catch (err) {
        browseState.rssOk = false;
        browseState.rssStatus = err?.message || "Feed refresh failed.";
      } finally {
        browseState.rssBusy = false;
        announce?.(browseState.rssStatus);
        renderBrowseView(ctx);
      }
    });

    opmlImportBtn.addEventListener("click", () => {
      opmlFileInput.click();
    });

    opmlFileInput.addEventListener("change", async () => {
      const file = opmlFileInput.files?.[0];
      if (!file || browseState.rssBusy) return;
      browseState.rssBusy = true;
      browseState.rssOk = true;
      browseState.rssStatus = "Importing OPML subscriptions...";
      renderBrowseView(ctx);
      try {
        const xmlText = await file.text();
        const entries = parseOpmlXml(xmlText);
        let addedTotal = 0;
        let syncedCount = 0;
        for (const item of entries.slice(0, 10)) {
          try {
            const r = await syncFeedIntoApp(app, item.xmlUrl, { title: item.title });
            syncedCount += 1;
            addedTotal += r.articlesAdded;
          } catch {
            // Continue importing remaining OPML feeds
          }
        }
        browseState.rssStatus = `Imported ${syncedCount} of ${entries.length} OPML feeds (${addedTotal} new articles).`;
      } catch (err) {
        browseState.rssOk = false;
        browseState.rssStatus = err?.message || "Invalid OPML file.";
      } finally {
        browseState.rssBusy = false;
        announce?.(browseState.rssStatus);
        renderBrowseView(ctx);
      }
    });

    opmlExportBtn.addEventListener("click", () => {
      const schema = resolveFeedSchemaKinds(scene, blueprint);
      const feedKind = schema.feedKind?.name || "feed";
      const feedList = allThings.filter(
        (t) => t && String(t.kind || "").toLowerCase() === String(feedKind).toLowerCase(),
      );
      const xml = buildOpmlXml(feedList, scene.title || "Subscriptions");
      const blob = new Blob([xml], { type: "application/xml" });
      const dlUrl = URL.createObjectURL(blob);
      const a = doc.createElement("a");
      a.href = dlUrl;
      a.download = "subscriptions.opml";
      doc.body?.append?.(a);
      a.click();
      a.remove?.();
      URL.revokeObjectURL(dlUrl);
      browseState.rssOk = true;
      browseState.rssStatus = `Exported ${feedList.length} feeds to subscriptions.opml.`;
      announce?.(browseState.rssStatus);
      renderBrowseView(ctx);
    });

    clearSamplesBtn.addEventListener("click", async () => {
      if (browseState.rssBusy) return;
      browseState.rssBusy = true;
      let removed = 0;
      try {
        const schema = resolveFeedSchemaKinds(scene, blueprint);
        const targetKinds = new Set(
          [schema.feedKind?.name, schema.articleKind?.name]
            .filter(Boolean)
            .map((k) => String(k).toLowerCase()),
        );
        const samples = allThings.filter(
          (t) => t && targetKinds.has(String(t.kind || "").toLowerCase()) && !t.ownerId,
        );
        for (const sample of samples) {
          const delRes = await app?.runAction?.("delete", sample.id, null, {}, `DELETE ${sample.name || sample.id}`);
          if (delRes?.ok) removed += 1;
        }
        browseState.rssOk = true;
        browseState.rssStatus =
          removed > 0
            ? `Removed ${removed} seeded sample items.`
            : "No seeded sample items remaining (unlock pass first if prompted).";
      } catch (err) {
        browseState.rssOk = false;
        browseState.rssStatus = err?.message || "Could not clear seeded samples.";
      } finally {
        browseState.rssBusy = false;
        announce?.(browseState.rssStatus);
        renderBrowseView(ctx);
      }
    });

    feedPanel.append(feedForm, feedToolsRow, rssStatusEl);
    browsePanels.push(feedPanel);
  }
  browsePanels.push(searchPanel, recordsContainer);
  const catalogPackUrl = findCatalogPackUrl(allThings);
  if (catalogPackUrl) {
    browsePanels.push(buildCatalogPackSection(doc, catalogPackUrl, { app, onAnnounce: announce }));
  }
  browseContentEl.replaceChildren(...browsePanels);

  if (browseState.pendingFocusTarget === "index") {
    browseState.pendingFocusTarget = "";
    let returnEl = null;
    if (browseState.lastTriggerThingId) {
      const rawId = String(browseState.lastTriggerThingId);
      const escaped =
        typeof globalThis.CSS?.escape === "function"
          ? globalThis.CSS.escape(rawId)
          : rawId.replace(/(["\\])/g, "\\$1");
      try {
        returnEl = browseContentEl.querySelector(`[data-read-thing-id="${escaped}"]`);
      } catch {
        returnEl = null;
      }
      if (!returnEl && typeof browseContentEl.querySelectorAll === "function") {
        returnEl =
          Array.from(browseContentEl.querySelectorAll("[data-read-thing-id]")).find(
            (el) => el?.dataset?.readThingId === rawId,
          ) || null;
      }
    }
    (returnEl || h2)?.focus?.({ preventScroll: true });
  }

  if (mapController && browseSidebarEl) {
    const theme = getMapThemeForWorld(worldId, scene);
    mapController.renderSidebar(sitemap, theme, browseSidebarEl);
  }
}
