/**
 * NextStar-grade Storefront, Product Detail, and Cart Drawer UI (modes/shop-view.js).
 *
 * Activated dynamically for any world declaring a `catalog-pack` JSON URL.
 * Zero hardcoded world IDs (ADR 0017): driven completely by `catalog-pack.json`,
 * `scene`, `blueprint`, and `allThings`.
 */

import {
  filterCatalogItems,
  findCatalogSkuBySlug,
  getCatalogCategories,
  getRelatedCatalogItems,
  loadCatalogPack,
  resolveCatalogImageUrls,
  warmCatalogPackOffline,
} from "./catalog-pack.js";
import { renderMarkdownDom, normalizeLookupKey } from "./markdown.js";
import {
  addToCart,
  clearCart,
  formatCents,
  getCartSummary,
  placeLocalOrder,
  readCart,
  readOrderHistory,
  removeFromCart,
  updateCartQty,
} from "./shop-cart.js";

const DEFAULT_PAGE_SIZE = 24;

export function createDefaultShopState() {
  return {
    tab: "shop",
    query: "",
    category: "",
    sort: "featured",
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    selectedSkuSlug: "",
    detailQty: 1,
    cartOpen: false,
    orderCustomer: "",
    orderNote: "",
    orderCostCenter: "WORKGROUP-OPS",
    lastOrderId: "",
    statusMessage: "",
    offlineStatus: "",
    offlineBusy: false,
  };
}

function isModifiedClick(ev) {
  return Boolean(
    ev?.metaKey ||
      ev?.ctrlKey ||
      ev?.shiftKey ||
      (typeof ev?.button === "number" && ev.button !== 0),
  );
}

function buildSkuHref(worldId, slug) {
  const wid = worldId ? `world=${encodeURIComponent(String(worldId))}&` : "";
  const cleanSlug = encodeURIComponent(String(slug || ""));
  return `#${wid}mode=browse&sku=${cleanSlug}`;
}

function buildRoomMap(scene, blueprint) {
  const map = new Map();
  const rooms = Array.isArray(blueprint?.routes)
    ? blueprint.routes
    : Array.isArray(scene?.rooms)
      ? scene.rooms
      : [];
  for (const r of rooms) {
    if (r?.id) map.set(r.id, r);
  }
  if (scene?.room?.id && !map.has(scene.room.id)) {
    map.set(scene.room.id, scene.room);
  }
  return map;
}

export function extractShopNoticePages(allThings, scene, blueprint) {
  const things = Array.isArray(allThings) ? allThings : [];
  const roomMap = buildRoomMap(scene, blueprint);
  const benchmarks = [];
  const architecture = [];
  const requisitions = [];

  for (const t of things) {
    if (!t || typeof t !== "object") continue;
    const kind = String(t.kind || "").trim().toLowerCase();
    const props = t.properties && typeof t.properties === "object" ? t.properties : {};
    if (kind === "requisition" || kind === "order") {
      requisitions.push(t);
      continue;
    }
    if (kind === "product" || kind === "map" || kind === "thing") continue;
    if (t.isContent === false && !props.body) continue;
    if (props.published === false && !scene?.flags?.authenticated) continue;

    const slug = String(props.slug || t.id || "").toLowerCase();
    const title = String(props.title || t.name || t.id || "").toLowerCase();
    const room = roomMap.get(t.roomId);
    const route = String(room?.route || "").toLowerCase();

    if (
      slug.includes("benchmark") ||
      slug.includes("telemetry") ||
      title.includes("benchmark") ||
      title.includes("telemetry") ||
      route === "/analytics"
    ) {
      benchmarks.push(t);
    } else {
      architecture.push(t);
    }
  }

  return { benchmarks, architecture, requisitions };
}

function attachImg(img, urls, altText) {
  img.src = urls.primary;
  img.alt = altText;
  img.loading = "lazy";
  img.decoding = "async";
  if (urls.fallback && typeof img.addEventListener === "function") {
    img.addEventListener(
      "error",
      () => {
        if (img.src !== urls.fallback) img.src = urls.fallback;
      },
      { once: true },
    );
  }
}

function buildCartQuantityMap(cart) {
  const map = new Map();
  for (const it of cart?.items || []) {
    if (it?.slug) map.set(it.slug, Number(it.qty) || 0);
  }
  return map;
}

function setupLightDismissFallback(dialogEl, onClose) {
  if (!dialogEl || typeof dialogEl.addEventListener !== "function") return;
  const hasClosedBy =
    typeof globalThis.HTMLDialogElement === "function" &&
    "closedBy" in globalThis.HTMLDialogElement.prototype;
  if (hasClosedBy) return;

  let pressedOutside = false;
  const isOutside = (ev) => {
    if (typeof dialogEl.getBoundingClientRect !== "function") {
      return ev?.target === dialogEl;
    }
    const r = dialogEl.getBoundingClientRect();
    if (!r || (r.width === 0 && r.height === 0)) return false;
    return (
      ev.clientX < r.left ||
      ev.clientX > r.right ||
      ev.clientY < r.top ||
      ev.clientY > r.bottom
    );
  };
  dialogEl.addEventListener("pointerdown", (ev) => {
    pressedOutside = isOutside(ev);
  });
  dialogEl.addEventListener("pointerup", (ev) => {
    if (pressedOutside && isOutside(ev)) {
      pressedOutside = false;
      if (typeof dialogEl.close === "function") dialogEl.close();
      else dialogEl.open = false;
      onClose?.();
    }
  });
}

