/**
 * Data-driven offline catalog pack renderer (modes/catalog-pack.js).
 *
 * Activates whenever any entity in the active world declares a safe relative
 * `catalog-pack` JSON path (for example `"./assets/nsfw/catalog-pack.json"`).
 * Zero hardcoded world IDs. Resolves thumbnails locally by default so the full
 * 1,024-SKU storefront works offline/local; optionally tries a configured CDN
 * origin (`<meta name="lsl-catalog-cdn">` or `pack.imageCdnBase`) with automatic
 * `onerror` fallback to the local WebP bundle.
 */

const PACK_CACHE = new Map();
const PAGE_SIZE = 24;

export function findCatalogPackUrl(things) {
  if (!Array.isArray(things)) return "";
  for (const t of things) {
    const props = t?.properties;
    if (!props || typeof props !== "object") continue;
    const raw = String(
      props["catalog-pack"] || props.catalogPack || props.catalog_pack || "",
    ).trim();
    if (
      raw &&
      raw.startsWith("./assets/") &&
      raw.endsWith(".json") &&
      !raw.includes("..") &&
      !raw.includes("\\")
    ) {
      return raw;
    }
  }
  return "";
}

function readConfiguredCdnBase(doc, pack) {
  const metaEl = doc?.querySelector?.('meta[name="lsl-catalog-cdn"]');
  const raw = String(metaEl?.getAttribute?.("content") || pack?.imageCdnBase || "").trim();
  if (!raw || (!raw.startsWith("https://") && !raw.startsWith("http://"))) {
    return "";
  }
  return raw.replace(/\/+$/, "");
}

