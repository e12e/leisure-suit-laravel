#!/usr/bin/env node
/**
 * Zero-dependency Node 24 MCP stdio server for Leisure Suit Laravel.
 *
 * Modes:
 *  - Local bundle mode (default): runs directly against ../dist/js-entry.js
 *  - Remote proxy mode (--url <endpoint> or LSL_MCP_URL env): forwards
 *    JSON-RPC 2.0 requests to /api/mcp or /u/:handle/:slug/mcp with optional
 *    Authorization: Bearer <LSL_MCP_TOKEN>.
 */

import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = {
  name: "leisure-suit-laravel-stdio-mcp",
  version: "3.0.0",
};

function parseCliArgs(argv) {
  let url = process.env.LSL_MCP_URL || "";
  let world = process.env.LSL_WORLD || "leftys-bar";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) {
      url = argv[i + 1];
      i += 1;
    } else if (arg === "--world" && argv[i + 1]) {
      world = argv[i + 1];
      i += 1;
    }
  }
  return {
    url: url.trim(),
    world: world.trim() || "leftys-bar",
    token: (process.env.LSL_MCP_TOKEN || "").trim(),
  };
}

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function toolContent(payload, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

const LOCAL_TOOLS = [
  {
    name: "list_worlds",
    description: "List built-in #lang lsl worlds.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_world_scene",
    description: "Get the current scene, sitemap, and vocabulary for a world.",
    inputSchema: {
      type: "object",
      properties: { worldId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "inspect_lsl_spec",
    description: "Inspect #lang lsl blueprint and source for a world.",
    inputSchema: {
      type: "object",
      properties: { worldId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "compile_lsl_spec",
    description: "Compile and typecheck #lang lsl source text.",
    inputSchema: {
      type: "object",
      required: ["lslSource"],
      properties: { lslSource: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "search_world",
    description: "Search records across the active world state.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        worldId: { type: "string" },
        query: { type: "string" },
        kind: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "run_world_command",
    description: "Execute a parser command against a session world state.",
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: {
        worldId: { type: "string" },
        command: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "run_world_action",
    description: "Execute a structured (verb, direct, indirect, payload) action via core/ rulebooks.",
    inputSchema: {
      type: "object",
      required: ["verb"],
      properties: {
        worldId: { type: "string" },
        verb: { type: "string" },
        direct: { type: "string" },
        indirect: { type: "string" },
        payload: { type: "object" },
      },
      additionalProperties: false,
    },
  },
];

async function createLocalHandler(defaultWorld) {
  const entryPath = path.join(REPO_ROOT, "dist", "js-entry.js");
  const mod = await import(pathToFileURL(entryPath).href);
  const states = new Map();

  function getOrInitState(worldId) {
    const wid = String(worldId || defaultWorld || "leftys-bar").trim() || "leftys-bar";
    if (!states.has(wid)) {
      states.set(wid, mod.initWorld(wid));
    }
    return { wid, state: states.get(wid) };
  }

  return async function handleLocalRpc(msg) {
    const id = Object.hasOwn(msg, "id") ? msg.id : undefined;
    if (msg.method === "notifications/initialized" || msg.method === "initialized") {
      return id === undefined ? null : rpcResult(id, {});
    }
    if (msg.method === "ping") {
      return rpcResult(id, {});
    }
    if (msg.method === "initialize") {
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER_INFO,
      });
    }
    if (msg.method === "tools/list") {
      return rpcResult(id, { tools: LOCAL_TOOLS });
    }
    if (msg.method === "resources/list") {
      const resources = mod.listWorlds().map((w) => ({
        uri: `lsl://worlds/${w.id}/spec`,
        name: `${w.title} Spec`,
        mimeType: "text/plain",
      }));
      return rpcResult(id, { resources });
    }
    if (msg.method === "resources/read") {
      const uri = String(msg.params?.uri || "");
      const m = uri.match(/^lsl:\/\/worlds\/([^/]+)\/spec$/);
      if (!m) {
        return rpcError(id, -32004, `Unknown resource URI: ${uri}`);
      }
      const bp = mod.getBlueprint(m[1]);
      return rpcResult(id, {
        contents: [{ uri, mimeType: "text/plain", text: bp?.lslSource || "" }],
      });
    }
    if (msg.method === "tools/call") {
      const name = String(msg.params?.name || "");
      const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {};
      if (name === "list_worlds") {
        return rpcResult(id, toolContent({ worlds: mod.listWorlds() }));
      }
      if (name === "get_world_scene") {
        const { wid, state } = getOrInitState(args.worldId);
        return rpcResult(
          id,
          toolContent({
            worldId: wid,
            scene: mod.getScene(state),
            sitemap: mod.getSitemap(state),
            vocabulary: mod.getVocabulary(state),
          }),
        );
      }
      if (name === "inspect_lsl_spec") {
        const wid = String(args.worldId || defaultWorld);
        return rpcResult(id, toolContent({ worldId: wid, blueprint: mod.getBlueprint(wid) }));
      }
      if (name === "compile_lsl_spec") {
        const res = mod.compileLsl(String(args.lslSource || ""));
        return rpcResult(id, toolContent(res, !res?.ok));
      }
      if (name === "search_world") {
        const { state } = getOrInitState(args.worldId);
        const hits = mod.searchWorld(
          state,
          String(args.query || ""),
          typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : null,
        );
        return rpcResult(id, toolContent({ query: args.query, count: hits.length, hits }));
      }
      if (name === "run_world_command") {
        const { wid, state } = getOrInitState(args.worldId);
        const res = mod.runCommand(state, String(args.command || ""));
        if (res?.ok && res.state) {
          states.set(wid, res.state);
        }
        return rpcResult(
          id,
          toolContent(
            {
              ok: Boolean(res?.ok),
              status: Number(res?.status || 200),
              messages: res?.messages || [],
              diffs: res?.diffs || [],
              scene: res?.scene || null,
            },
            !res?.ok,
          ),
        );
      }
      if (name === "run_world_action") {
        const { wid, state } = getOrInitState(args.worldId);
        const res = mod.runAction(
          state,
          String(args.verb || "look"),
          args.direct ?? false,
          args.indirect ?? false,
          args.payload && typeof args.payload === "object" ? args.payload : {},
        );
        if (res?.ok && res.state) {
          states.set(wid, res.state);
        }
        return rpcResult(
          id,
          toolContent(
            {
              ok: Boolean(res?.ok),
              status: Number(res?.status || 200),
              messages: res?.messages || [],
              diffs: res?.diffs || [],
              scene: res?.scene || null,
            },
            !res?.ok,
          ),
        );
      }
      return rpcError(id, -32601, `Unknown MCP tool: ${name}`);
    }
    return rpcError(id, -32601, `Unsupported MCP method: ${msg.method}`);
  };
}

function createRemoteHandler(url, token) {
  return async function handleRemoteRpc(msg) {
    const id = Object.hasOwn(msg, "id") ? msg.id : undefined;
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(msg),
    });
    if (resp.status === 202 || id === undefined) {
      return null;
    }
    const text = await resp.text();
    if (!text.trim()) {
      return id === undefined ? null : rpcError(id, -32603, `Empty response from ${url}`);
    }
    return JSON.parse(text);
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const handler = opts.url
    ? createRemoteHandler(opts.url, opts.token)
    : await createLocalHandler(opts.world);

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeMessage(rpcError(null, -32700, "Parse error: invalid JSON."));
      continue;
    }
    try {
      const response = await handler(parsed);
      if (response) {
        writeMessage(response);
      }
    } catch (err) {
      writeMessage(rpcError(parsed?.id ?? null, -32603, err?.message || "Internal MCP error."));
    }
  }
}

main().catch((err) => {
  process.stderr.write(`${err?.stack || err?.message || String(err)}\n`);
  process.exitCode = 1;
});
