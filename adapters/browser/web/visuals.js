/**
 * Procedural Room Backdrop Synthesizer & Scalable Vector Clipart Engine (Wave A)
 *
 * Pure Canvas 2D renderer supporting both 1990s Sierra SCI/VGA aesthetics and
 * worn-down early-90s LA Street-Noir (sodium vapor, wet asphalt, tungsten)
 * for any user-authored #lang lsl room or entity without external image APIs.
 */

export const ROOM_MOTIFS = Object.freeze([
  "alley",
  "bar",
  "vip",
  "diner",
  "office",
  "street",
  "archive",
  "studio",
  "shop",
  "lobby",
  "clinic",
  "frontier",
  "river",
  "prairie",
  "fort",
  "mountain",
  "valley",
  "detective",
  "paris",
  "tokyo",
  "cairo",
  "oslo",
  "generic",
]);

export const PROP_ICONS = Object.freeze([
  "person",
  "drink",
  "document",
  "post",
  "wiki",
  "badge",
  "key",
  "computer",
  "phone",
  "briefcase",
  "book",
  "map",
  "lamp",
  "desk",
  "door",
  "sign",
  "coin",
  "camera",
  "vinyl",
  "crate",
  "generic",
]);

const MOTIF_ALIASES = Object.freeze({
  alley: ["alley", "dumpster", "brick", "loading", "fire-escape", "courtyard"],
  bar: ["bar", "pub", "tavern", "lounge", "saloon", "lefty", "speakeasy", "taproom"],
  vip: ["vip", "penthouse", "velvet", "upstairs", "balcony", "skyline", "club"],
  diner: ["diner", "cafe", "coffee", "kitchen", "restaurant", "booth", "counter", "bakery"],
  office: ["office", "desk", "cubicle", "bureau", "boardroom", "hq", "admin", "precinct"],
  street: ["street", "boulevard", "blvd", "sidewalk", "crosswalk", "corner", "highway", "road", "motel"],
  archive: ["archive", "library", "wiki", "drafts", "vault", "records", "docs", "museum"],
  studio: ["studio", "stage", "lab", "workshop", "darkroom", "cv", "garage"],
  shop: ["shop", "store", "market", "boutique", "pawn", "bodega", "kiosk", "pharmacy"],
  lobby: ["lobby", "atrium", "foyer", "reception", "station", "terminal", "hall"],
  clinic: ["clinic", "hospital", "medbay", "ward", "infirmary", "dental"],
  frontier: ["frontier", "independence", "outpost", "wagon", "missouri", "trail"],
  river: ["river", "kansas", "ferry", "ford", "crossing", "creek"],
  prairie: ["prairie", "chimney", "plains", "platte", "buffalo"],
  fort: ["fort", "laramie", "palisade", "stockade", "barracks"],
  mountain: ["mountain", "pass", "divide", "rockies", "cairn", "summit"],
  valley: ["valley", "willamette", "oregon", "homestead", "meadow"],
  detective: ["detective", "hq", "gumshoe", "bureau", "acme", "precinct"],
  paris: ["paris", "seine", "eiffel", "bistro", "montmartre"],
  tokyo: ["tokyo", "shinjuku", "shinkansen", "ramen", "fuji"],
  cairo: ["cairo", "nile", "giza", "pyramid", "bazaar", "sphinx"],
  oslo: ["oslo", "fjord", "oslofjord", "viking", "opera", "norway"],
});

const ICON_KEYWORDS = Object.freeze([
  ["person", ["guest", "bartender", "owner", "author", "reader", "patron", "contact", "person", "clerk", "detective", "doctor", "nurse", "bouncer", "manager", "user", "agent", "lefty"]],
  ["drink", ["drink", "cocktail", "bourbon", "whiskey", "gin", "beer", "coffee", "espresso", "soda", "bottle", "glass", "mug", "martini", "tab"]],
  ["post", ["post", "article", "blog", "newsletter", "announcement", "memo"]],
  ["wiki", ["wiki", "wikipage", "encyclopedia", "knowledge", "faq"]],
  ["badge", ["badge", "card", "id", "pass", "token", "permit", "credential", "license", "ticket"]],
  ["key", ["key", "keycard", "fob", "lockpick", "passkey"]],
  ["computer", ["computer", "terminal", "laptop", "server", "monitor", "kiosk", "screen", "pc", "tty"]],
  ["phone", ["phone", "payphone", "pager", "handset", "intercom", "radio"]],
  ["briefcase", ["briefcase", "portfolio", "experience", "resume", "cv", "bag", "satchel", "suitcase"]],
  ["book", ["book", "manual", "ledger", "notebook", "diary", "journal", "catalog", "rolodex"]],
  ["map", ["map", "sitemap", "directory", "blueprint", "chart", "atlas"]],
  ["lamp", ["lamp", "neon", "light", "lantern", "chandelier", "beacon"]],
  ["desk", ["desk", "table", "counter", "booth", "workbench", "stool", "chair"]],
  ["door", ["door", "gate", "hatch", "portal", "exit", "stairs", "elevator"]],
  ["sign", ["sign", "placard", "poster", "board", "notice", "billboard", "menu"]],
  ["coin", ["coin", "cash", "tip", "bill", "wallet", "register", "safe", "receipt"]],
  ["camera", ["camera", "lens", "projector", "film", "vhs", "tape"]],
  ["vinyl", ["vinyl", "record", "cassette", "synth", "jukebox", "speaker", "boombox"]],
  ["crate", ["crate", "box", "dumpster", "trash", "bin", "locker", "cabinet", "package"]],
  ["document", ["document", "page", "webpage", "file", "form", "contract", "paper", "letter", "note"]],
]);

