/**
 * Browse / Wiki Reader View (modes/browse.js):
 * - Separates content records from stage fixtures/guards when content kinds exist.
 * - Provides dedicated Article Reader with safe Markdown, clickable [[wikilinks]],
 *   redlink creation jump, Backlinks panel, Revision History & Restore, and inline Edit.
 */

import { getMapThemeForWorld } from "../map.js";
import { computeBacklinks, renderMarkdownDom } from "./markdown.js";
import {
  buildPropFieldInput,
  findAuthUnlockThing,
  getRoomRouteMap,
  isSafeHttpUrl,
  isSafeMailto,
  readPropInputs,
  slugifyText,
} from "./helpers.js";

function renderBrowseRecordCard(doc, thing, scene, roomMap, ctx) {
  const card = doc.createElement("article");
  card.className = "record-card";
  card.dataset.kind = thing.kind || "thing";
  card.dataset.entityId = thing.id || "";

  const props =
    thing.properties && typeof thing.properties === "object" ? thing.properties : {};

  const top = doc.createElement("div");
  top.className = "record-card-header";

  const titleEl = doc.createElement("h4");
  titleEl.className = "record-card-title";
  titleEl.textContent = String(
    props.title || props.role || props.name || thing.name || thing.id,
  );

  const badges = doc.createElement("div");
  badges.className = "record-badges";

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

  if (typeof props.vip === "boolean") {
    const vipBadge = doc.createElement("span");
    vipBadge.className = "status-badge";
    vipBadge.dataset.auth = String(props.vip);
    vipBadge.textContent = props.vip ? "VIP" : "Regular";
    badges.append(vipBadge);
  }

  if (typeof props.price === "number") {
    const priceBadge = doc.createElement("span");
    priceBadge.className = "route-pill";
    priceBadge.textContent = `$${props.price}`;
    badges.append(priceBadge);
  }

  if (typeof props.years === "number") {
    const yearsBadge = doc.createElement("span");
    yearsBadge.className = "route-pill";
    yearsBadge.textContent = `${props.years} yrs`;
    badges.append(yearsBadge);
  }

  top.append(titleEl, badges);
  card.append(top);

  if (props.headline || props.company) {
    const subP = doc.createElement("p");
    subP.className = "record-subtitle";
    subP.textContent = [props.headline, props.company].filter(Boolean).join(" @ ");
    card.append(subP);
  }

  if (props.slug) {
    const slugP = doc.createElement("p");
    slugP.className = "record-meta-line";
    slugP.textContent = `Slug: ${props.slug}`;
    card.append(slugP);
  }

  if (props.body || props.summary) {
    const bodyP = doc.createElement("p");
    bodyP.className = "record-body";
    bodyP.textContent = String(props.body || props.summary);
    card.append(bodyP);
  }

  if (props.skills) {
    const skillsP = doc.createElement("p");
    skillsP.className = "record-meta-line";
    skillsP.textContent = `Skills: ${props.skills}`;
    card.append(skillsP);
  }

  if (thing.description) {
    const descP = doc.createElement("p");
    descP.className = "record-description";
    descP.textContent = String(thing.description);
    card.append(descP);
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
    locSpan.textContent = `Inventory · id:${thing.id}`;
  } else {
    const roomInfo = roomMap.get(thing.roomId);
    locSpan.textContent = `${roomInfo?.route || thing.roomId} · id:${thing.id}`;
  }

  const actions = doc.createElement("div");
  actions.className = "record-actions";

  if (thing.isContent || props.body || props.summary) {
    const readBtn = doc.createElement("button");
    readBtn.type = "button";
    readBtn.className = "action-btn primary-btn";
    readBtn.dataset.readThingId = thing.id;
    readBtn.textContent = "Read Article";
    readBtn.addEventListener("click", () => {
      ctx.browseState.selectedThingId = thing.id;
      ctx.browseState.inlineEdit = false;
      ctx.browseState.readerStatus = "";
      renderBrowseView(ctx);
      ctx.announce(`Opened ${titleEl.textContent}.`);
    });
    actions.append(readBtn);
  }

  const inspectBtn = doc.createElement("button");
  inspectBtn.type = "button";
  inspectBtn.className = "action-btn";
  inspectBtn.textContent = "Inspect in Adventure";
  inspectBtn.addEventListener("click", () => {
    ctx.inspectThingInAdventure(thing.id, thing.roomId || null);
  });

  const editBtn = doc.createElement("button");
  editBtn.type = "button";
  editBtn.className = "action-btn";
  editBtn.textContent = "Edit in Wizard";
  editBtn.addEventListener("click", () => {
    ctx.openThingInWizard(thing.id);
  });

  actions.append(inspectBtn, editBtn);
  footer.append(locSpan, actions);
  card.append(footer);
  return card;
}