function resolveSafeImageBase(rawBase) {
  const fallback = "./assets/nsfw/img/";
  const candidate = String(rawBase || "").trim();
  if (
    !candidate ||
    !candidate.startsWith("./") ||
    candidate.includes("..") ||
    candidate.includes("\\") ||
    /[\s?#]/.test(candidate) ||
    /^(?:javascript|data|vbscript|file|https?):/i.test(candidate) ||
    candidate.includes("://")
  ) {
    return fallback;
  }
  return candidate.endsWith("/") ? candidate : `${candidate}/`;
}

export function resolveCatalogImageUrls(pack, imageKey, doc) {
  const safeKey = String(imageKey || "").trim();
  if (!safeKey || safeKey.includes("..") || safeKey.includes("/") || safeKey.includes("\\")) {
    return { primary: "", fallback: "" };
  }
  const base = resolveSafeImageBase(pack?.imageBase);
  const localUrl = `${base}${encodeURIComponent(safeKey)}`;
  const cdnBase = readConfiguredCdnBase(doc, pack);
  if (cdnBase) {
    return { primary: `${cdnBase}/256/${encodeURIComponent(safeKey)}`, fallback: localUrl };
  }
  return { primary: localUrl, fallback: "" };
}

function parsePriceCents(item) {
  if (typeof item === "number" && Number.isFinite(item)) {
    return Math.max(0, Math.round(item));
  }
  if (item && typeof item === "object") {
    if (typeof item.cents === "number" && Number.isFinite(item.cents)) {
      return Math.max(0, Math.round(item.cents));
    }
    if (typeof item.price === "number" && Number.isFinite(item.price)) {
      return Math.max(0, Math.round(item.price * 100));
    }
    const raw = String(item.price || "").trim();
    if (raw) {
      const n = Number.parseFloat(raw.replace(/[^0-9.-]/g, ""));
      if (Number.isFinite(n)) return Math.max(0, Math.round(n * 100));
    }
    return 0;
  }
  const raw = String(item || "").trim();
  const n = Number.parseFloat(raw.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
}

export function getCatalogCategories(pack) {
  const items = Array.isArray(pack?.items) ? pack.items : [];
  const counts = new Map();
  for (const item of items) {
    const cat = String(item?.category || "").trim();
    if (!cat) continue;
    counts.set(cat, (counts.get(cat) || 0) + 1);
  }
  if (counts.size === 0 && Array.isArray(pack?.categories)) {
    for (const rawCat of pack.categories) {
      const cat = String(rawCat || "").trim();
      if (cat && !counts.has(cat)) {
        counts.set(cat, 0);
      }
    }
  }
  return Array.from(counts.entries())
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .map(([name, count]) => ({ name, count }));
}

export function filterCatalogItems(pack, options = {}) {
  const items = Array.isArray(pack?.items) ? pack.items : [];
  const { query = "", category = "", sort = "featured" } = options || {};
  const q = String(query || "").trim().toLowerCase();
  const cat = String(category || "").trim().toLowerCase();

  const filtered = items.filter((it) => {
    if (!it || typeof it !== "object") return false;
    if (cat && String(it.category || "").trim().toLowerCase() !== cat) {
      return false;
    }
    if (!q) return true;
    return (
      String(it.title || "").toLowerCase().includes(q) ||
      String(it.category || "").toLowerCase().includes(q) ||
      String(it.subcategory || "").toLowerCase().includes(q) ||
      String(it.slug || "").toLowerCase().includes(q) ||
      String(it.summary || "").toLowerCase().includes(q)
    );
  });

  const sortMode = String(sort || "featured").trim().toLowerCase();
  if (sortMode === "price-asc") {
    return [...filtered].sort((a, b) => {
      const diff = parsePriceCents(a) - parsePriceCents(b);
      if (diff !== 0) return diff;
      return String(a?.title || a?.slug || "").localeCompare(
        String(b?.title || b?.slug || ""),
        undefined,
        { sensitivity: "base" },
      );
    });
  }
  if (sortMode === "price-desc") {
    return [...filtered].sort((a, b) => {
      const diff = parsePriceCents(b) - parsePriceCents(a);
      if (diff !== 0) return diff;
      return String(a?.title || a?.slug || "").localeCompare(
        String(b?.title || b?.slug || ""),
        undefined,
        { sensitivity: "base" },
      );
    });
  }
  if (sortMode === "title-asc") {
    return [...filtered].sort((a, b) =>
      String(a?.title || a?.slug || "").localeCompare(
        String(b?.title || b?.slug || ""),
        undefined,
        { sensitivity: "base" },
      ),
    );
  }
  return filtered;
}

export function findCatalogSkuBySlug(pack, slug) {
  const items = Array.isArray(pack?.items) ? pack.items : [];
  const target = String(slug || "").trim();
  if (!target) return null;
  const exact = items.find((it) => it && String(it.slug || "").trim() === target);
  if (exact) return exact;
  const lower = target.toLowerCase();
  return items.find((it) => it && String(it.slug || "").trim().toLowerCase() === lower) || null;
}

function tokenizeCategoryLabel(text) {
  const stop = new Set(["and", "the", "for", "with", "from", "into", "mini", "kits", "sets"]);
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 4 && !stop.has(tok));
}

export function getRelatedCatalogItems(pack, skuOrSlug, limit = 6) {
  const items = Array.isArray(pack?.items) ? pack.items : [];
  const target =
    typeof skuOrSlug === "string" ? findCatalogSkuBySlug(pack, skuOrSlug) : skuOrSlug;
  if (!target || typeof target !== "object") return [];
  const max = Math.max(0, Math.floor(Number(limit) || 0));
  if (max === 0) return [];

  const targetSlug = String(target.slug || "").trim().toLowerCase();
  const targetCat = String(target.category || "").trim().toLowerCase();
  const targetSub = String(target.subcategory || "").trim().toLowerCase();
  const targetCents = parsePriceCents(target);

  const others = items.filter(
    (it) => it && String(it.slug || "").trim().toLowerCase() !== targetSlug,
  );
  const sameSub = [];
  const sameCat = [];
  const usedSlugs = new Set();

  for (const it of others) {
    const itCat = String(it.category || "").trim().toLowerCase();
    const itSub = String(it.subcategory || "").trim().toLowerCase();
    if (targetCat && itCat === targetCat) {
      usedSlugs.add(String(it.slug || "").trim().toLowerCase());
      if (targetSub && itSub === targetSub) {
        sameSub.push(it);
      } else {
        sameCat.push(it);
      }
    }
  }

  const primaryRelated = [...sameSub, ...sameCat];
  if (primaryRelated.length >= Math.min(max, 4)) {
    return primaryRelated.slice(0, max);
  }

  const targetTokens = new Set([
    ...tokenizeCategoryLabel(target.category),
    ...tokenizeCategoryLabel(target.subcategory),
  ]);
  const familyMatches = [];
  const remaining = [];

  for (const it of others) {
    const slugKey = String(it.slug || "").trim().toLowerCase();
    if (usedSlugs.has(slugKey)) continue;
    const tokens = [
      ...tokenizeCategoryLabel(it.category),
      ...tokenizeCategoryLabel(it.subcategory),
    ];
    const sharedCount = tokens.reduce((acc, tok) => acc + (targetTokens.has(tok) ? 1 : 0), 0);
    if (sharedCount > 0) {
      familyMatches.push({ item: it, score: sharedCount, priceDiff: Math.abs(parsePriceCents(it) - targetCents) });
    } else {
      remaining.push({ item: it, priceDiff: Math.abs(parsePriceCents(it) - targetCents) });
    }
  }

  familyMatches.sort((a, b) => b.score - a.score || a.priceDiff - b.priceDiff);
  remaining.sort((a, b) => a.priceDiff - b.priceDiff);

  const combined = [
    ...primaryRelated,
    ...familyMatches.map((e) => e.item),
    ...remaining.map((e) => e.item),
  ];
  return combined.slice(0, max);
}

export async function loadCatalogPack(packUrl, fetchImpl = globalThis.fetch) {
  if (PACK_CACHE.has(packUrl)) return PACK_CACHE.get(packUrl);
  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch API unavailable for catalog pack.");
  }
  const promise = fetchImpl(packUrl, { cache: "no-cache" }).then(async (resp) => {
    if (!resp || !resp.ok) {
      PACK_CACHE.delete(packUrl);
      throw new Error(`Catalog pack load failed (${resp?.status || "offline"}).`);
    }
    const data = await resp.json();
    if (!data || !Array.isArray(data.items)) {
      PACK_CACHE.delete(packUrl);
      throw new Error("Invalid catalog pack format.");
    }
    return data;
  });
  PACK_CACHE.set(packUrl, promise);
  return promise;
}

