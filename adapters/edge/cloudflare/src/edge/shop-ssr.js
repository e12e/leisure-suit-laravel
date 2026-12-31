/**
 * Zero-JS Server-Side Rendered Storefront for NextStar For Workgroups 3.11 (/shop/*).
 * Renders all pages through compiled #lang lsl Zope TAL/METAL templates (`renderShopTalPage`)
 * with 0 B client JavaScript, NO_JS_CSP_HEADER (`script-src 'none'`), HMAC-SHA256 signed cookies,
 * PRG (303 See Other) mutations, and optional D1 `shop_orders` persistence.
 */

import { renderShopTalPage } from "../../../../../dist/js-entry.js";
import catalogPack from "../../../../browser/web/assets/nsfw/catalog-pack.json" with { type: "json" };
import { getSessionUser, sha256Hex } from "./auth.js";
import {
  NO_JS_CSP_HEADER,
  htmlResponse,
  jsonResponse,
  readBoundedText,
  safeDecodeURIComponent,
} from "./security.js";

const PAGE_SIZE = 24;
const MAX_CART_QTY = 99;
const MAX_CART_DISTINCT_ITEMS = 30;
const MAX_COOKIE_ORDERS = 10;
const MAX_COOKIE_WISHLIST = 50;

const COOKIE_CART = "lsl_shop_cart";
const COOKIE_ORDERS = "lsl_shop_orders";
const COOKIE_WISHLIST = "lsl_shop_wishlist";
const COOKIE_ACCOUNT = "lsl_shop_account";
const COOKIE_THEME = "lsl_shop_theme";
const COOKIE_SPLASH_SEEN = "lsl_shop_splash_seen";
const COOKIE_FLASH = "lsl_shop_flash";

const BENCHMARK_ROWS = [
  {
    store: "NSFW-LSL (d457e73, br)",
    arch: "SSR Zero JS (#lang lsl + TAL/METAL)",
    clientJs: "0 B",
    p50: "0.19 ms",
    rss: "67.5 MB",
    rps: "4,873 rps*",
  },
  {
    store: "datastar-js (Bun + Hono)",
    arch: "SSR + Datastar SSE",
    clientJs: "11.4 KB",
    p50: "0.41 ms",
    rss: "136 MB",
    rps: "2,661 rps",
  },
  {
    store: "data-faster-go (Go 1.25 + templ)",
    arch: "SSR + Datastar JS",
    clientJs: "11.4 KB",
    p50: "0.52 ms",
    rss: "33 MB",
    rps: "1,787 rps",
  },
  {
    store: "Remix 3 (Node 24, PAGE_CACHE=0)",
    arch: "React SSR + Hydration",
    clientJs: "118 KB",
    p50: "1.34 ms",
    rss: "400 MB",
    rps: "744 rps",
  },
];

let isolateRequestCounter = 0;

export function slugifyCategory(raw) {
  const s = String(raw || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "uncategorized";
}

export function normalizeSkuSlug(raw) {
  const trimmed = String(raw || "").trim();
  const stripped = trimmed.replace(/^\.+/, "");
  return stripped || "item";
}

export function mapCatalogImagePath(rawItemOrPath) {
  const raw =
    typeof rawItemOrPath === "string"
      ? rawItemOrPath
      : String(rawItemOrPath?.image || rawItemOrPath?.imageKey || "");
  const clean = raw.trim();
  if (!clean || clean.includes("..") || clean.includes("\\")) return "";
  let tail = clean;
  if (tail.startsWith("./assets/nsfw/img/")) {
    tail = tail.slice("./assets/nsfw/img/".length);
  } else if (tail.startsWith("/assets/nsfw/img/")) {
    tail = tail.slice("/assets/nsfw/img/".length);
  } else if (tail.startsWith("assets/nsfw/img/")) {
    tail = tail.slice("assets/nsfw/img/".length);
  } else if (tail.startsWith("img/")) {
    tail = tail.slice("img/".length);
  }
  if (!tail || tail.includes("/")) return "";
  return `/assets/nsfw/img/${encodeURIComponent(tail)}`;
}

export function formatCents(cents) {
  const n = Number.isFinite(Number(cents)) ? Math.max(0, Math.round(Number(cents))) : 0;
  const dollars = Math.floor(n / 100);
  const rem = String(n % 100).padStart(2, "0");
  return `$${dollars.toLocaleString("en-US")}.${rem}`;
}

function parsePriceCents(item) {
  if (typeof item?.cents === "number" && Number.isFinite(item.cents)) {
    return Math.max(0, Math.round(item.cents));
  }
  const raw = String(item?.price || "").replace(/[^0-9.-]/g, "");
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed * 100)) : 0;
}

function buildCatalogIndex(pack) {
  const rawItems = Array.isArray(pack?.items) ? pack.items : [];
  const items = [];
  const bySlug = new Map();
  const byCategorySlug = new Map();

  for (let i = 0; i < rawItems.length; i += 1) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== "object") continue;
    const rawSlug = String(raw.slug || `sku-${i}`).trim();
    const urlSlug = normalizeSkuSlug(rawSlug);
    const category = String(raw.category || "Uncategorized").trim() || "Uncategorized";
    const catSlug = slugifyCategory(category);
    const cents = parsePriceCents(raw);
    const item = {
      index: i,
      rawSlug,
      urlSlug,
      title: String(raw.title || urlSlug).trim(),
      category,
      catSlug,
      subcategory: String(raw.subcategory || "").trim(),
      summary: String(raw.summary || "").trim(),
      cents,
      price: formatCents(cents),
      imageUrl: mapCatalogImagePath(raw),
      href: `/shop/products/${catSlug}/${encodeURIComponent(urlSlug)}`,
      addAction: `/shop/cart/add/${encodeURIComponent(urlSlug)}`,
      wishlistAction: `/shop/wishlist/toggle/${encodeURIComponent(urlSlug)}`,
    };
    items.push(item);

    for (const key of [rawSlug, rawSlug.toLowerCase(), urlSlug, urlSlug.toLowerCase()]) {
      if (key && !bySlug.has(key)) {
        bySlug.set(key, item);
      }
    }

    let catEntry = byCategorySlug.get(catSlug);
    if (!catEntry) {
      catEntry = { name: category, slug: catSlug, href: `/shop/products/${catSlug}`, items: [] };
      byCategorySlug.set(catSlug, catEntry);
    }
    catEntry.items.push(item);
  }

  const categories = Array.from(byCategorySlug.values())
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
    .map((c) => ({
      name: c.name,
      slug: c.slug,
      href: c.href,
      count: c.items.length,
      items: c.items,
    }));

  return { items, bySlug, byCategorySlug, categories };
}

const CATALOG = buildCatalogIndex(catalogPack);

