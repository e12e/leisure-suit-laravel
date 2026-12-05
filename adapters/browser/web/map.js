/**
 * Hand-drawn SVG Map / Yellow Pages / Table of Contents + Quick Travel UI (PR 24)
 *
 * Renders:
 *   1. Adventure modal (`<dialog id="map-dialog">`) with decorative ink/parchment
 *      SVG graph (`aria-hidden="true"`) and native HTML `<button type="button">`
 *      room nodes (`aria-current="location"`, lock badges, entity counts).
 *   2. Browse Site sidebar (`<aside id="browse-sitemap-sidebar">`) with compact
 *      SVG route overview and accessible quick-travel route list.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const MAP_THEMES = {
  "leftys-bar": {
    worldId: "leftys-bar",
    title: "Bar Map",
    buttonLabel: "Bar Map",
    subtitle: "Hand-drawn floorplan of Lefty's CRUD Bar (/alley, /bar, /vip).",
  },
  "blog-wiki": {
    worldId: "blog-wiki",
    title: "Table of Contents",
    buttonLabel: "Table of Contents",
    subtitle: "Editorial site directory (/site, /wiki, /drafts).",
  },
  "tiny-linkedin": {
    worldId: "tiny-linkedin",
    title: "Yellow Pages",
    buttonLabel: "Yellow Pages",
    subtitle: "Professional directory routes (/lobby, /rolodex, /cv).",
  },
  "oregon-trail": {
    worldId: "oregon-trail",
    title: "Oregon Trail Map",
    buttonLabel: "Trail Map",
    subtitle: "1848 emigrant route from Independence, MO (/independence) west to Willamette Valley (/willamette-valley).",
  },
  "where-is-larry": {
    worldId: "where-is-larry",
    title: "World Atlas",
    buttonLabel: "World Atlas",
    subtitle: "Global flight clue network (/hq -> /paris -> /tokyo -> /cairo -> /oslo).",
  },
};

export function getMapThemeForWorld(worldId, scene = null) {
  const key = typeof worldId === "string" ? worldId.trim() : "";
  if (Object.prototype.hasOwnProperty.call(MAP_THEMES, key)) {
    return { ...MAP_THEMES[key] };
  }
  const worldTitle =
    typeof scene?.title === "string" && scene.title.trim()
      ? scene.title.trim()
      : "Site";
  return {
    worldId: key || "custom",
    title: `${worldTitle} Map`,
    buttonLabel: "Site Map",
    subtitle: "Room and HTTP route directory.",
  };
}

function createSvgElement(doc, tag, attrs = {}) {
  const el =
    typeof doc.createElementNS === "function"
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function clampCoord(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(86, Math.max(14, n));
}

function normalizeRooms(sitemap) {
  const rawRooms = Array.isArray(sitemap?.rooms) ? sitemap.rooms : [];
  return rawRooms.map((room, idx) => {
    const fallbackX = 25 + (idx % 3) * 25;
    const fallbackY = 30 + Math.floor(idx / 3) * 35;
    return {
      id: String(room?.id || `room-${idx}`),
      name: String(room?.name || room?.id || "Room"),
      route: String(room?.route || "/"),
      description: String(room?.description || ""),
      current: Boolean(room?.current),
      locked: Boolean(room?.locked),
      lockReason: room?.lockReason ? String(room.lockReason) : "",
      entityCount: Number.isFinite(Number(room?.entityCount))
        ? Number(room.entityCount)
        : 0,
      x: clampCoord(room?.x, fallbackX),
      y: clampCoord(room?.y, fallbackY),
    };
  });
}

function buildDecorativeParchmentSvg(doc, rooms, edges, compact = false) {
  const svg = createSvgElement(doc, "svg", {
    class: compact ? "map-svg map-svg-compact" : "map-svg",
    viewBox: "0 0 100 100",
    preserveAspectRatio: "none",
    "aria-hidden": "true",
    focusable: "false",
  });

  // Parchment sheet and hand-drawn ink border
  svg.append(
    createSvgElement(doc, "rect", {
      x: "1",
      y: "1",
      width: "98",
      height: "98",
      rx: "2.5",
      fill: "#f3e6c8",
      stroke: "#5c4329",
      "stroke-width": compact ? "1.1" : "0.9",
    }),
  );
  svg.append(
    createSvgElement(doc, "rect", {
      x: "3",
      y: "3",
      width: "94",
      height: "94",
      rx: "1.5",
      fill: "none",
      stroke: "#8c6d46",
      "stroke-width": "0.45",
      "stroke-dasharray": "2 1.2",
    }),
  );

  // Subtle compass rose in top-right corner
  const compass = createSvgElement(doc, "g", {
    stroke: "#6b4f31",
    fill: "none",
    "stroke-width": "0.55",
  });
  compass.append(
    createSvgElement(doc, "circle", { cx: "90", cy: "11", r: "4.5" }),
  );
  compass.append(
    createSvgElement(doc, "path", { d: "M90 5.5 L90 16.5 M84.5 11 L95.5 11" }),
  );
  const northLabel = createSvgElement(doc, "text", {
    x: "90",
    y: "9.4",
    "text-anchor": "middle",
    "font-size": "3.4",
    "font-weight": "700",
    fill: "#4a3520",
    stroke: "none",
  });
  northLabel.textContent = "N";
  compass.append(northLabel);
  svg.append(compass);

  const byId = new Map(rooms.map((r) => [r.id, r]));
  const drawnPairs = new Set();

  for (const edge of Array.isArray(edges) ? edges : []) {
    const fromRoom = byId.get(String(edge?.from || ""));
    const toRoom = byId.get(String(edge?.to || ""));
    if (!fromRoom || !toRoom) {
      continue;
    }
    const pairKey = [fromRoom.id, toRoom.id].sort().join("::");
    if (drawnPairs.has(pairKey)) {
      continue;
    }
    drawnPairs.add(pairKey);

    const mx = (fromRoom.x + toRoom.x) / 2;
    const my = (fromRoom.y + toRoom.y) / 2;
    const dx = toRoom.x - fromRoom.x;
    const dy = toRoom.y - fromRoom.y;
    const bendX = mx - dy * 0.08;
    const bendY = my + dx * 0.08;

    svg.append(
      createSvgElement(doc, "path", {
        d: `M ${fromRoom.x} ${fromRoom.y} Q ${bendX.toFixed(1)} ${bendY.toFixed(1)} ${toRoom.x} ${toRoom.y}`,
        fill: "none",
        stroke: "#4a3520",
        "stroke-width": compact ? "1.35" : "1.1",
        "stroke-dasharray": "2.6 1.8",
        "stroke-linecap": "round",
      }),
    );
  }

  if (compact) {
    for (const room of rooms) {
      svg.append(
        createSvgElement(doc, "circle", {
          cx: room.x,
          cy: room.y,
          r: room.current ? "4.2" : "3.1",
          fill: room.current ? "#c96b18" : room.locked ? "#a83344" : "#2e2014",
          stroke: "#fff8e8",
          "stroke-width": "0.9",
        }),
      );
    }
  }

  return svg;
}

function buildNodeAccessibleLabel(room) {
  const parts = [
    `${room.name} (${room.route})`,
    `${room.entityCount} ${room.entityCount === 1 ? "record" : "records"}`,
  ];
  if (room.current) {
    parts.push("You are here");
  }
  if (room.locked) {
    parts.push(
      room.lockReason ? `Locked: ${room.lockReason}` : "Locked: authentication required",
    );
  }
  return parts.join(", ");
}

function createRoomButton(doc, room, className, onTravel) {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.dataset.roomId = room.id;
  btn.dataset.current = String(room.current);
  btn.dataset.locked = String(room.locked);
  if (room.current) {
    btn.setAttribute("aria-current", "location");
  }
  btn.setAttribute("aria-label", buildNodeAccessibleLabel(room));
  if (room.locked && room.lockReason) {
    btn.title = room.lockReason;
  }

  const head = doc.createElement("span");
  head.className = "map-node-head";

  const titleSpan = doc.createElement("span");
  titleSpan.className = "map-node-name";
  titleSpan.textContent = room.name;

  const routeSpan = doc.createElement("span");
  routeSpan.className = "map-node-route";
  routeSpan.textContent = room.route;

  head.append(titleSpan, routeSpan);
  btn.append(head);

  const meta = doc.createElement("span");
  meta.className = "map-node-meta";

  if (room.current) {
    const hereBadge = doc.createElement("span");
    hereBadge.className = "map-badge map-badge-here";
    hereBadge.textContent = "You are here";
    meta.append(hereBadge);
  }

  if (room.locked) {
    const lockBadge = doc.createElement("span");
    lockBadge.className = "map-badge map-badge-locked";
    lockBadge.textContent = "Locked";
    meta.append(lockBadge);
  }

  const countBadge = doc.createElement("span");
  countBadge.className = "map-badge map-badge-count";
  countBadge.textContent = `${room.entityCount} ${room.entityCount === 1 ? "item" : "items"}`;
  meta.append(countBadge);

  btn.append(meta);

  if (room.locked && room.lockReason) {
    const lockText = doc.createElement("span");
    lockText.className = "map-lock-reason";
    lockText.textContent = room.lockReason;
    btn.append(lockText);
  }

  btn.addEventListener("click", () => {
    if (typeof onTravel === "function") {
      return onTravel(room);
    }
    return undefined;
  });

  return btn;
}

export function renderMapGraph(container, sitemap, options = {}) {
  if (!container) {
    return null;
  }
  const doc = options.doc || container.ownerDocument || document;
  const variant = options.variant === "sidebar" ? "sidebar" : "modal";
  const onTravel = typeof options.onTravel === "function" ? options.onTravel : null;

  const rooms = normalizeRooms(sitemap);
  const edges = Array.isArray(sitemap?.edges) ? sitemap.edges : [];

  if (rooms.length === 0) {
    const emptyP = doc.createElement("p");
    emptyP.className = "empty-note";
    emptyP.textContent = "No routes discovered in this world.";
    container.replaceChildren(emptyP);
    return { rooms: [], nodes: [] };
  }

  if (variant === "sidebar") {
    const wrap = doc.createElement("div");
    wrap.className = "sitemap-sidebar-content";

    const previewBox = doc.createElement("div");
    previewBox.className = "sitemap-mini-graph";
    previewBox.append(buildDecorativeParchmentSvg(doc, rooms, edges, true));
    wrap.append(previewBox);

    const list = doc.createElement("ul");
    list.className = "sitemap-list";

    const nodes = rooms.map((room) => {
      const li = doc.createElement("li");
      li.className = "sitemap-list-item";
      const btn = createRoomButton(doc, room, "sitemap-node-btn", onTravel);
      li.append(btn);
      list.append(li);
      return btn;
    });

    wrap.append(list);
    container.replaceChildren(wrap);
    return { rooms, nodes };
  }

  // Modal hand-drawn parchment map graph with positioned native <button> nodes
  const wrap = doc.createElement("div");
  wrap.className = "map-canvas-wrap";
  wrap.dataset.variant = "modal";
  wrap.append(buildDecorativeParchmentSvg(doc, rooms, edges, false));

  const layer = doc.createElement("div");
  layer.className = "map-nodes-layer";

  const nodes = rooms.map((room) => {
    const btn = createRoomButton(doc, room, "map-node-btn", onTravel);
    btn.style.setProperty("--mx", `${room.x}%`);
    btn.style.setProperty("--my", `${room.y}%`);
    layer.append(btn);
    return btn;
  });

  wrap.append(layer);
  container.replaceChildren(wrap);
  return { rooms, nodes };
}

export function createMapController(options = {}) {
  const {
    dialogEl = null,
    bodyEl = null,
    titleEl = null,
    subtitleEl = null,
    statusEl = null,
    closeBtnEl = null,
    sidebarEl = null,
    onTravel = null,
    onAnnounce = null,
  } = options;

  let lastSitemap = null;
  let lastTheme = getMapThemeForWorld("leftys-bar");
  let sidebarStatusEl = null;

  function announce(msg) {
    if (typeof onAnnounce === "function" && msg) {
      onAnnounce(msg);
    }
  }

  async function handleTravel(room, source) {
    if (!room || typeof onTravel !== "function") {
      return null;
    }
    const res = await onTravel(room.id, room);
    if (!res || !res.ok) {
      const status = res?.status ?? 401;
      const reason = res?.messages?.[0] || room.lockReason || "Travel refused.";
      const text = `HTTP ${status}: ${reason}`;
      if (source === "modal" && statusEl) {
        statusEl.textContent = text;
      }
      if (source === "sidebar" && sidebarStatusEl) {
        sidebarStatusEl.textContent = text;
      }
      announce(reason);
      return res;
    }

    if (statusEl) {
      statusEl.textContent = "";
    }
    if (sidebarStatusEl) {
      sidebarStatusEl.textContent = "";
    }
    if (source === "modal" && dialogEl?.open && typeof dialogEl.close === "function") {
      dialogEl.close("travel");
    }
    return res;
  }

  function renderModal(sitemap, theme = lastTheme) {
    if (sitemap) {
      lastSitemap = sitemap;
    }
    if (theme) {
      lastTheme = theme;
    }
    if (titleEl) {
      titleEl.textContent = lastTheme.title;
    }
    if (subtitleEl) {
      subtitleEl.textContent = lastTheme.subtitle;
    }
    if (bodyEl) {
      renderMapGraph(bodyEl, lastSitemap, {
        variant: "modal",
        onTravel: (room) => handleTravel(room, "modal"),
      });
    }
  }

  function openModal(sitemap = lastSitemap, theme = lastTheme) {
    if (statusEl) {
      statusEl.textContent = "";
    }
    renderModal(sitemap, theme);
    if (dialogEl && !dialogEl.open && typeof dialogEl.showModal === "function") {
      dialogEl.showModal();
    }
    const currentBtn = bodyEl?.querySelector?.('[aria-current="location"]');
    if (currentBtn && typeof currentBtn.focus === "function") {
      currentBtn.focus();
    } else if (closeBtnEl && typeof closeBtnEl.focus === "function") {
      closeBtnEl.focus();
    }
    announce(`${lastTheme.title} opened.`);
  }

  function closeModal() {
    if (dialogEl?.open && typeof dialogEl.close === "function") {
      dialogEl.close("close");
    }
  }

  function updateModalIfOpen(sitemap, theme = lastTheme) {
    if (sitemap) {
      lastSitemap = sitemap;
    }
    if (theme) {
      lastTheme = theme;
    }
    if (dialogEl?.open) {
      renderModal(lastSitemap, lastTheme);
    }
  }

  function renderSidebar(sitemap, theme = lastTheme, targetEl = sidebarEl) {
    if (sitemap) {
      lastSitemap = sitemap;
    }
    if (theme) {
      lastTheme = theme;
    }
    if (!targetEl) {
      return;
    }
    const doc = targetEl.ownerDocument || document;

    const header = doc.createElement("div");
    header.className = "section-bar";
    const h3 = doc.createElement("h3");
    h3.textContent = lastTheme.title;
    const pill = doc.createElement("span");
    pill.className = "route-pill";
    const roomsCount = Array.isArray(lastSitemap?.rooms) ? lastSitemap.rooms.length : 0;
    pill.textContent = `${roomsCount} routes`;
    header.append(h3, pill);

    const graphContainer = doc.createElement("div");
    renderMapGraph(graphContainer, lastSitemap, {
      variant: "sidebar",
      doc,
      onTravel: (room) => handleTravel(room, "sidebar"),
    });

    const statusLine = doc.createElement("p");
    statusLine.className = "dialog-error sitemap-status";
    sidebarStatusEl = statusLine;

    targetEl.replaceChildren(header, graphContainer, statusLine);
  }

  if (closeBtnEl) {
    closeBtnEl.addEventListener("click", () => closeModal());
  }

  if (dialogEl) {
    dialogEl.addEventListener("close", () => {
      dialogEl.returnValue = "";
    });
  }

  return {
    openModal,
    closeModal,
    renderModal,
    updateModalIfOpen,
    renderSidebar,
    getTheme: () => lastTheme,
    getSitemap: () => lastSitemap,
  };
}