export function clearCatalogPackCache() {
  PACK_CACHE.clear();
}

export async function warmCatalogPackOffline(pack, doc, statusEl, btnEl, onAnnounce) {
  if (typeof globalThis.caches?.open !== "function") {
    if (statusEl) {
      statusEl.textContent = "Offline CacheStorage unavailable in this browser context.";
    }
    return { ok: false, cached: 0, skipped: 0, total: pack?.items?.length || 0 };
  }
  const items = Array.isArray(pack?.items) ? pack.items : [];
  const keys = Array.from(
    new Set(items.map((it) => String(it?.imageKey || "").trim()).filter(Boolean)),
  );
  if (btnEl) btnEl.disabled = true;
  const cache = await globalThis.caches.open("lsl-shop-pack-v1");
  let cached = 0;
  let skipped = 0;
  const batchSize = 16;
  for (let i = 0; i < keys.length; i += batchSize) {
    const batch = keys.slice(i, i + batchSize);
    await Promise.allSettled(
      batch.map(async (key) => {
        const { fallback, primary } = resolveCatalogImageUrls(pack, key, doc);
        const target = fallback || primary;
        if (!target) return;
        const absUrl = new URL(target, globalThis.location?.href || "http://localhost/").href;
        const existing = await cache.match(absUrl);
        if (existing) {
          skipped += 1;
          return;
        }
        const resp = await fetch(absUrl);
        if (resp && resp.status === 200) {
          await cache.put(absUrl, resp);
          cached += 1;
        }
      }),
    );
    if (statusEl) {
      statusEl.textContent = `Caching offline images: ${Math.min(i + batchSize, keys.length)}/${keys.length}...`;
    }
  }
  const msg = `Shop cached offline (${cached} newly saved, ${skipped} already cached, ${items.length} SKUs).`;
  if (statusEl) statusEl.textContent = msg;
  if (btnEl) {
    btnEl.disabled = false;
    btnEl.textContent = "Shop Cached Offline";
  }
  onAnnounce?.(msg);
  return { ok: true, cached, skipped, total: items.length, message: msg };
}