function renderArticleReaderPanel(doc, thing, scene, roomMap, allThings, ctx) {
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
  backBtn.textContent = "Back to Directory";
  backBtn.addEventListener("click", () => {
    browseState.selectedThingId = "";
    browseState.inlineEdit = false;
    browseState.readerStatus = "";
    renderBrowseView(ctx);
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
    renderBrowseView(ctx);
  });

  const advBtn = doc.createElement("button");
  advBtn.type = "button";
  advBtn.className = "action-btn";
  advBtn.textContent = "Open in Adventure";
  advBtn.addEventListener("click", () => {
    ctx.inspectThingInAdventure(thing.id, thing.roomId || null);
  });

  actionGroup.append(inlineEditBtn, advBtn);
  topBar.append(backBtn, actionGroup);
  panel.append(topBar);

  const h3 = doc.createElement("h3");
  h3.id = "article-reader-title";
  h3.className = "article-reader-heading";
  h3.textContent = titleText;
  panel.append(h3);

  const metaLine = doc.createElement("p");
  metaLine.className = "record-meta-line";
  const rInfo = roomMap.get(thing.roomId);
  metaLine.textContent = [
    thing.kind,
    props.slug ? `/${props.slug}` : "",
    rInfo?.route || "",
    typeof props.published === "boolean"
      ? props.published
        ? "Published"
        : "Draft"
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  panel.append(metaLine);

  if (browseState.readerStatus) {
    const statusP = doc.createElement("p");
    statusP.className = browseState.readerOk ? "wizard-status-ok" : "dialog-error";
    statusP.textContent = browseState.readerStatus;
    panel.append(statusP);
  }

  if (browseState.inlineEdit) {
    const editForm = doc.createElement("form");
    editForm.id = "article-inline-edit-form";
    editForm.className = "wizard-form";
    const kindDef = scene.kinds?.[thing.kind];
    const kindProps = Array.isArray(kindDef?.properties) ? kindDef.properties : [];
    const propInputs = [];
    for (const pd of kindProps) {
      const { wrapper, input } = buildPropFieldInput(
        doc,
        "article-edit",
        pd,
        props[pd.name],
      );
      propInputs.push(input);
      editForm.append(wrapper);
    }
    const saveBtn = doc.createElement("button");
    saveBtn.type = "submit";
    saveBtn.id = "article-inline-save-btn";
    saveBtn.className = "action-btn primary-btn";
    saveBtn.textContent = "Save Revision";
    editForm.append(saveBtn);

    editForm.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const parsed = readPropInputs(propInputs);
      if (parsed.error) {
        browseState.readerOk = false;
        browseState.readerStatus = parsed.error;
        renderBrowseView(ctx);
        announce(parsed.error);
        return;
      }
      const res = await app.runAction(
        "update",
        thing.id,
        null,
        parsed.payload,
        `UPDATE ${thing.name}`,
      );
      browseState.readerOk = Boolean(res?.ok);
      browseState.readerStatus =
        res?.messages?.[0] || (res?.ok ? "Revision saved." : "Update refused.");
      if (res?.ok) {
        browseState.inlineEdit = false;
      }
      renderBrowseView(ctx);
      announce(browseState.readerStatus);
    });
    panel.append(editForm);
  } else {
    const bodyText = String(props.body || props.summary || thing.description || "");
    const prose = renderMarkdownDom(doc, bodyText, allThings, {
      onWikilink: (resolved) => {
        browseState.selectedThingId = resolved.id;
        browseState.inlineEdit = false;
        browseState.readerStatus = "";
        renderBrowseView(ctx);
        announce(`Navigated to ${resolved.properties?.title || resolved.name}.`);
      },
      onMissingWikilink: (targetName) => {
        ctx.prefillWizardCreate(thing.kind, {
          title: targetName,
          slug: slugifyText(targetName),
        });
        announce(`Drafting missing page "${targetName}" in Wizard.`);
      },
    });
    panel.append(prose);
  }

  // Backlinks section
  const backSec = doc.createElement("section");
  backSec.className = "article-subsection";
  const backH4 = doc.createElement("h4");
  backH4.textContent = `Backlinks (${inbound.length})`;
  backSec.append(backH4);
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
        browseState.selectedThingId = ref.id;
        browseState.inlineEdit = false;
        browseState.readerStatus = "";
        renderBrowseView(ctx);
      });
      li.append(linkBtn);
      ul.append(li);
    }
    backSec.append(ul);
  }
  panel.append(backSec);

  // Revision history section
  const revSec = doc.createElement("section");
  revSec.className = "article-subsection";
  const revH4 = doc.createElement("h4");
  revH4.textContent = `Revision History (${revisions.length})`;
  revSec.append(revH4);
  if (revisions.length === 0) {
    const noneR = doc.createElement("p");
    noneR.className = "hint-text";
    noneR.textContent = "No saved revisions yet. Edit and save to record a snapshot.";
    revSec.append(noneR);
  } else {
    const ul = doc.createElement("ul");
    ul.className = "revision-list";
    revisions.slice(0, 10).forEach((rev, idx) => {
      const li = doc.createElement("li");
      const label = doc.createElement("span");
      label.textContent = `Revision #${rev.version || idx + 1}: ${String(rev.properties?.title || rev.name || thing.name)}`;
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
          `RESTORE ${thing.name} rev ${rev.version || idx + 1}`,
        );
        browseState.readerOk = Boolean(res?.ok);
        browseState.readerStatus =
          res?.messages?.[0] || (res?.ok ? "Revision restored." : "Restore refused.");
        renderBrowseView(ctx);
        announce(browseState.readerStatus);
      });
      li.append(label, restoreBtn);
      ul.append(li);
    });
    revSec.append(ul);
  }
  panel.append(revSec);

  return panel;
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
  const worldId = app?.getWorldId?.() || "leftys-bar";
  const room = scene.room || {};
  const roomMap = getRoomRouteMap(sitemap, scene);
  const authenticated = Boolean(scene?.flags?.authenticated);
  const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
  const roomThings = Array.isArray(scene.things) ? scene.things : [];
  const hasContentKinds = allThings.some((t) => t.isContent === true);
  const authItem = findAuthUnlockThing(scene);
  const authVisible =
    authItem &&
    (roomThings.some((t) => t.id === authItem.id) ||
      (Array.isArray(scene.inventory) && scene.inventory.some((t) => t.id === authItem.id)));

  const sections = [];

  // 1. Route Header
  const headerPanel = doc.createElement("section");
  headerPanel.className = "panel browse-header";
  headerPanel.setAttribute("aria-labelledby", "browse-heading");

  const titleBar = doc.createElement("div");
  titleBar.className = "section-bar";
  const h2 = doc.createElement("h2");
  h2.id = "browse-heading";
  h2.textContent = room.name || scene.title || "Browse Site";
  const routePill = doc.createElement("span");
  routePill.className = "route-pill";
  routePill.textContent = room.route || "/";
  titleBar.append(h2, routePill);

  const descP = doc.createElement("p");
  descP.className = "browse-description";
  descP.textContent = room.description || scene.intro || "";

  const metaRow = doc.createElement("div");
  metaRow.className = "browse-meta-row";
  const authBadge = doc.createElement("span");
  authBadge.className = "status-badge";
  authBadge.dataset.auth = String(authenticated);
  authBadge.textContent = authenticated ? "AUTH: authenticated" : "AUTH: guest";
  metaRow.append(authBadge);

  if (!authenticated && authItem) {
    if (authVisible) {
      const unlockBtn = doc.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "action-btn";
      unlockBtn.textContent = `Use ${authItem.name} (Unlock)`;
      unlockBtn.addEventListener("click", async () => {
        const res = await app.runAction("use", authItem.id, null, {}, `USE ${authItem.name}`);
        announce(res?.messages?.[0] || "Authenticated.");
      });
      metaRow.append(unlockBtn);
    } else {
      const hintSpan = doc.createElement("span");
      hintSpan.className = "hint-text";
      const locInfo = roomMap.get(authItem.roomId);
      hintSpan.textContent = `Auth item (${authItem.name}) is at ${locInfo?.route || authItem.roomId || "world"}.`;
      metaRow.append(hintSpan);
    }
  }

  headerPanel.append(titleBar, descP, metaRow);
  sections.push(headerPanel);

  // 2. Search & Scope Controls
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
  qInput.value = searchState.query;
  qInput.placeholder = "compiler, bourbon, drafts...";
  qField.append(qLabel, qInput);

  const kField = doc.createElement("div");
  kField.className = "field-group";
  const kLabel = doc.createElement("label");
  kLabel.htmlFor = "browse-search-kind";
  kLabel.textContent = "Kind";
  const kSelect = doc.createElement("select");
  kSelect.id = "browse-search-kind";
  const allOpt = doc.createElement("option");
  allOpt.value = "";
  allOpt.textContent = "All kinds";
  kSelect.append(allOpt);
  for (const kindKey of Object.keys(scene.kinds || {})) {
    const opt = doc.createElement("option");
    opt.value = kindKey;
    opt.textContent = kindKey;
    if (kindKey === searchState.kind) {
      opt.selected = true;
    }
    kSelect.append(opt);
  }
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
  clearBtn.addEventListener("click", () => {
    searchState.query = "";
    searchState.kind = "";
    searchState.active = false;
    searchState.hits = [];
    searchState.error = "";
    renderBrowseView(ctx);
    announce("Search cleared.");
  });

  btnGroup.append(searchBtn, clearBtn);
  searchForm.append(qField, kField, btnGroup);

  searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const q = qInput.value.trim();
    const k = kSelect.value.trim();
    searchState.query = q;
    searchState.kind = k;
    if (!q) {
      searchState.active = false;
      searchState.hits = [];
      searchState.error = "";
      renderBrowseView(ctx);
      return;
    }
    try {
      const transport = app?.getTransport?.();
      const hits = await transport.search(q, k || null);
      searchState.active = true;
      searchState.hits = Array.isArray(hits) ? hits : [];
      searchState.error = "";
      renderBrowseView(ctx);
      announce(`Found ${searchState.hits.length} search results for ${q}.`);
    } catch (err) {
      searchState.active = true;
      searchState.hits = [];
      searchState.error = err?.message || "Search failed.";
      renderBrowseView(ctx);
      announce(searchState.error);
    }
  });

  const scopeBar = doc.createElement("div");
  scopeBar.className = "browse-scope-bar";
  scopeBar.setAttribute("role", "group");
  scopeBar.setAttribute("aria-label", "Record scope");

  const roomScopeBtn = doc.createElement("button");
  roomScopeBtn.type = "button";
  roomScopeBtn.className = "action-btn";
  roomScopeBtn.setAttribute("aria-pressed", String(browseState.scope === "room"));
  roomScopeBtn.textContent = `Current route (${roomThings.length})`;
  roomScopeBtn.addEventListener("click", () => {
    browseState.scope = "room";
    browseState.selectedThingId = "";
    renderBrowseView(ctx);
  });

  const allScopeBtn = doc.createElement("button");
  allScopeBtn.type = "button";
  allScopeBtn.className = "action-btn";
  allScopeBtn.setAttribute("aria-pressed", String(browseState.scope === "all"));
  allScopeBtn.textContent = `All site records (${allThings.length})`;
  allScopeBtn.addEventListener("click", () => {
    browseState.scope = "all";
    browseState.selectedThingId = "";
    renderBrowseView(ctx);
  });

  scopeBar.append(roomScopeBtn, allScopeBtn);
  searchPanel.append(searchForm, scopeBar);
  sections.push(searchPanel);

  // 3. Search Results (when active)
  if (searchState.active) {
    const resultsPanel = doc.createElement("section");
    resultsPanel.className = "panel browse-search-results";
    resultsPanel.setAttribute("aria-labelledby", "browse-search-heading");

    const rBar = doc.createElement("div");
    rBar.className = "section-bar";
    const rH3 = doc.createElement("h3");
    rH3.id = "browse-search-heading";
    rH3.textContent = `Search Results for "${searchState.query}"`;
    const rCount = doc.createElement("span");
    rCount.className = "route-pill";
    rCount.textContent = `${searchState.hits.length} hits`;
    rBar.append(rH3, rCount);
    resultsPanel.append(rBar);

    if (searchState.error) {
      const errP = doc.createElement("p");
      errP.className = "dialog-error";
      errP.textContent = searchState.error;
      resultsPanel.append(errP);
    }
    if (searchState.hits.length === 0) {
      if (!searchState.error) {
        const emptyP = doc.createElement("p");
        emptyP.className = "empty-note";
        emptyP.textContent = "No matching records found.";
        resultsPanel.append(emptyP);
      }
    } else {
      const hitList = doc.createElement("div");
      hitList.className = "records-grid";
      for (const hit of searchState.hits) {
        const hitCard = doc.createElement("article");
        hitCard.className = "record-card search-hit-card";

        const hTop = doc.createElement("div");
        hTop.className = "record-card-header";
        const hTitle = doc.createElement("h4");
        hTitle.className = "record-card-title";
        hTitle.textContent = String(hit.title || hit.id);
        const hKind = doc.createElement("span");
        hKind.className = "route-pill";
        hKind.textContent = String(hit.kind || "thing");
        hTop.append(hTitle, hKind);

        const snipP = doc.createElement("p");
        snipP.className = "record-body";
        snipP.textContent = String(hit.snippet || "");

        const hitLoc = doc.createElement("p");
        hitLoc.className = "record-provenance";
        if (!hit.roomId) {
          hitLoc.textContent = "Location: Inventory";
        } else {
          const rInfo = roomMap.get(hit.roomId);
          hitLoc.textContent = `Route: ${rInfo?.route || hit.roomId}`;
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
            const res = await app.travelTo(hit.roomId);
            if (!res?.ok) {
              const status = res?.status ?? 401;
              const reason = res?.messages?.[0] || "Travel refused.";
              searchState.error = `HTTP ${status}: ${reason}`;
              renderBrowseView(ctx);
              announce(reason);
            }
          });
          hitActions.append(goBtn);
        }

        const matchedThing = allThings.find((t) => t.id === hit.id);
        if (matchedThing?.isContent) {
          const readHitBtn = doc.createElement("button");
          readHitBtn.type = "button";
          readHitBtn.className = "action-btn primary-btn";
          readHitBtn.textContent = "Read Article";
          readHitBtn.addEventListener("click", () => {
            browseState.selectedThingId = hit.id;
            browseState.inlineEdit = false;
            renderBrowseView(ctx);
          });
          hitActions.append(readHitBtn);
        }

        const inspBtn = doc.createElement("button");
        inspBtn.type = "button";
        inspBtn.className = "action-btn";
        inspBtn.textContent = "Inspect in Adventure";
        inspBtn.addEventListener("click", () => {
          ctx.inspectThingInAdventure(hit.id, hit.roomId || null);
        });

        const edBtn = doc.createElement("button");
        edBtn.type = "button";
        edBtn.className = "action-btn";
        edBtn.textContent = "Edit in Wizard";
        edBtn.addEventListener("click", () => {
          ctx.openThingInWizard(hit.id);
        });

        hitActions.append(inspBtn, edBtn);
        hitCard.append(hTop, snipP, hitLoc, hitActions);
        hitList.append(hitCard);
      }
      resultsPanel.append(hitList);
    }

    sections.push(resultsPanel);
  }

  // 4. Dedicated Article Reader OR Live Content Grid + Room Fixtures
  const selectedThing = browseState.selectedThingId
    ? allThings.find((t) => t.id === browseState.selectedThingId)
    : null;

  if (selectedThing) {
    sections.push(
      renderArticleReaderPanel(doc, selectedThing, scene, roomMap, allThings, ctx),
    );
  } else {
    const baseList = browseState.scope === "all" ? allThings : roomThings;
    const listToShow = hasContentKinds
      ? baseList.filter((t) => t.isContent !== false)
      : baseList;
    const fixtures = hasContentKinds
      ? roomThings.filter((t) => t.isContent === false)
      : [];

    const recordsPanel = doc.createElement("section");
    recordsPanel.className = "panel browse-records";
    recordsPanel.setAttribute("aria-labelledby", "browse-records-heading");

    const recBar = doc.createElement("div");
    recBar.className = "section-bar";
    const recH3 = doc.createElement("h3");
    recH3.id = "browse-records-heading";
    recH3.textContent =
      browseState.scope === "all"
        ? "All Content Records"
        : `Records at ${room.route || "/"}`;
    const recCount = doc.createElement("span");
    recCount.className = "route-pill";
    recCount.textContent = `${listToShow.length} items`;
    recBar.append(recH3, recCount);
    recordsPanel.append(recBar);

    if (listToShow.length === 0) {
      const emptyP = doc.createElement("p");
      emptyP.className = "empty-note";
      emptyP.textContent =
        "No content articles on this route yet. Switch to Wizard / Build Site to create one.";
      recordsPanel.append(emptyP);
    } else {
      const grid = doc.createElement("div");
      grid.className = "records-grid";
      for (const thing of listToShow) {
        grid.append(renderBrowseRecordCard(doc, thing, scene, roomMap, ctx));
      }
      recordsPanel.append(grid);
    }
    sections.push(recordsPanel);

    if (fixtures.length > 0) {
      const fixStrip = doc.createElement("section");
      fixStrip.className = "panel browse-fixtures-strip";
      fixStrip.setAttribute("aria-label", "Room Fixtures and Guards");
      const fixH3 = doc.createElement("h3");
      fixH3.textContent = `Room Fixtures & Guards (${fixtures.length})`;
      const fixRow = doc.createElement("div");
      fixRow.className = "fixture-chips";
      for (const fx of fixtures) {
        const chipBtn = doc.createElement("button");
        chipBtn.type = "button";
        chipBtn.className = "action-btn";
        chipBtn.textContent = `${fx.name} (${fx.kind})`;
        chipBtn.addEventListener("click", () => {
          ctx.inspectThingInAdventure(fx.id, fx.roomId || null);
        });
        fixRow.append(chipBtn);
      }
      fixStrip.append(fixH3, fixRow);
      sections.push(fixStrip);
    }
  }

  browseContentEl.replaceChildren(...sections);

  if (mapController && browseSidebarEl) {
    const theme = getMapThemeForWorld(worldId, scene);
    mapController.renderSidebar(sitemap, theme, browseSidebarEl);
  }
}
