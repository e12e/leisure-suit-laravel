/**
 * Unified async transport layer for Leisure Suit Laravel.
 * Uses native Racket HTTP server APIs when available, or falls back to
 * the local RacketScript ES6 bundle + per-world IndexedDB persistence.
 */

import {
  DEFAULT_WORLD_ID,
  normalizeWorldId,
  saveState,
  loadState,
  clearState,
} from "./storage.js";
import {
  fallbackMarkdownExcerpt,
  fallbackMarkdownToc,
} from "./modes/markdown.js";

export { DEFAULT_WORLD_ID };

export function fallbackTokenizeLsl(sourceText) {
  const src = String(sourceText ?? "");
  if (!src) return [];
  const controls = new Set([
    "title", "subtitle", "intro", "default", "theme", "map", "soundtrack", "status",
    "include", "understand", "every", "allow", "before", "check", "instead", "carry", "report",
    "when", "if", "then", "otherwise", "else", "to", "is", "are", "a", "an", "the",
    "kind", "of", "has", "called", "and", "or", "not", "relates", "one", "various",
    "room", "at", "in", "out", "by", "with", "starts", "carrying", "carries", "on",
    "from", "about", "via", "as", "between", "than", "greater", "less", "least", "most",
    "required", "unique", "now", "hotspot", "exit", "size", "everything", "all",
    "anything", "inventory", "count", "owned", "record", "revision", "world", "locked",
  ]);
  const verbs = new Set([
    "say", "refuse", "set", "create", "delete", "relate", "unrelate", "teleport",
    "increase", "decrease", "clamp", "roll", "move", "remove", "consume",
    "look", "examine", "read", "inspect", "view", "search", "update", "edit",
    "go", "enter", "visit", "travel", "use", "take", "drop", "talk", "order",
    "publish", "unpublish", "archive",
  ]);
  const subjects = new Set(["player", "player's", "target", "target's", "self", "description", "backdrop"]);
  const directions = new Set([
    "north", "south", "east", "west", "northeast", "northwest", "southeast", "southwest",
    "up", "down", "inside", "outside",
  ]);
  const types = new Set([
    "text", "number", "boolean", "email", "url", "slug", "date", "markdown",
    "publishable", "versioned", "archivable", "thing", "person", "scenery", "content",
  ]);
  const tokens = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const push = (type, text, l, c) => {
    if (text) tokens.push({ type, text, line: l, col: c });
  };
  while (i < src.length) {
    const ch = src[i];
    const sl = line;
    const sc = col;
    if (ch === "\n") {
      push("whitespace", "\n", sl, sc);
      i += 1;
      line += 1;
      col = 1;
    } else if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < src.length && src[j] !== "\n" && /\s/.test(src[j])) j += 1;
      push("whitespace", src.slice(i, j), sl, sc);
      col += j - i;
      i = j;
    } else if (ch === "#") {
      const nl = src.indexOf("\n", i + 1);
      const end = nl === -1 ? src.length : nl;
      const text = src.slice(i, end);
      const isDirective = /^#lang(?:\s|$)/.test(text);
      push(isDirective ? "directive" : "comment", text, sl, sc);
      col += end - i;
      i = end;
    } else if (ch === "." || ch === ":" || ch === "," || ch === "(" || ch === ")") {
      push("punctuation", ch, sl, sc);
      i += 1;
      col += 1;
    } else if (ch === "[") {
      let m = i + 1;
      let slotClose = -1;
      while (m < src.length) {
        const cm = src[m];
        if (cm === "]") {
          if (m > i + 1) slotClose = m;
          break;
        }
        if (cm === "\n" || cm === "[" || cm === '"') break;
        m += 1;
      }
      if (slotClose !== -1) {
        const end = slotClose + 1;
        push("slot", src.slice(i, end), sl, sc);
        col += end - i;
        i = end;
      } else {
        push("error", ch, sl, sc);
        i += 1;
        col += 1;
      }
    } else if (ch === '"') {
      let j = i + 1;
      let closed = false;
      let endLine = sl;
      let endCol = sc + 1;
      while (j < src.length) {
        if (src[j] === "\\" && j + 1 < src.length) {
          if (src[j + 1] === "\n") {
            endLine += 1;
            endCol = 1;
          } else {
            endCol += 2;
          }
          j += 2;
          continue;
        }
        if (src[j] === '"') {
          j += 1;
          endCol += 1;
          closed = true;
          break;
        }
        if (src[j] === "\n") {
          endLine += 1;
          endCol = 1;
        } else {
          endCol += 1;
        }
        j += 1;
      }
      if (!closed) {
        push("error", src.slice(i, j), sl, sc);
        line = endLine;
        col = endCol;
        i = j;
      } else {
        let segStart = i;
        let segLine = sl;
        let segCol = sc;
        let curLine = sl;
        let curCol = sc + 1;
        let k = i + 1;
        while (k < j - 1) {
          const c = src[k];
          if (c === "\\" && k + 1 < j - 1) {
            if (src[k + 1] === "\n") {
              curLine += 1;
              curCol = 1;
            } else {
              curCol += 2;
            }
            k += 2;
          } else if (c === "\n") {
            curLine += 1;
            curCol = 1;
            k += 1;
          } else if (c === "[") {
            if (src[k + 1] === "[") {
              k += 2;
              curCol += 2;
              continue;
            }
            let m = k + 1;
            let slotClose = -1;
            while (m < j - 1) {
              const cm = src[m];
              if (cm === "]") {
                if (m > k + 1) slotClose = m;
                break;
              }
              if (cm === "\n" || cm === "[") break;
              m += 1;
            }
            if (slotClose !== -1) {
              if (k > segStart) {
                push("string", src.slice(segStart, k), segLine, segCol);
              }
              const slotEnd = slotClose + 1;
              push("slot", src.slice(k, slotEnd), curLine, curCol);
              curCol += slotEnd - k;
              k = slotEnd;
              segStart = k;
              segLine = curLine;
              segCol = curCol;
            } else {
              k += 1;
              curCol += 1;
            }
          } else {
            k += 1;
            curCol += 1;
          }
        }
        if (segStart < j) {
          push("string", src.slice(segStart, j), segLine, segCol);
        }
        line = endLine;
        col = endCol;
        i = j;
      }
    } else if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(src[i + 1] || ""))) {
      let j = ch === "-" ? i + 1 : i;
      while (j < src.length && /[0-9]/.test(src[j])) j += 1;
      if (src[j] === "." && /[0-9]/.test(src[j + 1] || "")) {
        j += 1;
        while (j < src.length && /[0-9]/.test(src[j])) j += 1;
      }
      push("number", src.slice(i, j), sl, sc);
      col += j - i;
      i = j;
    } else if (/[A-Za-z0-9_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_'-]/.test(src[j])) j += 1;
      const word = src.slice(i, j);
      const low = word.toLowerCase();
      let type = "identifier";
      if (low === "true" || low === "false") type = "boolean";
      else if (directions.has(low)) type = "direction";
      else if (types.has(low)) type = "type";
      else if (controls.has(low)) type = "control";
      else if (verbs.has(low)) type = "verb";
      else if (subjects.has(low)) type = "subject";
      push(type, word, sl, sc);
      col += j - i;
      i = j;
    } else {
      push("error", ch, sl, sc);
      i += 1;
      col += 1;
    }
  }
  return tokens;
}

function createTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

function getLocationObject() {
  if (typeof globalThis === "undefined") {
    return null;
  }
  return globalThis.window?.location ?? globalThis.location ?? null;
}

export function readWorldIdFromLocation() {
  const loc = getLocationObject();
  if (!loc) {
    return null;
  }

  if (typeof loc.hash === "string" && loc.hash.length > 1) {
    const hashBody = loc.hash.startsWith("#") ? loc.hash.slice(1) : loc.hash;
    if (!hashBody.startsWith("wiki/") && !hashBody.startsWith("create/")) {
      const hashParams = new URLSearchParams(hashBody);
      const hashWorld = hashParams.get("world");
      if (hashWorld && hashWorld.trim()) {
        return hashWorld.trim();
      }
    }
  }

  if (typeof loc.search === "string" && loc.search.length > 1) {
    const searchParams = new URLSearchParams(loc.search);
    const queryWorld = searchParams.get("world");
    if (queryWorld && queryWorld.trim()) {
      return queryWorld.trim();
    }
  }

  return null;
}

export function readRoomRouteFromLocation() {
  const loc = getLocationObject();
  if (!loc) {
    return null;
  }

  if (typeof loc.hash === "string" && loc.hash.length > 1) {
    const hashBody = loc.hash.startsWith("#") ? loc.hash.slice(1) : loc.hash;
    if (!hashBody.startsWith("wiki/") && !hashBody.startsWith("create/")) {
      const hashParams = new URLSearchParams(hashBody);
      const hashRoom = hashParams.get("room");
      if (hashRoom && hashRoom.trim()) {
        return hashRoom.trim();
      }
    }
  }

  if (typeof loc.search === "string" && loc.search.length > 1) {
    const searchParams = new URLSearchParams(loc.search);
    const queryRoom = searchParams.get("room");
    if (queryRoom && queryRoom.trim()) {
      return queryRoom.trim();
    }
  }

  return null;
}

export function readPublishedSiteFromLocation() {
  const loc = getLocationObject();
  if (!loc) return null;
  const searchParams =
    typeof loc.search === "string" && loc.search.length > 1
      ? new URLSearchParams(loc.search)
      : null;
  const hashParams =
    typeof loc.hash === "string" && loc.hash.length > 1
      ? new URLSearchParams(loc.hash.replace(/^#/, ""))
      : null;
  const raw = hashParams?.get("site") || searchParams?.get("site") || "";
  const clean = String(raw).trim().replace(/^@/, "");
  const parts = clean.split("/");
  if (parts.length !== 2) return null;
  const handle = parts[0].trim().toLowerCase();
  const slug = parts[1].trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(handle)) return null;
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) return null;
  return { handle, slug };
}