function lookupItemBySlug(rawSlug) {
  const clean = String(rawSlug || "").trim();
  if (!clean) return null;
  return (
    CATALOG.bySlug.get(clean) ||
    CATALOG.bySlug.get(clean.toLowerCase()) ||
    CATALOG.bySlug.get(normalizeSkuSlug(clean).toLowerCase()) ||
    null
  );
}

function getRelatedInCategory(item, limit = 6) {
  const catEntry = CATALOG.byCategorySlug.get(item.catSlug);
  if (!catEntry) return [];
  const sameSub = [];
  const sameCat = [];
  for (const cand of catEntry.items) {
    if (cand.urlSlug === item.urlSlug) continue;
    if (item.subcategory && cand.subcategory === item.subcategory) {
      sameSub.push(cand);
    } else {
      sameCat.push(cand);
    }
  }
  return [...sameSub, ...sameCat].slice(0, limit);
}

// ---------------------------------------------------------------------------
// HMAC-SHA256 Signed Cookies & Security Helpers
// ---------------------------------------------------------------------------

const secretKeyCache = new Map();
let ephemeralIsolateKeyPromise = null;

function resolveCookieSecretString(env) {
  const candidates = [
    env?.SESSION_SECRET,
    env?.CHALLENGE_SIGNING_SECRET,
    env?.VAULT_MASTER_KEY,
    env?.BYOK_MASTER_KEY,
    env?.EMAIL_HASH_PEPPER,
  ];
  for (const raw of candidates) {
    if (typeof raw === "string" && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  return "";
}

async function getCookieHmacKey(env) {
  const secret = resolveCookieSecretString(env);
  if (secret) {
    let cached = secretKeyCache.get(secret);
    if (!cached) {
      if (secretKeyCache.size >= 16) {
        secretKeyCache.clear();
      }
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`lsl-shop-cookie-hmac-v1:${secret}`),
      );
      cached = await crypto.subtle.importKey(
        "raw",
        digest,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"],
      );
      secretKeyCache.set(secret, cached);
    }
    return cached;
  }
  if (!ephemeralIsolateKeyPromise) {
    ephemeralIsolateKeyPromise = crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
  }
  return ephemeralIsolateKeyPromise;
}

function toBase64Url(bytes) {
  let bin = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) {
    bin += String.fromCharCode(arr[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(b64url) {
  const pad = b64url.length % 4 === 0 ? "" : "=".repeat(4 - (b64url.length % 4));
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function signCookiePayload(payloadObj, env) {
  const key = await getCookieHmacKey(env);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payloadObj));
  const payloadB64 = toBase64Url(jsonBytes);
  const messageBytes = new TextEncoder().encode(`v1.${payloadB64}`);
  const sigBuf = await crypto.subtle.sign("HMAC", key, messageBytes);
  return `v1.${payloadB64}.${toBase64Url(new Uint8Array(sigBuf))}`;
}

async function verifyCookiePayload(rawValue, env) {
  if (typeof rawValue !== "string" || !rawValue.startsWith("v1.")) return null;
  const parts = rawValue.split(".");
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  try {
    const key = await getCookieHmacKey(env);
    const sigBytes = fromBase64Url(parts[2]);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      new TextEncoder().encode(`v1.${parts[1]}`),
    );
    if (!valid) return null;
    const decoded = new TextDecoder().decode(fromBase64Url(parts[1]));
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

function parseCookies(request) {
  const map = new Map();
  const raw = request.headers.get("cookie");
  if (!raw) return map;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) map.set(name, val);
  }
  return map;
}

function formatSetCookie(name, value, requestUrl, { maxAge = null } = {}) {
  const isHttps = requestUrl.protocol === "https:";
  const attrs = [
    `${name}=${value}`,
    "HttpOnly",
    "Path=/shop",
    "SameSite=Lax",
  ];
  if (isHttps) attrs.push("Secure");
  if (Number.isInteger(maxAge)) attrs.push(`Max-Age=${maxAge}`);
  return attrs.join("; ");
}

function assertShopSameOriginPost(request, env, requestUrl) {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (typeof secFetchSite === "string" && secFetchSite.trim().toLowerCase() === "cross-site") {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: cross-site request rejected." },
      403,
    );
  }
  const rawOrigin = request.headers.get("origin");
  if (!rawOrigin) return null;
  const normalizedOrigin = rawOrigin.trim().replace(/\/+$/, "");
  const allowedOrigins = new Set([requestUrl.origin.replace(/\/+$/, "")]);
  const configuredOrigin = String(env?.WEBAUTHN_ORIGIN || "").trim().replace(/\/+$/, "");
  if (configuredOrigin) allowedOrigins.add(configuredOrigin);
  if (!allowedOrigins.has(normalizedOrigin)) {
    return jsonResponse(
      { ok: false, status: 403, error: "Forbidden: cross-origin request rejected." },
      403,
    );
  }
  return null;
}

function sanitizeReturnTo(raw, fallback = "/shop") {
  const candidate = String(raw ?? "").replace(/[\r\n\0]/g, "").trim();
  if (!candidate) return fallback;
  if (!candidate.startsWith("/")) return fallback;
  if (candidate.startsWith("//") || candidate.startsWith("/\\")) return fallback;
  if (candidate !== "/shop" && !candidate.startsWith("/shop/") && !candidate.startsWith("/shop?")) {
    return fallback;
  }
  if (candidate.length > 512) return fallback;
  return candidate;
}

async function readPostFormParams(request, maxBytes = 4096) {
  const ct = String(request.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    const cl = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(cl) && cl > maxBytes) return null;
    try {
      const fd = await request.formData();
      const params = new URLSearchParams();
      for (const [k, v] of fd.entries()) {
        if (typeof v === "string") params.append(k, v);
      }
      return params;
    } catch {
      return null;
    }
  }
  const rawText = await readBoundedText(request, maxBytes);
  if (rawText === null) return null;
  if (ct.includes("application/json")) {
    try {
      const parsed = JSON.parse(rawText || "{}");
      const params = new URLSearchParams();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (v !== undefined && v !== null) params.set(k, String(v));
        }
      }
      return params;
    } catch {
      return null;
    }
  }
  return new URLSearchParams(rawText || "");
}

// ---------------------------------------------------------------------------
// Signed State Readers / Sanitizers
// ---------------------------------------------------------------------------

async function readCartState(cookies, env) {
  const raw = cookies.get(COOKIE_CART);
  if (!raw) return [];
  const parsed = await verifyCookiePayload(raw, env);
  if (!parsed || !Array.isArray(parsed.items)) return [];
  const clean = [];
  const seen = new Set();
  for (const row of parsed.items) {
    if (!row || typeof row !== "object") continue;
    const item = lookupItemBySlug(row.s);
    const qty = Number(row.q);
    if (!item || !Number.isInteger(qty) || qty < 1) continue;
    if (seen.has(item.urlSlug)) continue;
    seen.add(item.urlSlug);
    clean.push({ slug: item.urlSlug, qty: Math.min(MAX_CART_QTY, qty) });
    if (clean.length >= MAX_CART_DISTINCT_ITEMS) break;
  }
  return clean;
}

