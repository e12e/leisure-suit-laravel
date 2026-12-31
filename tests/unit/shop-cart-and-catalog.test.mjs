import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  filterCatalogItems,
  findCatalogPackUrl,
  findCatalogSkuBySlug,
  getCatalogCategories,
  getRelatedCatalogItems,
  resolveCatalogImageUrls,
} from "../../adapters/browser/web/modes/catalog-pack.js";
import {
  CART_STORAGE_PREFIX,
  ORDERS_STORAGE_PREFIX,
  addToCart,
  clearCart,
  formatCents,
  getCartSummary,
  placeLocalOrder,
  readCart,
  readOrderHistory,
  removeFromCart,
  updateCartQty,
} from "../../adapters/browser/web/modes/shop-cart.js";
import {
  createDefaultShopState,
  extractShopNoticePages,
  renderShopShell,
} from "../../adapters/browser/web/modes/shop-view.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function loadRealCatalogPack() {
  const packPath = path.join(repoRoot, "adapters/browser/web/assets/nsfw/catalog-pack.json");
  return JSON.parse(fs.readFileSync(packPath, "utf8"));
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
    _map: map,
  };
}

function makeTestDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = Array.from(set).join(" ");
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = Array.from(set).join(" ");
        },
        contains: (c) => this.className.split(/\s+/).filter(Boolean).includes(c),
      };
      this._text = "";
      this.id = "";
      this.name = "";
      this.className = "";
      this.type = "";
      this.href = "";
      this.src = "";
      this.alt = "";
      this.value = "";
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.returnValue = "";
      this.parentElement = null;
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === "string") {
          const t = this.ownerDocument.createTextNode(n);
          t.parentElement = this;
          this.children.push(t);
        } else {
          n.parentElement = this;
          this.children.push(n);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      this.append(...nodes);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
    }
    getAttribute(k) {
      if (k === "href" && this.href) return this.href;
      return this.attributes.get(k) ?? null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
      for (const fn of this.listeners.get("close") || []) {
        fn({ type: "close", target: this });
      }
    }
    async dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ type, target: this, button: 0, preventDefault() {}, ...ev });
      }
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matchesSimple = (el, s) => {
        if (s.startsWith("#")) return el.id === s.slice(1);
        if (s.startsWith(".")) return el.className.split(/\s+/).includes(s.slice(1));
        const tagClassMatch = s.match(/^([a-z0-9]+)\.([a-z0-9_-]+)$/i);
        if (tagClassMatch) {
          return (
            el.tagName === tagClassMatch[1].toUpperCase() &&
            el.className.split(/\s+/).includes(tagClassMatch[2])
          );
        }
        const attrMatch = s.match(/^([a-z0-9*]+)?\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/i);
        if (attrMatch) {
          const [, tag, attr, val] = attrMatch;
          if (tag && tag !== "*" && el.tagName !== tag.toUpperCase()) return false;
          if (attr.startsWith("data-")) {
            const key = attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            return val !== undefined ? el.dataset[key] === val : el.dataset[key] !== undefined;
          }
          const got = el.getAttribute(attr);
          return val !== undefined ? got === val : got !== null;
        }
        return el.tagName === s.toUpperCase();
      };
      const matchesChain = (el, chain) => {
        const tokens = chain.trim().split(/\s+/);
        if (!matchesSimple(el, tokens[tokens.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i -= 1) {
          while (cur && !matchesSimple(cur, tokens[i])) {
            cur = cur.parentElement;
          }
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      };
      const walk = (n) => {
        for (const c of n.children || []) {
          if (parts.some((p) => matchesChain(c, p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const doc = {
    createElement: (tag) => new El(tag, doc),
    createTextNode: (txt) => {
      const el = new El("#TEXT", doc);
      el._text = String(txt ?? "");
      return el;
    },
    querySelector: () => null,
  };
  return doc;
}

function parseNsfwNoticesFromLsl() {
  const src = fs.readFileSync(path.join(repoRoot, "examples/nsfw-catalog.lsl"), "utf8");
  const extractBody = (name) => {
    const re = new RegExp(`${name} is a WorkgroupNotice[\\s\\S]*?and body "((?:[^"\\\\]|\\\\.)*)"`);
    const m = re.exec(src);
    return m ? m[1].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\$/g, "$") : "";
  };
  return [
    {
      id: "catalog-overview",
      kind: "workgroupnotice",
      roomId: "catalog",
      isContent: true,
      properties: {
        title: "NextStar For Workgroups 3.11 Showcase",
        slug: "catalog-overview",
        "catalog-pack": "./assets/nsfw/catalog-pack.json",
        body: extractBody("Catalog Overview"),
        published: true,
      },
    },
    {
      id: "benchmark-telemetry",
      kind: "workgroupnotice",
      roomId: "telemetry",
      isContent: true,
      properties: {
        title: "1-vCPU Docker Benchmark Telemetry",
        slug: "benchmark-telemetry",
        body: extractBody("Benchmark Telemetry"),
        published: true,
      },
    },
    {
      id: "zero-js-architecture",
      kind: "workgroupnotice",
      roomId: "architecture",
      isContent: true,
      properties: {
        title: "Five Production Tuning Patterns",
        slug: "zero-js-architecture",
        body: extractBody("Zero-JS Architecture"),
        published: true,
      },
    },
    {
      id: "requisition-policy",
      kind: "workgroupnotice",
      roomId: "requisitions",
      isContent: true,
      properties: {
        title: "Workgroup Requisition Policy",
        slug: "requisition-policy",
        body: extractBody("Requisition Policy"),
        published: true,
      },
    },
    {
      id: "sample-purchase-order",
      kind: "requisition",
      roomId: "requisitions",
      isContent: true,
      properties: {
        "po-number": "PO-1995-0311",
        "cost-center": "WORKGROUP-OPS",
        status: "Approved",
        notes: "Approved sample workgroup requisition.",
        published: true,
      },
    },
  ];
}

test("catalog-pack helpers compute categories, filter, sort, lookup by slug, and find related items", () => {
  const pack = loadRealCatalogPack();
  assert.equal(pack.items.length, 1024);

  const cats = getCatalogCategories(pack);
  assert.ok(cats.length >= 100);
  const summed = cats.reduce((acc, c) => acc + c.count, 0);
  assert.equal(summed, pack.items.length);

  // Search by query
  const zipperMatches = filterCatalogItems(pack, { query: "zipper" });
  assert.ok(zipperMatches.some((it) => it.slug === "canvas-zipper-tool-bag"));

  // Category filter
  const firstCat = cats[0].name;
  const catMatches = filterCatalogItems(pack, { category: firstCat });
  assert.equal(catMatches.length, cats[0].count);
  assert.ok(catMatches.every((it) => it.category === firstCat));

  // Sorting modes preserve pack.items immutability
  const originalFirstSlug = pack.items[0].slug;
  const asc = filterCatalogItems(pack, { sort: "price-asc" });
  const desc = filterCatalogItems(pack, { sort: "price-desc" });
  const alpha = filterCatalogItems(pack, { sort: "title-asc" });
  assert.equal(pack.items[0].slug, originalFirstSlug);
  assert.ok(asc[0].cents <= asc[1].cents && asc[1].cents <= asc[asc.length - 1].cents);
  assert.ok(desc[0].cents >= desc[1].cents && desc[1].cents >= desc[desc.length - 1].cents);
  assert.ok(
    alpha[0].title.localeCompare(alpha[alpha.length - 1].title, undefined, { sensitivity: "base" }) <= 0,
  );

  // Slug lookup (exact & case-insensitive)
  const bag = findCatalogSkuBySlug(pack, "CANVAS-ZIPPER-TOOL-BAG");
  assert.ok(bag);
  assert.equal(bag.slug, "canvas-zipper-tool-bag");
  assert.equal(findCatalogSkuBySlug(pack, "nonexistent-sku-xyz"), null);

  // Related products: 4-6 items excluding target on real 1024 pack
  const relatedReal = getRelatedCatalogItems(pack, bag, 6);
  assert.ok(relatedReal.length >= 4 && relatedReal.length <= 6);
  assert.equal(relatedReal.some((r) => r.slug === bag.slug), false);
  assert.equal(relatedReal[0].category, bag.category);

  // Related products: when >= 4 items share exact category, returns strictly same-category items
  const mockPack = {
    items: [
      { slug: "a1", title: "A1", category: "Hardware", subcategory: "Bolts", cents: 500 },
      { slug: "a2", title: "A2", category: "Hardware", subcategory: "Bolts", cents: 600 },
      { slug: "a3", title: "A3", category: "Hardware", subcategory: "Nuts", cents: 700 },
      { slug: "a4", title: "A4", category: "Hardware", subcategory: "Washers", cents: 800 },
      { slug: "a5", title: "A5", category: "Hardware", subcategory: "Screws", cents: 900 },
      { slug: "b1", title: "B1", category: "Paint", subcategory: "Acrylic", cents: 1000 },
    ],
  };
  const relatedMock = getRelatedCatalogItems(mockPack, "a1", 6);
  assert.equal(relatedMock.length, 4);
  assert.ok(relatedMock.every((r) => r.category === "Hardware"));
  assert.equal(relatedMock[0].slug, "a2");
});

test("shop-cart persists to localStorage, handles add/inc/dec/remove/clear, and supports guest & authenticated checkout", async () => {
  const storage = makeMemoryStorage();
  const worldId = "sample-shop";

  assert.equal(formatCents(0), "$0.00");
  assert.equal(formatCents(1499), "$14.99");
  assert.equal(formatCents(123456), "$1,234.56");

  const empty = readCart(worldId, storage);
  assert.deepEqual(empty, { items: [] });

  const skuA = {
    slug: "canvas-zipper-tool-bag",
    title: "Canvas Zipper Tool Bag",
    category: "Drawing Accessories",
    imageKey: "d725b9120eb2e3145cc954a2087a66e1.webp",
    cents: 1499,
    price: "$14.99",
  };
  const skuB = {
    slug: "12-well-porcelain-palette",
    title: "12-Well Porcelain Palette",
    category: "Acrylic Paints",
    imageKey: "60de60ab74f0887056797a8e280963de.webp",
    cents: 790,
    price: "$7.90",
  };

  addToCart(worldId, skuA, 1, storage);
  addToCart(worldId, skuA, 2, storage);
  addToCart(worldId, skuB, 1, storage);

  const persistedRaw = storage.getItem(`${CART_STORAGE_PREFIX}${worldId}`);
  assert.ok(persistedRaw, "Expected cart persisted under lsl_shop_cart_<worldId>");
  const summary = getCartSummary(readCart(worldId, storage));
  assert.equal(summary.itemCount, 4);
  assert.equal(summary.distinctCount, 2);
  assert.equal(summary.subtotalCents, 1499 * 3 + 790);
  assert.equal(summary.formattedSubtotal, "$52.87");

  // Update qty + remove on <= 0
  updateCartQty(worldId, skuA.slug, 2, storage);
  assert.equal(getCartSummary(readCart(worldId, storage)).itemCount, 3);
  updateCartQty(worldId, skuB.slug, 0, storage);
  assert.equal(getCartSummary(readCart(worldId, storage)).distinctCount, 1);

  // Guest checkout (unauthenticated, zero login wall)
  const guestOrderRes = await placeLocalOrder(
    worldId,
    { customer: "Guest Buyer", note: "Bench 2" },
    storage,
  );
  assert.equal(guestOrderRes.ok, true);
  assert.match(guestOrderRes.order.id, /^PO-\d{8}-\d{3}$/);
  assert.equal(guestOrderRes.order.formattedTotal, "$29.98");
  assert.equal(guestOrderRes.requisitionRecorded, false);
  assert.equal(getCartSummary(readCart(worldId, storage)).isEmpty, true);

  const orders = readOrderHistory(worldId, storage);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].id, guestOrderRes.order.id);
  assert.ok(storage.getItem(`${ORDERS_STORAGE_PREFIX}${worldId}`));

  // Authenticated checkout also calls app.runAction("create", "Requisition", ...)
  const runActionCalls = [];
  addToCart(worldId, skuB, 2, storage);
  const authOrderRes = await placeLocalOrder(
    worldId,
    {
      customer: "Ada",
      app: {
        async runAction(verb, kind, target, payload, rawCmd) {
          runActionCalls.push({ verb, kind, target, payload, rawCmd });
          return { ok: true, diffs: [{ type: "create", id: "req-1" }], messages: ["Logged."] };
        },
      },
      scene: {
        flags: { authenticated: true },
        kinds: { requisition: { name: "requisition" } },
      },
    },
    storage,
  );
  assert.equal(authOrderRes.ok, true);
  assert.equal(authOrderRes.requisitionRecorded, true);
  assert.equal(authOrderRes.requisitionId, "req-1");
  assert.equal(runActionCalls.length, 1);
  assert.equal(runActionCalls[0].verb, "create");
  assert.equal(runActionCalls[0].kind, "Requisition");
  assert.equal(runActionCalls[0].payload["po-number"], authOrderRes.order.id);

  // Remove & clear
  addToCart(worldId, skuA, 1, storage);
  addToCart(worldId, skuB, 1, storage);
  removeFromCart(worldId, skuA.slug, storage);
  assert.equal(getCartSummary(readCart(worldId, storage)).distinctCount, 1);
  clearCart(worldId, storage);
  assert.equal(getCartSummary(readCart(worldId, storage)).isEmpty, true);
});

test("shop-view renders 1,024-SKU storefront, detail view, cart drawer, orders, benchmarks, and architecture tabs", async () => {
  const doc = makeTestDom();
  const pack = loadRealCatalogPack();
  const storage = makeMemoryStorage();
  const allThings = parseNsfwNoticesFromLsl();
  assert.equal(findCatalogPackUrl(allThings), "./assets/nsfw/catalog-pack.json");

  const scene = {
    title: "NextStar For Workgroups 3.11",
    flags: { authenticated: false },
    rooms: [
      { id: "catalog", name: "Catalog", route: "/catalog" },
      { id: "requisitions", name: "Requisitions", route: "/order" },
      { id: "telemetry", name: "Telemetry", route: "/analytics" },
      { id: "architecture", name: "Architecture", route: "/architecture" },
    ],
  };

  const shopState = createDefaultShopState();
  const container = doc.createElement("div");
  const mount = () => {
    const shell = renderShopShell(doc, {
      worldId: "store-test",
      pack,
      packUrl: "./assets/nsfw/catalog-pack.json",
      scene,
      allThings,
      shopState,
      storage,
      onStateChange: mount,
      onNavigateSku: (slug) => {
        shopState.selectedSkuSlug = slug;
        mount();
      },
      onNavigateBackToCatalog: () => {
        shopState.selectedSkuSlug = "";
        mount();
      },
    });
    container.replaceChildren(shell);
  };
  mount();

  // Top-nav tabs & utility buttons
  assert.equal(container.querySelector("#shop-tab-shop").textContent, "Shop (1,024)");
  assert.ok(container.querySelector("#shop-tab-orders"));
  assert.equal(container.querySelector("#shop-tab-benchmarks").textContent, "Benchmarks");
  assert.equal(container.querySelector("#shop-tab-architecture").textContent, "Architecture");
  assert.equal(container.querySelector("#shop-offline-btn").textContent, "Save Shop Offline");
  assert.equal(container.querySelector("#shop-cart-btn").textContent, "Cart (0) · $0.00");

  // Desktop category sidebar & mobile pills both carry counts
  const sideBtns = container.querySelectorAll(".shop-sidebar-btn");
  assert.ok(sideBtns.length > 100);
  const pillBtns = container.querySelectorAll(".shop-pill-btn");
  assert.equal(pillBtns.length, sideBtns.length);

  // Add first SKU to cart -> button flips to inline - qty + stepper & header button updates
  const firstAddBtn = container.querySelector('[data-add-sku="canvas-zipper-tool-bag"]');
  assert.ok(firstAddBtn, "Expected Add to Cart button on Canvas Zipper Tool Bag card");
  await firstAddBtn.dispatch("click");
  assert.equal(container.querySelector("#shop-cart-btn").textContent, "Cart (1) · $14.99");
  assert.ok(
    container.querySelector('[data-inc-sku="canvas-zipper-tool-bag"]'),
    "Add to Cart should flip to inline - qty + stepper",
  );

  // Click increment stepper
  await container.querySelector('[data-inc-sku="canvas-zipper-tool-bag"]').dispatch("click");
  assert.equal(container.querySelector("#shop-cart-btn").textContent, "Cart (2) · $29.98");

  // Search & sort
  const searchInput = container.querySelector("#shop-search-input");
  searchInput.value = "Acrylic";
  await searchInput.dispatch("input");
  const countText = container.querySelector("#shop-result-count").textContent;
  assert.ok(countText.includes("Showing 1–"));

  const sortSelect = container.querySelector("#shop-sort-select");
  sortSelect.value = "price-desc";
  await sortSelect.dispatch("change");
  const cards = container.querySelectorAll(".shop-product-card");
  assert.ok(cards.length > 0);

  // Clear search, restore featured sort, & open SKU Detail View
  await container.querySelector("#shop-search-clear-btn").dispatch("click");
  sortSelect.value = "featured";
  await sortSelect.dispatch("change");
  const detailLink = container.querySelector('[data-sku-link="canvas-zipper-tool-bag"]');
  await detailLink.dispatch("click");
  const detailView = container.querySelector("#shop-detail-view");
  assert.ok(detailView, "Expected SKU Detail View to render");
  assert.equal(container.querySelector("#shop-detail-title").textContent, "Canvas Zipper Tool Bag");
  const relSection = container.querySelector("#shop-related-section");
  assert.ok(relSection, "Expected Related Products section");
  const relatedCards = relSection.querySelectorAll(".shop-product-card");
  assert.ok(relatedCards.length >= 4 && relatedCards.length <= 6);

  // Back button returns to grid
  await container.querySelector("#shop-detail-back-btn").dispatch("click");
  assert.equal(container.querySelector("#shop-detail-view"), null);
  assert.ok(container.querySelector("#shop-product-grid"));

  // Category sidebar filter click works and resets back to All Categories
  const specificCatBtn = sideBtns.find((b) => b.dataset.category && b.dataset.category !== "");
  assert.ok(specificCatBtn);
  await specificCatBtn.dispatch("click");
  assert.equal(specificCatBtn.getAttribute("aria-pressed"), "true");
  const allCatBtn = sideBtns.find((b) => b.dataset.category === "");
  await allCatBtn.dispatch("click");
  assert.equal(allCatBtn.getAttribute("aria-pressed"), "true");

  // Open Cart Drawer <dialog> and Place Order (guest checkout -> Orders tab)
  await container.querySelector("#shop-cart-btn").dispatch("click");
  const dialog = container.querySelector("#shop-cart-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.getAttribute("closedby"), "any");
  assert.equal(container.querySelector("#shop-cart-subtotal-value").textContent, "$29.98");
  await container.querySelector("#shop-place-order-btn").dispatch("click");

  assert.equal(shopState.tab, "orders");
  const ordersView = container.querySelector("#shop-orders-view");
  assert.ok(ordersView);
  assert.ok(ordersView.textContent.includes("PO-"));
  assert.ok(ordersView.textContent.includes("PO-1995-0311"));
  assert.equal(container.querySelector("#shop-cart-btn").textContent, "Cart (0) · $0.00");

  // Benchmarks tab renders 7-column Markdown table
  await container.querySelector("#shop-tab-benchmarks").dispatch("click");
  const benchView = container.querySelector("#shop-benchmarks-view");
  assert.ok(benchView);
  assert.ok(benchView.textContent.includes("1-vCPU Docker Benchmark Telemetry"));
  assert.equal(benchView.querySelectorAll("table.md-table th").length, 7);
  assert.equal(benchView.textContent.includes("|---"), false);

  // Architecture tab renders Catalog Overview, Zero-JS Architecture, Requisition Policy
  await container.querySelector("#shop-tab-architecture").dispatch("click");
  const archView = container.querySelector("#shop-architecture-view");
  assert.ok(archView);
  assert.ok(archView.textContent.includes("NextStar For Workgroups 3.11 Showcase"));
  assert.ok(archView.textContent.includes("Five Production Tuning Patterns"));
  assert.ok(archView.textContent.includes("Workgroup Requisition Policy"));

  // Verify extractShopNoticePages separates tabs cleanly
  const notices = extractShopNoticePages(allThings, scene, null);
  assert.equal(notices.benchmarks.length, 1);
  assert.equal(notices.architecture.length, 3);
  assert.equal(notices.requisitions.length, 1);
});

test("styles/shop.css, examples/nsfw-catalog.lsl, and shop JS modules satisfy mobile 390x844 and ADR 0017 contracts", () => {
  const shopCss = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/styles/shop.css"),
    "utf8",
  );
  assert.match(shopCss, /@media\s*\(max-width:\s*768px\)/);
  assert.match(shopCss, /\.shop-category-sidebar\s*\{\s*display:\s*none;/s);
  assert.match(shopCss, /\.shop-category-pills\s*\{\s*display:\s*flex;/s);
  assert.match(shopCss, /\.shop-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(shopCss, /dialog:modal|\.shop-cart-dialog:modal/);
  assert.match(shopCss, /overscroll-behavior:\s*contain/);
  assert.equal(/\b100vw\b/.test(shopCss), false, "shop.css must never use 100vw (mobile overflow hazard)");

  const nsfwLsl = fs.readFileSync(
    path.join(repoRoot, "examples/nsfw-catalog.lsl"),
    "utf8",
  );
  assert.equal(/\.svg/.test(nsfwLsl), false, "nsfw-catalog.lsl must have retired all .svg product fixtures");
  for (const needle of [
    "A Product is a kind of",
    "Carry out creating a Requisition",
    "./assets/nsfw/catalog-pack.json",
    "Catalog Overview is a WorkgroupNotice",
    "Benchmark Telemetry is a WorkgroupNotice",
    "Zero-JS Architecture is a WorkgroupNotice",
    "Requisition Policy is a WorkgroupNotice",
  ]) {
    assert.ok(nsfwLsl.includes(needle), `Missing ${needle} in examples/nsfw-catalog.lsl`);
  }

  for (const rel of [
    "adapters/browser/web/modes/catalog-pack.js",
    "adapters/browser/web/modes/shop-cart.js",
    "adapters/browser/web/modes/shop-view.js",
  ]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.equal(
      /["'`](?:nsfw-catalog|leftys-bar|blog-wiki|tiny-linkedin|oregon-trail|where-is-larry|rss-reader|chirper)["'`]/.test(
        src,
      ),
      false,
      `${rel} must contain zero showcase world ID literals (ADR 0017)`,
    );
  }
});

test("regression: readOrderHistory and renderShopShell tolerate tampered localStorage order entries without crashing", () => {
  const storage = makeMemoryStorage();
  const worldId = "tampered-shop";
  storage.setItem(
    `${ORDERS_STORAGE_PREFIX}${worldId}`,
    JSON.stringify([
      null,
      42,
      "bad",
      { id: "" },
      { id: "PO-1", items: "bad" },
      { id: "PO-2", items: [null, "bad", { slug: "sku-a", title: "Bolt", qty: 2, cents: 350 }] },
    ]),
  );

  const sanitized = readOrderHistory(worldId, storage);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].id, "PO-1");
  assert.deepEqual(sanitized[0].items, []);
  assert.equal(sanitized[1].id, "PO-2");
  assert.equal(sanitized[1].items.length, 1);
  assert.equal(sanitized[1].items[0].formattedLineTotal, "$7.00");

  const doc = makeTestDom();
  const shopState = { ...createDefaultShopState(), tab: "orders" };
  const shell = renderShopShell(doc, {
    worldId,
    pack: { count: 0, items: [] },
    scene: { title: "Tampered Shop", flags: { authenticated: false }, rooms: [] },
    allThings: [],
    shopState,
    storage,
  });
  const ordersView = shell.querySelector("#shop-orders-view");
  assert.ok(ordersView, "Expected Orders tab to render cleanly even with tampered localStorage");
  assert.equal(ordersView.querySelectorAll(".shop-order-card").length, 2);
  assert.ok(ordersView.textContent.includes("2× Bolt ($7.00)"));
});

test("regression: resolveCatalogImageUrls rejects unsafe pack.imageBase protocols and traversal", () => {
  for (const unsafeBase of [
    "javascript:alert(1)//",
    "data:text/html,<script>",
    "https://evil.example/img/",
    "../secret/",
    "./assets/../escape/",
    "/absolute/root/",
    "assets/no-dot-slash/",
  ]) {
    const resolved = resolveCatalogImageUrls(
      { imageBase: unsafeBase },
      "item.webp",
    );
    assert.equal(
      resolved.primary,
      "./assets/nsfw/img/item.webp",
      `Expected unsafe imageBase ${unsafeBase} to fall back to ./assets/nsfw/img/`,
    );
  }

  const safeCustom = resolveCatalogImageUrls(
    { imageBase: "./assets/custom-shop/img" },
    "item.webp",
  );
  assert.equal(safeCustom.primary, "./assets/custom-shop/img/item.webp");
});
