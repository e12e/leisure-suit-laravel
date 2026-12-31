/**
 * Persistent guest-ready shopping cart & local purchase order store (modes/shop-cart.js).
 *
 * Zero login wall: every visitor can build a cart and place a numbered PO-...
 * confirmation in localStorage (`lsl_shop_cart_<worldId>`, `lsl_shop_orders_<worldId>`).
 * When authenticated in a world that exposes a createable `Requisition` kind,
 * `placeLocalOrder` also records a `Requisition` via `app.runAction("create", "Requisition", ...)`.
 * Zero hardcoded world IDs.
 */

export const CART_STORAGE_PREFIX = "lsl_shop_cart_";
export const ORDERS_STORAGE_PREFIX = "lsl_shop_orders_";

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) return explicitStorage;
  try {
    return typeof globalThis !== "undefined" ? globalThis.localStorage ?? null : null;
  } catch {
    return null;
  }
}

function normalizeWorldKey(worldId) {
  const clean = String(worldId || "default").trim();
  return clean || "default";
}

export function getCartStorageKey(worldId) {
  return `${CART_STORAGE_PREFIX}${normalizeWorldKey(worldId)}`;
}

export function getOrdersStorageKey(worldId) {
  return `${ORDERS_STORAGE_PREFIX}${normalizeWorldKey(worldId)}`;
}

