/**
 * Unified async transport layer for Lefty's CRUD Bar.
 * Uses native Racket HTTP server APIs when available, or falls back to
 * the local RacketScript ES6 bundle + IndexedDB persistence.
 */

import { saveState, loadState, clearState } from "./storage.js";

function createTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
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

export class ServerApiTransport {
  constructor(options = {}) {
    this.mode = "server";
    this.modeLabel = "NATIVE SERVER API";
    this.initialPayload = options.initialPayload ?? null;
  }

  async init() {
    if (this.initialPayload && this.initialPayload.scene) {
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

  async getScene() {
    const resp = await fetch("./api/scene", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const data = await resp.json();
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

  async runCommand(cmd) {
    const resp = await fetch("./api/action", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ command: String(cmd ?? "") }),
    });
    const data = await resp.json();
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
    const data = await resp.json();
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
    const data = await resp.json();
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
}

export class LocalRacketScriptTransport {
  constructor() {
    this.mode = "local";
    this.modeLabel = "LOCAL ES6 + IndexedDB";
    this.mod = null;
    this.state = null;
  }

  async ensureLoaded() {
    if (!this.mod) {
      this.mod = await import("./js-entry.js");
    }
    return this.mod;
  }

  async persistCurrentState() {
    if (!this.mod || !this.state) {
      return;
    }
    const exported = this.mod.exportState(this.state);
    await saveState(exported);
  }

  async init() {
    const mod = await this.ensureLoaded();
    let restored = false;
    try {
      const saved = await loadState();
      if (saved && typeof saved === "object" && saved.currentRoom) {
        this.state = mod.importState(saved);
        restored = true;
      }
    } catch {
      restored = false;
    }

    if (!this.state) {
      this.state = mod.initWorld();
      await this.persistCurrentState();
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
    await clearState();
    this.state = mod.initWorld();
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
      const nextState = mod.importState(obj);
      this.state = nextState;
      await this.persistCurrentState();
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

export async function createTransport() {
  const preference = getConfiguredTransportPreference();
  if (preference === "local") {
    return new LocalRacketScriptTransport();
  }
  if (preference === "server") {
    return new ServerApiTransport();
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
        return new ServerApiTransport({ initialPayload: data });
      }
    }
  } catch {
    // Probe failed or timed out; fall back to local RacketScript bundle.
  }

  return new LocalRacketScriptTransport();
}
