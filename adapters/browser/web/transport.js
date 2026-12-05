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

export { DEFAULT_WORLD_ID };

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
    const hashParams = new URLSearchParams(hashBody);
    const hashWorld = hashParams.get("world");
    if (hashWorld && hashWorld.trim()) {
      return hashWorld.trim();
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
  const hashParams = new URLSearchParams(rawHash);
  hashParams.set("world", normalized);
  const nextHash = `#${hashParams.toString()}`;

  const historyObj = globalThis.window?.history;
  if (historyObj && typeof historyObj.replaceState === "function") {
    try {
      const base = `${loc.pathname || ""}${loc.search || ""}`;
      historyObj.replaceState(null, "", `${base}${nextHash}`);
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

function inferWorldIdFromTitle(title) {
  const clean = typeof title === "string" ? title.trim().toLowerCase() : "";
  if (clean.includes("oregon")) {
    return "oregon-trail";
  }
  if (clean.includes("where in the world") || clean.includes("where is larry")) {
    return "where-is-larry";
  }
  if (clean.includes("blog") || clean.includes("wiki")) {
    return "blog-wiki";
  }
  if (clean.includes("linkedin")) {
    return "tiny-linkedin";
  }
  if (clean.includes("lefty") || clean.includes("crud bar")) {
    return "leftys-bar";
  }
  return DEFAULT_WORLD_ID;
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
  return {
    ok,
    status,
    messages,
    diffs,
    scene: payload.scene ?? null,
    vocabulary: payload.vocabulary ?? null,
    ...(candidates ? { candidates } : {}),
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
      inferWorldIdFromTitle(this.lastScene?.title);
  }

  getWorldId() {
    if (this.explicitWorldId) {
      return this.explicitWorldId;
    }
    if (this.lastScene?.title) {
      this.worldId = inferWorldIdFromTitle(this.lastScene.title);
    }
    return this.worldId;
  }

  async init() {
    if (this.initialPayload && this.initialPayload.scene) {
      this.lastScene = this.initialPayload.scene;
      if (!this.explicitWorldId && this.lastScene?.title) {
        this.worldId = inferWorldIdFromTitle(this.lastScene.title);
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
    try {
      const resp = await fetch("./api/worlds", {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const contentType = resp.headers?.get?.("content-type") || "";
      if (resp.ok && contentType.includes("application/json")) {
        const data = await resp.json();
        if (Array.isArray(data)) {
          return data;
        }
        if (Array.isArray(data?.worlds)) {
          return data.worlds;
        }
      }
    } catch {
      // Fall back to active world metadata.
    }

    const current = this.lastScene
      ? { scene: this.lastScene }
      : await this.getScene();
    const scene = current.scene || {};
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
      if (!this.explicitWorldId && data.scene.title) {
        this.worldId = inferWorldIdFromTitle(data.scene.title);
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
      intro: scene.intro || "",
      initialRoom: scene.room?.id || null,
      routes: Array.isArray(sitemap?.rooms) ? sitemap.rooms : [],
      models: Object.values(scene.kinds || {}),
      relations: [],
      rules: [],
      lslSource: "",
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
    this.sessionContext = { authenticated: false, userId: null, handle: null };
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
    }
    const worlds = this.mod.listWorlds();
    if (
      this.worldId !== "custom" &&
      Array.isArray(worlds) &&
      !worlds.some((w) => w.id === this.worldId)
    ) {
      this.worldId = DEFAULT_WORLD_ID;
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
    if (this.worldId !== "custom" && !worlds.some((w) => w.id === this.worldId)) {
      this.worldId = DEFAULT_WORLD_ID;
    }

    this.state = null;
    let restored = false;
    try {
      const saved = await loadState(this.worldId);
      if (saved && typeof saved === "object" && typeof saved.currentRoom === "string") {
        const candidate = mod.importState(saved, this.worldId);
        const candidateScene = mod.getScene(candidate);
        if (
          candidateScene &&
          candidateScene.room &&
          typeof candidateScene.room.route === "string" &&
          candidateScene.room.route.length > 0
        ) {
          this.state = candidate;
          restored = true;
        }
      }
    } catch {
      restored = false;
    }

    if (!this.state) {
      if (this.worldId === "custom") {
        this.worldId = DEFAULT_WORLD_ID;
      }
      this.state = mod.initWorld(this.worldId);
      await this.persistCurrentState();
    }

    if (this.sessionContext?.authenticated && typeof mod.setSessionContext === "function") {
      this.state = mod.setSessionContext(
        this.state,
        this.sessionContext.userId || "",
        this.sessionContext.handle || "",
        true,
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
    if (!requested || !worlds.some((w) => w.id === requested)) {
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
    if (this.state && (!requested || requested === this.worldId)) {
      return mod.getBlueprint(this.state);
    }
    return mod.getBlueprint(requested || this.worldId);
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
    this.sessionContext = {
      authenticated,
      userId: userId || null,
      handle: handle || null,
    };
    if (typeof mod.setSessionContext === "function") {
      this.state = mod.setSessionContext(this.state, userId, handle, authenticated);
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

    const targetWorld =
      typeof worldId === "string" && worldId.trim() ? worldId.trim() : "custom";
    this.worldId = targetWorld;
    this.state = mod.initCustomWorld(src, targetWorld);
    if (this.sessionContext?.authenticated && typeof mod.setSessionContext === "function") {
      this.state = mod.setSessionContext(
        this.state,
        this.sessionContext.userId || "",
        this.sessionContext.handle || "",
        true,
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
    const prevExport = this.state ? mod.exportState(this.state) : null;
    await clearState(this.worldId);
    if (
      this.worldId === "custom" &&
      typeof prevExport?.lslSource === "string" &&
      prevExport.lslSource.trim()
    ) {
      this.state = mod.initCustomWorld(prevExport.lslSource, "custom");
    } else {
      if (this.worldId === "custom") {
        this.worldId = DEFAULT_WORLD_ID;
      }
      this.state = mod.initWorld(this.worldId);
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
      const targetWorld = objWorld || this.worldId;
      const nextState = mod.importState(obj, targetWorld);
      this.worldId = targetWorld;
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