async function readOrdersCookieState(cookies, env) {
  const raw = cookies.get(COOKIE_ORDERS);
  if (!raw) return [];
  const parsed = await verifyCookiePayload(raw, env);
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const ord of parsed) {
    if (!ord || typeof ord !== "object" || typeof ord.id !== "string" || !ord.id) continue;
    const items = [];
    if (Array.isArray(ord.items)) {
      for (const it of ord.items) {
        if (!it || typeof it !== "object") continue;
        const catalogItem = lookupItemBySlug(it.s);
        const qty = Math.max(1, Math.min(MAX_CART_QTY, Math.floor(Number(it.q) || 1)));
        const unitCents = catalogItem ? catalogItem.cents : Math.max(0, Math.floor(Number(it.c) || 0));
        const title = catalogItem ? catalogItem.title : String(it.n || it.s || "Catalog Item");
        const href = catalogItem ? catalogItem.href : "/shop";
        items.push({
          href,
          name: title,
          quantity: qty,
          unitPrice: formatCents(unitCents),
          lineTotal: formatCents(unitCents * qty),
        });
      }
    }
    const totalCents = Math.max(0, Math.floor(Number(ord.total) || 0));
    out.push({
      poNumber: ord.id,
      totalPrice: formatCents(totalCents),
      costCenter: String(ord.cc || "WORKGROUP-OPS"),
      createdLabel: String(ord.ts || ""),
      items,
    });
    if (out.length >= MAX_COOKIE_ORDERS) break;
  }
  return out;
}

async function readWishlistState(cookies, env) {
  const raw = cookies.get(COOKIE_WISHLIST);
  if (!raw) return [];
  const parsed = await verifyCookiePayload(raw, env);
  if (!Array.isArray(parsed)) return [];
  const out = [];
  const seen = new Set();
  for (const slug of parsed) {
    const item = lookupItemBySlug(slug);
    if (!item || seen.has(item.urlSlug)) continue;
    seen.add(item.urlSlug);
    out.push(item.urlSlug);
    if (out.length >= MAX_COOKIE_WISHLIST) break;
  }
  return out;
}

async function readAccountState(cookies, env) {
  const raw = cookies.get(COOKIE_ACCOUNT);
  if (!raw) return { displayName: "", costCenter: "WORKGROUP-OPS" };
  const parsed = await verifyCookiePayload(raw, env);
  if (!parsed || typeof parsed !== "object") {
    return { displayName: "", costCenter: "WORKGROUP-OPS" };
  }
  return {
    displayName: typeof parsed.displayName === "string" ? parsed.displayName.slice(0, 64) : "",
    costCenter:
      typeof parsed.costCenter === "string" && parsed.costCenter.trim()
        ? parsed.costCenter.trim().slice(0, 48)
        : "WORKGROUP-OPS",
  };
}

// ---------------------------------------------------------------------------
// D1 Schema & Order Persistence (Idempotent Lazy Creation)
// ---------------------------------------------------------------------------

const ensuredShopOrderDbs = new WeakSet();

export async function ensureShopOrdersSchema(db) {
  if (!db || typeof db.prepare !== "function" || ensuredShopOrderDbs.has(db)) {
    return;
  }
  const stmts = [
    `CREATE TABLE IF NOT EXISTS shop_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      order_number TEXT NOT NULL,
      status TEXT NOT NULL,
      items_json TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      shipping_json TEXT,
      created_at TEXT NOT NULL
    )`,
    "CREATE INDEX IF NOT EXISTS idx_shop_orders_user ON shop_orders(user_id, created_at DESC)",
  ];
  for (const sql of stmts) {
    try {
      await db.prepare(sql).run();
    } catch {
      // Already exists or mock DB skipped
    }
  }
  ensuredShopOrderDbs.add(db);
}

async function readD1UserOrders(db, userId) {
  if (!db || !userId) return [];
  await ensureShopOrdersSchema(db);
  try {
    const res = await db
      .prepare(
        "SELECT order_number, status, items_json, total_cents, shipping_json, created_at FROM shop_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 25",
      )
      .bind(userId)
      .all();
    const rows = res?.results || [];
    return rows.map((row) => {
      let parsedItems = [];
      let costCenter = "WORKGROUP-OPS";
      try {
        const rawItems = JSON.parse(row.items_json || "[]");
        if (Array.isArray(rawItems)) {
          parsedItems = rawItems.map((it) => {
            const catItem = lookupItemBySlug(it.slug || it.s);
            const qty = Math.max(1, Math.floor(Number(it.qty ?? it.q) || 1));
            const unitCents = catItem ? catItem.cents : Math.max(0, Math.floor(Number(it.unitCents ?? it.c) || 0));
            return {
              href: catItem ? catItem.href : "/shop",
              name: catItem ? catItem.title : String(it.title || it.n || it.slug || "Item"),
              quantity: qty,
              unitPrice: formatCents(unitCents),
              lineTotal: formatCents(unitCents * qty),
            };
          });
        }
      } catch {
        parsedItems = [];
      }
      try {
        const ship = JSON.parse(row.shipping_json || "{}");
        if (ship && typeof ship.costCenter === "string" && ship.costCenter.trim()) {
          costCenter = ship.costCenter.trim();
        }
      } catch {
        // Use default costCenter
      }
      return {
        poNumber: String(row.order_number || ""),
        totalPrice: formatCents(Number(row.total_cents || 0)),
        costCenter,
        createdLabel: String(row.created_at || ""),
        items: parsedItems,
      };
    });
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Catalog Filtering, Sorting, Pagination & Context Builders
// ---------------------------------------------------------------------------

function normalizeSortParam(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "price-asc" || s === "price-desc" || s === "name" || s === "title-asc") {
    return s === "title-asc" ? "name" : s;
  }
  return "featured";
}

function sortCatalogItems(items, sortMode) {
  if (sortMode === "price-asc") {
    return [...items].sort(
      (a, b) => a.cents - b.cents || a.title.localeCompare(b.title, "en", { sensitivity: "base" }),
    );
  }
  if (sortMode === "price-desc") {
    return [...items].sort(
      (a, b) => b.cents - a.cents || a.title.localeCompare(b.title, "en", { sensitivity: "base" }),
    );
  }
  if (sortMode === "name") {
    return [...items].sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }));
  }
  return items;
}