function readCtxProp(ctx, prop) {
  if (!ctx || typeof ctx !== "object") {
    return undefined;
  }
  try {
    return ctx[prop];
  } catch {
    return undefined;
  }
}

function setCtxProp(ctx, prop, value) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx)) {
    return;
  }
  if (!Object.isExtensible(ctx) && !(prop in ctx)) {
    return;
  }
  try {
    const desc = Object.getOwnPropertyDescriptor(ctx, prop);
    if (desc && !desc.set && !desc.writable) {
      return;
    }
    ctx[prop] = value;
  } catch {
    // Ignore host-guarded properties on mock canvases
  }
}

function callCtxMethod(ctx, method, ...args) {
  const fn = readCtxProp(ctx, method);
  if (typeof fn === "function") {
    return fn.apply(ctx, args);
  }
  return undefined;
}

function hashSeed(input) {
  const str = String(input || "lsl");
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function isSafeBackdropUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  if (trimmed.startsWith("//")) {
    return false;
  }
  if (/^\.\/assets\/[a-zA-Z0-9._/-]+$/.test(trimmed)) {
    return !trimmed.includes("..");
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function inferRoomMotif(roomOrScene) {
  const room =
    roomOrScene && typeof roomOrScene === "object"
      ? roomOrScene.room && typeof roomOrScene.room === "object"
        ? roomOrScene.room
        : roomOrScene
      : {};

  const explicitCandidates = [
    room?.motif,
    room?.backdrop,
    room?.properties?.motif,
  ];

  for (const raw of explicitCandidates) {
    if (typeof raw !== "string") {
      continue;
    }
    const clean = raw.trim().toLowerCase().replace(/^motif:/, "").replace(/\.svg$/i, "");
    if (ROOM_MOTIFS.includes(clean)) {
      return clean;
    }
  }

  const text = [
    typeof roomOrScene === "string" ? roomOrScene : "",
    room?.id || "",
    room?.name || "",
    room?.route || "",
    room?.description || "",
  ]
    .join(" ")
    .toLowerCase();

  for (const [motif, words] of Object.entries(MOTIF_ALIASES)) {
    if (words.some((w) => text.includes(w))) {
      return motif;
    }
  }
  return "generic";
}

export function inferPropIcon(thing) {
  if (!thing || typeof thing !== "object") {
    return "generic";
  }
  const explicitRaw =
    thing?.properties?.icon ?? thing?.props?.icon ?? thing?.icon ?? "";
  const explicit =
    typeof explicitRaw === "string" ? explicitRaw.trim().toLowerCase() : "";
  if (explicit && PROP_ICONS.includes(explicit)) {
    return explicit;
  }
  const spriteRaw =
    thing?.sprite ?? thing?.props?.sprite ?? thing?.properties?.sprite ?? "";
  const spriteKey =
    typeof spriteRaw === "string" ? spriteRaw.trim().toLowerCase() : "";
  if (spriteKey === "memo" || spriteKey === "document") {
    return "document";
  }

  const hay = `${thing.kind || ""} ${thing.id || ""} ${thing.name || ""}`.toLowerCase();
  const tokens = new Set(hay.split(/[^a-z0-9]+/).filter(Boolean));
  for (const [iconKey, words] of ICON_KEYWORDS) {
    if (words.some((w) => tokens.has(w) || (w.length >= 4 && hay.includes(w)))) {
      return iconKey;
    }
  }
  return "generic";
}

function resolveMotifPalette(motif, graphicsStyle) {
  const noir = graphicsStyle === "noir";
  const presets = {
    alley: {
      skyTop: noir ? "#090b0f" : "#10162c",
      skyBot: noir ? "#1b1c1f" : "#222949",
      wall: noir ? "#1a1716" : "#2a2029",
      floor: noir ? "#0d0f12" : "#1a1e2e",
      trim: noir ? "#3f372e" : "#49547d",
      neon: noir ? "#ff9f43" : "#ff5f7e",
      glow: noir ? "#f6b93b" : "#7dd3fc",
    },
    bar: {
      skyTop: noir ? "#0c0a09" : "#160f24",
      skyBot: noir ? "#241913" : "#2e1a36",
      wall: noir ? "#231914" : "#3a222d",
      floor: noir ? "#120f0e" : "#1d1424",
      trim: noir ? "#7c4d2b" : "#8b5e3c",
      neon: noir ? "#ffb142" : "#ffbe55",
      glow: noir ? "#e67e22" : "#ff6b7a",
    },
    diner: {
      skyTop: noir ? "#0a0e12" : "#132238",
      skyBot: noir ? "#1b2429" : "#283e5e",
      wall: noir ? "#26231e" : "#2e4159",
      floor: noir ? "#131618" : "#1d2738",
      trim: noir ? "#c0843c" : "#6ee7b7",
      neon: noir ? "#ff9f43" : "#ff6b7a",
      glow: noir ? "#f8c291" : "#ffd447",
    },
    office: {
      skyTop: noir ? "#0b0f13" : "#111b2e",
      skyBot: noir ? "#1a242c" : "#1f3250",
      wall: noir ? "#222526" : "#29354d",
      floor: noir ? "#101315" : "#182032",
      trim: noir ? "#596369" : "#64748b",
      neon: noir ? "#e58e26" : "#7dd3fc",
      glow: noir ? "#f8c291" : "#f4efe4",
    },
    street: {
      skyTop: noir ? "#07090d" : "#0e1529",
      skyBot: noir ? "#1c1d21" : "#1f2a4a",
      wall: noir ? "#17181b" : "#22273c",
      floor: noir ? "#0b0d10" : "#141826",
      trim: noir ? "#464a52" : "#4b557a",
      neon: noir ? "#ff9f43" : "#ff6b7a",
      glow: noir ? "#f6b93b" : "#7dd3fc",
    },
    archive: {
      skyTop: noir ? "#0d0c09" : "#171628",
      skyBot: noir ? "#211d15" : "#282644",
      wall: noir ? "#262018" : "#302b47",
      floor: noir ? "#13100c" : "#1b182c",
      trim: noir ? "#786245" : "#806b4f",
      neon: noir ? "#f6b93b" : "#ffbe55",
      glow: noir ? "#e58e26" : "#7dd3fc",
    },
    clinic: {
      skyTop: noir ? "#091012" : "#10232b",
      skyBot: noir ? "#162428" : "#1b3a47",
      wall: noir ? "#1e2a2d" : "#24424d",
      floor: noir ? "#0f1618" : "#15252d",
      trim: noir ? "#567075" : "#6ee7b7",
      neon: noir ? "#78e08f" : "#6ee7b7",
      glow: noir ? "#f8c291" : "#7dd3fc",
    },
    frontier: {
      skyTop: noir ? "#110d09" : "#2e1f1c",
      skyBot: noir ? "#2c1d13" : "#7b4931",
      wall: noir ? "#241912" : "#5a3c29",
      floor: noir ? "#17110c" : "#3b2819",
      trim: noir ? "#9a6c3a" : "#c89b62",
      neon: noir ? "#ffb142" : "#ffd479",
      glow: noir ? "#f8c291" : "#ffeaa7",
    },
    river: {
      skyTop: noir ? "#080f14" : "#16304d",
      skyBot: noir ? "#16252f" : "#2d5d7b",
      wall: noir ? "#1a282e" : "#2e5246",
      floor: noir ? "#0c1e29" : "#1d4e6b",
      trim: noir ? "#4b7b8f" : "#7dd3fc",
      neon: noir ? "#72defc" : "#7dd3fc",
      glow: noir ? "#ffbe5e" : "#e0f2fe",
    },
    prairie: {
      skyTop: noir ? "#120d0a" : "#243b55",
      skyBot: noir ? "#2d2015" : "#c77d46",
      wall: noir ? "#261d14" : "#805a36",
      floor: noir ? "#16120c" : "#5e5028",
      trim: noir ? "#8b7346" : "#d9b36c",
      neon: noir ? "#ffbe5e" : "#ffe082",
      glow: noir ? "#f8c291" : "#fff3cd",
    },
    fort: {
      skyTop: noir ? "#0d0c10" : "#1f2a44",
      skyBot: noir ? "#231e19" : "#6b4f3a",
      wall: noir ? "#292018" : "#523a28",
      floor: noir ? "#14100c" : "#33261a",
      trim: noir ? "#8a6845" : "#b88a58",
      neon: noir ? "#ffb142" : "#fcd34d",
      glow: noir ? "#72defc" : "#fde68a",
    },
    mountain: {
      skyTop: noir ? "#070b12" : "#10203a",
      skyBot: noir ? "#1b2638" : "#3a5b82",
      wall: noir ? "#1e2733" : "#3b4c63",
      floor: noir ? "#10141c" : "#24303e",
      trim: noir ? "#7a90a8" : "#cbd5e1",
      neon: noir ? "#72defc" : "#e2e8f0",
      glow: noir ? "#ffbe5e" : "#bae6fd",
    },
    valley: {
      skyTop: noir ? "#0a1014" : "#1d4e6b",
      skyBot: noir ? "#18261f" : "#599878",
      wall: noir ? "#19291d" : "#2e5e3d",
      floor: noir ? "#111c14" : "#285032",
      trim: noir ? "#5b8c64" : "#86efac",
      neon: noir ? "#78e08f" : "#bef264",
      glow: noir ? "#ffbe5e" : "#fef08a",
    },
    detective: {
      skyTop: noir ? "#06090e" : "#111726",
      skyBot: noir ? "#161f29" : "#222d42",
      wall: noir ? "#1c2229" : "#2b354a",
      floor: noir ? "#0c1015" : "#161c28",
      trim: noir ? "#5c7080" : "#64748b",
      neon: noir ? "#ffbe5e" : "#fcd34d",
      glow: noir ? "#72defc" : "#7dd3fc",
    },
    paris: {
      skyTop: noir ? "#090b12" : "#161e3d",
      skyBot: noir ? "#221d2b" : "#4b3869",
      wall: noir ? "#1f1d26" : "#312c47",
      floor: noir ? "#0e1016" : "#1b1d2e",
      trim: noir ? "#8c7258" : "#c4a484",
      neon: noir ? "#ffbe5e" : "#fda4af",
      glow: noir ? "#72defc" : "#fde68a",
    },
    tokyo: {
      skyTop: noir ? "#05070d" : "#0b1026",
      skyBot: noir ? "#18142b" : "#26184a",
      wall: noir ? "#121520" : "#1a1c36",
      floor: noir ? "#080a12" : "#101224",
      trim: noir ? "#3b5875" : "#38bdf8",
      neon: noir ? "#ff7675" : "#f472b6",
      glow: noir ? "#72defc" : "#22d3ee",
    },
    cairo: {
      skyTop: noir ? "#0b0912" : "#1d1838",
      skyBot: noir ? "#291c12" : "#a1582c",
      wall: noir ? "#261b12" : "#6b4728",
      floor: noir ? "#17110b" : "#47321d",
      trim: noir ? "#997344" : "#d9a05b",
      neon: noir ? "#ffbe5e" : "#fde047",
      glow: noir ? "#f8c291" : "#fef08a",
    },
    oslo: {
      skyTop: noir ? "#050a12" : "#0c1f36",
      skyBot: noir ? "#132233" : "#234a6e",
      wall: noir ? "#172430" : "#26445c",
      floor: noir ? "#081420" : "#12324d",
      trim: noir ? "#6ea6c4" : "#93c5fd",
      neon: noir ? "#72defc" : "#e0f2fe",
      glow: noir ? "#ffbe5e" : "#bae6fd",
    },
  };
  return presets[motif] || presets.street;
}

export function buildProceduralRoomConfig(roomOrScene, manifest = null, explicitBackdrop = null) {
  const room =
    roomOrScene && typeof roomOrScene === "object"
      ? roomOrScene.room && typeof roomOrScene.room === "object"
        ? roomOrScene.room
        : roomOrScene
      : {};
  const id = typeof room.id === "string" && room.id.trim()
    ? room.id.trim()
    : typeof roomOrScene === "string" && roomOrScene.trim()
      ? roomOrScene.trim()
      : "custom-room";
  const motif = inferRoomMotif(roomOrScene);
  const rawBackdrop =
    typeof explicitBackdrop === "string" && explicitBackdrop.trim()
      ? explicitBackdrop.trim()
      : typeof room.backdrop === "string"
        ? room.backdrop.trim()
        : "";
  const customBackdropUrl = isSafeBackdropUrl(rawBackdrop) && rawBackdrop.startsWith("https://")
    ? rawBackdrop
    : null;

  const effectMap = {
    alley: "rain",
    street: "rain",
    bar: "neon-bar",
    diner: "neon-bar",
    vip: "vip-shimmer",
    shop: "neon-bar",
    office: "paper-motes",
    archive: "paper-motes",
    studio: "network-pulse",
    lobby: "network-pulse",
    clinic: "paper-motes",
    frontier: "paper-motes",
    river: "rain",
    prairie: "paper-motes",
    fort: "paper-motes",
    mountain: "paper-motes",
    valley: "paper-motes",
    detective: "paper-motes",
    paris: "neon-bar",
    tokyo: "rain",
    cairo: "vip-shimmer",
    oslo: "network-pulse",
    generic: "paper-motes",
  };
  const noirEffectMap = {
    alley: "noir-rain",
    street: "noir-rain",
    bar: "noir-lounge",
    diner: "noir-lounge",
    vip: "noir-penthouse",
    shop: "noir-lounge",
    office: "noir-editorial",
    archive: "noir-editorial",
    studio: "noir-atrium",
    lobby: "noir-atrium",
    clinic: "noir-editorial",
    frontier: "noir-editorial",
    river: "noir-rain",
    prairie: "noir-editorial",
    fort: "noir-editorial",
    mountain: "noir-penthouse",
    valley: "noir-penthouse",
    detective: "noir-editorial",
    paris: "noir-lounge",
    tokyo: "noir-rain",
    cairo: "noir-penthouse",
    oslo: "noir-atrium",
    generic: "noir-rain",
  };

  const baseSci = resolveMotifPalette(motif, "sci");
  const svgFallback =
    (manifest?.defaultRoom ? manifest?.rooms?.[manifest.defaultRoom]?.svgFallback : null) ||
    "./assets/alley.svg";

  return {
    id,
    name: room.name || id,
    route: room.route || "/",
    motif,
    procedural: true,
    customBackdropUrl,
    plate: customBackdropUrl ? { png: customBackdropUrl, webp: customBackdropUrl } : {},
    svgFallback,
    effect: effectMap[motif] || "paper-motes",
    styles: {
      sci: {
        plate: customBackdropUrl ? { png: customBackdropUrl, webp: customBackdropUrl } : {},
        foreground: null,
        effect: effectMap[motif] || "paper-motes",
      },
      noir: {
        plate: customBackdropUrl ? { png: customBackdropUrl, webp: customBackdropUrl } : {},
        foreground: null,
        effect: noirEffectMap[motif] || "noir-rain",
      },
    },
    palette: {
      ambient: baseSci.skyTop,
      accent: baseSci.neon,
      floorShadow: "#05070e",
    },
    spawn: { x: 50, y: 82 },
    walkBounds: { minY: 66, maxY: 92, minScale: 0.78, maxScale: 1.1 },
    walkPolygon: [
      [10, 68],
      [90, 68],
      [95, 92],
      [5, 92],
    ],
  };
}

export function renderProceduralBackdrop(
  ctx,
  width = 1280,
  height = 720,
  room = {},
  graphicsStyle = "sci",
  nowMs = 0,
  reducedMotion = false,
) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx)) {
    return;
  }
  const safeW = Number(width) > 0 ? Number(width) : 1280;
  const safeH = Number(height) > 0 ? Number(height) : 720;
  const motif = inferRoomMotif(room);
  const pal = resolveMotifPalette(motif, graphicsStyle);
  const noir = graphicsStyle === "noir";
  const seed = hashSeed(`${room?.id || ""}:${room?.name || ""}:${motif}`);
  const horizonY = safeH * 0.64;

  callCtxMethod(ctx, "save");

  // Sky / upper interior background
  const createLinearGrad = readCtxProp(ctx, "createLinearGradient");
  if (typeof createLinearGrad === "function") {
    const grad = createLinearGrad.call(ctx, 0, 0, 0, horizonY);
    grad.addColorStop?.(0, pal.skyTop);
    grad.addColorStop?.(1, pal.skyBot);
    setCtxProp(ctx, "fillStyle", grad);
  } else {
    setCtxProp(ctx, "fillStyle", pal.skyBot);
  }
  callCtxMethod(ctx, "fillRect", 0, 0, safeW, horizonY);

  // Back wall / cityscape silhouette
  setCtxProp(ctx, "fillStyle", pal.wall);
  callCtxMethod(ctx, "fillRect", 0, safeH * 0.12, safeW, horizonY - safeH * 0.12);

  // Architectural rhythm: windows, brick pillars, or blinds
  const panelCount = 6;
  const panelW = safeW / panelCount;
  for (let i = 0; i < panelCount; i += 1) {
    const px = i * panelW + 24;
    const pw = panelW - 48;
    const islit = ((seed >> (i % 8)) & 1) === 1;

    setCtxProp(ctx, "fillStyle", noir ? "rgba(8, 10, 14, 0.55)" : "rgba(12, 16, 32, 0.45)");
    callCtxMethod(ctx, "fillRect", px, safeH * 0.18, pw, safeH * 0.34);

    if (islit) {
      setCtxProp(ctx, "fillStyle", noir ? "rgba(255, 177, 66, 0.18)" : "rgba(125, 211, 252, 0.22)");
      callCtxMethod(ctx, "fillRect", px + 8, safeH * 0.2, pw - 16, safeH * 0.26);
    }

    // Venetian blind slats in noir or office/alley interiors
    if (noir || motif === "office" || motif === "clinic") {
      setCtxProp(ctx, "fillStyle", "rgba(5, 7, 10, 0.42)");
      for (let slat = 0; slat < 6; slat += 1) {
        callCtxMethod(ctx, "fillRect", px + 8, safeH * (0.21 + slat * 0.042), pw - 16, 4);
      }
    }
  }

  // Perspective floor
  if (typeof createLinearGrad === "function") {
    const floorGrad = createLinearGrad.call(ctx, 0, horizonY, 0, safeH);
    floorGrad.addColorStop?.(0, pal.floor);
    floorGrad.addColorStop?.(1, noir ? "#050608" : "#0b0d17");
    setCtxProp(ctx, "fillStyle", floorGrad);
  } else {
    setCtxProp(ctx, "fillStyle", pal.floor);
  }
  callCtxMethod(ctx, "fillRect", 0, horizonY, safeW, safeH - horizonY);

  // Floor horizon trim + perspective lines
  setCtxProp(ctx, "strokeStyle", pal.trim);
  setCtxProp(ctx, "lineWidth", 2);
  callCtxMethod(ctx, "beginPath");
  callCtxMethod(ctx, "moveTo", 0, horizonY);
  callCtxMethod(ctx, "lineTo", safeW, horizonY);
  for (let i = 1; i < 8; i += 1) {
    const topX = (i / 8) * safeW;
    const botX = safeW * 0.5 + (topX - safeW * 0.5) * 1.65;
    callCtxMethod(ctx, "moveTo", topX, horizonY);
    callCtxMethod(ctx, "lineTo", botX, safeH);
  }
  callCtxMethod(ctx, "stroke");

  // Neon sign / room placard in upper wall
  const pulse = reducedMotion ? 1 : 0.86 + 0.14 * Math.sin((Number(nowMs) || 0) / 520);
  const signW = Math.min(440, safeW * 0.36);
  const signH = 54;
  const signX = (safeW - signW) * 0.5;
  const signY = safeH * 0.14;

  setCtxProp(ctx, "fillStyle", "rgba(7, 9, 14, 0.85)");
  callCtxMethod(ctx, "fillRect", signX, signY, signW, signH);
  setCtxProp(ctx, "strokeStyle", pal.neon);
  setCtxProp(ctx, "lineWidth", 3);
  callCtxMethod(ctx, "strokeRect", signX, signY, signW, signH);

  // Wet pavement reflection streak underneath sign in noir mode
  if (noir) {
    setCtxProp(ctx, "fillStyle", `rgba(255, 165, 68, ${(0.12 * pulse).toFixed(2)})`);
    callCtxMethod(ctx, "fillRect", safeW * 0.34, horizonY + 12, safeW * 0.32, safeH * 0.24);
  }

  // Destination & educational room silhouettes (Oregon Trail & World Chase)
  renderProceduralLandmark(ctx, motif, safeW, horizonY, pal);

  // Label text on sign
  const signText = String(room?.name || room?.route || motif).slice(0, 30).toUpperCase();
  setCtxProp(ctx, "fillStyle", pal.neon);
  setCtxProp(ctx, "font", "bold 20px monospace");
  setCtxProp(ctx, "textAlign", "center");
  setCtxProp(ctx, "textBaseline", "middle");
  callCtxMethod(ctx, "fillText", signText, safeW * 0.5, signY + signH * 0.5);

  callCtxMethod(ctx, "restore");
}

