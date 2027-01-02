/**
 * Search-as-you-type, category-filtered World Browser.
 * Pure metadata-driven filtering over listWorlds() output with zero hardcoded
 * world IDs; builds all DOM nodes via createElement/textContent.
 */

export const WORLD_FILTER_CATEGORIES = Object.freeze([
  { id: "all", label: "All" },
  { id: "featured", label: "Featured" },
  { id: "games", label: "Games" },
  { id: "web-apps", label: "Web Apps" },
  { id: "wikis", label: "Wikis & Docs" },
  { id: "storefronts", label: "Storefronts" },
  { id: "community", label: "Community (Guest Taps)" },
]);

export function classifyWorldCategories(world) {
  const cats = new Set(["all"]);
  if (!world || typeof world !== "object") return Array.from(cats);
  if (world.featured === true) cats.add("featured");
  if (world.community === true || world.isFork === true || Boolean(world.authorHandle)) {
    cats.add("community");
  }

  const defaultMode = String(world.defaultMode || "").trim().toLowerCase();
  const design = String(world.design || "").trim().toLowerCase();
  const template = String(world.template || "").trim().toLowerCase();
  const kinds = Array.isArray(world.kinds)
    ? world.kinds.map((k) => String(k || "").trim().toLowerCase())
    : [];
  const textBlob = [
    world.title,
    world.subtitle,
    world.splashTitle,
    world.splashSummary,
    world.intro,
    design,
    template,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (defaultMode === "adventure") {
    cats.add("games");
  } else {
    cats.add("web-apps");
  }

  if (
    design.includes("wiki") ||
    design.includes("editorial") ||
    kinds.includes("wikipage") ||
    kinds.includes("lesson") ||
    /\bwiki\b|\bhandbook\b|\btutorial\b|\bdocs\b/.test(textBlob)
  ) {
    cats.add("wikis");
  }

  if (
    design === "catalog-store" ||
    template === "shop" ||
    kinds.includes("product") ||
    kinds.includes("requisition") ||
    /\bcatalog\b|\bwebshop\b|\bstorefront\b|\bsku\b/.test(textBlob)
  ) {
    cats.add("storefronts");
  }

  return Array.from(cats);
}

export function filterWorlds(worlds, { query = "", category = "all" } = {}) {
  const list = Array.isArray(worlds) ? worlds : [];
  const cleanCat = String(category || "all").trim().toLowerCase() || "all";
  const terms = String(query || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return list.filter((w) => {
    if (!w || typeof w !== "object" || !w.id) return false;
    if (cleanCat !== "all") {
      const cats = classifyWorldCategories(w);
      if (!cats.includes(cleanCat)) return false;
    }
    if (terms.length === 0) return true;
    const haystack = [
      w.id,
      w.title,
      w.subtitle,
      w.splashTitle,
      w.splashSummary,
      w.splashBody,
      w.intro,
      w.design,
      w.defaultMode,
      w.template,
      Array.isArray(w.kinds) ? w.kinds.join(" ") : "",
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

const DESIGN_LABELS = Object.freeze({
  "corporate-wiki": "Corporate Wiki",
  "catalog-store": "Storefront",
  "editorial-blog": "Editorial Blog",
  "swiss-business": "Business Site",
  "sierra-adventure": "Adventure",
  "social-feed": "Feed",
  "professional-profile": "Profile",
  "default": "Standard",
});

export function formatDesignLabel(design) {
  const clean = String(design || "").trim().toLowerCase();
  if (!clean) return "";
  if (DESIGN_LABELS[clean]) return DESIGN_LABELS[clean];
  return clean
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => (part === "rss" ? "RSS" : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

function getSafeThumbUrl(world) {
  const shots = Array.isArray(world?.screenshots) ? world.screenshots : [];
  for (const s of shots) {
    const src = typeof s === "string" ? s : String(s?.src || "");
    const clean = src.trim();
    if (
      clean &&
      !clean.includes("..") &&
      !/[\s\u0000-\u001f\u007f]/.test(clean) &&
      !/^(?:javascript|data|vbscript|blob|file):/i.test(clean) &&
      (clean.startsWith("./assets/") || clean.startsWith("https://"))
    ) {
      return clean;
    }
  }
  return "";
}

export function renderWorldBrowser(containerEl, options = {}) {
  const doc = options.doc || containerEl?.ownerDocument || globalThis.document;
  if (!containerEl || !doc) return null;

  const worlds = Array.isArray(options.worlds) ? options.worlds : [];
  const activeWorldId = String(options.activeWorldId || "");
  const disabled = Boolean(options.disabled);
  const onSelectWorld = typeof options.onSelectWorld === "function" ? options.onSelectWorld : null;
  const onPreviewWorld = typeof options.onPreviewWorld === "function" ? options.onPreviewWorld : null;

  let query = typeof options.initialQuery === "string" ? options.initialQuery : "";
  let activeCategory = typeof options.initialCategory === "string" ? options.initialCategory : "all";

  const root = doc.createElement("section");
  root.className = "world-browser";
  root.setAttribute("aria-label", "Browse worlds");

  const toolbar = doc.createElement("div");
  toolbar.className = "world-browser-toolbar";

  const searchWrap = doc.createElement("div");
  searchWrap.className = "world-browser-search-wrap";

  const searchInput = doc.createElement("input");
  searchInput.type = "search";
  searchInput.id = "world-browser-search";
  searchInput.className = "world-browser-search";
  searchInput.placeholder = "Search worlds by name, topic, or kind...";
  searchInput.setAttribute("aria-label", "Search worlds");
  searchInput.value = query;
  searchInput.disabled = disabled;

  const clearBtn = doc.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "action-btn world-browser-clear-btn";
  clearBtn.textContent = "Clear";
  clearBtn.hidden = !query;

  const countEl = doc.createElement("span");
  countEl.className = "world-browser-count";
  countEl.setAttribute("role", "status");

  searchWrap.append(searchInput, clearBtn);
  toolbar.append(searchWrap, countEl);

  const chipBar = doc.createElement("div");
  chipBar.className = "world-browser-chips";
  chipBar.setAttribute("role", "group");
  chipBar.setAttribute("aria-label", "Filter worlds by category");

  const grid = doc.createElement("div");
  grid.className = "world-browser-grid";

  const availableCategories = WORLD_FILTER_CATEGORIES.filter((cat) => {
    if (cat.id === "all") return true;
    return worlds.some((w) => classifyWorldCategories(w).includes(cat.id));
  });

  function renderChips() {
    const chips = availableCategories.map((cat) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "action-btn world-browser-chip";
      btn.dataset.category = cat.id;
      btn.setAttribute("aria-pressed", String(cat.id === activeCategory));
      btn.textContent = cat.label;
      btn.disabled = disabled;
      btn.addEventListener("click", () => {
        activeCategory = cat.id;
        renderChips();
        renderCards();
      });
      return btn;
    });
    chipBar.replaceChildren(...chips);
  }

  function renderCards() {
    const matches = filterWorlds(worlds, { query, category: activeCategory });
    countEl.textContent = `Showing ${matches.length} of ${worlds.length} worlds`;
    clearBtn.hidden = !query.trim();

    if (matches.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "world-browser-empty";
      empty.textContent = "No worlds match the current search and filter.";
      grid.replaceChildren(empty);
      return;
    }

    const cards = matches.map((w) => {
      const isCurrent = w.id === activeWorldId;
      const card = doc.createElement("article");
      card.className = isCurrent ? "world-card is-current" : "world-card";
      card.dataset.worldId = w.id;

      const thumbUrl = getSafeThumbUrl(w);
      if (thumbUrl) {
        const thumbWrap = doc.createElement("div");
        thumbWrap.className = "world-card-thumb-wrap";
        const img = doc.createElement("img");
        img.className = "world-card-thumb";
        img.src = thumbUrl;
        img.alt = w.title || w.id;
        img.loading = "lazy";
        img.decoding = "async";
        thumbWrap.append(img);
        card.append(thumbWrap);
      }

      const body = doc.createElement("div");
      body.className = "world-card-body";

      const head = doc.createElement("div");
      head.className = "world-card-head";
      const titleEl = doc.createElement("h4");
      titleEl.className = "world-card-title";
      titleEl.textContent = w.title || w.id;
      head.append(titleEl);
      if (isCurrent) {
        const curPill = doc.createElement("span");
        curPill.className = "world-card-pill is-current";
        curPill.textContent = "Current";
        head.append(curPill);
      }
      body.append(head);

      if (w.subtitle) {
        const subEl = doc.createElement("p");
        subEl.className = "world-card-subtitle";
        subEl.textContent = w.subtitle;
        body.append(subEl);
      }

      const metaRow = doc.createElement("div");
      metaRow.className = "world-card-meta";
      if (w.defaultMode) {
        const modePill = doc.createElement("span");
        modePill.className = "world-card-pill";
        modePill.textContent = w.defaultMode === "adventure" ? "Game" : "Web";
        metaRow.append(modePill);
      }
      if (w.design) {
        const designPill = doc.createElement("span");
        designPill.className = "world-card-pill";
        designPill.textContent = formatDesignLabel(w.design);
        metaRow.append(designPill);
      }
      if (Number.isFinite(Number(w.routeCount)) && Number(w.routeCount) > 0) {
        const routesPill = doc.createElement("span");
        routesPill.className = "world-card-pill";
        routesPill.textContent = `${w.routeCount} routes`;
        metaRow.append(routesPill);
      }
      if (metaRow.children.length > 0) {
        body.append(metaRow);
      }

      const summaryText = String(w.splashSummary || w.intro || "").trim();
      if (summaryText) {
        const sumEl = doc.createElement("p");
        sumEl.className = "world-card-summary";
        sumEl.textContent = summaryText;
        body.append(sumEl);
      }

      const actions = doc.createElement("div");
      actions.className = "world-card-actions";

      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.className = isCurrent ? "action-btn world-card-open-btn" : "action-btn primary-btn world-card-open-btn";
      openBtn.textContent = isCurrent ? "Active" : "Open";
      openBtn.disabled = disabled || isCurrent;
      openBtn.addEventListener("click", () => {
        onSelectWorld?.(w.id);
      });
      actions.append(openBtn);

      const aboutBtn = doc.createElement("button");
      aboutBtn.type = "button";
      aboutBtn.className = "action-btn world-card-about-btn";
      aboutBtn.textContent = "About";
      aboutBtn.addEventListener("click", () => {
        onPreviewWorld?.(w);
      });
      actions.append(aboutBtn);

      body.append(actions);
      card.append(body);
      return card;
    });

    grid.replaceChildren(...cards);
  }

  searchInput.addEventListener("input", () => {
    query = searchInput.value;
    renderCards();
  });

  clearBtn.addEventListener("click", () => {
    query = "";
    searchInput.value = "";
    searchInput.focus?.();
    renderCards();
  });

  root.append(toolbar, chipBar, grid);
  containerEl.replaceChildren(root);
  renderChips();
  renderCards();

  return {
    root,
    searchInput,
    refresh: () => {
      renderChips();
      renderCards();
    },
    setFilter: ({ query: nextQuery, category: nextCat } = {}) => {
      if (typeof nextQuery === "string") {
        query = nextQuery;
        searchInput.value = nextQuery;
      }
      if (typeof nextCat === "string") {
        activeCategory = nextCat;
        renderChips();
      }
      renderCards();
    },
  };
}