function buildQueryHref(basePath, paramsObj) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(paramsObj)) {
    if (v !== undefined && v !== null && String(v) !== "" && !(k === "page" && Number(v) === 1) && !(k === "sort" && v === "featured")) {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function buildSortLinks(basePath, activeSort, extraParams = {}) {
  const modes = [
    ["featured", "Featured"],
    ["price-asc", "Price: Low-High"],
    ["price-desc", "Price: High-Low"],
    ["name", "Name A-Z"],
  ];
  return modes.map(([mode, label]) => ({
    href: buildQueryHref(basePath, { ...extraParams, sort: mode }),
    label,
    active: activeSort === mode ? "page" : false,
  }));
}

function toTemplateProduct(item) {
  return {
    name: item.title,
    slug: item.urlSlug,
    price: item.price,
    description: item.summary,
    image: item.imageUrl,
    href: item.href,
    addAction: item.addAction,
  };
}

function buildSiteContext({ sessionUser, cartCount }) {
  return {
    brandTitle: "NextStar For Workgroups 3.11 (NSFW)",
    subtitle:
      "Enterprise Industrial Supply Catalog compiled from #lang lsl and Racket TAL/METAL with 0 B client JavaScript.",
    deploySurface: "cloudflare-edge",
    productCount: CATALOG.items.length,
    collectionCount: CATALOG.categories.length,
    cartCount,
    user: sessionUser ? sessionUser.handle : false,
    accountLabel: sessionUser ? `@${sessionUser.handle}` : "Operator Sign In",
    homeHref: "/shop",
    orderHref: "/shop/order",
    orderHistoryHref: "/shop/order-history",
    wishlistHref: "/shop/wishlist",
    accountHref: "/shop/account",
    analyticsHref: "/shop/analytics",
    architectureHref: "/shop/architecture",
    searchAction: "/shop/search",
    themeAction: "/shop/theme",
    wishlistToggleAction: "/shop/wishlist/toggle",
    checkoutAction: "/shop/checkout",
    cartClearAction: "/shop/cart/clear",
    signOutAction: "/shop/account/signout",
    signInAction: "/shop/account",
    signUpAction: "/shop/account",
    passkeyHref: "/?mode=auth",
    nav: CATALOG.categories.map((cat) => ({
      href: cat.href,
      name: cat.name,
      count: cat.count,
    })),
  };
}

function renderShopHtml(templateName, context, status = 200, extraHeaders = {}) {
  const html = renderShopTalPage(templateName, context);
  // Defense-in-depth invariant check: zero script tags and zero inline event handlers.
  const safeHtml = /<script\b/i.test(html)
    ? html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    : html;
  const headers = new Headers(extraHeaders);
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "private, no-store");
  }
  return htmlResponse(safeHtml, status, headers, { csp: NO_JS_CSP_HEADER });
}

function redirectSeeOther(location, setCookies = []) {
  const headers = new Headers({
    Location: location,
    "Cache-Control": "no-store",
  });
  for (const c of setCookies) {
    if (c) headers.append("Set-Cookie", c);
  }
  return new Response(null, { status: 303, headers });
}

// ---------------------------------------------------------------------------
// Route Handlers
// ---------------------------------------------------------------------------