function renderProceduralLandmark(ctx, motif, safeW, horizonY, pal) {
  if (motif === "frontier") {
    // Timber storehouse & prairie schooner wagon cover silhouette
    setCtxProp(ctx, "fillStyle", "#2c1c12");
    callCtxMethod(ctx, "fillRect", safeW * 0.08, horizonY - 120, 150, 120);
    setCtxProp(ctx, "fillStyle", "#ece4d0");
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", safeW * 0.78, horizonY - 46, 52, Math.PI, 0);
    callCtxMethod(ctx, "fill");
    setCtxProp(ctx, "fillStyle", "#5c3a21");
    callCtxMethod(ctx, "fillRect", safeW * 0.78 - 56, horizonY - 48, 112, 24);
    setCtxProp(ctx, "strokeStyle", pal.trim);
    setCtxProp(ctx, "lineWidth", 3);
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", safeW * 0.78 - 34, horizonY - 14, 16, 0, Math.PI * 2);
    callCtxMethod(ctx, "arc", safeW * 0.78 + 34, horizonY - 14, 16, 0, Math.PI * 2);
    callCtxMethod(ctx, "stroke");
  } else if (motif === "river") {
    setCtxProp(ctx, "fillStyle", "rgba(56, 189, 248, 0.24)");
    callCtxMethod(ctx, "fillRect", 0, horizonY + 14, safeW, 56);
    setCtxProp(ctx, "fillStyle", pal.trim);
    callCtxMethod(ctx, "fillRect", safeW * 0.42, horizonY + 26, 140, 18);
  } else if (motif === "prairie") {
    // Chimney Rock spire silhouette
    setCtxProp(ctx, "fillStyle", pal.wall);
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", safeW * 0.7, horizonY);
    callCtxMethod(ctx, "lineTo", safeW * 0.76, horizonY - 68);
    callCtxMethod(ctx, "lineTo", safeW * 0.78, horizonY - 178);
    callCtxMethod(ctx, "lineTo", safeW * 0.805, horizonY - 178);
    callCtxMethod(ctx, "lineTo", safeW * 0.83, horizonY - 68);
    callCtxMethod(ctx, "lineTo", safeW * 0.89, horizonY);
    callCtxMethod(ctx, "closePath");
    callCtxMethod(ctx, "fill");
  } else if (motif === "fort") {
    // Timber palisade posts
    setCtxProp(ctx, "fillStyle", "#3d291a");
    for (let x = 80; x < safeW - 80; x += 42) {
      callCtxMethod(ctx, "fillRect", x, horizonY - 96, 18, 96);
    }
  } else if (motif === "mountain") {
    // Rocky Mountain peaks with snow caps
    setCtxProp(ctx, "fillStyle", pal.wall);
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", safeW * 0.08, horizonY);
    callCtxMethod(ctx, "lineTo", safeW * 0.26, horizonY - 180);
    callCtxMethod(ctx, "lineTo", safeW * 0.44, horizonY - 40);
    callCtxMethod(ctx, "lineTo", safeW * 0.68, horizonY - 210);
    callCtxMethod(ctx, "lineTo", safeW * 0.92, horizonY);
    callCtxMethod(ctx, "closePath");
    callCtxMethod(ctx, "fill");
    setCtxProp(ctx, "fillStyle", "rgba(241, 245, 249, 0.5)");
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", safeW * 0.63, horizonY - 155);
    callCtxMethod(ctx, "lineTo", safeW * 0.68, horizonY - 210);
    callCtxMethod(ctx, "lineTo", safeW * 0.74, horizonY - 155);
    callCtxMethod(ctx, "closePath");
    callCtxMethod(ctx, "fill");
  } else if (motif === "valley") {
    setCtxProp(ctx, "fillStyle", "rgba(134, 239, 172, 0.2)");
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", safeW * 0.25, horizonY + 20, 220, Math.PI, 0);
    callCtxMethod(ctx, "arc", safeW * 0.74, horizonY + 20, 240, Math.PI, 0);
    callCtxMethod(ctx, "fill");
  } else if (motif === "paris") {
    // Eiffel Tower lattice silhouette
    setCtxProp(ctx, "strokeStyle", pal.neon);
    setCtxProp(ctx, "lineWidth", 3);
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", safeW * 0.74, horizonY);
    callCtxMethod(ctx, "lineTo", safeW * 0.8, horizonY - 220);
    callCtxMethod(ctx, "lineTo", safeW * 0.86, horizonY);
    callCtxMethod(ctx, "moveTo", safeW * 0.76, horizonY - 76);
    callCtxMethod(ctx, "lineTo", safeW * 0.84, horizonY - 76);
    callCtxMethod(ctx, "stroke");
  } else if (motif === "tokyo") {
    // Vertical glowing neon signs
    for (let i = 0; i < 4; i += 1) {
      setCtxProp(ctx, "fillStyle", i % 2 === 0 ? pal.neon : pal.glow);
      callCtxMethod(ctx, "fillRect", safeW * (0.12 + i * 0.24), horizonY - 170, 22, 110);
    }
  } else if (motif === "cairo") {
    // Great Pyramids of Giza + crescent moon
    setCtxProp(ctx, "fillStyle", "rgba(217, 160, 91, 0.55)");
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", safeW * 0.58, horizonY);
    callCtxMethod(ctx, "lineTo", safeW * 0.72, horizonY - 165);
    callCtxMethod(ctx, "lineTo", safeW * 0.86, horizonY);
    callCtxMethod(ctx, "closePath");
    callCtxMethod(ctx, "fill");
    setCtxProp(ctx, "fillStyle", pal.neon);
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", safeW * 0.18, horizonY - 190, 18, 0, Math.PI * 2);
    callCtxMethod(ctx, "fill");
  } else if (motif === "oslo") {
    // Sloping white marble Oslo Opera House beside Oslofjord water
    setCtxProp(ctx, "fillStyle", "rgba(224, 242, 254, 0.42)");
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", safeW * 0.58, horizonY);
    callCtxMethod(ctx, "lineTo", safeW * 0.72, horizonY - 82);
    callCtxMethod(ctx, "lineTo", safeW * 0.9, horizonY - 82);
    callCtxMethod(ctx, "lineTo", safeW * 0.94, horizonY);
    callCtxMethod(ctx, "closePath");
    callCtxMethod(ctx, "fill");
    setCtxProp(ctx, "fillStyle", "rgba(114, 222, 252, 0.16)");
    callCtxMethod(ctx, "fillRect", 0, horizonY + 8, safeW, 44);
  } else if (motif === "detective") {
    // Gumshoe evidence board
    setCtxProp(ctx, "fillStyle", "rgba(180, 130, 80, 0.45)");
    callCtxMethod(ctx, "fillRect", safeW * 0.7, horizonY - 145, 160, 92);
  }
}