export function formatCents(cents) {
  const num = Number(cents);
  if (!Number.isFinite(num)) return "$0.00";
  const rounded = Math.round(num);
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  const whole = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, "0");
  const wholeStr = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${wholeStr}.${rem}`;
}

function resolveItemCents(item) {
  if (typeof item?.cents === "number" && Number.isFinite(item.cents)) {
    return Math.max(0, Math.round(item.cents));
  }
  if (typeof item?.price === "number" && Number.isFinite(item.price)) {
    return Math.max(0, Math.round(item.price * 100));
  }
  const raw = String(item?.price || "").trim();
  if (raw) {
    const parsed = Number.parseFloat(raw.replace(/[^0-9.-]/g, ""));
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed * 100));
  }
  return 0;
}

function normalizeCartItem(rawItem, overrideQty = null) {
  if (!rawItem || typeof rawItem !== "object") return null;
  const slug = String(rawItem.slug || "").trim();
  if (!slug) return null;
  const qtyNum = overrideQty !== null ? Number(overrideQty) : Number(rawItem.qty ?? 1);
  const qty = Number.isFinite(qtyNum) ? Math.floor(qtyNum) : 0;
  if (qty <= 0) return null;
  const cents = resolveItemCents(rawItem);
  return {
    slug,
    title: String(rawItem.title || slug).trim(),
    category: String(rawItem.category || "").trim(),
    imageKey: String(rawItem.imageKey || "").trim(),
    cents,
    price: String(rawItem.price || formatCents(cents)).trim() || formatCents(cents),
    qty,
  };
}

function normalizeCart(rawCart) {
  const rawItems = Array.isArray(rawCart?.items) ? rawCart.items : [];
  const merged = new Map();
  for (const entry of rawItems) {
    const norm = normalizeCartItem(entry);
    if (!norm) continue;
    const prev = merged.get(norm.slug);
    if (prev) {
      prev.qty += norm.qty;
    } else {
      merged.set(norm.slug, norm);
    }
  }
  return { items: Array.from(merged.values()) };
}

export function readCart(worldId, storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== "function") {
    return { items: [] };
  }
  try {
    const raw = store.getItem(getCartStorageKey(worldId));
    if (!raw) return { items: [] };
    return normalizeCart(JSON.parse(raw));
  } catch {
    return { items: [] };
  }
}

export function writeCart(worldId, cart, storage) {
  const normalized = normalizeCart(cart);
  const store = resolveStorage(storage);
  if (store && typeof store.setItem === "function") {
    try {
      store.setItem(getCartStorageKey(worldId), JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or private browsing errors.
    }
  }
  return normalized;
}

export function getCartSummary(cart) {
  const items = Array.isArray(cart?.items) ? cart.items : [];
  let itemCount = 0;
  let subtotalCents = 0;
  for (const item of items) {
    const qty = Math.max(0, Math.floor(Number(item?.qty) || 0));
    if (qty <= 0) continue;
    const cents = resolveItemCents(item);
    itemCount += qty;
    subtotalCents += cents * qty;
  }
  return {
    itemCount,
    distinctCount: items.length,
    subtotalCents,
    formattedSubtotal: formatCents(subtotalCents),
    isEmpty: itemCount === 0,
  };
}

export function addToCart(worldId, sku, qty = 1, storage) {
  const current = readCart(worldId, storage);
  const slug = String(sku?.slug || "").trim();
  if (!slug) {
    return { ok: false, cart: current, summary: getCartSummary(current), item: null };
  }
  const addQty = Math.max(1, Math.floor(Number(qty) || 1));
  const nextItems = current.items.map((it) => ({ ...it }));
  const existing = nextItems.find((it) => it.slug === slug);
  let targetItem = null;
  if (existing) {
    existing.qty += addQty;
    targetItem = existing;
  } else {
    targetItem = normalizeCartItem(sku, addQty);
    if (targetItem) nextItems.push(targetItem);
  }
  const cart = writeCart(worldId, { items: nextItems }, storage);
  return {
    ok: Boolean(targetItem),
    cart,
    summary: getCartSummary(cart),
    item: targetItem,
  };
}

export function updateCartQty(worldId, slug, qty, storage) {
  const cleanSlug = String(slug || "").trim();
  const numQty = Number(qty);
  if (!cleanSlug) {
    const current = readCart(worldId, storage);
    return { ok: false, cart: current, summary: getCartSummary(current) };
  }
  if (!Number.isFinite(numQty) || Math.floor(numQty) <= 0) {
    return removeFromCart(worldId, cleanSlug, storage);
  }
  const nextQty = Math.floor(numQty);
  const current = readCart(worldId, storage);
  const nextItems = current.items.map((it) =>
    it.slug === cleanSlug ? { ...it, qty: nextQty } : { ...it },
  );
  const cart = writeCart(worldId, { items: nextItems }, storage);
  return { ok: true, cart, summary: getCartSummary(cart) };
}

export function removeFromCart(worldId, slug, storage) {
  const cleanSlug = String(slug || "").trim();
  const current = readCart(worldId, storage);
  const nextItems = current.items.filter((it) => it.slug !== cleanSlug);
  const cart = writeCart(worldId, { items: nextItems }, storage);
  return { ok: true, cart, summary: getCartSummary(cart) };
}

export function clearCart(worldId, storage) {
  const cart = writeCart(worldId, { items: [] }, storage);
  return { ok: true, cart, summary: getCartSummary(cart) };
}

function normalizeOrderItem(rawItem) {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
    return null;
  }
  const qtyNum = Number(rawItem.qty ?? 1);
  const qty = Number.isFinite(qtyNum) && qtyNum > 0 ? Math.floor(qtyNum) : 1;
  const cents = resolveItemCents(rawItem);
  const slug = String(rawItem.slug || "").trim();
  const title = String(rawItem.title || slug || "Item").trim();
  const lineTotalCents =
    typeof rawItem.lineTotalCents === "number" && Number.isFinite(rawItem.lineTotalCents)
      ? Math.max(0, Math.round(rawItem.lineTotalCents))
      : cents * qty;
  return {
    slug,
    title,
    category: String(rawItem.category || "").trim(),
    imageKey: String(rawItem.imageKey || "").trim(),
    cents,
    price: String(rawItem.price || formatCents(cents)).trim() || formatCents(cents),
    qty,
    lineTotalCents,
    formattedLineTotal:
      String(rawItem.formattedLineTotal || formatCents(lineTotalCents)).trim() ||
      formatCents(lineTotalCents),
  };
}

function normalizeOrderRecord(rawOrder) {
  if (
    !rawOrder ||
    typeof rawOrder !== "object" ||
    Array.isArray(rawOrder) ||
    typeof rawOrder.id !== "string" ||
    !rawOrder.id.trim()
  ) {
    return null;
  }
  const items = Array.isArray(rawOrder.items)
    ? rawOrder.items.map(normalizeOrderItem).filter(Boolean)
    : [];
  const computedItemCount = items.reduce((acc, it) => acc + it.qty, 0);
  const computedSubtotal = items.reduce((acc, it) => acc + it.lineTotalCents, 0);
  const totalCents =
    typeof rawOrder.totalCents === "number" && Number.isFinite(rawOrder.totalCents)
      ? Math.max(0, Math.round(rawOrder.totalCents))
      : computedSubtotal;
  const subtotalCents =
    typeof rawOrder.subtotalCents === "number" && Number.isFinite(rawOrder.subtotalCents)
      ? Math.max(0, Math.round(rawOrder.subtotalCents))
      : totalCents;
  const itemCount =
    typeof rawOrder.itemCount === "number" && Number.isFinite(rawOrder.itemCount)
      ? Math.max(0, Math.floor(rawOrder.itemCount))
      : computedItemCount;
  return {
    ...rawOrder,
    id: rawOrder.id.trim(),
    items,
    itemCount,
    subtotalCents,
    totalCents,
    formattedTotal:
      typeof rawOrder.formattedTotal === "string" && rawOrder.formattedTotal.trim()
        ? rawOrder.formattedTotal.trim()
        : formatCents(totalCents),
    customer: typeof rawOrder.customer === "string" ? rawOrder.customer.trim() : "",
    note: typeof rawOrder.note === "string" ? rawOrder.note.trim() : "",
    costCenter: typeof rawOrder.costCenter === "string" ? rawOrder.costCenter.trim() : "",
    status:
      typeof rawOrder.status === "string" && rawOrder.status.trim()
        ? rawOrder.status.trim()
        : "Confirmed (Local PO)",
  };
}

export function readOrderHistory(worldId, storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== "function") {
    return [];
  }
  try {
    const raw = store.getItem(getOrdersStorageKey(worldId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeOrderRecord).filter(Boolean);
  } catch {
    return [];
  }
}

function writeOrderHistory(worldId, orders, storage) {
  const bounded = Array.isArray(orders) ? orders.slice(0, 200) : [];
  const store = resolveStorage(storage);
  if (store && typeof store.setItem === "function") {
    try {
      store.setItem(getOrdersStorageKey(worldId), JSON.stringify(bounded));
    } catch {
      // Ignore storage quota or private browsing errors.
    }
  }
  return bounded;
}

function buildPoNumber(existingOrders) {
  const now = new Date();
  const y = String(now.getUTCFullYear());
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const prefix = `PO-${y}${m}${d}-`;
  const existingIds = new Set((existingOrders || []).map((o) => String(o?.id || "")));
  let seq = (existingOrders?.length || 0) + 1;
  while (existingIds.has(`${prefix}${String(seq).padStart(3, "0")}`)) {
    seq += 1;
  }
  return `${prefix}${String(seq).padStart(3, "0")}`;
}

function hasRequisitionCreateKind(scene) {
  if (!scene || typeof scene !== "object") return false;
  if (scene.kinds && typeof scene.kinds === "object" && scene.kinds.requisition) {
    return true;
  }
  if (Array.isArray(scene.createKinds)) {
    return scene.createKinds.some(
      (k) => String(k?.kind || k?.name || "").trim().toLowerCase() === "requisition",
    );
  }
  return false;
}

export async function placeLocalOrder(worldId, opts = {}, storage) {
  const current = readCart(worldId, storage);
  const summary = getCartSummary(current);
  if (summary.isEmpty) {
    return {
      ok: false,
      error: "Cart is empty.",
      order: null,
      cart: current,
      summary,
      requisitionRecorded: false,
    };
  }

  const {
    note = "",
    customer = "",
    costCenter = "WORKGROUP-OPS",
    app = null,
    scene = null,
  } = opts || {};

  const existingOrders = readOrderHistory(worldId, storage);
  const poNumber = buildPoNumber(existingOrders);
  const cleanCustomer = String(customer || "").trim();
  const cleanNote = String(note || "").trim();
  const cleanCostCenter = String(costCenter || "WORKGROUP-OPS").trim() || "WORKGROUP-OPS";

  const orderItems = current.items.map((it) => ({
    slug: it.slug,
    title: it.title,
    category: it.category,
    imageKey: it.imageKey,
    cents: it.cents,
    price: it.price,
    qty: it.qty,
    lineTotalCents: it.cents * it.qty,
    formattedLineTotal: formatCents(it.cents * it.qty),
  }));

  let requisitionRecorded = false;
  let requisitionId = null;
  let requisitionMessage = "";

  const authenticated = Boolean(scene?.flags?.authenticated);
  if (authenticated && hasRequisitionCreateKind(scene) && typeof app?.runAction === "function") {
    const linesMd = orderItems
      .map((it) => `- ${it.qty}x ${it.title} (${it.price}, \`${it.slug}\`) — ${it.formattedLineTotal}`)
      .join("\n");
    const notesParts = [
      `## Requisition ${poNumber}`,
      "",
      `- **Cost Center:** ${cleanCostCenter}`,
      cleanCustomer ? `- **Requested By:** ${cleanCustomer}` : "",
      `- **Items:** ${summary.itemCount} units across ${orderItems.length} SKUs`,
      `- **Total:** ${summary.formattedSubtotal}`,
      cleanNote ? `- **Notes:** ${cleanNote}` : "",
      "",
      linesMd,
    ].filter(Boolean);

    try {
      const reqRes = await app.runAction(
        "create",
        "Requisition",
        null,
        {
          "po-number": poNumber,
          "cost-center": cleanCostCenter,
          status: "Pending",
          notes: notesParts.join("\n"),
          published: true,
        },
        `ORDER ${poNumber}`,
      );
      if (reqRes?.ok) {
        requisitionRecorded = true;
        requisitionId =
          reqRes.diffs?.find((d) => d?.type === "create" && d?.id)?.id || null;
        requisitionMessage = reqRes.messages?.[0] || "";
      } else {
        requisitionMessage = reqRes?.messages?.[0] || "";
      }
    } catch {
      requisitionRecorded = false;
    }
  }

  const order = {
    id: poNumber,
    createdAt: new Date().toISOString(),
    items: orderItems,
    itemCount: summary.itemCount,
    subtotalCents: summary.subtotalCents,
    totalCents: summary.subtotalCents,
    formattedTotal: summary.formattedSubtotal,
    customer: cleanCustomer,
    note: cleanNote,
    costCenter: cleanCostCenter,
    status: requisitionRecorded ? "Submitted (Requisition Logged)" : "Confirmed (Local PO)",
    requisitionRecorded,
    requisitionId,
  };

  writeOrderHistory(worldId, [order, ...existingOrders], storage);
  const cleared = clearCart(worldId, storage);

  return {
    ok: true,
    order,
    cart: cleared.cart,
    summary: cleared.summary,
    requisitionRecorded,
    requisitionId,
    requisitionMessage,
  };
}