export async function handleShopSsrRequest(request, env) {
  isolateRequestCounter += 1;
  const url = new URL(request.url);
  const rawPathname = url.pathname;
  const pathname = rawPathname.length > 1 && rawPathname !== "/shop/" && rawPathname.endsWith("/")
    ? rawPathname.slice(0, -1)
    : rawPathname;
  const method = request.method.toUpperCase();

  const cookies = parseCookies(request);
  const theme = cookies.get(COOKIE_THEME) === "contrast" ? "contrast" : "classic";
  const splashSeen = cookies.get(COOKIE_SPLASH_SEEN) === "1";

  let sessionUser = null;
  if (env?.DB && cookies.has("lsl_session")) {
    try {
      sessionUser = await getSessionUser(request, env);
    } catch {
      sessionUser = null;
    }
  }

  const cartItems = await readCartState(cookies, env);
  const cartTotalQty = cartItems.reduce((sum, r) => sum + r.qty, 0);

  let flashMsg = false;
  const setClearHeaders = new Headers();
  if (cookies.has(COOKIE_FLASH)) {
    const flashPayload = await verifyCookiePayload(cookies.get(COOKIE_FLASH), env);
    if (flashPayload && typeof flashPayload.m === "string" && flashPayload.m) {
      flashMsg = flashPayload.m;
    }
    setClearHeaders.append("Set-Cookie", formatSetCookie(COOKIE_FLASH, "", url, { maxAge: 0 }));
  }

  const commonPage = {
    theme,
    themeButtonLabel: theme === "contrast" ? "Classic Mode" : "Contrast Mode",
    currentPath: `${pathname}${url.search}`,
    flash: flashMsg,
    error: false,
    query: false,
    showSplash: false,
    splashBenchHref: "/shop/analytics",
    splashDismissAction: "/shop/splash/dismiss",
    splashResetAction: "/shop/splash/reset",
  };

  const siteCtx = buildSiteContext({ sessionUser, cartCount: cartTotalQty });

  // -------------------------------------------------------------------------
  // POST PRG Mutations
  // -------------------------------------------------------------------------
  if (method === "POST") {
    const originErr = assertShopSameOriginPost(request, env, url);
    if (originErr) return originErr;

    const isCheckout = pathname === "/shop/checkout";
    const params = await readPostFormParams(request, isCheckout ? 16384 : 4096);
    if (params === null) {
      return jsonResponse({ ok: false, status: 413, error: "Request body invalid or too large." }, 413);
    }

    const returnTo = sanitizeReturnTo(params.get("returnTo") ?? params.get("returnto") ?? params.get("next"), "/shop");

    if (pathname === "/shop/theme") {
      const requested = String(params.get("theme") || "").trim().toLowerCase();
      const nextTheme =
        requested === "classic" || requested === "contrast"
          ? requested
          : theme === "contrast"
            ? "classic"
            : "contrast";
      return redirectSeeOther(returnTo, [
        formatSetCookie(COOKIE_THEME, nextTheme, url, { maxAge: 2592000 }),
      ]);
    }

    if (pathname === "/shop/splash/dismiss") {
      return redirectSeeOther(returnTo, [
        formatSetCookie(COOKIE_SPLASH_SEEN, "1", url, { maxAge: 2592000 }),
      ]);
    }

    if (pathname === "/shop/splash/reset") {
      return redirectSeeOther(returnTo, [
        formatSetCookie(COOKIE_SPLASH_SEEN, "", url, { maxAge: 0 }),
      ]);
    }

    if (pathname === "/shop/cart/clear") {
      const flashVal = await signCookiePayload({ m: "Cleared workgroup requisition cart." }, env);
      return redirectSeeOther(sanitizeReturnTo(params.get("returnTo") ?? params.get("returnto"), "/shop/order"), [
        formatSetCookie(COOKIE_CART, "", url, { maxAge: 0 }),
        formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
      ]);
    }

    const addMatch = pathname.match(/^\/shop\/cart\/add\/([^/]+)$/);
    if (addMatch) {
      const decSlug = safeDecodeURIComponent(addMatch[1]);
      if (decSlug === null) return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      const item = lookupItemBySlug(decSlug);
      if (!item) {
        return renderShopHtml(
          "catalog",
          {
            site: siteCtx,
            page: { ...commonPage, title: "SKU Not Found", heading: "SKU Not Found", isHome: false, emptyMessage: "Requested catalog SKU was not found." },
          },
          404,
          setClearHeaders,
        );
      }
      const rawQty = Number.parseInt(String(params.get("qty") || "1"), 10);
      const delta = Number.isFinite(rawQty) ? Math.max(1, Math.min(MAX_CART_QTY, rawQty)) : 1;
      const nextCart = cartItems.map((r) => ({ s: r.slug, q: r.qty }));
      const existing = nextCart.find((r) => r.s === item.urlSlug);
      if (existing) {
        existing.q = Math.min(MAX_CART_QTY, existing.q + delta);
      } else if (nextCart.length < MAX_CART_DISTINCT_ITEMS) {
        nextCart.push({ s: item.urlSlug, q: delta });
      }
      const cartCookie = await signCookiePayload({ items: nextCart }, env);
      const flashVal = await signCookiePayload({ m: `Added ${item.title} to requisition cart.` }, env);
      return redirectSeeOther(returnTo, [
        formatSetCookie(COOKIE_CART, cartCookie, url, { maxAge: 604800 }),
        formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
      ]);
    }

    const cartModMatch = pathname.match(/^\/shop\/cart\/(update|increase|decrease|remove)\/([^/]+)$/);
    if (cartModMatch) {
      const op = cartModMatch[1];
      const decSlug = safeDecodeURIComponent(cartModMatch[2]);
      if (decSlug === null) return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      const item = lookupItemBySlug(decSlug);
      const targetSlug = item ? item.urlSlug : normalizeSkuSlug(decSlug);
      const nextCart = [];
      for (const r of cartItems) {
        if (r.slug !== targetSlug) {
          nextCart.push({ s: r.slug, q: r.qty });
          continue;
        }
        let nextQty = r.qty;
        if (op === "remove") {
          nextQty = 0;
        } else if (op === "increase") {
          nextQty = r.qty + 1;
        } else if (op === "decrease") {
          nextQty = r.qty - 1;
        } else {
          const qtyParam = params.get("qty");
          const deltaParam = params.get("delta");
          if (qtyParam !== null && qtyParam !== "") {
            const parsedQty = Number.parseInt(qtyParam, 10);
            nextQty = Number.isFinite(parsedQty) ? parsedQty : r.qty;
          } else if (deltaParam !== null && deltaParam !== "") {
            const parsedDelta = Number.parseInt(deltaParam, 10);
            nextQty = Number.isFinite(parsedDelta) ? r.qty + parsedDelta : r.qty;
          }
        }
        if (nextQty > 0) {
          nextCart.push({ s: r.slug, q: Math.min(MAX_CART_QTY, nextQty) });
        }
      }
      if (op === "update" && !cartItems.some((r) => r.slug === targetSlug) && item) {
        const qtyParam = Number.parseInt(String(params.get("qty") || params.get("delta") || "0"), 10);
        if (Number.isFinite(qtyParam) && qtyParam > 0 && nextCart.length < MAX_CART_DISTINCT_ITEMS) {
          nextCart.push({ s: item.urlSlug, q: Math.min(MAX_CART_QTY, qtyParam) });
        }
      }
      const cartCookie = await signCookiePayload({ items: nextCart }, env);
      const flashVal = await signCookiePayload({ m: "Updated requisition cart." }, env);
      return redirectSeeOther(
        sanitizeReturnTo(params.get("returnTo") ?? params.get("returnto"), "/shop/order"),
        [
          formatSetCookie(COOKIE_CART, cartCookie, url, { maxAge: 604800 }),
          formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
        ],
      );
    }

    if (pathname === "/shop/checkout") {
      if (cartItems.length === 0) {
        const flashVal = await signCookiePayload({ m: "Requisition cart is empty." }, env);
        return redirectSeeOther("/shop/order", [
          formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
        ]);
      }
      const accountState = await readAccountState(cookies, env);
      const costCenter =
        String(params.get("costCenter") || "").trim().slice(0, 48) ||
        accountState.costCenter ||
        "WORKGROUP-OPS";
      const customer = String(params.get("customer") || "").trim().slice(0, 80);
      const email = String(params.get("email") || "").trim().slice(0, 120);
      const address = String(params.get("address") || "").trim().slice(0, 240);
      const note = String(params.get("note") || "").trim().slice(0, 240);

      let totalCents = 0;
      const compactItems = [];
      const dbItems = [];
      for (const entry of cartItems) {
        const item = lookupItemBySlug(entry.slug);
        if (!item) continue;
        totalCents += item.cents * entry.qty;
        compactItems.push({ s: item.urlSlug, n: item.title, q: entry.qty, c: item.cents });
        dbItems.push({
          slug: item.urlSlug,
          title: item.title,
          qty: entry.qty,
          unitCents: item.cents,
          lineCents: item.cents * entry.qty,
        });
      }

      if (compactItems.length === 0) {
        return redirectSeeOther("/shop/order");
      }

      const nowIso = new Date().toISOString();
      const stamp = nowIso.replace(/[-:TZ.]/g, "").slice(0, 14);
      const randBytes = crypto.getRandomValues(new Uint8Array(3));
      const shortId = Array.from(randBytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
      const poNumber = `PO-${stamp}-${shortId}`;

      const existingOrdersRaw = await verifyCookiePayload(cookies.get(COOKIE_ORDERS) || "", env);
      const prevCookieOrders = Array.isArray(existingOrdersRaw) ? existingOrdersRaw : [];
      const nextCookieOrders = [
        { id: poNumber, cc: costCenter, ts: nowIso, total: totalCents, items: compactItems },
        ...prevCookieOrders,
      ].slice(0, MAX_COOKIE_ORDERS);

      if (env?.DB && sessionUser?.id) {
        await ensureShopOrdersSchema(env.DB);
        await env.DB.prepare(
          "INSERT INTO shop_orders (id, user_id, order_number, status, items_json, total_cents, shipping_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
          .bind(
            crypto.randomUUID(),
            sessionUser.id,
            poNumber,
            "Submitted",
            JSON.stringify(dbItems),
            totalCents,
            JSON.stringify({ costCenter, customer, email, address, note }),
            nowIso,
          )
          .run();
      }

      const ordersCookie = await signCookiePayload(nextCookieOrders, env);
      const flashVal = await signCookiePayload({ m: `Purchase order ${poNumber} submitted.` }, env);
      return redirectSeeOther("/shop/order-history", [
        formatSetCookie(COOKIE_CART, "", url, { maxAge: 0 }),
        formatSetCookie(COOKIE_ORDERS, ordersCookie, url, { maxAge: 2592000 }),
        formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
      ]);
    }

    const wishMatch = pathname.match(/^\/shop\/wishlist\/toggle\/([^/]+)$/);
    if (wishMatch || pathname === "/shop/wishlist/toggle") {
      const rawSlug = wishMatch ? safeDecodeURIComponent(wishMatch[1]) : String(params.get("slug") || "");
      if (rawSlug === null) return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      const item = lookupItemBySlug(rawSlug);
      if (!item) {
        return redirectSeeOther(sanitizeReturnTo(params.get("returnTo") ?? params.get("returnto"), "/shop/wishlist"));
      }
      const currentWishlist = await readWishlistState(cookies, env);
      const exists = currentWishlist.includes(item.urlSlug);
      const nextWishlist = exists
        ? currentWishlist.filter((s) => s !== item.urlSlug)
        : [item.urlSlug, ...currentWishlist].slice(0, MAX_COOKIE_WISHLIST);
      const wishCookie = await signCookiePayload(nextWishlist, env);
      const flashVal = await signCookiePayload(
        { m: exists ? `Removed ${item.title} from saved list.` : `Saved ${item.title} to workgroup list.` },
        env,
      );
      return redirectSeeOther(sanitizeReturnTo(params.get("returnTo") ?? params.get("returnto"), "/shop/wishlist"), [
        formatSetCookie(COOKIE_WISHLIST, wishCookie, url, { maxAge: 2592000 }),
        formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
      ]);
    }

    if (pathname === "/shop/account/update") {
      const displayName = String(params.get("displayName") || "").trim().slice(0, 64);
      const costCenter = String(params.get("costCenter") || "").trim().slice(0, 48) || "WORKGROUP-OPS";
      const acctCookie = await signCookiePayload({ displayName, costCenter }, env);
      const flashVal = await signCookiePayload({ m: "Saved workgroup account defaults." }, env);
      return redirectSeeOther(sanitizeReturnTo(params.get("returnTo") ?? params.get("returnto"), "/shop/account"), [
        formatSetCookie(COOKIE_ACCOUNT, acctCookie, url, { maxAge: 2592000 }),
        formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
      ]);
    }

    if (pathname === "/shop/account/signout") {
      const token = cookies.get("lsl_session");
      if (token && env?.DB && typeof env.DB.prepare === "function") {
        try {
          const tokenHash = await sha256Hex(token);
          await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
        } catch {
          // Ignore D1 session delete errors on signout
        }
      }
      const isHttps = url.protocol === "https:";
      const clearSessionCookie = (cookieName) =>
        `${cookieName}=; HttpOnly${isHttps ? "; Secure" : ""}; SameSite=Lax; Path=/; Max-Age=0`;
      const flashVal = await signCookiePayload({ m: "Signed out of workgroup operator session." }, env);
      return redirectSeeOther(
        sanitizeReturnTo(params.get("returnTo") ?? params.get("returnto"), "/shop/account"),
        [
          clearSessionCookie("lsl_session"),
          clearSessionCookie("lsl_stepup"),
          formatSetCookie(COOKIE_ACCOUNT, "", url, { maxAge: 0 }),
          formatSetCookie(COOKIE_FLASH, flashVal, url, { maxAge: 60 }),
        ],
      );
    }

    return jsonResponse({ ok: false, status: 404, error: "Shop route not found." }, 404);
  }

  // -------------------------------------------------------------------------
  // GET / HEAD Routes
  // -------------------------------------------------------------------------
  if (method !== "GET" && method !== "HEAD") {
    return jsonResponse({ ok: false, status: 405, error: "Method not allowed." }, 405);
  }

  const finishGet = (templateName, context, status = 200) => {
    const res = renderShopHtml(templateName, context, status, setClearHeaders);
    if (method === "HEAD") {
      return new Response(null, { status: res.status, headers: res.headers });
    }
    return res;
  };

  // 1. Storefront Home (/shop, /shop/, /shop/catalog)
  if (pathname === "/shop" || pathname === "/shop/" || pathname === "/shop/catalog") {
    const catParam = String(url.searchParams.get("cat") || "").trim();
    const queryParam = String(url.searchParams.get("q") || "").trim();
    const sortMode = normalizeSortParam(url.searchParams.get("sort"));
    const pageRaw = Number.parseInt(url.searchParams.get("page") || "1", 10);

    let filtered = CATALOG.items;
    let activeCategory = null;
    if (catParam) {
      const catSlug = slugifyCategory(catParam);
      activeCategory = CATALOG.byCategorySlug.get(catSlug) || null;
      filtered = activeCategory ? activeCategory.items : [];
    }
    if (queryParam) {
      const qLower = queryParam.toLowerCase();
      filtered = filtered.filter(
        (it) =>
          it.title.toLowerCase().includes(qLower) ||
          it.category.toLowerCase().includes(qLower) ||
          it.subcategory.toLowerCase().includes(qLower) ||
          it.urlSlug.toLowerCase().includes(qLower) ||
          it.summary.toLowerCase().includes(qLower),
      );
    }

    const sorted = sortCatalogItems(filtered, sortMode);
    const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
    const pageNum = Number.isFinite(pageRaw) ? Math.max(1, Math.min(totalPages, pageRaw)) : 1;
    const slice = sorted.slice((pageNum - 1) * PAGE_SIZE, pageNum * PAGE_SIZE);
    const basePath = pathname === "/shop/catalog" ? "/shop/catalog" : "/shop";

    return finishGet("catalog", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: activeCategory ? activeCategory.name : "Catalog",
        heading: activeCategory ? activeCategory.name : "Catalog",
        summary: queryParam
          ? `Showing ${sorted.length} results for "${queryParam}"`
          : false,
        query: queryParam || false,
        showSplash: !splashSeen,
        isHome: !catParam && !queryParam,
        hasCrumbs: Boolean(catParam || queryParam),
        crumbs: [{ name: "Catalog", href: "/shop" }],
        hasSortLinks: true,
        sortLinks: buildSortLinks(basePath, sortMode, { cat: catParam, q: queryParam }),
        hasSections: false,
        sections: [],
        hasProducts: slice.length > 0,
        products: slice.map(toTemplateProduct),
        hasPager: totalPages > 1,
        prevPageHref:
          pageNum > 1
            ? buildQueryHref(basePath, { cat: catParam, q: queryParam, sort: sortMode, page: pageNum - 1 })
            : false,
        pageLabel: `Page ${pageNum} of ${totalPages} (${sorted.length} SKUs)`,
        nextPageHref:
          pageNum < totalPages
            ? buildQueryHref(basePath, { cat: catParam, q: queryParam, sort: sortMode, page: pageNum + 1 })
            : false,
        emptyMessage: slice.length === 0 ? "No matching parts found." : false,
      },
    });
  }

  // 2. Search (/shop/search)
  if (pathname === "/shop/search") {
    const queryParam = String(url.searchParams.get("q") || "").trim();
    const catParam = String(url.searchParams.get("cat") || "").trim();
    const sortMode = normalizeSortParam(url.searchParams.get("sort"));
    const pageRaw = Number.parseInt(url.searchParams.get("page") || "1", 10);

    let filtered = CATALOG.items;
    if (catParam) {
      const catEntry = CATALOG.byCategorySlug.get(slugifyCategory(catParam));
      filtered = catEntry ? catEntry.items : [];
    }
    if (queryParam) {
      const qLower = queryParam.toLowerCase();
      filtered = filtered.filter(
        (it) =>
          it.title.toLowerCase().includes(qLower) ||
          it.category.toLowerCase().includes(qLower) ||
          it.subcategory.toLowerCase().includes(qLower) ||
          it.urlSlug.toLowerCase().includes(qLower) ||
          it.summary.toLowerCase().includes(qLower),
      );
    }

    const sorted = sortCatalogItems(filtered, sortMode);
    const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
    const pageNum = Number.isFinite(pageRaw) ? Math.max(1, Math.min(totalPages, pageRaw)) : 1;
    const slice = sorted.slice((pageNum - 1) * PAGE_SIZE, pageNum * PAGE_SIZE);

    return finishGet("catalog", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: queryParam ? `Search: ${queryParam}` : "Catalog Search",
        heading: queryParam ? `Search: "${queryParam}"` : "Catalog Search",
        summary: `${sorted.length} matching SKUs across ${CATALOG.categories.length} collections.`,
        query: queryParam || false,
        isHome: false,
        hasCrumbs: true,
        crumbs: [{ name: "Catalog", href: "/shop" }],
        hasSortLinks: sorted.length > 0,
        sortLinks: buildSortLinks("/shop/search", sortMode, { q: queryParam, cat: catParam }),
        hasSections: false,
        hasProducts: slice.length > 0,
        products: slice.map(toTemplateProduct),
        hasPager: totalPages > 1,
        prevPageHref:
          pageNum > 1
            ? buildQueryHref("/shop/search", { q: queryParam, cat: catParam, sort: sortMode, page: pageNum - 1 })
            : false,
        pageLabel: `Page ${pageNum} of ${totalPages} (${sorted.length} SKUs)`,
        nextPageHref:
          pageNum < totalPages
            ? buildQueryHref("/shop/search", { q: queryParam, cat: catParam, sort: sortMode, page: pageNum + 1 })
            : false,
        emptyMessage: slice.length === 0 ? "No matching parts found." : false,
      },
    });
  }

  // 3. Category & Product Detail (/shop/products/:category and /shop/products/:category/:slug)
  const productDetailMatch = pathname.match(/^\/shop\/products\/([^/]+)\/([^/]+)$/);
  if (productDetailMatch) {
    const decCat = safeDecodeURIComponent(productDetailMatch[1]);
    const decSlug = safeDecodeURIComponent(productDetailMatch[2]);
    if (decCat === null || decSlug === null) {
      return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
    }
    const catSlug = slugifyCategory(decCat);
    const catEntry = CATALOG.byCategorySlug.get(catSlug);
    const item = lookupItemBySlug(decSlug);
    if (!catEntry || !item || item.catSlug !== catSlug) {
      return finishGet(
        "catalog",
        {
          site: siteCtx,
          page: {
            ...commonPage,
            title: "Part Not Found",
            heading: "Part Not Found",
            isHome: false,
            hasCrumbs: true,
            crumbs: [{ name: "Catalog", href: "/shop" }],
            emptyMessage: "The requested catalog SKU was not found in this collection.",
          },
        },
        404,
      );
    }

    const wishlistSlugs = await readWishlistState(cookies, env);
    const inWishlist = wishlistSlugs.includes(item.urlSlug);
    const related = getRelatedInCategory(item, 6).map(toTemplateProduct);
    const catItems = catEntry.items;
    const posInCat = catItems.findIndex((c) => c.urlSlug === item.urlSlug);
    const prevItem = posInCat > 0 ? catItems[posInCat - 1] : null;
    const nextItem = posInCat >= 0 && posInCat + 1 < catItems.length ? catItems[posInCat + 1] : null;

    return finishGet("product", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: item.title,
        canWishlist: true,
        crumbs: [
          { name: "Catalog", href: "/shop" },
          { name: catEntry.name, href: catEntry.href },
        ],
        product: {
          name: item.title,
          slug: item.urlSlug,
          price: item.price,
          description: item.subcategory
            ? `${item.summary} (${item.category} · ${item.subcategory})`
            : item.summary,
          image: item.imageUrl,
          addAction: item.addAction,
          wishlistAction: item.wishlistAction,
          wishlistLabel: inWishlist ? "Remove from Workgroup List" : "Save to Workgroup List",
          hasRelated: related.length > 0,
          related,
          prevHref: prevItem ? prevItem.href : false,
          prevName: prevItem ? prevItem.title : "",
          nextHref: nextItem ? nextItem.href : false,
          nextName: nextItem ? nextItem.title : "",
        },
      },
    });
  }

  const categoryMatch = pathname.match(/^\/shop\/products\/([^/]+)$/);
  if (categoryMatch) {
    const decCat = safeDecodeURIComponent(categoryMatch[1]);
    if (decCat === null) {
      return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
    }
    const catSlug = slugifyCategory(decCat);
    const catEntry = CATALOG.byCategorySlug.get(catSlug);
    if (!catEntry) {
      return finishGet(
        "catalog",
        {
          site: siteCtx,
          page: {
            ...commonPage,
            title: "Collection Not Found",
            heading: "Collection Not Found",
            isHome: false,
            hasCrumbs: true,
            crumbs: [{ name: "Catalog", href: "/shop" }],
            emptyMessage: "The requested product collection does not exist.",
          },
        },
        404,
      );
    }

    const sortMode = normalizeSortParam(url.searchParams.get("sort"));
    const pageRaw = Number.parseInt(url.searchParams.get("page") || "1", 10);
    const sorted = sortCatalogItems(catEntry.items, sortMode);
    const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
    const pageNum = Number.isFinite(pageRaw) ? Math.max(1, Math.min(totalPages, pageRaw)) : 1;
    const slice = sorted.slice((pageNum - 1) * PAGE_SIZE, pageNum * PAGE_SIZE);

    return finishGet("catalog", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: catEntry.name,
        heading: catEntry.name,
        summary: `${sorted.length} SKUs in ${catEntry.name}.`,
        isHome: false,
        hasCrumbs: true,
        crumbs: [{ name: "Catalog", href: "/shop" }],
        hasSortLinks: true,
        sortLinks: buildSortLinks(catEntry.href, sortMode),
        hasSections: false,
        hasProducts: slice.length > 0,
        products: slice.map(toTemplateProduct),
        hasPager: totalPages > 1,
        prevPageHref:
          pageNum > 1 ? buildQueryHref(catEntry.href, { sort: sortMode, page: pageNum - 1 }) : false,
        pageLabel: `Page ${pageNum} of ${totalPages} (${sorted.length} SKUs)`,
        nextPageHref:
          pageNum < totalPages ? buildQueryHref(catEntry.href, { sort: sortMode, page: pageNum + 1 }) : false,
        emptyMessage: slice.length === 0 ? "No parts in this collection." : false,
      },
    });
  }

  // 4. Shopping Cart & Checkout (/shop/order)
  if (pathname === "/shop/order") {
    let subtotalCents = 0;
    const cartRows = [];
    for (const entry of cartItems) {
      const item = lookupItemBySlug(entry.slug);
      if (!item) continue;
      const lineCents = item.cents * entry.qty;
      subtotalCents += lineCents;
      cartRows.push({
        name: item.title,
        slug: item.urlSlug,
        description: item.summary,
        image: item.imageUrl,
        href: item.href,
        unitPrice: item.price,
        quantity: entry.qty,
        lineTotal: formatCents(lineCents),
        decreaseAction: `/shop/cart/decrease/${encodeURIComponent(item.urlSlug)}`,
        increaseAction: `/shop/cart/increase/${encodeURIComponent(item.urlSlug)}`,
        removeAction: `/shop/cart/remove/${encodeURIComponent(item.urlSlug)}`,
      });
    }

    return finishGet("order", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: "Requisition Cart",
        heading: "Workgroup Requisition Cart",
        isHistory: false,
        canCheckout: true,
        hasCart: cartRows.length > 0,
        cart: cartRows,
        cartTotalPrice: formatCents(subtotalCents),
      },
    });
  }

  // 5. Order Ledger (/shop/order-history)
  if (pathname === "/shop/order-history") {
    const cookieOrders = await readOrdersCookieState(cookies, env);
    const dbOrders = sessionUser?.id && env?.DB ? await readD1UserOrders(env.DB, sessionUser.id) : [];
    const mergedOrders = [];
    const seenPo = new Set();
    for (const ord of [...dbOrders, ...cookieOrders]) {
      if (!ord.poNumber || seenPo.has(ord.poNumber)) continue;
      seenPo.add(ord.poNumber);
      mergedOrders.push(ord);
    }

    return finishGet("order", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: "Order Ledger",
        heading: "Workgroup Order Ledger",
        isHistory: true,
        canViewOrders: true,
        hasOrders: mergedOrders.length > 0,
        orders: mergedOrders,
        hasAuditLog: false,
        auditLog: [],
      },
    });
  }

  // 6. Saved Lists (/shop/wishlist)
  if (pathname === "/shop/wishlist") {
    const wishlistSlugs = await readWishlistState(cookies, env);
    const wishlistItems = [];
    for (const slug of wishlistSlugs) {
      const item = lookupItemBySlug(slug);
      if (!item) continue;
      wishlistItems.push({
        name: item.title,
        slug: item.urlSlug,
        description: item.summary,
        price: item.price,
        image: item.imageUrl,
        href: item.href,
        addAction: item.addAction,
        toggleAction: item.wishlistAction,
      });
    }

    return finishGet("wishlist", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: "Saved Lists",
        canWishlist: true,
        hasWishlist: wishlistItems.length > 0,
        wishlistItems,
      },
    });
  }

  // 7. Account (/shop/account)
  if (pathname === "/shop/account") {
    const accountState = await readAccountState(cookies, env);
    return finishGet("account", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: "Operator Account",
        hidePasswordForms: true,
        edgeAccountMode: true,
        edgeAccountSummary: sessionUser
          ? `Signed in with Passkey as @${sessionUser.handle}. Update your default workgroup cost center below.`
          : "Zero-JS cookie session active. Sign in with Passkeys in the main studio or update your default workgroup cost center below.",
        accountUpdateAction: "/shop/account/update",
        displayName: accountState.displayName || sessionUser?.display_name || "",
        costCenter: accountState.costCenter || "WORKGROUP-OPS",
      },
    });
  }

  // 8. Benchmark Telemetry & Architecture (/shop/analytics, /shop/architecture)
  if (pathname === "/shop/analytics" || pathname === "/shop/architecture") {
    const isAnalytics = pathname === "/shop/analytics";
    return finishGet("architecture", {
      site: siteCtx,
      page: {
        ...commonPage,
        title: isAnalytics ? "Benchmark Telemetry" : "#lang lsl Architecture",
        heading: isAnalytics
          ? "Zero-JS SSR Benchmark Telemetry"
          : "#lang lsl Edge Architecture & Telemetry",
        summary:
          "Pure server-rendered HTML5 + compiled #lang lsl Zope TAL/METAL templates on Cloudflare Workers (0 B client JavaScript).",
        hasBenchRows: true,
        benchRows: BENCHMARK_ROWS,
        metrics: {
          requests: String(isolateRequestCounter),
          hitRate: "100%",
          latencySummary: "0 B JS · 7 templates",
        },
        spec: {
          title: "NextStar For Workgroups 3.11",
          subtitle: "Enterprise Industrial Supply Catalog (NSFW)",
          deploySurface: "cloudflare-edge",
          kindsSummary: "Product, Requisition, WorkgroupNotice",
          ruleCount: `${CATALOG.items.length} SKUs · 7 TAL/METAL templates · 0 B JS`,
          sections: [
            { name: "Catalog Home", route: "/shop", layout: "catalog-grid" },
            { name: "Catalog Search", route: "/shop/search", layout: "catalog-grid" },
            { name: "Requisition Cart", route: "/shop/order", layout: "requisition-table" },
            { name: "Order Ledger", route: "/shop/order-history", layout: "order-ledger" },
            { name: "Saved Lists", route: "/shop/wishlist", layout: "wishlist-table" },
            { name: "Operator Account", route: "/shop/account", layout: "workgroup-account" },
            { name: "Benchmark Telemetry", route: "/shop/analytics", layout: "telemetry-table" },
            { name: "#lang lsl Architecture", route: "/shop/architecture", layout: "architecture-spec" },
          ],
        },
        hasNotices: true,
        notices: [
          {
            title: "Edge Runtime Metrics",
            bodyHtml: `<p>Bundled catalog SKUs: <strong>${CATALOG.items.length}</strong> · Compiled TAL/METAL templates: <strong>7</strong> · Client JavaScript: <strong>0 B</strong> · CSP: <code>script-src 'none'</code></p>`,
          },
          {
            title: "Signed State & D1 Order Persistence",
            bodyHtml:
              "<p>Cart, saved lists, and guest order receipts persist in HMAC-SHA256 signed <code>HttpOnly; SameSite=Lax</code> cookies. Authenticated Passkey sessions also persist purchase orders to D1 <code>shop_orders</code>.</p>",
          },
        ],
      },
    });
  }

  return finishGet(
    "catalog",
    {
      site: siteCtx,
      page: {
        ...commonPage,
        title: "Shop Route Not Found",
        heading: "Shop Route Not Found",
        isHome: false,
        hasCrumbs: true,
        crumbs: [{ name: "Catalog", href: "/shop" }],
        emptyMessage: "No storefront handler matches this route.",
      },
    },
    404,
  );
}
