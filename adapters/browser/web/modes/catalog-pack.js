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

function resolveImageUrls(pack, imageKey, doc) {
  const safeKey = String(imageKey || "").trim();
  if (!safeKey || safeKey.includes("..") || safeKey.includes("/") || safeKey.includes("\\")) {
    return { primary: "", fallback: "" };
  }
  const base = String(pack?.imageBase || "./assets/nsfw/img/").trim();
  const localUrl = `${base.endsWith("/") ? base : `${base}/`}${encodeURIComponent(safeKey)}`;
  const cdnBase = readConfiguredCdnBase(doc, pack);
  if (cdnBase) {
    return { primary: `${cdnBase}/256/${encodeURIComponent(safeKey)}`, fallback: localUrl };
  }
  return { primary: localUrl, fallback: "" };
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

async function warmPackImagesOffline(pack, doc, statusEl, btnEl, onAnnounce) {
  if (typeof globalThis.caches?.open !== "function") {
    statusEl.textContent = "Offline CacheStorage unavailable in this browser context.";
    return;
  }
  const keys = Array.from(
    new Set((pack.items || []).map((it) => String(it?.imageKey || "").trim()).filter(Boolean)),
  );
  btnEl.disabled = true;
  const cache = await globalThis.caches.open("lsl-shop-pack-v1");
  let cached = 0;
  let skipped = 0;
  const batchSize = 16;
  for (let i = 0; i < keys.length; i += batchSize) {
    const batch = keys.slice(i, i + batchSize);
    await Promise.allSettled(
      batch.map(async (key) => {
        const { fallback, primary } = resolveImageUrls(pack, key, doc);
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
    statusEl.textContent = `Caching offline images: ${Math.min(i + batchSize, keys.length)}/${keys.length}...`;
  }
  const msg = `Shop cached offline (${cached} newly saved, ${skipped} already cached, ${pack.items.length} SKUs).`;
  statusEl.textContent = msg;
  btnEl.disabled = false;
  btnEl.textContent = "Shop Cached Offline";
  onAnnounce?.(msg);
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
      const { primary, fallback } = resolveImageUrls(loadedPack, item.imageKey, doc);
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
      warmPackImagesOffline(loadedPack, doc, statusEl, cacheBtn, onAnnounce).catch(() => {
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
