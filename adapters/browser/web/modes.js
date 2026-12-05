/**
 * Triple Interface Mode Controller (PR 24):
 *   - Adventure (Canvas 2D SCI Stage + SCUMM Verbs + Parser)
 *   - Browse Site (Multi-page route reader + Search + Sitemap/TOC sidebar)
 *   - Wizard / Build Site (Template switcher + Live CRUD + Blueprint + .lsl export)
 */

import { getMapThemeForWorld } from "./map.js";
import { ROOM_MOTIFS } from "./visuals.js";

export const VALID_MODES = ["adventure", "browse", "wizard"];

export const NIGHT_OWL_DINER_STARTER = `#lang lsl

Title is "Night Owl Diner".
Intro is "A neon-lit 24-hour diner off Figueroa. Take the Counter Key, inspect the Pie Case, or unlock the Kitchen.".

A Dish is a kind of thing.
A Dish has a text called name and a number called price.

The Diner Floor is a room at "/diner".
The description of The Diner Floor is "Checkerboard linoleum and rain-streaked glass overlooking Figueroa Street.".
The backdrop of The Diner Floor is "motif:diner".

The Kitchen is a room at "/kitchen".
The Kitchen is north of The Diner Floor.
The description of The Kitchen is "Stainless steel prep tables and an industrial espresso machine.".
The backdrop of The Kitchen is "motif:clinic".

Counter Key is a thing in The Diner Floor.
The description of Counter Key is "A brass key tagged STAFF ONLY.".

Cherry Pie is a Dish in The Diner Floor with name "Cherry Pie" and price 5.
The description of Cherry Pie is "Warm sour-cherry pie under a glass dome.".

Cold Espresso is a Dish in The Kitchen with name "Cold Espresso" and price 4.
The description of Cold Espresso is "Double shot left by the night cook.".

The player starts in The Diner Floor.
The player starts not authenticated.

Check entering The Kitchen when the player is not authenticated: refuse 401 with "Employees only. Use the Counter Key first.".
Instead of using Counter Key: set authenticated to true and say "You turn the Counter Key in the service latch. The kitchen door swings open.".
Carry out creating a Dish: create a Dish and say "Order ticket clipped onto the rail.".
`;

export function normalizeMode(mode) {
  const raw = typeof mode === "string" ? mode.trim().toLowerCase() : "";
  if (raw === "browse" || raw === "wizard" || raw === "adventure") {
    return raw;
  }
  return "adventure";
}

function getLocationObject() {
  if (typeof globalThis === "undefined") {
    return null;
  }
  return globalThis.window?.location ?? globalThis.location ?? null;
}