export function writeWorldIdToLocation(worldId) {
  const loc = getLocationObject();
  if (!loc) {
    return false;
  }

  const normalized = normalizeWorldId(worldId);
  const rawHash = typeof loc.hash === "string" ? loc.hash.replace(/^#/, "") : "";
  const hashParams =
    !rawHash || rawHash.startsWith("wiki/") || rawHash.startsWith("create/")
      ? new URLSearchParams()
      : new URLSearchParams(rawHash);
  hashParams.set("world", normalized);
  const nextHash = `#${hashParams.toString()}`;

  const historyObj = globalThis.window?.history;
  if (historyObj && typeof historyObj.replaceState === "function") {
    try {
      const base = `${loc.pathname || ""}${loc.search || ""}`;
      historyObj.replaceState(historyObj.state ?? null, "", `${base}${nextHash}`);
      return true;
    } catch {
      // Fall through to hash assignment if replaceState throws.
    }
  }

  try {
    loc.hash = nextHash;
    return true;
  } catch {
    return false;
  }
}

function slugifyWorldTitle(title, scene = null) {
  const explicit =
    typeof scene?.worldId === "string" && scene.worldId.trim()
      ? scene.worldId.trim()
      : "";
  if (explicit) {
    return explicit;
  }
  const clean = typeof title === "string" ? title.trim().toLowerCase() : "";
  const slug = clean.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || DEFAULT_WORLD_ID;
}

function normalizeThingProps(thing) {
  if (!thing || typeof thing !== "object") return thing;
  const props =
    thing.props && typeof thing.props === "object"
      ? thing.props
      : thing.properties && typeof thing.properties === "object"
        ? thing.properties
        : null;
  if (!props) return thing;
  const sprite =
    typeof thing.sprite === "string" && thing.sprite.trim()
      ? thing.sprite.trim()
      : typeof props.sprite === "string" && props.sprite.trim()
        ? props.sprite.trim()
        : undefined;
  return {
    ...thing,
    props,
    properties: props,
    ...(sprite ? { sprite } : {}),
  };
}

function normalizeSceneThings(scene) {
  if (!scene || typeof scene !== "object") return scene;
  const mapList = (list) => (Array.isArray(list) ? list.map(normalizeThingProps) : list);
  return {
    ...scene,
    ...(Array.isArray(scene.things) ? { things: mapList(scene.things) } : {}),
    ...(Array.isArray(scene.allThings) ? { allThings: mapList(scene.allThings) } : {}),
    ...(Array.isArray(scene.inventory) ? { inventory: mapList(scene.inventory) } : {}),
  };
}

function normalizeEnvelope(raw, fallbackStatus = 200) {
  const payload = raw && typeof raw === "object" ? raw : {};
  const status = typeof payload.status === "number" ? payload.status : fallbackStatus;
  const ok = typeof payload.ok === "boolean" ? payload.ok : status >= 200 && status < 400;
  const messages = Array.isArray(payload.messages)
    ? payload.messages.map((m) => String(m))
    : [];
  const diffs = Array.isArray(payload.diffs) ? payload.diffs : [];
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : undefined;
  const results = Array.isArray(payload.results) ? payload.results : undefined;
  const unlockHint =
    payload.unlockHint && typeof payload.unlockHint === "object" && !Array.isArray(payload.unlockHint)
      ? payload.unlockHint
      : undefined;
  const resolvedTargetId =
    typeof payload.resolvedTargetId === "string" && payload.resolvedTargetId.trim()
      ? payload.resolvedTargetId.trim()
      : undefined;
  return {
    ok,
    status,
    messages,
    diffs,
    scene: payload.scene ? normalizeSceneThings(payload.scene) : null,
    vocabulary: payload.vocabulary ?? null,
    ...(candidates ? { candidates } : {}),
    ...(results ? { results } : {}),
    ...(unlockHint ? { unlockHint } : {}),
    ...(resolvedTargetId ? { resolvedTargetId } : {}),
  };
}

async function readJsonResponse(resp) {
  const contentType = resp?.headers?.get?.("content-type");
  if (
    typeof contentType === "string" &&
    contentType.length > 0 &&
    !contentType.toLowerCase().includes("json")
  ) {
    return null;
  }
  try {
    return await resp.json();
  } catch {
    return null;
  }
}

export class ServerApiTransport {
  constructor(options = {}) {
    this.mode = "server";
    this.modeLabel = "NATIVE SERVER API";
    this.initialPayload = options.initialPayload ?? null;
    this.explicitWorldId =
      typeof options.worldId === "string" && options.worldId.trim()
        ? options.worldId.trim()
        : null;
    this.lastScene = this.initialPayload?.scene ?? null;
    this.worldId =
      this.explicitWorldId ||
      slugifyWorldTitle(this.lastScene?.title, this.lastScene);
  }

  getWorldId() {
    if (this.explicitWorldId) {
      return this.explicitWorldId;
    }
    if (this.matchedCatalogWorldId) {
      return this.matchedCatalogWorldId;
    }
    if (this.lastScene?.title || this.lastScene?.worldId) {
      this.worldId = slugifyWorldTitle(this.lastScene.title, this.lastScene);
    }
    return this.worldId;
  }

  async init() {
    if (this.initialPayload && this.initialPayload.scene) {
      this.lastScene = this.initialPayload.scene;
      if (!this.explicitWorldId && (this.lastScene?.title || this.lastScene?.worldId)) {
        this.worldId = slugifyWorldTitle(this.lastScene.title, this.lastScene);
      }
      return normalizeEnvelope(
        {
          ok: true,
          status: 200,
          messages: [this.initialPayload.scene.intro || "Connected to native Racket server."],
          diffs: [],
          scene: this.initialPayload.scene,
          vocabulary: this.initialPayload.vocabulary,
        },
        200,
      );
    }
    return this.getScene();
  }

  async listWorlds() {
    let apiWorlds = null;
    try {
      const resp = await fetch("./api/worlds", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const contentType = resp.headers?.get?.("content-type") || "";
      if (resp.ok && contentType.includes("application/json")) {
        const data = await resp.json();
        if (Array.isArray(data)) {
          apiWorlds = data;
        } else if (Array.isArray(data?.worlds)) {
          apiWorlds = data.worlds;
        }
        if (Array.isArray(apiWorlds) && apiWorlds.length > 1) {
          return apiWorlds;
        }
      }
    } catch {
      // Fall back to bundled catalog or active world metadata.
    }

    const current = this.lastScene
      ? { scene: this.lastScene }
      : await this.getScene();
    const scene = current.scene || {};
    try {
      const mod = await import("./js-entry.js");
      if (typeof mod?.listWorlds === "function") {
        const catalogWorlds = mod.listWorlds();
        if (Array.isArray(catalogWorlds) && catalogWorlds.length > 0) {
          const currentId = this.getWorldId();
          const matched =
            catalogWorlds.find((w) => w?.id === currentId) ||
            (scene.title ? catalogWorlds.find((w) => w?.title === scene.title) : null);
          if (matched?.id && !this.explicitWorldId) {
            this.matchedCatalogWorldId = matched.id;
            this.worldId = matched.id;
          }
          if (matched) {
            return catalogWorlds;
          }
          return [
            {
              id: this.getWorldId(),
              title: scene.title || "Leisure Suit Laravel",
              intro: scene.intro || "",
              routeCount: null,
              kinds: Object.keys(scene.kinds || {}),
            },
            ...catalogWorlds,
          ];
        }
      }
    } catch {
      // Fall back to active world metadata when ./js-entry.js is unavailable.
    }

    if (Array.isArray(apiWorlds) && apiWorlds.length > 0) {
      return apiWorlds;
    }

    return [
      {
        id: this.getWorldId(),
        title: scene.title || "Leisure Suit Laravel",
        intro: scene.intro || "",
        routeCount: null,
        kinds: Object.keys(scene.kinds || {}),
      },
    ];
  }

  async selectWorld(worldId) {
    const requested = normalizeWorldId(worldId);
    if (requested === this.getWorldId()) {
      return this.getScene();
    }
    const current = await this.getScene();
    return normalizeEnvelope(
      {
        ok: false,
        status: 501,
        messages: [
          "World switching is only available in LOCAL ES6 + IndexedDB mode; the native server runs one --world at a time.",
        ],
        diffs: [],
        scene: current.scene,
        vocabulary: current.vocabulary,
      },
      501,
    );
  }

  async getScene() {
    const resp = await fetch("./api/scene", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const data = await readJsonResponse(resp);
    if (!resp.ok && !data) {
      throw new Error(`Scene failed (${resp.status})`);
    }
    if (!data || typeof data !== "object") {
      throw new Error(`Scene failed (${resp.status}): invalid JSON response`);
    }
    if (data?.scene) {
      this.lastScene = data.scene;
      if (!this.explicitWorldId && (data.scene.title || data.scene.worldId)) {
        this.worldId = slugifyWorldTitle(data.scene.title, data.scene);
      }
    }
    return normalizeEnvelope(
      {
        ok: resp.ok,
        status: resp.status,
        messages: data.messages ?? [],
        diffs: [],
        scene: data.scene,
        vocabulary: data.vocabulary,
      },
      resp.status,
    );
  }

  async getSitemap() {
    const resp = await fetch("./api/sitemap", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const data = await readJsonResponse(resp);
    if (!resp.ok) {
      const msg = data?.message || data?.messages?.[0] || `Sitemap failed (${resp.status})`;
      throw new Error(msg);
    }
    if (!data || typeof data !== "object") {
      throw new Error(`Sitemap failed (${resp.status}): invalid JSON response`);
    }
    return data;
  }

  async travelTo(roomId) {
    return this.runAction("travel", roomId, null, {});
  }

  async search(query, kind = null) {
    const params = new URLSearchParams();
    params.set("q", String(query ?? ""));
    if (typeof kind === "string" && kind.trim()) {
      params.set("kind", kind.trim());
    }
    const resp = await fetch(`./api/search?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const data = await readJsonResponse(resp);
    if (!resp.ok) {
      const msg = data?.message || data?.messages?.[0] || `Search failed (${resp.status})`;
      throw new Error(msg);
    }
    if (Array.isArray(data)) {
      return data;
    }
    if (Array.isArray(data?.hits)) {
      return data.hits;
    }
    if (data === null) {
      throw new Error(`Search failed (${resp.status}): invalid JSON response`);
    }
    return [];
  }

  async getBlueprint() {
    try {
      const resp = await fetch("./api/blueprint", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const contentType = resp.headers?.get?.("content-type") || "";
      if (resp.ok && contentType.includes("application/json")) {
        return await resp.json();
      }
    } catch {
      // Fall back to synthesized blueprint from scene + sitemap.
    }

    const current = this.lastScene
      ? { scene: this.lastScene }
      : await this.getScene();
    const scene = current.scene || {};
    let sitemap = null;
    try {
      sitemap = await this.getSitemap();
    } catch {
      sitemap = null;
    }
    return {
      worldId: this.getWorldId(),
      title: scene.title || "Leisure Suit Laravel",
      subtitle: scene.subtitle || "",
      intro: scene.intro || "",
      defaultMode: scene.defaultMode || "adventure",
      defaultScope: scene.defaultScope || "room",
      theme: scene.theme || "sci",
      mapTheme: scene.mapTheme || null,
      createKinds: Array.isArray(scene.createKinds) ? scene.createKinds : [],
      initialRoom: scene.room?.id || null,
      routes: Array.isArray(sitemap?.rooms) ? sitemap.rooms : [],
      models: Object.values(scene.kinds || {}),
      relations: [],
      rules: [],
      lslSource: "",
    };
  }

  markdownExcerpt(md, maxLen = 160) {
    return fallbackMarkdownExcerpt(md, maxLen);
  }

  markdownToc(md) {
    return fallbackMarkdownToc(md);
  }

  tokenizeLsl(sourceText) {
    return fallbackTokenizeLsl(sourceText);
  }

  formatLsl(sourceText) {
    return {
      ok: true,
      text: String(sourceText ?? ""),
      errors: [],
      error: null,
    };
  }

  async runCommand(cmd) {
    const resp = await fetch("./api/action", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ command: String(cmd ?? "") }),
    });
    const data = await readJsonResponse(resp);
    if (!resp.ok && !data) {
      throw new Error(`Command failed (${resp.status})`);
    }
    if (!data || typeof data !== "object") {
      throw new Error(`Command failed (${resp.status}): invalid JSON response`);
    }
    if (data?.scene) {
      this.lastScene = data.scene;
    }
    return normalizeEnvelope(data, resp.status);
  }

  async runAction(verb, direct = null, indirect = null, payload = {}) {
    const resp = await fetch("./api/action", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        verb,
        direct: direct ?? null,
        indirect: indirect ?? null,
        payload: payload && typeof payload === "object" ? payload : {},
      }),
    });
    const data = await readJsonResponse(resp);
    if (!resp.ok && !data) {
      throw new Error(`Action failed (${resp.status})`);
    }
    if (!data || typeof data !== "object") {
      throw new Error(`Action failed (${resp.status}): invalid JSON response`);
    }
    if (data?.scene) {
      this.lastScene = data.scene;
    }
    return normalizeEnvelope(data, resp.status);
  }

  async reset() {
    const resp = await fetch("./api/reset", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({}),
    });
    const data = await readJsonResponse(resp);
    if (!resp.ok && !data) {
      throw new Error(`Reset failed (${resp.status})`);
    }
    if (!data || typeof data !== "object") {
      throw new Error(`Reset failed (${resp.status}): invalid JSON response`);
    }
    if (data?.scene) {
      this.lastScene = data.scene;
    }
    return normalizeEnvelope(
      {
        ok: data.ok ?? resp.ok,
        status: data.status ?? resp.status,
        messages: data.messages ?? ["World state reset on server."],
        diffs: data.diffs ?? [],
        scene: data.scene,
        vocabulary: data.vocabulary,
      },
      resp.status,
    );
  }

  async exportState() {
    const envelope = await this.getScene();
    return {
      format: "lsl-server-scene-snapshot",
      worldId: this.getWorldId(),
      exportedAt: new Date().toISOString(),
      scene: envelope.scene,
      vocabulary: envelope.vocabulary,
    };
  }

  async importState() {
    const current = await this.getScene();
    return {
      ok: false,
      status: 501,
      messages: [
        "State import is only available in LOCAL ES6 + IndexedDB mode; the server owns SQLite state.",
      ],
      diffs: [],
      scene: current.scene,
      vocabulary: current.vocabulary,
    };
  }

  async syncSessionFlags() {
    return this.getScene();
  }
}

export class LocalRacketScriptTransport {
  constructor(options = {}) {
    this.mode = "local";
    this.modeLabel = "LOCAL ES6 + IndexedDB";
    this.mod = null;
    this.state = null;
    this.sessionContext = { authenticated: false, userId: null, handle: null, role: null };
    this.worldId = normalizeWorldId(
      options.worldId ?? readWorldIdFromLocation() ?? DEFAULT_WORLD_ID,
    );
    this.entryLoader =
      typeof options.loadEntry === "function"
        ? options.loadEntry
        : () => import("./js-entry.js");
  }

  getWorldId() {
    return this.worldId;
  }

  async ensureLoaded() {
    if (!this.mod) {
      this.mod = await this.entryLoader();
      if (typeof this.mod?.renderSiteWithTalMetal === "function") {
        globalThis.__lslTalMetalRenderer = this.mod.renderSiteWithTalMetal;
      }
      if (typeof this.mod?.buildTalMetalContext === "function") {
        globalThis.__lslTalMetalContextBuilder = this.mod.buildTalMetalContext;
      }
    }
    if (!this.worldId || this.worldId === DEFAULT_WORLD_ID) {
      const worlds = this.mod.listWorlds();
      const firstWorldId = Array.isArray(worlds) && worlds[0]?.id ? worlds[0].id : DEFAULT_WORLD_ID;
      this.worldId = firstWorldId;
    }
    return this.mod;
  }

  async persistCurrentState() {
    if (!this.mod || !this.state) {
      return;
    }
    const exported = this.mod.exportState(this.state);
    await saveState(exported, this.worldId);
  }

  async listWorlds() {
    const mod = await this.ensureLoaded();
    return mod.listWorlds();
  }

  async init(worldId = null) {
    if (worldId !== null && worldId !== undefined) {
      this.worldId = normalizeWorldId(worldId);
    }

    const mod = await this.ensureLoaded();
    const worlds = mod.listWorlds();
    const firstWorldId = Array.isArray(worlds) && worlds[0]?.id ? worlds[0].id : DEFAULT_WORLD_ID;
    if (!this.worldId || this.worldId === DEFAULT_WORLD_ID) {
      this.worldId = firstWorldId;
    }

    const isBundled = Array.isArray(worlds) && worlds.some((w) => w.id === this.worldId);

    this.state = null;
    let restored = false;
    try {
      const saved = await loadState(this.worldId);
      const hasSavedCustomSource =
        typeof saved?.lslSource === "string" && saved.lslSource.trim().length > 0;
      if (
        saved &&
        typeof saved === "object" &&
        typeof saved.currentRoom === "string" &&
        (hasSavedCustomSource || isBundled)
      ) {
        const candidate =
          hasSavedCustomSource &&
          typeof mod.importState !== "function" &&
          typeof mod.initCustomWorld === "function"
            ? mod.initCustomWorld(saved.lslSource, this.worldId)
            : mod.importState(saved, this.worldId === DEFAULT_WORLD_ID ? null : this.worldId);
        const candidateScene = mod.getScene(candidate);
        if (
          candidateScene &&
          candidateScene.room &&
          typeof candidateScene.room.route === "string" &&
          candidateScene.room.route.length > 0
        ) {
          this.state =
            typeof mod.reconcileStateFixtures === "function"
              ? mod.reconcileStateFixtures(candidate)
              : candidate;
          restored = true;
        }
      }
    } catch {
      restored = false;
    }

    if (!this.state) {
      if (!isBundled) {
        this.worldId = firstWorldId;
      }
      this.state = mod.initWorld(this.worldId === DEFAULT_WORLD_ID ? null : this.worldId);
      await this.persistCurrentState();
    } else if (restored) {
      await this.persistCurrentState();
    }

    if (this.sessionContext?.authenticated && typeof mod.setSessionContext === "function") {
      this.state = mod.setSessionContext(
        this.state,
        this.sessionContext.userId || "",
        this.sessionContext.handle || "",
        true,
        this.sessionContext.role || "",
      );
    }

    const scene = mod.getScene(this.state);
    const vocabulary = mod.getVocabulary(this.state);
    return normalizeEnvelope(
      {
        ok: true,
        status: 200,
        messages: [
          restored
            ? `Restored saved session in ${scene.room?.name || scene.room?.route || "world"}.`
            : scene.intro || "Initialized local RacketScript world.",
        ],
        diffs: [],
        scene,
        vocabulary,
      },
      200,
    );
  }

  async selectWorld(worldId) {
    const mod = await this.ensureLoaded();
    const requested = typeof worldId === "string" ? worldId.trim() : "";
    const worlds = mod.listWorlds();
    const isBundled = Array.isArray(worlds) && worlds.some((w) => w.id === requested);
    let hasSavedCustom = false;
    if (requested && !isBundled) {
      const saved = await loadState(requested).catch(() => null);
      hasSavedCustom = typeof saved?.lslSource === "string" && saved.lslSource.trim().length > 0;
    }
    if (!requested || (!isBundled && !hasSavedCustom)) {
      const current = this.state ? await this.getScene() : await this.init();
      return normalizeEnvelope(
        {
          ok: false,
          status: 404,
          messages: [`Unknown world: ${worldId}`],
          diffs: [],
          scene: current.scene,
          vocabulary: current.vocabulary,
        },
        404,
      );
    }

    this.worldId = requested;
    this.state = null;
    writeWorldIdToLocation(this.worldId);
    return this.init(this.worldId);
  }

  async getScene() {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      return this.init();
    }
    return normalizeEnvelope(
      {
        ok: true,
        status: 200,
        messages: [],
        diffs: [],
        scene: mod.getScene(this.state),
        vocabulary: mod.getVocabulary(this.state),
      },
      200,
    );
  }

  async getSitemap() {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      await this.init();
    }
    return mod.getSitemap(this.state);
  }

  async travelTo(roomId) {
    return this.runAction("travel", roomId, null, {});
  }

  async teleportArrive(roomId) {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      await this.init();
    }
    if (typeof mod.teleportArrive !== "function") {
      return this.travelTo(roomId);
    }
    const raw = mod.teleportArrive(this.state, String(roomId ?? ""));
    if (raw && raw.state) {
      this.state = raw.state;
      await this.persistCurrentState();
    }
    return normalizeEnvelope(raw, 200);
  }

  async search(query, kind = null) {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      await this.init();
    }
    const kindArg = typeof kind === "string" && kind.trim() ? kind.trim() : null;
    return mod.searchWorld(this.state, String(query ?? ""), kindArg);
  }

  async getBlueprint(worldId = null) {
    const mod = await this.ensureLoaded();
    const requested = typeof worldId === "string" && worldId.trim() ? worldId.trim() : null;
    if (!requested) {
      if (!this.state) {
        await this.init();
      }
      return mod.getBlueprint(this.state);
    }
    if (this.state && requested === this.worldId) {
      return mod.getBlueprint(this.state);
    }
    const worlds = mod.listWorlds();
    if (!Array.isArray(worlds) || !worlds.some((w) => w.id === requested)) {
      const saved = await loadState(requested).catch(() => null);
      if (typeof saved?.lslSource === "string" && saved.lslSource.trim()) {
        const restoredState =
          typeof mod.importState === "function"
            ? mod.importState(saved, requested)
            : mod.initCustomWorld(saved.lslSource, requested);
        return mod.getBlueprint(restoredState);
      }
    }
    return mod.getBlueprint(requested);
  }

  markdownExcerpt(md, maxLen = 160) {
    if (typeof this.mod?.markdownExcerpt === "function") {
      return this.mod.markdownExcerpt(md, maxLen);
    }
    return fallbackMarkdownExcerpt(md, maxLen);
  }

  markdownToc(md) {
    if (typeof this.mod?.markdownToc === "function") {
      return this.mod.markdownToc(md);
    }
    return fallbackMarkdownToc(md);
  }

  tokenizeLsl(sourceText) {
    if (typeof this.mod?.tokenizeLsl === "function") {
      return this.mod.tokenizeLsl(String(sourceText ?? ""));
    }
    return fallbackTokenizeLsl(sourceText);
  }

  isThingReadable(thingId) {
    if (this.mod && this.state && typeof this.mod.isThingReadable === "function") {
      return Boolean(this.mod.isThingReadable(this.state, String(thingId ?? "")));
    }
    return null;
  }

  formatLsl(sourceText) {
    const raw = String(sourceText ?? "");
    if (typeof this.mod?.formatLsl === "function") {
      try {
        const res = this.mod.formatLsl(raw);
        if (res && typeof res === "object") {
          return {
            ok: Boolean(res.ok),
            text: typeof res.text === "string" ? res.text : raw,
            errors: Array.isArray(res.errors) ? res.errors : [],
            error: res.error || null,
          };
        }
      } catch (err) {
        return {
          ok: false,
          text: raw,
          errors: [{ line: 1, column: 1, message: err?.message || "Format failed." }],
          error: err?.message || "Format failed.",
        };
      }
    }
    return { ok: true, text: raw, errors: [], error: null };
  }

  async compileLsl(sourceText) {
    const mod = await this.ensureLoaded();
    return mod.compileLsl(String(sourceText ?? ""));
  }

  async syncSessionFlags(session = {}) {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      await this.init();
    }
    const authenticated = Boolean(session?.authenticated);
    const userId = session?.userId ? String(session.userId) : "";
    const handle = session?.handle ? String(session.handle) : "";
    const role = session?.role ? String(session.role) : "";
    this.sessionContext = {
      authenticated,
      userId: userId || null,
      handle: handle || null,
      role: role || null,
    };
    if (typeof mod.setSessionContext === "function") {
      this.state = mod.setSessionContext(this.state, userId, handle, authenticated, role);
    }
    return normalizeEnvelope(
      {
        ok: true,
        status: 200,
        messages: [],
        diffs: [],
        scene: mod.getScene(this.state),
        vocabulary: mod.getVocabulary(this.state),
      },
      200,
    );
  }

  async loadCustomWorld(sourceText, worldId = "custom") {
    const mod = await this.ensureLoaded();
    const src = String(sourceText ?? "");
    const compiled = mod.compileLsl(src);
    if (!compiled || !compiled.ok) {
      const errors = Array.isArray(compiled?.errors) ? compiled.errors : [];
      const messages =
        errors.length > 0
          ? errors.map((e) => `Line ${e.line}:${e.column} ${e.message}`)
          : ["Failed to compile #lang lsl source."];
      const curScene = this.state ? mod.getScene(this.state) : null;
      const curVocab = this.state ? mod.getVocabulary(this.state) : null;
      return {
        ...normalizeEnvelope(
          {
            ok: false,
            status: 422,
            messages,
            diffs: [],
            scene: curScene,
            vocabulary: curVocab,
          },
          422,
        ),
        errors,
        blueprint: null,
      };
    }

    const rawTarget =
      typeof worldId === "string" && worldId.trim() ? worldId.trim() : "custom";
    const targetWorld = rawTarget === DEFAULT_WORLD_ID ? "custom" : rawTarget;
    this.worldId = targetWorld;
    this.state = mod.initCustomWorld(src, targetWorld);
    if (this.sessionContext?.authenticated && typeof mod.setSessionContext === "function") {
      this.state = mod.setSessionContext(
        this.state,
        this.sessionContext.userId || "",
        this.sessionContext.handle || "",
        true,
        this.sessionContext.role || "",
      );
    }
    await this.persistCurrentState();
    writeWorldIdToLocation(this.worldId);

    const scene = mod.getScene(this.state);
    const vocabulary = mod.getVocabulary(this.state);
    return {
      ...normalizeEnvelope(
        {
          ok: true,
          status: 200,
          messages: [
            `Compiled ${compiled.blueprint?.title || targetWorld} (${compiled.blueprint?.routes?.length || 0} routes).`,
            scene.intro || "",
          ].filter(Boolean),
          diffs: [],
          scene,
          vocabulary,
        },
        200,
      ),
      errors: [],
      blueprint: mod.getBlueprint(this.state),
    };
  }

  async runCommand(cmd) {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      await this.init();
    }
    const raw = mod.runCommand(this.state, String(cmd ?? ""));
    if (raw && raw.state) {
      this.state = raw.state;
      await this.persistCurrentState();
    }
    return normalizeEnvelope(raw, 200);
  }

  async runAction(verb, direct = null, indirect = null, payload = {}) {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      await this.init();
    }
    const safePayload = payload && typeof payload === "object" ? payload : {};
    const raw = mod.runAction(
      this.state,
      String(verb ?? ""),
      direct ?? false,
      indirect ?? false,
      safePayload,
    );
    if (raw && raw.state) {
      this.state = raw.state;
      await this.persistCurrentState();
    }
    return normalizeEnvelope(raw, 200);
  }

  async reset() {
    const mod = await this.ensureLoaded();
    const prevExport = this.state
      ? mod.exportState(this.state)
      : await loadState(this.worldId).catch(() => null);
    const worlds = mod.listWorlds();
    const firstWorldId = Array.isArray(worlds) && worlds[0]?.id ? worlds[0].id : DEFAULT_WORLD_ID;
    await clearState(this.worldId);
    if (typeof prevExport?.lslSource === "string" && prevExport.lslSource.trim()) {
      this.state = mod.initCustomWorld(prevExport.lslSource, this.worldId);
    } else {
      if (!Array.isArray(worlds) || !worlds.some((w) => w.id === this.worldId)) {
        this.worldId = firstWorldId;
      }
      this.state = mod.initWorld(this.worldId === DEFAULT_WORLD_ID ? null : this.worldId);
    }
    await this.persistCurrentState();
    const scene = mod.getScene(this.state);
    return normalizeEnvelope(
      {
        ok: true,
        status: 200,
        messages: ["World reset to initial state.", scene.intro || ""].filter(Boolean),
        diffs: [],
        scene,
        vocabulary: mod.getVocabulary(this.state),
      },
      200,
    );
  }

  async exportState() {
    const mod = await this.ensureLoaded();
    if (!this.state) {
      await this.init();
    }
    return mod.exportState(this.state);
  }

  async importState(obj) {
    const mod = await this.ensureLoaded();
    if (!obj || typeof obj !== "object" || typeof obj.currentRoom !== "string") {
      const current = await this.getScene();
      return normalizeEnvelope(
        {
          ok: false,
          status: 400,
          messages: ["Invalid save JSON: expected an exported world state with 'currentRoom'."],
          diffs: [],
          scene: current.scene,
          vocabulary: current.vocabulary,
        },
        400,
      );
    }

    try {
      const objWorld =
        typeof obj.worldId === "string" && obj.worldId.trim() ? obj.worldId.trim() : null;
      const worlds = mod.listWorlds();
      const fallbackWorld = Array.isArray(worlds) && worlds[0]?.id ? worlds[0].id : null;
      const targetWorld =
        objWorld || (this.worldId === DEFAULT_WORLD_ID ? fallbackWorld : this.worldId);
      const nextState = mod.importState(obj, targetWorld);
      this.worldId = targetWorld || fallbackWorld || DEFAULT_WORLD_ID;
      this.state = nextState;
      await this.persistCurrentState();
      writeWorldIdToLocation(this.worldId);
      return normalizeEnvelope(
        {
          ok: true,
          status: 200,
          messages: ["Imported saved world state into IndexedDB."],
          diffs: [],
          scene: mod.getScene(this.state),
          vocabulary: mod.getVocabulary(this.state),
        },
        200,
      );
    } catch (err) {
      const current = await this.getScene();
      return normalizeEnvelope(
        {
          ok: false,
          status: 400,
          messages: [`Import failed: ${err?.message || "Invalid world state."}`],
          diffs: [],
          scene: current.scene,
          vocabulary: current.vocabulary,
        },
        400,
      );
    }
  }
}

function getConfiguredTransportPreference() {
  if (typeof document === "undefined") {
    return "auto";
  }
  const meta = document.querySelector('meta[name="lsl-transport"]');
  const value = meta?.getAttribute("content")?.trim().toLowerCase();
  if (value === "local" || value === "server") {
    return value;
  }
  return "auto";
}

export function sanitizeEdgeUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return "";
  }
  const raw = rawUrl.trim();
  if (!raw) {
    return "";
  }
  if (
    !/^https:\/\/[^\s]+$/i.test(raw) &&
    !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s]*)?$/i.test(raw)
  ) {
    return "";
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" && parsed.hostname) {
      return raw.replace(/\/+$/, "");
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return raw.replace(/\/+$/, "");
    }
  } catch {
    return "";
  }
  return "";
}

export function getConfiguredEdgeUrl(doc = globalThis.document) {
  if (!doc || typeof doc.querySelector !== "function") {
    return "";
  }
  const meta = doc.querySelector('meta[name="lsl-edge-url"]');
  const raw = meta?.getAttribute?.("content") || "";
  return sanitizeEdgeUrl(raw);
}

export function isStaticSandboxOrigin(locationObj = getLocationObject()) {
  if (!locationObj || typeof locationObj !== "object") {
    return false;
  }
  const protocol = typeof locationObj.protocol === "string" ? locationObj.protocol.toLowerCase() : "";
  if (protocol === "file:") {
    return true;
  }
  const hostname = typeof locationObj.hostname === "string" ? locationObj.hostname.toLowerCase() : "";
  if (hostname === "github.io" || hostname.endsWith(".github.io")) {
    return true;
  }
  return false;
}

export async function fetchSameOriginJson(url, options = {}) {
  const {
    method = "GET",
    body = undefined,
    headers = {},
    credentials = "same-origin",
    timeoutMs = 10000,
    signal = null,
    fetchImpl = globalThis.fetch,
  } = options;

  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      status: 0,
      json: null,
      contentType: "",
      networkError: true,
    };
  }

  const reqHeaders = {
    Accept: "application/json",
    ...headers,
  };
  let serializedBody;
  if (body !== undefined) {
    serializedBody = typeof body === "string" ? body : JSON.stringify(body);
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-type")) {
      reqHeaders["Content-Type"] = "application/json";
    }
  }

  try {
    const resp = await fetchImpl(url, {
      method,
      headers: reqHeaders,
      credentials,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      signal: signal || createTimeoutSignal(timeoutMs),
    });
    const contentType = resp?.headers?.get?.("content-type") || "";
    const json = await readJsonResponse(resp);
    return {
      ok: Boolean(resp?.ok),
      status: Number(resp?.status || 0),
      json,
      contentType,
      networkError: false,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      json: null,
      contentType: "",
      networkError: true,
      error: err,
    };
  }
}

export async function createTransport(options = {}) {
  const prefOption =
    typeof options.preference === "string" ? options.preference.trim().toLowerCase() : "";
  const preference =
    prefOption === "local" || prefOption === "server"
      ? prefOption
      : getConfiguredTransportPreference();

  if (preference === "local") {
    return new LocalRacketScriptTransport(options);
  }
  if (preference === "server") {
    return new ServerApiTransport(options);
  }

  try {
    const resp = await fetch("./api/scene", {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: createTimeoutSignal(800),
    });
    const contentType = resp.headers.get("content-type") || "";
    if (resp.status === 200 && contentType.includes("application/json")) {
      const data = await resp.json();
      if (data && data.scene && data.scene.room) {
        return new ServerApiTransport({ ...options, initialPayload: data });
      }
    }
  } catch {
    // Probe failed or timed out; fall back to local RacketScript bundle.
  }

  return new LocalRacketScriptTransport(options);
}