export function renderShopShell(doc, options = {}) {
  const {
    worldId = "",
    pack = null,
    packUrl = "",
    packError = "",
    scene = null,
    blueprint = null,
    allThings = [],
    app = null,
    shopState: providedState = null,
    storage = undefined,
    onStateChange = null,
    onNavigateSku = null,
    onNavigateBackToCatalog = null,
    onOpenArticle = null,
    onAnnounce = null,
  } = options;

  const shopState = providedState || createDefaultShopState();
  const root = doc.createElement("section");
  root.id = "shop-shell";
  root.className = "shop-shell";
  root.setAttribute("aria-label", scene?.title || "Storefront");

  const items = Array.isArray(pack?.items) ? pack.items : [];
  const totalCount = Number(pack?.count || items.length || 0);
  const { benchmarks, architecture, requisitions } = extractShopNoticePages(
    allThings,
    scene,
    blueprint,
  );
  const localOrders = readOrderHistory(worldId, storage);

  const rerender = () => {
    if (typeof onStateChange === "function") {
      onStateChange(shopState);
      return;
    }
    if (root.parentElement) {
      const next = renderShopShell(doc, { ...options, shopState });
      root.parentElement.replaceChildren(next);
    }
  };

  const openSkuDetail = (slug) => {
    const clean = String(slug || "").trim();
    if (!clean) return;
    shopState.tab = "shop";
    shopState.selectedSkuSlug = clean;
    shopState.detailQty = 1;
    if (typeof onNavigateSku === "function") {
      onNavigateSku(clean);
    } else {
      rerender();
    }
  };

  const leaveSkuDetail = () => {
    shopState.selectedSkuSlug = "";
    shopState.detailQty = 1;
    if (typeof onNavigateBackToCatalog === "function") {
      onNavigateBackToCatalog();
    } else {
      rerender();
    }
  };

  const syncCartButtonLabel = (cartBtnEl) => {
    const cart = readCart(worldId, storage);
    const summary = getCartSummary(cart);
    cartBtnEl.textContent = `Cart (${summary.itemCount}) · ${summary.formattedSubtotal}`;
    cartBtnEl.setAttribute(
      "aria-label",
      `Open shopping cart (${summary.itemCount} items, ${summary.formattedSubtotal})`,
    );
    return { cart, summary };
  };

  // -------------------------------------------------------------------------
  // 1. Storefront Top Bar (Tabs + Save Offline + Cart Button)
  // -------------------------------------------------------------------------
  const topbar = doc.createElement("header");
  topbar.className = "shop-topbar";

  const navTabs = doc.createElement("nav");
  navTabs.className = "shop-nav-tabs";
  navTabs.setAttribute("aria-label", "Storefront sections");

  const tabSpecs = [
    {
      id: "shop",
      label: totalCount > 0 ? `Shop (${totalCount.toLocaleString("en-US")})` : "Shop",
    },
    {
      id: "orders",
      label: "Orders",
      badge: localOrders.length + requisitions.length,
    },
    { id: "benchmarks", label: "Benchmarks" },
    { id: "architecture", label: "Architecture" },
  ];

  for (const spec of tabSpecs) {
    const tabBtn = doc.createElement("button");
    tabBtn.type = "button";
    tabBtn.id = `shop-tab-${spec.id}`;
    tabBtn.className = "action-btn shop-nav-tab";
    tabBtn.dataset.shopTab = spec.id;
    const isActive = shopState.tab === spec.id;
    tabBtn.setAttribute("aria-pressed", String(isActive));
    tabBtn.textContent = spec.label;
    if (spec.badge > 0) {
      const badge = doc.createElement("span");
      badge.className = "shop-tab-badge";
      badge.textContent = String(spec.badge);
      tabBtn.append(badge);
    }
    tabBtn.addEventListener("click", () => {
      shopState.tab = spec.id;
      if (spec.id !== "shop" && shopState.selectedSkuSlug) {
        shopState.selectedSkuSlug = "";
      }
      rerender();
    });
    navTabs.append(tabBtn);
  }

  const topbarActions = doc.createElement("div");
  topbarActions.className = "shop-topbar-actions";

  const offlineBtn = doc.createElement("button");
  offlineBtn.type = "button";
  offlineBtn.id = "shop-offline-btn";
  offlineBtn.className = "action-btn shop-offline-btn";
  offlineBtn.textContent = shopState.offlineBusy ? "Caching..." : "Save Shop Offline";
  offlineBtn.disabled = !pack || Boolean(shopState.offlineBusy);

  const offlineStatusEl = doc.createElement("span");
  offlineStatusEl.id = "shop-offline-status";
  offlineStatusEl.className = "shop-offline-status hint-text";
  offlineStatusEl.setAttribute("role", "status");
  offlineStatusEl.textContent = shopState.offlineStatus || "";

  offlineBtn.addEventListener("click", async () => {
    if (!pack || shopState.offlineBusy) return;
    shopState.offlineBusy = true;
    offlineBtn.disabled = true;
    try {
      const res = await warmCatalogPackOffline(
        pack,
        doc,
        offlineStatusEl,
        offlineBtn,
        onAnnounce,
      );
      shopState.offlineStatus = res?.message || offlineStatusEl.textContent;
    } catch {
      shopState.offlineStatus = "Could not finish caching offline images.";
      offlineStatusEl.textContent = shopState.offlineStatus;
    } finally {
      shopState.offlineBusy = false;
      offlineBtn.disabled = !pack;
    }
  });

  const cartBtn = doc.createElement("button");
  cartBtn.type = "button";
  cartBtn.id = "shop-cart-btn";
  cartBtn.className = "action-btn primary-btn shop-cart-btn";
  syncCartButtonLabel(cartBtn);

  topbarActions.append(offlineBtn, cartBtn);
  topbar.append(navTabs, topbarActions);
  root.append(topbar);

  if (shopState.offlineStatus) {
    root.append(offlineStatusEl);
  }

  // -------------------------------------------------------------------------
  // 2. Cart Drawer / Native Modal <dialog>
  // -------------------------------------------------------------------------
  const cartDialog = doc.createElement("dialog");
  cartDialog.id = "shop-cart-dialog";
  cartDialog.className = "shop-cart-dialog";
  cartDialog.setAttribute("closedby", "any");
  cartDialog.setAttribute("aria-labelledby", "shop-cart-title");

  const renderCartDialogContents = () => {
    const cart = readCart(worldId, storage);
    const summary = getCartSummary(cart);
    syncCartButtonLabel(cartBtn);

    const dialogHead = doc.createElement("div");
    dialogHead.className = "shop-cart-header";
    const h2 = doc.createElement("h2");
    h2.id = "shop-cart-title";
    h2.textContent = `Shopping Cart (${summary.itemCount})`;
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = "shop-cart-close-btn";
    closeBtn.className = "action-btn shop-cart-close";
    closeBtn.textContent = "Close";
    closeBtn.setAttribute("aria-label", "Close shopping cart");
    closeBtn.addEventListener("click", () => {
      shopState.cartOpen = false;
      if (typeof cartDialog.close === "function" && cartDialog.open) {
        cartDialog.close();
      } else {
        cartDialog.open = false;
      }
      rerender();
    });
    dialogHead.append(h2, closeBtn);

    const dialogBody = doc.createElement("div");
    dialogBody.className = "shop-cart-body";

    if (summary.isEmpty) {
      const emptyBox = doc.createElement("div");
      emptyBox.className = "shop-cart-empty";
      const emptyP = doc.createElement("p");
      emptyP.textContent =
        "Your cart is empty. Add products from the catalog to build a purchase order.";
      const browseBtn = doc.createElement("button");
      browseBtn.type = "button";
      browseBtn.className = "action-btn primary-btn";
      browseBtn.textContent = "Browse Catalog";
      browseBtn.addEventListener("click", () => {
        shopState.cartOpen = false;
        shopState.tab = "shop";
        if (typeof cartDialog.close === "function" && cartDialog.open) {
          cartDialog.close();
        } else {
          cartDialog.open = false;
        }
        rerender();
      });
      emptyBox.append(emptyP, browseBtn);
      dialogBody.append(emptyBox);
      cartDialog.replaceChildren(dialogHead, dialogBody);
      return;
    }

    const listEl = doc.createElement("ul");
    listEl.className = "shop-cart-list";

    for (const item of cart.items) {
      const li = doc.createElement("li");
      li.className = "shop-cart-line";
      li.dataset.cartSlug = item.slug;

      const thumbWrap = doc.createElement("div");
      thumbWrap.className = "shop-cart-thumb";
      if (item.imageKey && pack) {
        const img = doc.createElement("img");
        attachImg(
          img,
          resolveCatalogImageUrls(pack, item.imageKey, doc),
          item.title || item.slug,
        );
        img.width = 56;
        img.height = 56;
        thumbWrap.append(img);
      }

      const info = doc.createElement("div");
      info.className = "shop-cart-line-info";
      const titleLink = doc.createElement("a");
      titleLink.href = buildSkuHref(worldId, item.slug);
      titleLink.className = "shop-cart-line-title";
      titleLink.textContent = item.title;
      titleLink.addEventListener("click", (ev) => {
        if (isModifiedClick(ev)) return;
        ev?.preventDefault?.();
        shopState.cartOpen = false;
        if (typeof cartDialog.close === "function" && cartDialog.open) {
          cartDialog.close();
        } else {
          cartDialog.open = false;
        }
        openSkuDetail(item.slug);
      });
      const unitMeta = doc.createElement("span");
      unitMeta.className = "shop-cart-line-meta";
      unitMeta.textContent = `${formatCents(item.cents)} each · ${item.slug}`;
      info.append(titleLink, unitMeta);

      const controls = doc.createElement("div");
      controls.className = "shop-cart-line-controls";

      const decBtn = doc.createElement("button");
      decBtn.type = "button";
      decBtn.className = "action-btn shop-qty-btn";
      decBtn.dataset.cartDec = item.slug;
      decBtn.setAttribute("aria-label", `Decrease quantity for ${item.title}`);
      decBtn.textContent = "−";
      decBtn.addEventListener("click", () => {
        updateCartQty(worldId, item.slug, item.qty - 1, storage);
        renderCartDialogContents();
        syncVisibleCatalogSteppers();
      });

      const qtySpan = doc.createElement("span");
      qtySpan.className = "shop-qty-value";
      qtySpan.textContent = String(item.qty);

      const incBtn = doc.createElement("button");
      incBtn.type = "button";
      incBtn.className = "action-btn shop-qty-btn";
      incBtn.dataset.cartInc = item.slug;
      incBtn.setAttribute("aria-label", `Increase quantity for ${item.title}`);
      incBtn.textContent = "+";
      incBtn.addEventListener("click", () => {
        updateCartQty(worldId, item.slug, item.qty + 1, storage);
        renderCartDialogContents();
        syncVisibleCatalogSteppers();
      });

      const lineTotal = doc.createElement("span");
      lineTotal.className = "shop-cart-line-total";
      lineTotal.textContent = formatCents(item.cents * item.qty);

      const removeBtn = doc.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "action-btn shop-cart-remove";
      removeBtn.dataset.cartRemove = item.slug;
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", () => {
        removeFromCart(worldId, item.slug, storage);
        renderCartDialogContents();
        syncVisibleCatalogSteppers();
      });

      controls.append(decBtn, qtySpan, incBtn, lineTotal, removeBtn);
      li.append(thumbWrap, info, controls);
      listEl.append(li);
    }

    const checkoutMeta = doc.createElement("div");
    checkoutMeta.className = "shop-checkout-fields";

    const custLabel = doc.createElement("label");
    custLabel.className = "shop-checkout-field";
    custLabel.textContent = "Recipient / Department (optional)";
    const custInput = doc.createElement("input");
    custInput.id = "shop-checkout-customer";
    custInput.type = "text";
    custInput.placeholder = "Workgroup Ops";
    custInput.value = shopState.orderCustomer || "";
    custInput.addEventListener("input", () => {
      shopState.orderCustomer = custInput.value;
    });
    custLabel.append(custInput);

    const noteLabel = doc.createElement("label");
    noteLabel.className = "shop-checkout-field";
    noteLabel.textContent = "Order Note (optional)";
    const noteInput = doc.createElement("input");
    noteInput.id = "shop-checkout-note";
    noteInput.type = "text";
    noteInput.placeholder = "Deliver to bench 4";
    noteInput.value = shopState.orderNote || "";
    noteInput.addEventListener("input", () => {
      shopState.orderNote = noteInput.value;
    });
    noteLabel.append(noteInput);

    checkoutMeta.append(custLabel, noteLabel);

    const footer = doc.createElement("div");
    footer.className = "shop-cart-footer";

    const subtotalRow = doc.createElement("div");
    subtotalRow.className = "shop-cart-subtotal";
    const subLabel = doc.createElement("span");
    subLabel.textContent = `Subtotal (${summary.itemCount} ${summary.itemCount === 1 ? "item" : "items"})`;
    const subValue = doc.createElement("strong");
    subValue.id = "shop-cart-subtotal-value";
    subValue.textContent = summary.formattedSubtotal;
    subtotalRow.append(subLabel, subValue);

    const actionsRow = doc.createElement("div");
    actionsRow.className = "shop-cart-actions";

    const clearBtn = doc.createElement("button");
    clearBtn.type = "button";
    clearBtn.id = "shop-cart-clear-btn";
    clearBtn.className = "action-btn";
    clearBtn.textContent = "Clear Cart";
    clearBtn.addEventListener("click", () => {
      clearCart(worldId, storage);
      onAnnounce?.("Cleared shopping cart.");
      renderCartDialogContents();
      syncVisibleCatalogSteppers();
    });

    const placeOrderBtn = doc.createElement("button");
    placeOrderBtn.type = "button";
    placeOrderBtn.id = "shop-place-order-btn";
    placeOrderBtn.className = "action-btn primary-btn";
    placeOrderBtn.textContent = "Place Order";
    placeOrderBtn.addEventListener("click", async () => {
      placeOrderBtn.disabled = true;
      const result = await placeLocalOrder(
        worldId,
        {
          customer: shopState.orderCustomer,
          note: shopState.orderNote,
          costCenter: shopState.orderCostCenter || "WORKGROUP-OPS",
          app,
          scene,
        },
        storage,
      );
      placeOrderBtn.disabled = false;
      if (result.ok && result.order) {
        shopState.cartOpen = false;
        shopState.lastOrderId = result.order.id;
        shopState.orderNote = "";
        shopState.tab = "orders";
        shopState.selectedSkuSlug = "";
        shopState.statusMessage = result.requisitionRecorded
          ? `Order ${result.order.id} placed and logged as world Requisition.`
          : `Order ${result.order.id} confirmed (${result.order.formattedTotal}).`;
        if (typeof cartDialog.close === "function" && cartDialog.open) {
          cartDialog.close();
        } else {
          cartDialog.open = false;
        }
        onAnnounce?.(shopState.statusMessage);
        rerender();
      }
    });

    actionsRow.append(clearBtn, placeOrderBtn);
    footer.append(subtotalRow, actionsRow);
    dialogBody.append(listEl, checkoutMeta);
    cartDialog.replaceChildren(dialogHead, dialogBody, footer);
  };

  cartDialog.addEventListener("close", () => {
    cartDialog.returnValue = "";
    shopState.cartOpen = false;
  });
  setupLightDismissFallback(cartDialog, () => {
    shopState.cartOpen = false;
  });

  cartBtn.addEventListener("click", () => {
    shopState.cartOpen = true;
    renderCartDialogContents();
    if (typeof cartDialog.showModal === "function") {
      if (!cartDialog.open) cartDialog.showModal();
    } else {
      cartDialog.open = true;
    }
  });

  // Helper that builds an Add to Cart button OR inline - qty + stepper for a SKU card
  const buildCardCartControl = (sku) => {
    const qtyMap = buildCartQuantityMap(readCart(worldId, storage));
    const qty = qtyMap.get(sku.slug) || 0;
    const holder = doc.createElement("div");
    holder.className = "shop-card-cart-slot";
    holder.dataset.cartSlotSlug = sku.slug;

    const populate = (currentQty) => {
      holder.replaceChildren();
      if (currentQty <= 0) {
        const addBtn = doc.createElement("button");
        addBtn.type = "button";
        addBtn.className = "action-btn primary-btn shop-add-btn";
        addBtn.dataset.addSku = sku.slug;
        addBtn.textContent = "Add to Cart";
        addBtn.addEventListener("click", () => {
          const res = addToCart(worldId, sku, 1, storage);
          onAnnounce?.(`Added ${sku.title} to cart.`);
          syncCartButtonLabel(cartBtn);
          populate(res.item?.qty || 1);
          if (shopState.cartOpen) renderCartDialogContents();
        });
        holder.append(addBtn);
      } else {
        const stepper = doc.createElement("div");
        stepper.className = "shop-qty-stepper";
        stepper.dataset.sku = sku.slug;

        const decBtn = doc.createElement("button");
        decBtn.type = "button";
        decBtn.className = "action-btn shop-qty-btn";
        decBtn.dataset.decSku = sku.slug;
        decBtn.setAttribute("aria-label", `Decrease ${sku.title} quantity`);
        decBtn.textContent = "−";
        decBtn.addEventListener("click", () => {
          const next = currentQty - 1;
          updateCartQty(worldId, sku.slug, next, storage);
          syncCartButtonLabel(cartBtn);
          populate(next);
          if (shopState.cartOpen) renderCartDialogContents();
        });

        const qtySpan = doc.createElement("span");
        qtySpan.className = "shop-qty-value";
        qtySpan.textContent = String(currentQty);

        const incBtn = doc.createElement("button");
        incBtn.type = "button";
        incBtn.className = "action-btn shop-qty-btn";
        incBtn.dataset.incSku = sku.slug;
        incBtn.setAttribute("aria-label", `Increase ${sku.title} quantity`);
        incBtn.textContent = "+";
        incBtn.addEventListener("click", () => {
          const next = currentQty + 1;
          updateCartQty(worldId, sku.slug, next, storage);
          syncCartButtonLabel(cartBtn);
          populate(next);
          if (shopState.cartOpen) renderCartDialogContents();
        });

        stepper.append(decBtn, qtySpan, incBtn);
        holder.append(stepper);
      }
    };

    populate(qty);
    return holder;
  };

  let syncVisibleCatalogSteppers = () => {};

  const buildProductCard = (sku) => {
    const card = doc.createElement("article");
    card.className = "record-card is-product-card shop-product-card";
    card.dataset.sku = sku.slug;

    const urls = resolveCatalogImageUrls(pack, sku.imageKey, doc);
    if (urls.primary) {
      const mediaLink = doc.createElement("a");
      mediaLink.href = buildSkuHref(worldId, sku.slug);
      mediaLink.className = "product-card-media shop-card-media";
      mediaLink.dataset.skuLink = sku.slug;
      mediaLink.addEventListener("click", (ev) => {
        if (isModifiedClick(ev)) return;
        ev?.preventDefault?.();
        openSkuDetail(sku.slug);
      });
      const img = doc.createElement("img");
      img.width = 96;
      img.height = 96;
      attachImg(img, urls, String(sku.title || sku.slug));
      mediaLink.append(img);
      card.append(mediaLink);
    }

    const body = doc.createElement("div");
    body.className = "product-card-body shop-card-body";

    const eyebrow = doc.createElement("span");
    eyebrow.className = "product-card-eyebrow";
    eyebrow.textContent = String(sku.category || "");

    const titleH4 = doc.createElement("h4");
    titleH4.className = "record-card-title";
    const titleLink = doc.createElement("a");
    titleLink.href = buildSkuHref(worldId, sku.slug);
    titleLink.className = "record-card-title-link";
    titleLink.dataset.skuLink = sku.slug;
    titleLink.textContent = String(sku.title || sku.slug);
    titleLink.addEventListener("click", (ev) => {
      if (isModifiedClick(ev)) return;
      ev?.preventDefault?.();
      openSkuDetail(sku.slug);
    });
    titleH4.append(titleLink);

    const priceEl = doc.createElement("div");
    priceEl.className = "product-card-price";
    priceEl.textContent = String(sku.price || formatCents(sku.cents));

    const summaryP = doc.createElement("p");
    summaryP.className = "record-body";
    summaryP.textContent = String(sku.summary || "");

    body.append(eyebrow, titleH4, priceEl, summaryP);

    const footer = doc.createElement("div");
    footer.className = "record-card-footer shop-card-footer";
    footer.append(buildCardCartControl(sku));

    card.append(body, footer);
    return card;
  };

  // -------------------------------------------------------------------------
  // 3. Body View Router (Shop Catalog / SKU Detail / Orders / Benchmarks / Architecture)
  // -------------------------------------------------------------------------
  const bodyWrap = doc.createElement("div");
  bodyWrap.className = "shop-body";

  const renderNoticeMarkdownArticle = (noticeThing, extraClass = "") => {
    const props =
      noticeThing?.properties && typeof noticeThing.properties === "object"
        ? noticeThing.properties
        : {};
    const titleText = String(props.title || noticeThing?.name || noticeThing?.id || "");
    const article = doc.createElement("article");
    article.className = `panel shop-notice-article ${extraClass}`.trim();
    if (props.slug) article.dataset.slug = String(props.slug);

    const h3 = doc.createElement("h3");
    h3.className = "shop-notice-title";
    h3.textContent = titleText;

    const prose = doc.createElement("div");
    prose.className = "markdown-prose";
    const bodyText = String(props.body || props.summary || noticeThing?.description || "");
    const rendered = renderMarkdownDom(doc, bodyText, allThings, {
      onWikilinkClick: (targetSlug) => {
        const key = normalizeLookupKey(targetSlug);
        const matchBench = benchmarks.find(
          (b) =>
            normalizeLookupKey(b?.properties?.slug) === key ||
            normalizeLookupKey(b?.id) === key,
        );
        if (matchBench) {
          shopState.tab = "benchmarks";
          rerender();
          return;
        }
        const matchArch = architecture.find(
          (a) =>
            normalizeLookupKey(a?.properties?.slug) === key ||
            normalizeLookupKey(a?.id) === key,
        );
        if (matchArch) {
          shopState.tab = "architecture";
          rerender();
          return;
        }
        if (typeof onOpenArticle === "function") {
          const found = allThings.find(
            (t) =>
              normalizeLookupKey(t?.properties?.slug) === key ||
              normalizeLookupKey(t?.id) === key,
          );
          if (found) onOpenArticle(found);
        }
      },
    });
    prose.append(rendered);
    article.append(h3, prose);
    return article;
  };

  if (shopState.tab === "orders") {
    const ordersView = doc.createElement("section");
    ordersView.id = "shop-orders-view";
    ordersView.className = "shop-orders-view";
    ordersView.setAttribute("aria-label", "Orders and Requisitions");

    if (shopState.statusMessage) {
      const banner = doc.createElement("div");
      banner.id = "shop-order-confirmation";
      banner.className = "shop-order-banner";
      banner.setAttribute("role", "status");
      banner.textContent = shopState.statusMessage;
      ordersView.append(banner);
    }

    const localPanel = doc.createElement("section");
    localPanel.className = "panel shop-orders-panel";
    const localH3 = doc.createElement("h3");
    localH3.textContent = `Purchase Orders (${localOrders.length})`;
    localPanel.append(localH3);

    if (localOrders.length === 0) {
      const emptyP = doc.createElement("p");
      emptyP.className = "empty-note";
      emptyP.textContent =
        "No orders placed yet in this browser. Add items to your cart and click Place Order.";
      localPanel.append(emptyP);
    } else {
      const orderCards = doc.createElement("div");
      orderCards.className = "shop-order-list";
      for (const ord of localOrders) {
        if (!ord || typeof ord !== "object" || Array.isArray(ord) || typeof ord.id !== "string") {
          continue;
        }
        const safeItems = Array.isArray(ord.items)
          ? ord.items.filter((it) => it && typeof it === "object" && !Array.isArray(it))
          : [];
        const card = doc.createElement("article");
        card.className = "shop-order-card";
        card.dataset.poId = ord.id;

        const head = doc.createElement("div");
        head.className = "shop-order-card-head";
        const idEl = doc.createElement("strong");
        idEl.textContent = ord.id;
        const badge = doc.createElement("span");
        badge.className = "status-badge";
        badge.dataset.statusKind = "ok";
        badge.textContent = ord.status || "Confirmed (Local PO)";
        head.append(idEl, badge);

        const meta = doc.createElement("p");
        meta.className = "record-meta-line";
        meta.textContent = [
          ord.formattedTotal || formatCents(ord.totalCents),
          `${ord.itemCount || 0} units`,
          ord.costCenter || "",
          ord.customer || "",
        ]
          .filter(Boolean)
          .join(" · ");

        const ul = doc.createElement("ul");
        ul.className = "shop-order-items";
        for (const it of safeItems) {
          const qty = Math.max(0, Math.floor(Number(it.qty) || 0));
          const cents = Number.isFinite(Number(it.cents)) ? Math.round(Number(it.cents)) : 0;
          const li = doc.createElement("li");
          li.textContent = `${qty}× ${String(it.title || it.slug || "Item")} (${it.formattedLineTotal || formatCents(cents * qty)})`;
          ul.append(li);
        }

        card.append(head, meta, ul);
        if (ord.note) {
          const noteP = doc.createElement("p");
          noteP.className = "hint-text";
          noteP.textContent = `Note: ${ord.note}`;
          card.append(noteP);
        }
        orderCards.append(card);
      }
      localPanel.append(orderCards);
    }
    ordersView.append(localPanel);

    if (requisitions.length > 0) {
      const reqPanel = doc.createElement("section");
      reqPanel.className = "panel shop-orders-panel";
      const reqH3 = doc.createElement("h3");
      reqH3.textContent = `World Requisitions (${requisitions.length})`;
      reqPanel.append(reqH3);
      for (const reqThing of requisitions) {
        const props = reqThing.properties || {};
        const card = doc.createElement("article");
        card.className = "shop-order-card";
        const head = doc.createElement("div");
        head.className = "shop-order-card-head";
        const title = doc.createElement("strong");
        title.textContent = String(props["po-number"] || reqThing.name || reqThing.id);
        const st = doc.createElement("span");
        st.className = "route-pill";
        st.textContent = String(props.status || "Pending");
        head.append(title, st);
        const prose = doc.createElement("div");
        prose.className = "markdown-prose";
        prose.append(
          renderMarkdownDom(
            doc,
            String(props.notes || reqThing.description || ""),
            allThings,
          ),
        );
        card.append(head, prose);
        reqPanel.append(card);
      }
      ordersView.append(reqPanel);
    }

    bodyWrap.append(ordersView);
  } else if (shopState.tab === "benchmarks") {
    const benchView = doc.createElement("section");
    benchView.id = "shop-benchmarks-view";
    benchView.className = "shop-docs-view";
    benchView.setAttribute("aria-label", "Benchmarks");
    if (benchmarks.length === 0) {
      const emptyP = doc.createElement("p");
      emptyP.className = "empty-note";
      emptyP.textContent = "No benchmark telemetry records declared in this world.";
      benchView.append(emptyP);
    } else {
      for (const item of benchmarks) {
        benchView.append(renderNoticeMarkdownArticle(item, "article-reader"));
      }
    }
    bodyWrap.append(benchView);
  } else if (shopState.tab === "architecture") {
    const archView = doc.createElement("section");
    archView.id = "shop-architecture-view";
    archView.className = "shop-docs-view";
    archView.setAttribute("aria-label", "Architecture and Documentation");
    if (architecture.length === 0) {
      const emptyP = doc.createElement("p");
      emptyP.className = "empty-note";
      emptyP.textContent = "No architecture notes declared in this world.";
      archView.append(emptyP);
    } else {
      for (const item of architecture) {
        archView.append(renderNoticeMarkdownArticle(item));
      }
    }
    bodyWrap.append(archView);
  } else if (!pack) {
    const statePanel = doc.createElement("section");
    statePanel.className = "panel shop-loading-panel";
    if (packError) {
      const errP = doc.createElement("p");
      errP.className = "dialog-error";
      errP.textContent = String(packError);
      statePanel.append(errP);
    } else {
      const loadP = doc.createElement("p");
      loadP.className = "hint-text";
      loadP.textContent = "Loading 1,024-SKU offline product catalog...";
      statePanel.append(loadP);
      if (packUrl) {
        loadCatalogPack(packUrl)
          .then((loaded) => {
            options.pack = loaded;
            if (typeof onStateChange === "function") {
              onStateChange(shopState, loaded);
            } else if (root.parentElement) {
              const next = renderShopShell(doc, { ...options, pack: loaded, shopState });
              root.parentElement.replaceChildren(next);
            }
          })
          .catch((err) => {
            const msg = err?.message || "Could not load catalog pack.";
            if (root.parentElement) {
              const next = renderShopShell(doc, {
                ...options,
                pack: null,
                packError: msg,
                shopState,
              });
              root.parentElement.replaceChildren(next);
            }
          });
      }
    }
    bodyWrap.append(statePanel);
  } else {
    // Active Shop Tab: either Product Detail View OR Catalog Grid View
    const activeSku = shopState.selectedSkuSlug
      ? findCatalogSkuBySlug(pack, shopState.selectedSkuSlug)
      : null;

    if (activeSku) {
      const detail = doc.createElement("section");
      detail.id = "shop-detail-view";
      detail.className = "shop-detail-view";
      detail.setAttribute("aria-labelledby", "shop-detail-title");

      const detailNav = doc.createElement("div");
      detailNav.className = "shop-detail-nav";

      const backBtn = doc.createElement("button");
      backBtn.type = "button";
      backBtn.id = "shop-detail-back-btn";
      backBtn.className = "action-btn";
      backBtn.textContent = "← Back to Catalog";
      backBtn.addEventListener("click", leaveSkuDetail);

      const crumb = doc.createElement("nav");
      crumb.className = "shop-breadcrumb";
      crumb.setAttribute("aria-label", "Product breadcrumb");
      const rootCrumb = doc.createElement("button");
      rootCrumb.type = "button";
      rootCrumb.className = "shop-crumb-btn";
      rootCrumb.textContent = "Catalog";
      rootCrumb.addEventListener("click", () => {
        shopState.category = "";
        leaveSkuDetail();
      });
      crumb.append(rootCrumb);
      if (activeSku.category) {
        const sep1 = doc.createElement("span");
        sep1.textContent = "/";
        const catCrumb = doc.createElement("button");
        catCrumb.type = "button";
        catCrumb.className = "shop-crumb-btn";
        catCrumb.textContent = activeSku.category;
        catCrumb.addEventListener("click", () => {
          shopState.category = activeSku.category;
          shopState.page = 1;
          leaveSkuDetail();
        });
        crumb.append(sep1, catCrumb);
      }
      if (activeSku.subcategory) {
        const sep2 = doc.createElement("span");
        sep2.textContent = "/";
        const subSpan = doc.createElement("span");
        subSpan.className = "shop-crumb-current";
        subSpan.textContent = activeSku.subcategory;
        crumb.append(sep2, subSpan);
      }

      detailNav.append(backBtn, crumb);
      detail.append(detailNav);

      const layout = doc.createElement("div");
      layout.className = "shop-detail-layout";

      const mediaBox = doc.createElement("div");
      mediaBox.className = "shop-detail-media";
      const urls = resolveCatalogImageUrls(pack, activeSku.imageKey, doc);
      if (urls.primary) {
        const img = doc.createElement("img");
        img.width = 256;
        img.height = 256;
        attachImg(img, urls, String(activeSku.title || activeSku.slug));
        mediaBox.append(img);
      }

      const infoBox = doc.createElement("div");
      infoBox.className = "shop-detail-info";

      const catTag = doc.createElement("div");
      catTag.className = "product-card-eyebrow";
      catTag.textContent = [activeSku.category, activeSku.subcategory].filter(Boolean).join(" · ");

      const titleH2 = doc.createElement("h2");
      titleH2.id = "shop-detail-title";
      titleH2.className = "shop-detail-title";
      titleH2.textContent = String(activeSku.title || activeSku.slug);

      const priceEl = doc.createElement("div");
      priceEl.className = "shop-detail-price";
      priceEl.textContent = String(activeSku.price || formatCents(activeSku.cents));

      const skuBadge = doc.createElement("div");
      skuBadge.className = "shop-detail-sku";
      skuBadge.textContent = `SKU: ${activeSku.slug}`;

      const summaryP = doc.createElement("p");
      summaryP.className = "shop-detail-summary";
      summaryP.textContent = String(activeSku.summary || "");

      const purchaseRow = doc.createElement("div");
      purchaseRow.className = "shop-detail-purchase";

      const qtyPicker = doc.createElement("div");
      qtyPicker.className = "shop-qty-stepper";
      const qtyDec = doc.createElement("button");
      qtyDec.type = "button";
      qtyDec.className = "action-btn shop-qty-btn";
      qtyDec.setAttribute("aria-label", "Decrease quantity");
      qtyDec.textContent = "−";
      const qtyInput = doc.createElement("input");
      qtyInput.id = "shop-detail-qty";
      qtyInput.type = "number";
      qtyInput.min = "1";
      qtyInput.max = "99";
      qtyInput.value = String(Math.max(1, Math.floor(Number(shopState.detailQty) || 1)));
      qtyInput.setAttribute("aria-label", "Quantity");
      const qtyInc = doc.createElement("button");
      qtyInc.type = "button";
      qtyInc.className = "action-btn shop-qty-btn";
      qtyInc.setAttribute("aria-label", "Increase quantity");
      qtyInc.textContent = "+";

      qtyDec.addEventListener("click", () => {
        const next = Math.max(1, (Number.parseInt(qtyInput.value, 10) || 1) - 1);
        shopState.detailQty = next;
        qtyInput.value = String(next);
      });
      qtyInc.addEventListener("click", () => {
        const next = Math.min(99, (Number.parseInt(qtyInput.value, 10) || 1) + 1);
        shopState.detailQty = next;
        qtyInput.value = String(next);
      });
      qtyInput.addEventListener("change", () => {
        const parsed = Number.parseInt(qtyInput.value, 10);
        const clamped = Number.isFinite(parsed) ? Math.max(1, Math.min(99, parsed)) : 1;
        shopState.detailQty = clamped;
        qtyInput.value = String(clamped);
      });

      qtyPicker.append(qtyDec, qtyInput, qtyInc);

      const addBtn = doc.createElement("button");
      addBtn.type = "button";
      addBtn.id = "shop-detail-add-btn";
      addBtn.className = "action-btn primary-btn";
      addBtn.textContent = "Add to Cart";

      const inCartNote = doc.createElement("span");
      inCartNote.id = "shop-detail-in-cart";
      inCartNote.className = "hint-text";
      const syncDetailInCart = () => {
        const qtyMap = buildCartQuantityMap(readCart(worldId, storage));
        const q = qtyMap.get(activeSku.slug) || 0;
        inCartNote.textContent = q > 0 ? `${q} in cart` : "";
      };
      syncDetailInCart();

      addBtn.addEventListener("click", () => {
        const qty = Math.max(1, Math.floor(Number(qtyInput.value) || 1));
        addToCart(worldId, activeSku, qty, storage);
        syncCartButtonLabel(cartBtn);
        syncDetailInCart();
        onAnnounce?.(`Added ${qty}x ${activeSku.title} to cart.`);
      });

      purchaseRow.append(qtyPicker, addBtn, inCartNote);
      infoBox.append(catTag, titleH2, priceEl, skuBadge, summaryP, purchaseRow);
      layout.append(mediaBox, infoBox);
      detail.append(layout);

      const relatedItems = getRelatedCatalogItems(pack, activeSku, 6);
      if (relatedItems.length > 0) {
        const relSection = doc.createElement("section");
        relSection.id = "shop-related-section";
        relSection.className = "shop-related-section";
        const relH3 = doc.createElement("h3");
        relH3.textContent = "Related Products";
        const relGrid = doc.createElement("div");
        relGrid.className = "shop-grid shop-related-grid";
        for (const rel of relatedItems) {
          relGrid.append(buildProductCard(rel));
        }
        relSection.append(relH3, relGrid);
        detail.append(relSection);
      }

      bodyWrap.append(detail);
    } else {
      // Catalog Grid View: Unified Search + Sort + Category Sidebar/Pills + Product Grid
      const toolbar = doc.createElement("div");
      toolbar.className = "shop-toolbar";

      const searchGroup = doc.createElement("div");
      searchGroup.className = "shop-search-group";
      const searchLabel = doc.createElement("label");
      searchLabel.htmlFor = "shop-search-input";
      searchLabel.className = "visually-hidden";
      searchLabel.textContent = "Search catalog SKUs";

      const searchInput = doc.createElement("input");
      searchInput.id = "shop-search-input";
      searchInput.type = "search";
      searchInput.className = "shop-search-input";
      searchInput.placeholder = `Search ${items.length.toLocaleString("en-US")} SKUs by name, category, or SKU...`;
      searchInput.value = shopState.query || "";
      searchInput.setAttribute("aria-label", "Search catalog SKUs");

      const clearSearchBtn = doc.createElement("button");
      clearSearchBtn.type = "button";
      clearSearchBtn.id = "shop-search-clear-btn";
      clearSearchBtn.className = "action-btn";
      clearSearchBtn.textContent = "Clear";
      clearSearchBtn.hidden = !String(shopState.query || "").trim();

      searchGroup.append(searchLabel, searchInput, clearSearchBtn);

      const sortGroup = doc.createElement("div");
      sortGroup.className = "shop-sort-group";
      const sortLabel = doc.createElement("label");
      sortLabel.htmlFor = "shop-sort-select";
      sortLabel.textContent = "Sort:";
      const sortSelect = doc.createElement("select");
      sortSelect.id = "shop-sort-select";
      sortSelect.className = "shop-sort-select";
      for (const [val, label] of [
        ["featured", "Featured"],
        ["price-asc", "Price: Low to High"],
        ["price-desc", "Price: High to Low"],
        ["title-asc", "Name A–Z"],
      ]) {
        const opt = doc.createElement("option");
        opt.value = val;
        opt.textContent = label;
        if ((shopState.sort || "featured") === val) opt.selected = true;
        sortSelect.append(opt);
      }
      sortSelect.value = shopState.sort || "featured";
      sortGroup.append(sortLabel, sortSelect);

      const resultMeta = doc.createElement("span");
      resultMeta.id = "shop-result-count";
      resultMeta.className = "shop-result-count hint-text";

      toolbar.append(searchGroup, sortGroup, resultMeta);
      bodyWrap.append(toolbar);

      const categories = getCatalogCategories(pack);

      // Mobile horizontal scrollable category pills (shown <= 768px via CSS)
      const mobilePills = doc.createElement("div");
      mobilePills.id = "shop-category-pills";
      mobilePills.className = "shop-category-pills";
      mobilePills.setAttribute("role", "group");
      mobilePills.setAttribute("aria-label", "Product categories");

      const shopLayout = doc.createElement("div");
      shopLayout.className = "shop-layout";

      // Desktop left category sidebar (shown > 768px via CSS)
      const sidebar = doc.createElement("aside");
      sidebar.id = "shop-category-sidebar";
      sidebar.className = "shop-category-sidebar";
      sidebar.setAttribute("aria-label", "Category filter");

      const sideHeading = doc.createElement("h3");
      sideHeading.className = "shop-sidebar-heading";
      sideHeading.textContent = "Categories";
      const sideList = doc.createElement("div");
      sideList.className = "shop-sidebar-list";
      sidebar.append(sideHeading, sideList);

      const catalogMain = doc.createElement("div");
      catalogMain.className = "shop-catalog-main";

      const grid = doc.createElement("div");
      grid.id = "shop-product-grid";
      grid.className = "shop-grid";

      const pager = doc.createElement("div");
      pager.className = "shop-pager";
      const prevBtn = doc.createElement("button");
      prevBtn.type = "button";
      prevBtn.id = "shop-page-prev";
      prevBtn.className = "action-btn";
      prevBtn.textContent = "Previous";
      const pageLabel = doc.createElement("span");
      pageLabel.id = "shop-page-label";
      pageLabel.className = "hint-text";
      const nextBtn = doc.createElement("button");
      nextBtn.type = "button";
      nextBtn.id = "shop-page-next";
      nextBtn.className = "action-btn";
      nextBtn.textContent = "Next";
      pager.append(prevBtn, pageLabel, nextBtn);

      catalogMain.append(grid, pager);
      shopLayout.append(sidebar, catalogMain);

      const catButtons = [];
      const syncCategoryActiveState = () => {
        const activeCat = String(shopState.category || "");
        for (const btn of catButtons) {
          btn.setAttribute("aria-pressed", String(btn.dataset.category === activeCat));
        }
      };

      const buildCategoryBtn = (catName, count, className) => {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = className;
        btn.dataset.category = catName;
        btn.setAttribute("aria-pressed", String((shopState.category || "") === catName));
        const nameSpan = doc.createElement("span");
        nameSpan.className = "shop-cat-name";
        nameSpan.textContent = catName || "All Categories";
        const countSpan = doc.createElement("span");
        countSpan.className = "shop-cat-count";
        countSpan.textContent = String(count);
        btn.append(nameSpan, countSpan);
        btn.addEventListener("click", () => {
          shopState.category = catName;
          shopState.page = 1;
          syncCategoryActiveState();
          renderGridPage();
        });
        catButtons.push(btn);
        return btn;
      };

      sideList.append(buildCategoryBtn("", items.length, "shop-sidebar-btn"));
      mobilePills.append(buildCategoryBtn("", items.length, "site-category-chip shop-pill-btn"));
      for (const cat of categories) {
        sideList.append(buildCategoryBtn(cat.name, cat.count, "shop-sidebar-btn"));
        mobilePills.append(
          buildCategoryBtn(cat.name, cat.count, "site-category-chip shop-pill-btn"),
        );
      }

      const renderGridPage = () => {
        const filtered = filterCatalogItems(pack, {
          query: shopState.query,
          category: shopState.category,
          sort: shopState.sort,
        });
        const pageSize = Math.max(1, Number(shopState.pageSize) || DEFAULT_PAGE_SIZE);
        const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
        shopState.page = Math.max(1, Math.min(Number(shopState.page) || 1, totalPages));
        const start = (shopState.page - 1) * pageSize;
        const slice = filtered.slice(start, start + pageSize);

        clearSearchBtn.hidden = !String(shopState.query || "").trim();

        if (filtered.length === 0) {
          const emptyCard = doc.createElement("div");
          emptyCard.className = "panel shop-empty-state";
          const msg = doc.createElement("p");
          msg.className = "empty-note";
          msg.textContent = "No matching SKUs found for the active filters.";
          const resetBtn = doc.createElement("button");
          resetBtn.type = "button";
          resetBtn.className = "action-btn";
          resetBtn.textContent = "Reset Filters";
          resetBtn.addEventListener("click", () => {
            shopState.query = "";
            shopState.category = "";
            shopState.page = 1;
            searchInput.value = "";
            syncCategoryActiveState();
            renderGridPage();
          });
          emptyCard.append(msg, resetBtn);
          grid.replaceChildren(emptyCard);
          resultMeta.textContent = "0 SKUs";
        } else {
          grid.replaceChildren(...slice.map(buildProductCard));
          const endIdx = Math.min(start + slice.length, filtered.length);
          resultMeta.textContent = `Showing ${start + 1}–${endIdx} of ${filtered.length.toLocaleString("en-US")} SKUs`;
        }

        pageLabel.textContent = `Page ${shopState.page} of ${totalPages} (${filtered.length.toLocaleString("en-US")} SKUs)`;
        prevBtn.disabled = shopState.page <= 1;
        nextBtn.disabled = shopState.page >= totalPages;
      };

      syncVisibleCatalogSteppers = () => {
        renderGridPage();
      };

      searchInput.addEventListener("input", () => {
        shopState.query = searchInput.value;
        shopState.page = 1;
        renderGridPage();
      });
      clearSearchBtn.addEventListener("click", () => {
        shopState.query = "";
        shopState.page = 1;
        searchInput.value = "";
        renderGridPage();
      });
      sortSelect.addEventListener("change", () => {
        shopState.sort = sortSelect.value || "featured";
        shopState.page = 1;
        renderGridPage();
      });
      prevBtn.addEventListener("click", () => {
        if (shopState.page > 1) {
          shopState.page -= 1;
          renderGridPage();
        }
      });
      nextBtn.addEventListener("click", () => {
        shopState.page += 1;
        renderGridPage();
      });

      renderGridPage();
      bodyWrap.append(mobilePills, shopLayout);
    }
  }

  root.append(bodyWrap, cartDialog);
  if (shopState.cartOpen) {
    renderCartDialogContents();
    if (typeof cartDialog.showModal === "function") {
      try {
        if (!cartDialog.open) cartDialog.showModal();
      } catch {
        cartDialog.open = true;
      }
    } else {
      cartDialog.open = true;
    }
  }

  return root;
}