export function readModeFromLocation() {
  const loc = getLocationObject();
  if (!loc) {
    return "adventure";
  }
  if (typeof loc.hash === "string" && loc.hash.length > 1) {
    const hashParams = new URLSearchParams(loc.hash.replace(/^#/, ""));
    const hashMode = hashParams.get("mode");
    if (hashMode) {
      return normalizeMode(hashMode);
    }
  }
  if (typeof loc.search === "string" && loc.search.length > 1) {
    const searchParams = new URLSearchParams(loc.search);
    const queryMode = searchParams.get("mode");
    if (queryMode) {
      return normalizeMode(queryMode);
    }
  }
  return "adventure";
}

export function writeModeToLocation(mode) {
  const loc = getLocationObject();
  if (!loc) {
    return false;
  }
  const normalized = normalizeMode(mode);
  const rawHash = typeof loc.hash === "string" ? loc.hash.replace(/^#/, "") : "";
  const hashParams = new URLSearchParams(rawHash);
  hashParams.set("mode", normalized);
  const nextHash = `#${hashParams.toString()}`;

  const historyObj = globalThis.window?.history;
  if (historyObj && typeof historyObj.replaceState === "function") {
    try {
      const base = `${loc.pathname || ""}${loc.search || ""}`;
      historyObj.replaceState(null, "", `${base}${nextHash}`);
      return true;
    } catch {
      // Fall through to hash assignment.
    }
  }
  try {
    loc.hash = nextHash;
    return true;
  } catch {
    return false;
  }
}

export function isSafeHttpUrl(url) {
  if (typeof url !== "string") {
    return false;
  }
  const trimmed = url.trim();
  return /^https?:\/\/\S+$/i.test(trimmed);
}

export function isSafeMailto(email) {
  if (typeof email !== "string") {
    return false;
  }
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function getPropType(propDef) {
  return String(propDef?.type || "text").toLowerCase();
}

function formatRuleSexpr(val) {
  if (val === null || val === undefined || val === false) {
    return "always";
  }
  if (typeof val === "string") {
    return val;
  }
  if (Array.isArray(val)) {
    return `(${val.map(formatRuleSexpr).join(" ")})`;
  }
  if (typeof val === "object") {
    return JSON.stringify(val);
  }
  return String(val);
}

function getPreferredCreateKinds(scene, blueprint) {
  const models = Array.isArray(blueprint?.models) && blueprint.models.length > 0
    ? blueprint.models
    : Object.values(scene?.kinds || {});
  const concrete = models.filter(
    (m) =>
      m?.name &&
      m.name !== "thing" &&
      m.name !== "person" &&
      m.name !== "scenery" &&
      m.name !== "content",
  );
  return concrete.length > 0 ? concrete : models.filter((m) => m?.name);
}

function findAuthUnlockThing(scene) {
  const all = Array.isArray(scene?.allThings) ? scene.allThings : [];
  return (
    all.find((t) => t.id === "id-card" || t.id === "author-badge") || null
  );
}

function resolveCreateVerbForKind(worldId, kindName, blueprint) {
  const rules = Array.isArray(blueprint?.rules) ? blueprint.rules : [];
  const hasOrder = rules.some(
    (r) => r?.verb === "order" && formatRuleSexpr(r.targetSpec).includes(kindName),
  );
  const hasCreate = rules.some(
    (r) => r?.verb === "create" && formatRuleSexpr(r.targetSpec).includes(kindName),
  );
  if ((hasOrder && !hasCreate) || (worldId === "leftys-bar" && kindName === "drink")) {
    return "order";
  }
  return "create";
}

function getRoomRouteMap(sitemap, scene) {
  const map = new Map();
  const rooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
  for (const r of rooms) {
    map.set(r.id, { name: r.name || r.id, route: r.route || "/" });
  }
  if (scene?.room?.id && !map.has(scene.room.id)) {
    map.set(scene.room.id, {
      name: scene.room.name || scene.room.id,
      route: scene.room.route || "/",
    });
  }
  return map;
}

export function createModesController(options = {}) {
  const {
    adventureView = null,
    browseView = null,
    browseContentEl = null,
    browseSidebarEl = null,
    wizardView = null,
    modeButtons = [],
    mapController = null,
    app = null,
    onModeChange = null,
    onWorldSwitch = null,
    onAnnounce = null,
    onWizardRender = null,
  } = options;

  let currentMode = normalizeMode(options.initialMode ?? readModeFromLocation());
  let browseScope = "room"; // "room" | "all"
  let searchState = {
    query: "",
    kind: "",
    active: false,
    hits: [],
    error: "",
  };
  let wizardState = {
    createKind: "",
    editThingId: "",
    statusText: "",
    statusOk: true,
    statusCode: 200,
    sourceStatusText: "",
    specWorldKey: "",
    specDraft: "",
    compileErrors: [],
    compileStatusText: "",
    compileStatusOk: true,
    studioTab: "routes",
  };

  function announce(text) {
    if (typeof onAnnounce === "function" && text) {
      onAnnounce(text);
    }
  }

  function updateModeVisibility() {
    if (adventureView) {
      adventureView.hidden = currentMode !== "adventure";
    }
    if (browseView) {
      browseView.hidden = currentMode !== "browse";
    }
    if (wizardView) {
      wizardView.hidden = currentMode !== "wizard";
    }
    for (const btn of modeButtons) {
      if (!btn) continue;
      const btnMode = btn.dataset?.mode;
      btn.setAttribute("aria-pressed", String(btnMode === currentMode));
    }
  }

  async function inspectThingInAdventure(thingId, roomId) {
    await setMode("adventure", { silent: true });
    const scene = app?.getScene?.();
    if (roomId && scene?.room?.id !== roomId && typeof app?.travelTo === "function") {
      const travelRes = await app.travelTo(roomId);
      if (!travelRes?.ok) {
        announce(travelRes?.messages?.[0] || "Unable to enter room.");
        return travelRes;
      }
    }
    const resolvedThing = Array.isArray(scene?.allThings)
      ? scene.allThings.find((t) => t.id === thingId)
      : null;
    const label = resolvedThing?.name || thingId;
    if (typeof app?.runAction === "function") {
      return app.runAction("examine", thingId, null, {}, `EXAMINE ${label}`);
    }
    return null;
  }

  function openThingInWizard(thingId) {
    wizardState.editThingId = thingId || "";
    wizardState.statusText = "";
    return setMode("wizard");
  }

  function renderBrowseRecordCard(doc, thing, scene, roomMap) {
    const card = doc.createElement("article");
    card.className = "record-card";
    card.dataset.kind = thing.kind || "thing";
    card.dataset.entityId = thing.id || "";

    const props = thing.properties && typeof thing.properties === "object"
      ? thing.properties
      : {};

    const top = doc.createElement("div");
    top.className = "record-card-header";

    const titleEl = doc.createElement("h4");
    titleEl.className = "record-card-title";
    titleEl.textContent = String(props.title || props.role || props.name || thing.name || thing.id);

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

    // Structured fields by kind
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

    // Safe external links and mailto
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

    // Relations summary (e.g., tab or endorsement)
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

    const inspectBtn = doc.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.className = "action-btn";
    inspectBtn.textContent = "Inspect in Adventure";
    inspectBtn.addEventListener("click", () => {
      inspectThingInAdventure(thing.id, thing.roomId || null);
    });

    const editBtn = doc.createElement("button");
    editBtn.type = "button";
    editBtn.className = "action-btn";
    editBtn.textContent = "Edit in Wizard";
    editBtn.addEventListener("click", () => {
      openThingInWizard(thing.id);
    });

    actions.append(inspectBtn, editBtn);
    footer.append(locSpan, actions);
    card.append(footer);

    return card;
  }

  function renderBrowseView() {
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
      searchState = { query: "", kind: "", active: false, hits: [], error: "" };
      renderBrowseView();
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
        renderBrowseView();
        return;
      }
      try {
        const transport = app?.getTransport?.();
        const hits = await transport.search(q, k || null);
        searchState.active = true;
        searchState.hits = Array.isArray(hits) ? hits : [];
        searchState.error = "";
        renderBrowseView();
        announce(`Found ${searchState.hits.length} search results for ${q}.`);
      } catch (err) {
        searchState.active = true;
        searchState.hits = [];
        searchState.error = err?.message || "Search failed.";
        renderBrowseView();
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
    roomScopeBtn.setAttribute("aria-pressed", String(browseScope === "room"));
    roomScopeBtn.textContent = `Current route (${roomThings.length})`;
    roomScopeBtn.addEventListener("click", () => {
      browseScope = "room";
      renderBrowseView();
    });

    const allScopeBtn = doc.createElement("button");
    allScopeBtn.type = "button";
    allScopeBtn.className = "action-btn";
    allScopeBtn.setAttribute("aria-pressed", String(browseScope === "all"));
    allScopeBtn.textContent = `All site records (${allThings.length})`;
    allScopeBtn.addEventListener("click", () => {
      browseScope = "all";
      renderBrowseView();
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
          // Normalize both null (local) and false (server) roomId values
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
                renderBrowseView();
                announce(reason);
              }
            });
            hitActions.append(goBtn);
          }

          const inspBtn = doc.createElement("button");
          inspBtn.type = "button";
          inspBtn.className = "action-btn";
          inspBtn.textContent = "Inspect in Adventure";
          inspBtn.addEventListener("click", () => {
            inspectThingInAdventure(hit.id, hit.roomId || null);
          });

          const edBtn = doc.createElement("button");
          edBtn.type = "button";
          edBtn.className = "action-btn";
          edBtn.textContent = "Edit in Wizard";
          edBtn.addEventListener("click", () => {
            openThingInWizard(hit.id);
          });

          hitActions.append(inspBtn, edBtn);
          hitCard.append(hTop, snipP, hitLoc, hitActions);
          hitList.append(hitCard);
        }
        resultsPanel.append(hitList);
      }

      sections.push(resultsPanel);
    }

    // 4. Live Records Feed
    const recordsPanel = doc.createElement("section");
    recordsPanel.className = "panel browse-records";
    recordsPanel.setAttribute("aria-labelledby", "browse-records-heading");

    const listToShow = browseScope === "all" ? allThings : roomThings;
    const recBar = doc.createElement("div");
    recBar.className = "section-bar";
    const recH3 = doc.createElement("h3");
    recH3.id = "browse-records-heading";
    recH3.textContent =
      browseScope === "all" ? "All Site Records" : `Records at ${room.route || "/"}`;
    const recCount = doc.createElement("span");
    recCount.className = "route-pill";
    recCount.textContent = `${listToShow.length} items`;
    recBar.append(recH3, recCount);
    recordsPanel.append(recBar);

    if (listToShow.length === 0) {
      const emptyP = doc.createElement("p");
      emptyP.className = "empty-note";
      emptyP.textContent = "No records on this route yet. Switch to Wizard / Build Site to create one.";
      recordsPanel.append(emptyP);
    } else {
      const grid = doc.createElement("div");
      grid.className = "records-grid";
      for (const thing of listToShow) {
        grid.append(renderBrowseRecordCard(doc, thing, scene, roomMap));
      }
      recordsPanel.append(grid);
    }
    sections.push(recordsPanel);

    browseContentEl.replaceChildren(...sections);

    // 5. Synchronized Sitemap / TOC Sidebar
    if (mapController && browseSidebarEl) {
      const theme = getMapThemeForWorld(worldId, scene);
      mapController.renderSidebar(sitemap, theme, browseSidebarEl);
    }
  }

  function buildPropFieldInput(doc, idPrefix, propDef, initialValue) {
    const pName = String(propDef.name);
    const pType = getPropType(propDef);
    const isRequired = Boolean(propDef?.required);
    const fieldId = `${idPrefix}-${pName}`;

    const wrapper = doc.createElement("div");
    wrapper.className = pType === "boolean" ? "field-checkbox" : "field-group";

    const label = doc.createElement("label");
    label.htmlFor = fieldId;
    label.textContent = `${pName} (${pType}${isRequired ? ", required" : ""})`;

    let input;
    if (pType === "boolean") {
      input = doc.createElement("input");
      input.id = fieldId;
      input.type = "checkbox";
      input.checked = Boolean(initialValue);
      wrapper.append(input, label);
    } else if (pType === "number") {
      input = doc.createElement("input");
      input.id = fieldId;
      input.type = "number";
      input.step = "any";
      input.value =
        initialValue !== undefined && initialValue !== null ? String(initialValue) : "0";
      wrapper.append(label, input);
    } else if (pType === "markdown" || pName === "body" || pName === "summary") {
      input = doc.createElement("textarea");
      input.id = fieldId;
      input.rows = pType === "markdown" ? 4 : 3;
      input.value = initialValue !== undefined && initialValue !== null ? String(initialValue) : "";
      wrapper.append(label, input);
    } else {
      input = doc.createElement("input");
      input.id = fieldId;
      input.type = pType === "email" ? "email" : pType === "url" ? "url" : pType === "date" ? "date" : "text";
      if (pType === "slug") {
        input.pattern = "[a-z0-9]+(-[a-z0-9]+)*";
        input.placeholder = "lowercase-hyphen-slug";
      }
      input.value = initialValue !== undefined && initialValue !== null ? String(initialValue) : "";
      wrapper.append(label, input);
    }

    if (isRequired && pType !== "boolean") {
      input.required = true;
    }

    input.dataset.propName = pName;
    input.dataset.propType = pType;
    return { wrapper, input };
  }

  function readPropInputs(inputs) {
    const payload = {};
    for (const input of inputs) {
      const pName = input.dataset.propName;
      const pType = input.dataset.propType;
      if (!pName) continue;
      if (pType === "boolean") {
        payload[pName] = Boolean(input.checked);
      } else if (pType === "number") {
        const n = Number(input.value);
        if (!Number.isFinite(n)) {
          return { error: `Property '${pName}' requires a valid number.` };
        }
        payload[pName] = n;
      } else {
        payload[pName] = String(input.value ?? "");
      }
    }
    return { payload };
  }

  function renderWizardView() {
    if (!wizardView) {
      return;
    }
    const scene = app?.getScene?.();
    if (!scene) {
      return;
    }
    const doc = wizardView.ownerDocument || document;
    const worldId = app?.getWorldId?.() || "leftys-bar";
    const transport = app?.getTransport?.();
    const isServer = transport?.mode === "server";
    const sitemap = app?.getSitemap?.();
    const blueprint = app?.getBlueprint?.() || {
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
    const worlds = app?.getWorlds?.() || [
      { id: "leftys-bar", title: "Lefty's CRUD Bar" },
      { id: "blog-wiki", title: "LSL Blog & Wiki" },
      { id: "tiny-linkedin", title: "Tiny LinkedIn" },
      { id: "oregon-trail", title: "The Oregon Trail (1848)" },
      { id: "where-is-larry", title: "Where in the World Is Larry?" },
    ];
    const allThings = Array.isArray(scene.allThings) ? scene.allThings : [];
    const authenticated = Boolean(scene?.flags?.authenticated);
    const authItem = findAuthUnlockThing(scene);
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
    h2.textContent = "Wizard / Build Site";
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
    const starterList = isServer
      ? [
          { id: "leftys-bar", title: "Lefty's CRUD Bar" },
          { id: "blog-wiki", title: "LSL Blog & Wiki" },
          { id: "tiny-linkedin", title: "Tiny LinkedIn" },
          { id: "oregon-trail", title: "The Oregon Trail (1848)" },
          { id: "where-is-larry", title: "Where in the World Is Larry?" },
        ]
      : worlds;
    for (const w of starterList) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn template-btn";
      btn.dataset.worldId = w.id;
      btn.setAttribute("aria-pressed", String(w.id === worldId));
      btn.textContent = w.title || w.id;
      if (isServer && w.id !== worldId) {
        btn.disabled = true;
        btn.title = "World switching is only available in Local ES6 + IndexedDB mode.";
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
      dinerBtn.setAttribute("aria-pressed", String(worldId === "custom" && (scene.title || "").includes("Night Owl Diner")));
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
        renderWizardView();
      });
      tmplBtns.append(dinerBtn);
    }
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
    authStatus.textContent = `Auth Guard: ${authenticated ? "authenticated (200)" : "unauthenticated (401 on protected routes)"}`;
    authRow.append(authStatus);

    if (!authenticated && authItem) {
      const authBtn = doc.createElement("button");
      authBtn.type = "button";
      authBtn.id = "wizard-auth-btn";
      authBtn.className = "action-btn";
      authBtn.textContent = `Use ${authItem.name} (Unlock Auth)`;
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
            renderWizardView();
            return;
          }
        }
        const res = await app.runAction("use", authItem.id, null, {}, `USE ${authItem.name}`);
        wizardState.statusText = res?.messages?.[0] || "Updated auth status.";
        wizardState.statusOk = Boolean(res?.ok);
        wizardState.statusCode = res?.status ?? 200;
        renderWizardView();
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

    blocks.push(topPanel);

    // 1.5 Side-by-Side Live Spec Studio (Wave B)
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
    playAdvBtn.textContent = "Play in Adventure";
    playAdvBtn.addEventListener("click", () => setMode("adventure"));

    const openBrowseBtn = doc.createElement("button");
    openBrowseBtn.type = "button";
    openBrowseBtn.id = "wizard-jump-browse-btn";
    openBrowseBtn.className = "action-btn";
    openBrowseBtn.textContent = "Open in Browse Site";
    openBrowseBtn.addEventListener("click", () => setMode("browse"));

    studioJumpRow.append(playAdvBtn, openBrowseBtn);
    studioBar.append(studioH3, studioJumpRow);
    studioPanel.append(studioBar);

    const studioGrid = doc.createElement("div");
    studioGrid.className = "live-spec-grid";

    // Left: Editable #lang lsl editor + Motif helper + Diagnostics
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

    const specTextarea = doc.createElement("textarea");
    specTextarea.id = "lsl-spec-editor";
    specTextarea.className = "lsl-spec-editor";
    specTextarea.rows = 14;
    specTextarea.spellcheck = false;
    specTextarea.value = wizardState.specDraft || blueprint.lslSource || "";
    specTextarea.addEventListener("input", () => {
      wizardState.specDraft = specTextarea.value;
    });

    insertMotifBtn.addEventListener("click", () => {
      const activeRoomName = scene.room?.name || "The Room";
      const snippet = `\nThe backdrop of ${activeRoomName} is "motif:${motifSelect.value}".\n`;
      specTextarea.value = `${specTextarea.value}${snippet}`;
      wizardState.specDraft = specTextarea.value;
      specTextarea.focus();
    });

    const studioActions = doc.createElement("div");
    studioActions.className = "source-actions";
    const compileBtn = doc.createElement("button");
    compileBtn.type = "button";
    compileBtn.id = "wizard-compile-lsl-btn";
    compileBtn.className = "action-btn primary-btn";
    compileBtn.textContent = "Compile & Run Live";
    compileBtn.disabled = isServer || typeof app?.loadCustomWorld !== "function";
    compileBtn.addEventListener("click", async () => {
      const draft = specTextarea.value;
      wizardState.specDraft = draft;
      if (typeof app?.loadCustomWorld !== "function") {
        return;
      }
      const res = await app.loadCustomWorld(draft, "custom");
      if (res?.ok) {
        wizardState.specWorldKey = "";
        wizardState.compileErrors = [];
        wizardState.compileStatusOk = true;
        wizardState.compileStatusText = res.messages?.[0] || "Compiled & running live.";
      } else {
        wizardState.compileErrors = Array.isArray(res?.errors) ? res.errors : [];
        wizardState.compileStatusOk = false;
        wizardState.compileStatusText =
          res?.messages?.[0] || "Compilation failed. Check syntax diagnostics below.";
      }
      renderWizardView();
      announce(wizardState.compileStatusText);
    });

    const resetSpecBtn = doc.createElement("button");
    resetSpecBtn.type = "button";
    resetSpecBtn.id = "wizard-reset-spec-btn";
    resetSpecBtn.className = "action-btn";
    resetSpecBtn.textContent = "Reset Editor to Active Spec";
    resetSpecBtn.addEventListener("click", () => {
      wizardState.specDraft = blueprint.lslSource || "";
      wizardState.compileErrors = [];
      wizardState.compileStatusOk = true;
      wizardState.compileStatusText = "Editor reset to active blueprint source.";
      renderWizardView();
    });

    studioActions.append(compileBtn, resetSpecBtn);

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
      li.textContent = `Line ${err.line}:${err.column} — ${err.message}`;
      diagList.append(li);
    }

    editorCol.append(motifRow, specLabel, specTextarea, studioActions, compileStatusEl, diagList);

    // Right: Live Compiled Schema / Routes / Rulebook Preview Tabs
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
        renderWizardView();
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

    // Create Panel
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
      renderWizardView();
    });
    kindGroup.append(kindLabel, kindSelect);
    createForm.append(kindGroup);

    const activeKindDef =
      createKinds.find((k) => k.name === wizardState.createKind) || createKinds[0];
    const activeKindProps = Array.isArray(activeKindDef?.properties)
      ? activeKindDef.properties
      : [];
    const hasNameProp = activeKindProps.some((p) => p.name === "name");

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
      const defVal =
        propDef.default !== undefined
          ? propDef.default
          : getPropType(propDef) === "number"
            ? 0
            : getPropType(propDef) === "boolean"
              ? false
              : "";
      const { wrapper, input } = buildPropFieldInput(doc, "wizard-create", propDef, defVal);
      createPropInputs.push(input);
      createForm.append(wrapper);
    }

    const createVerb = resolveCreateVerbForKind(worldId, wizardState.createKind, blueprint);
    const routeHint = doc.createElement("p");
    routeHint.className = "hint-text";
    routeHint.textContent = `Creates in current route (${scene.room?.route || "/"}) using verb '${createVerb}'.`;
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
        renderWizardView();
        announce(parsed.error);
        return;
      }
      const payload = { ...parsed.payload };
      if (createNameInput && createNameInput.value.trim()) {
        payload.name = createNameInput.value.trim();
      } else if (!payload.name && typeof payload.title === "string" && payload.title.trim()) {
        payload.name = payload.title.trim();
      } else if (!payload.name && typeof payload.role === "string" && payload.role.trim()) {
        payload.name = payload.role.trim();
      }
      if (createDescInput.value.trim()) {
        payload.description = createDescInput.value.trim();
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
      }
      renderWizardView();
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
      renderWizardView();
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
            renderWizardView();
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
        renderWizardView();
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
          renderWizardView();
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
        renderWizardView();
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

    // Models -> SQLite tables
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

    // Rooms -> HTTP routes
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

    // Rules -> Auth / Middleware Guards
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

    // Relations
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

    // .lsl Source Preview + Copy + Download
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
      renderWizardView();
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
      renderWizardView();
      announce(wizardState.sourceStatusText);
    });

    sourceActions.append(copyBtn, downloadBtn);
    sourceHead.append(sourceTitle, sourceActions);

    const pre = doc.createElement("pre");
    pre.id = "lsl-source-preview";
    pre.className = "lsl-source-preview";
    const code = doc.createElement("code");
    code.textContent = hasSource
      ? blueprint.lslSource
      : "Raw .lsl source export is available in Local ES6 bundle mode (the native server executes the compiled world directly).";
    pre.append(code);

    const srcStatus = doc.createElement("p");
    srcStatus.className = "hint-text";
    srcStatus.textContent = wizardState.sourceStatusText;

    sourceWrap.append(sourceHead, pre, srcStatus);
    bpPanel.append(sourceWrap);
    blocks.push(bpPanel);

    // 4. AI / MCP Access Panel (Main + Published Site Endpoints & Token Slot)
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
        : "https://leisure-suit-laravel-edge.incus.workers.dev";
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

    wizardView.replaceChildren(...blocks);

    const wizardRenderHook =
      typeof onWizardRender === "function" ? onWizardRender : app?.onWizardRender;
    if (typeof wizardRenderHook === "function") {
      wizardRenderHook(publishSlot, { worldId, scene, blueprint, mcpSlot });
    }
  }

  function renderActiveMode() {
    updateModeVisibility();
    if (currentMode === "browse") {
      renderBrowseView();
    } else if (currentMode === "wizard") {
      renderWizardView();
    }
  }

  async function setMode(nextMode, opts = {}) {
    const normalized = normalizeMode(nextMode);
    currentMode = normalized;
    writeModeToLocation(normalized);
    renderActiveMode();
    if (typeof onModeChange === "function") {
      onModeChange(normalized);
    }
    if (!opts.silent) {
      const label =
        normalized === "browse"
          ? "Browse Site mode"
          : normalized === "wizard"
            ? "Wizard / Build Site mode"
            : "Adventure mode";
      announce(`Switched to ${label}.`);
    }
    return normalized;
  }

  function resetSearchState() {
    searchState = { query: "", kind: "", active: false, hits: [], error: "" };
    wizardState.createKind = "";
    wizardState.editThingId = "";
    wizardState.statusText = "";
    wizardState.sourceStatusText = "";
    wizardState.specWorldKey = "";
    wizardState.compileErrors = [];
    wizardState.compileStatusText = "";
  }

  for (const btn of modeButtons) {
    if (!btn) continue;
    btn.addEventListener("click", () => {
      const targetMode = btn.dataset?.mode;
      if (targetMode) {
        setMode(targetMode);
      }
    });
  }

  updateModeVisibility();

  return {
    getMode: () => currentMode,
    setMode,
    renderActiveMode,
    renderBrowseView,
    renderWizardView,
    resetSearchState,
  };
}