export function renderPropClipart(
  ctx,
  iconKey = "generic",
  cx = 0,
  cy = 0,
  scale = 1,
  graphicsStyle = "sci",
  label = "",
) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx)) {
    return;
  }
  const safeScale = Number(scale) > 0 ? Number(scale) : 1;
  const noir = graphicsStyle === "noir";
  const primary = noir ? "#f5b041" : "#ffbe55";
  const secondary = noir ? "#78b8d6" : "#7dd3fc";
  const ink = "#101420";
  const size = 24 * safeScale;

  callCtxMethod(ctx, "save");

  // Ground shadow
  setCtxProp(ctx, "fillStyle", "rgba(4, 6, 12, 0.45)");
  callCtxMethod(ctx, "beginPath");
  callCtxMethod(ctx, "arc", cx, cy + size * 0.62, size * 0.52, 0, Math.PI * 2);
  callCtxMethod(ctx, "fill");

  // Clipart medallion backing
  setCtxProp(ctx, "fillStyle", noir ? "rgba(14, 20, 28, 0.86)" : "rgba(18, 22, 42, 0.88)");
  setCtxProp(ctx, "strokeStyle", secondary);
  setCtxProp(ctx, "lineWidth", Math.max(1.5, 2 * safeScale));
  callCtxMethod(ctx, "beginPath");
  callCtxMethod(ctx, "arc", cx, cy, size * 0.68, 0, Math.PI * 2);
  callCtxMethod(ctx, "fill");
  callCtxMethod(ctx, "stroke");

  // Inner vector glyph shape per iconKey
  setCtxProp(ctx, "fillStyle", primary);
  setCtxProp(ctx, "strokeStyle", ink);
  setCtxProp(ctx, "lineWidth", 1.2);

  switch (iconKey) {
    case "person":
      callCtxMethod(ctx, "beginPath");
      callCtxMethod(ctx, "arc", cx, cy - size * 0.2, size * 0.16, 0, Math.PI * 2);
      callCtxMethod(ctx, "fill");
      callCtxMethod(ctx, "fillRect", cx - size * 0.22, cy - size * 0.02, size * 0.44, size * 0.36);
      break;
    case "drink":
      callCtxMethod(ctx, "beginPath");
      callCtxMethod(ctx, "moveTo", cx - size * 0.26, cy - size * 0.26);
      callCtxMethod(ctx, "lineTo", cx + size * 0.26, cy - size * 0.26);
      callCtxMethod(ctx, "lineTo", cx, cy + size * 0.08);
      callCtxMethod(ctx, "closePath");
      callCtxMethod(ctx, "fill");
      callCtxMethod(ctx, "fillRect", cx - size * 0.04, cy + size * 0.08, size * 0.08, size * 0.24);
      callCtxMethod(ctx, "fillRect", cx - size * 0.2, cy + size * 0.3, size * 0.4, size * 0.06);
      break;
    case "computer":
      callCtxMethod(ctx, "fillRect", cx - size * 0.3, cy - size * 0.26, size * 0.6, size * 0.38);
      setCtxProp(ctx, "fillStyle", secondary);
      callCtxMethod(ctx, "fillRect", cx - size * 0.22, cy - size * 0.18, size * 0.44, size * 0.22);
      setCtxProp(ctx, "fillStyle", primary);
      callCtxMethod(ctx, "fillRect", cx - size * 0.2, cy + size * 0.18, size * 0.4, size * 0.1);
      break;
    case "key":
      callCtxMethod(ctx, "beginPath");
      callCtxMethod(ctx, "arc", cx - size * 0.14, cy, size * 0.14, 0, Math.PI * 2);
      callCtxMethod(ctx, "fill");
      callCtxMethod(ctx, "fillRect", cx - size * 0.02, cy - size * 0.05, size * 0.34, size * 0.1);
      callCtxMethod(ctx, "fillRect", cx + size * 0.2, cy + size * 0.05, size * 0.08, size * 0.1);
      break;
    case "phone":
      callCtxMethod(ctx, "fillRect", cx - size * 0.18, cy - size * 0.3, size * 0.36, size * 0.6);
      setCtxProp(ctx, "fillStyle", secondary);
      callCtxMethod(ctx, "fillRect", cx - size * 0.11, cy - size * 0.2, size * 0.22, size * 0.26);
      break;
    case "document":
    case "post":
    case "wiki":
    case "book":
      callCtxMethod(ctx, "fillRect", cx - size * 0.22, cy - size * 0.28, size * 0.44, size * 0.56);
      setCtxProp(ctx, "fillStyle", ink);
      callCtxMethod(ctx, "fillRect", cx - size * 0.14, cy - size * 0.14, size * 0.28, size * 0.06);
      callCtxMethod(ctx, "fillRect", cx - size * 0.14, cy, size * 0.28, size * 0.06);
      callCtxMethod(ctx, "fillRect", cx - size * 0.14, cy + size * 0.14, size * 0.2, size * 0.06);
      break;
    case "badge":
    case "map":
    case "sign":
    case "briefcase":
      callCtxMethod(ctx, "fillRect", cx - size * 0.28, cy - size * 0.2, size * 0.56, size * 0.4);
      setCtxProp(ctx, "fillStyle", secondary);
      callCtxMethod(ctx, "fillRect", cx - size * 0.2, cy - size * 0.1, size * 0.4, size * 0.12);
      break;
    case "vinyl":
    case "coin":
    case "lamp":
    case "camera":
      callCtxMethod(ctx, "beginPath");
      callCtxMethod(ctx, "arc", cx, cy, size * 0.28, 0, Math.PI * 2);
      callCtxMethod(ctx, "fill");
      setCtxProp(ctx, "fillStyle", ink);
      callCtxMethod(ctx, "beginPath");
      callCtxMethod(ctx, "arc", cx, cy, size * 0.09, 0, Math.PI * 2);
      callCtxMethod(ctx, "fill");
      break;
    case "crate":
    case "desk":
    case "door":
    default:
      callCtxMethod(ctx, "fillRect", cx - size * 0.24, cy - size * 0.24, size * 0.48, size * 0.48);
      setCtxProp(ctx, "fillStyle", secondary);
      callCtxMethod(ctx, "fillRect", cx - size * 0.16, cy - size * 0.04, size * 0.32, size * 0.08);
      break;
  }

  if (label && typeof label === "string") {
    const shortLabel = label.trim().slice(0, 18);
    setCtxProp(ctx, "fillStyle", "#f4efe4");
    setCtxProp(ctx, "font", "bold 11px monospace");
    setCtxProp(ctx, "textAlign", "center");
    setCtxProp(ctx, "textBaseline", "top");
    callCtxMethod(ctx, "fillText", shortLabel, cx, cy + size * 0.74);
  }

  callCtxMethod(ctx, "restore");
}