export function buildCatalogPackSection(doc, packUrl, opts = {}) {
  const { app, onAnnounce } = opts;
  const section = doc.createElement("section");
  section.id = "browse-catalog-pack";
  section.className = "panel catalog-pack-panel";
  section.setAttribute("aria-label", "Offline Product Catalog");

  const header = doc.createElement("div");
  header.className = "catalog-pack-header";
  const heading = doc.createElement("h3");
  heading.textContent = "Offline Storefront Catalog";
  const statusEl = doc.createElement("span");
  statusEl.className = "catalog-pack-status hint-text";
  statusEl.setAttribute("role", "status");
  statusEl.textContent = "Loading local SKU catalog...";

  const cacheBtn = doc.createElement("button");
  cacheBtn.type = "button";
  cacheBtn.id = "catalog-pack-offline-btn";
  cacheBtn.className = "action-btn";
  cacheBtn.textContent = "Save Shop Offline";
  cacheBtn.disabled = true;

  header.append(heading, statusEl, cacheBtn);

  const controls = doc.createElement("div");
  controls.className = "catalog-pack-controls";
  const searchInput = doc.createElement("input");
  searchInput.type = "search";
  searchInput.id = "catalog-pack-search";
  searchInput.className = "catalog-pack-search";
  searchInput.placeholder = "Filter 1,024 SKUs by title, category, or slug...";
  searchInput.setAttribute("aria-label", "Filter offline catalog SKUs");

  const catSelect = doc.createElement("select");
  catSelect.id = "catalog-pack-category";
  catSelect.className = "catalog-pack-category";
  catSelect.setAttribute("aria-label", "Filter by category");
  const allOpt = doc.createElement("option");
  allOpt.value = "";
  allOpt.textContent = "All Categories";
  catSelect.append(allOpt);
  controls.append(searchInput, catSelect);

  const grid = doc.createElement("div");
  grid.id = "catalog-pack-grid";
  grid.className = "catalog-pack-grid";

  const pager = doc.createElement("div");
  pager.className = "catalog-pack-pager";
  const prevBtn = doc.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "action-btn";
  prevBtn.textContent = "Previous";
  const pageLabel = doc.createElement("span");
  pageLabel.className = "hint-text";
  const nextBtn = doc.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "action-btn";
  nextBtn.textContent = "Next";
  pager.append(prevBtn, pageLabel, nextBtn);

  section.append(header, controls, grid, pager);

  let loadedPack = null;
  let currentPage = 1;

  const renderPage = () => {
    if (!loadedPack) return;
    const q = String(searchInput.value || "").trim().toLowerCase();
    const cat = String(catSelect.value || "");
    const filtered = loadedPack.items.filter((it) => {
      if (cat && it.category !== cat) return false;
      if (!q) return true;
      return (
        String(it.title || "").toLowerCase().includes(q) ||
        String(it.category || "").toLowerCase().includes(q) ||
        String(it.subcategory || "").toLowerCase().includes(q) ||
        String(it.slug || "").toLowerCase().includes(q)
      );
    });
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    currentPage = Math.max(1, Math.min(currentPage, totalPages));
    const start = (currentPage - 1) * PAGE_SIZE;
    const slice = filtered.slice(start, start + PAGE_SIZE);

    const cards = slice.map((item) => {
      const card = doc.createElement("article");
      card.className = "record-card is-product-card catalog-pack-card";
      const { primary, fallback } = resolveCatalogImageUrls(loadedPack, item.imageKey, doc);
      if (primary) {
        const media = doc.createElement("div");
        media.className = "product-card-media";
        const img = doc.createElement("img");
        img.src = primary;
        img.alt = String(item.title || item.slug || "Product");
        img.width = 96;
        img.height = 96;
        img.loading = "lazy";
        img.decoding = "async";
        if (fallback) {
          img.addEventListener("error", () => {
            if (img.src !== fallback) img.src = fallback;
          }, { once: true });
        }
        media.append(img);
        card.append(media);
      }
      const body = doc.createElement("div");
      body.className = "product-card-body";
      const eye = doc.createElement("span");
      eye.className = "product-card-eyebrow";
      eye.textContent = String(item.category || "");
      const title = doc.createElement("h4");
      title.className = "record-card-title";
      title.textContent = String(item.title || item.slug || "");
      const price = doc.createElement("div");
      price.className = "product-card-price";
      price.textContent = String(item.price || "");
      const summary = doc.createElement("p");
      summary.className = "record-body";
      summary.textContent = String(item.summary || "");
      body.append(eye, title, price, summary);

      const footer = doc.createElement("div");
      footer.className = "record-card-footer";
      const reqBtn = doc.createElement("button");
      reqBtn.type = "button";
      reqBtn.className = "action-btn";
      reqBtn.textContent = "Log Requisition";
      reqBtn.addEventListener("click", async () => {
        const poNum = `PO-${String(item.slug || "SKU").slice(0, 14).toUpperCase()}`;
        const res = await app?.runAction?.(
          "create",
          "Requisition",
          null,
          {
            "po-number": poNum,
            "cost-center": "WORKGROUP-OPS",
            status: "Pending",
            notes: `Requested 1x ${item.title} (${item.price}) — slug: \`${item.slug}\`.`,
            published: true,
          },
          `ORDER ${item.slug}`,
        );
        if (res?.ok) {
          const msg = `Logged requisition ${poNum} for ${item.title}.`;
          statusEl.textContent = msg;
          onAnnounce?.(msg);
        } else {
          const msg = res?.messages?.[0] || "Unlock Workgroup Badge before logging requisitions.";
          statusEl.textContent = msg;
          onAnnounce?.(msg);
        }
      });
      footer.append(reqBtn);
      card.append(body, footer);
      return card;
    });

    grid.replaceChildren(...cards);
    pageLabel.textContent = `Page ${currentPage} of ${totalPages} (${filtered.length} SKUs)`;
    prevBtn.disabled = currentPage <= 1;
    nextBtn.disabled = currentPage >= totalPages;
  };

  searchInput.addEventListener("input", () => {
    currentPage = 1;
    renderPage();
  });
  catSelect.addEventListener("change", () => {
    currentPage = 1;
    renderPage();
  });
  prevBtn.addEventListener("click", () => {
    if (currentPage > 1) {
      currentPage -= 1;
      renderPage();
    }
  });
  nextBtn.addEventListener("click", () => {
    currentPage += 1;
    renderPage();
  });
  cacheBtn.addEventListener("click", () => {
    if (loadedPack) {
      warmCatalogPackOffline(loadedPack, doc, statusEl, cacheBtn, onAnnounce).catch(() => {
        statusEl.textContent = "Could not finish caching offline images.";
        cacheBtn.disabled = false;
      });
    }
  });

  loadCatalogPack(packUrl)
    .then((pack) => {
      loadedPack = pack;
      const cats = Array.isArray(pack.categories)
        ? pack.categories
        : Array.from(new Set(pack.items.map((it) => it.category).filter(Boolean))).sort();
      for (const c of cats) {
        const opt = doc.createElement("option");
        opt.value = c;
        opt.textContent = c;
        catSelect.append(opt);
      }
      heading.textContent = `Catalog (${pack.items.length.toLocaleString()} SKUs, Offline WebP)`;
      statusEl.textContent = `${pack.uniqueImages || ""} unique local 96px WebP thumbnails ready offline.`;
      cacheBtn.disabled = false;
      renderPage();
    })
    .catch((err) => {
      statusEl.textContent = err?.message || "Offline catalog pack unavailable.";
    });

  return section;
}
