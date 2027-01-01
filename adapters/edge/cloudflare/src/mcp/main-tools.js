/**
 * Main Project MCP Server Handler (/api/mcp).
 */

import { assertSameOrigin } from "../edge/auth.js";
import {
  DEFAULT_MAX_SITES_PER_USER,
  MAX_LSL_SOURCE_BYTES,
  MAX_STATE_JSON_BYTES,
  applyStructuredAction,
  buildPureScene,
  buildPureSitemap,
  buildPureVocabulary,
  defaultStateForWorld,
  filterPublicSiteData,
  hydrateSiteState,
  normalizeWorldTemplate,
  stripTransientSessionFlags,
  syncNormalizedTables,
  upsertSiteSpecSource,
  validateLslSource,
} from "../edge/sites.js";
import {
  PROTOCOL_VERSION,
  SERVER_INFO,
  SLUG_RE,
  assertWriteAuth,
  mcpJsonResponse,
  mcpOptionsResponse,
  parseSafeRpcRequest,
  rpcError,
  rpcResult,
  toolContent,
} from "./protocol.js";

const MCP_READ_ONLY_VERBS = new Set(["look", "examine", "travel", "help", "inventory", "search"]);

function resolveDefaultWorldId(engine) {
  const worlds = typeof engine?.listWorlds === "function" ? engine.listWorlds() : [];
  return (Array.isArray(worlds) && worlds[0]?.id) || "custom";
}

export function mainToolDefinitions() {
  return [
    {
      name: "list_worlds",
      description: "List built-in #lang lsl showcase worlds and metadata.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "get_world_scene",
      description: "Get initial or snapshot-based room scene, kinds, and vocabulary for a built-in world.",
      inputSchema: {
        type: "object",
        properties: {
          worldId: {
            type: "string",
            description: "World ID (see list_worlds).",
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: "inspect_lsl_spec",
      description: "Inspect full #lang lsl source, routes, models, relations, and rules for a world.",
      inputSchema: {
        type: "object",
        properties: { worldId: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "compile_lsl_spec",
      description: "Compile and typecheck #lang lsl source text into routes, models, and rulebooks.",
      inputSchema: {
        type: "object",
        required: ["lslSource"],
        properties: { lslSource: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "search_world",
      description: "Search entities across a built-in or custom compiled world.",
      inputSchema: {
        type: "object",
        required: ["query"],
        properties: {
          worldId: { type: "string" },
          lslSource: { type: "string" },
          query: { type: "string" },
          kind: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "run_world_command",
      description:
        "Execute a natural-language parser command or structured verb action against a stateless world snapshot (rulebook-validated).",
      inputSchema: {
        type: "object",
        properties: {
          worldId: { type: "string" },
          lslSource: { type: "string" },
          stateSnapshot: { type: "object" },
          command: { type: "string" },
          verb: { type: "string" },
          direct: { type: "string" },
          indirect: { type: "string" },
          payload: { type: "object" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "list_published_sites",
      description: "List published multi-tenant sites hosted on this Cloudflare Edge Worker.",
      inputSchema: {
        type: "object",
        properties: { handle: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "save_site_spec",
      description:
        "Create or update an owned D1 site with optional #lang lsl spec (requires Passkey session or Bearer write token).",
      inputSchema: {
        type: "object",
        required: ["slug"],
        properties: {
          slug: { type: "string" },
          title: { type: "string" },
          worldTemplate: { type: "string" },
          lslSource: { type: "string" },
          published: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "run_site_action",
      description:
        "Execute a rulebook-checked command or structured verb action against an owned D1 site and persist the state.",
      inputSchema: {
        type: "object",
        required: ["slug"],
        properties: {
          slug: { type: "string" },
          command: { type: "string" },
          verb: { type: "string" },
          direct: { type: "string" },
          indirect: { type: "string" },
          payload: { type: "object" },
        },
        additionalProperties: false,
      },
    },
  ];
}

export async function handleMainMcpRequest(request, env, authCtx, engine) {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return mcpOptionsResponse();

  const tools = mainToolDefinitions();
  if (method === "GET") {
    return mcpJsonResponse({
      ok: true,
      protocol: "mcp",
      protocolVersion: PROTOCOL_VERSION,
      endpoint: "/api/mcp",
      scope: "main",
      serverInfo: SERVER_INFO,
      authenticated: Boolean(authCtx?.user),
      tools: tools.map((t) => t.name),
    });
  }
  if (method !== "POST") {
    return mcpJsonResponse({ ok: false, status: 405, error: "Method not allowed." }, 405);
  }

  const parsed = await parseSafeRpcRequest(request);
  if (parsed.errorResponse) return parsed.errorResponse;
  const { msg } = parsed;

  const id = Object.hasOwn(msg, "id") ? msg.id : undefined;
  const isNotification = id === undefined;

  if (msg.method === "notifications/initialized" || msg.method === "initialized") {
    return isNotification ? new Response(null, { status: 202 }) : mcpJsonResponse(rpcResult(id, {}));
  }
  if (msg.method === "ping") return mcpJsonResponse(rpcResult(id, {}));
  if (msg.method === "initialize") {
    return mcpJsonResponse(
      rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER_INFO,
      }),
    );
  }
  if (msg.method === "tools/list") return mcpJsonResponse(rpcResult(id, { tools }));

  if (msg.method === "resources/list") {
    const resources = [];
    const worldsList = typeof engine?.listWorlds === "function" ? engine.listWorlds() : [];
    for (const w of worldsList) {
      resources.push(
        { uri: `lsl://worlds/${w.id}/spec`, name: `${w.title} (.lsl Spec)`, mimeType: "text/plain" },
        { uri: `lsl://worlds/${w.id}/scene`, name: `${w.title} (Initial Scene JSON)`, mimeType: "application/json" },
      );
    }
    const pubRows = await env.DB.prepare(
      "SELECT s.slug, s.title, u.handle FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.published = 1 ORDER BY s.updated_at DESC LIMIT 50",
    ).all();
    for (const r of pubRows?.results || []) {
      resources.push({
        uri: `lsl://sites/${r.handle}/${r.slug}`,
        name: `${r.title} (@${r.handle}/${r.slug})`,
        mimeType: "application/json",
      });
    }
    return mcpJsonResponse(rpcResult(id, { resources }));
  }

  if (msg.method === "resources/read") {
    const uri = String(msg.params?.uri || "");
    const worldSpecMatch = uri.match(/^lsl:\/\/worlds\/([^/]+)\/spec$/);
    if (worldSpecMatch) {
      if (typeof engine?.getBlueprint !== "function") {
        return mcpJsonResponse(rpcError(id, -32004, `Built-in world specs are unavailable in thin Edge Worker: ${uri}`));
      }
      const bp = engine.getBlueprint(worldSpecMatch[1]);
      return mcpJsonResponse(rpcResult(id, { contents: [{ uri, mimeType: "text/plain", text: bp?.lslSource || "" }] }));
    }
    const worldSceneMatch = uri.match(/^lsl:\/\/worlds\/([^/]+)\/scene$/);
    if (worldSceneMatch) {
      if (typeof engine?.initWorld !== "function" || typeof engine?.getScene !== "function") {
        return mcpJsonResponse(rpcError(id, -32004, `Built-in world scenes are unavailable in thin Edge Worker: ${uri}`));
      }
      const st = engine.initWorld(worldSceneMatch[1]);
      return mcpJsonResponse(
        rpcResult(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(engine.getScene(st), null, 2) }] }),
      );
    }
    const siteMatch = uri.match(/^lsl:\/\/sites\/([^/]+)\/([^/]+)$/);
    if (siteMatch) {
      const row = await env.DB.prepare(
        "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ? AND s.published = 1",
      )
        .bind(siteMatch[1].toLowerCase(), siteMatch[2].toLowerCase())
        .first();
      if (!row) return mcpJsonResponse(rpcError(id, -32004, `Resource not found: ${uri}`));
      const hydrateFn = typeof engine?.hydrateSiteState === "function" ? engine.hydrateSiteState : hydrateSiteState;
      const rawHydrated = await hydrateFn(env, row, null);
      const guestFilter =
        typeof engine?.filterPublicSiteData === "function"
          ? engine.filterPublicSiteData
          : filterPublicSiteData;
      const hydrated = guestFilter(rawHydrated, engine);
      return mcpJsonResponse(
        rpcResult(id, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(
                { handle: row.handle, slug: row.slug, title: row.title, worldTemplate: row.world_template, state: hydrated.state, lslSource: hydrated.lslSource },
                null,
                2,
              ),
            },
          ],
        }),
      );
    }
    return mcpJsonResponse(rpcError(id, -32004, `Unknown resource URI: ${uri}`));
  }

  if (msg.method === "tools/call") {
    const toolName = String(msg.params?.name || "");
    const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {};

    if (toolName === "list_worlds") {
      const worlds = typeof engine?.listWorlds === "function" ? engine.listWorlds() : [];
      return mcpJsonResponse(rpcResult(id, toolContent({ worlds })));
    }
    if (toolName === "get_world_scene") {
      if (typeof engine?.initWorld !== "function") {
        return mcpJsonResponse(
          rpcError(id, -32602, "Built-in world runtime removed from Edge Worker; run locally or supply an #lang lsl spec."),
        );
      }
      const worldId = String(args.worldId || resolveDefaultWorldId(engine));
      const st = engine.initWorld(worldId);
      return mcpJsonResponse(
        rpcResult(id, toolContent({ worldId, scene: engine.getScene(st), sitemap: engine.getSitemap(st), vocabulary: engine.getVocabulary(st) })),
      );
    }
    if (toolName === "inspect_lsl_spec") {
      if (typeof engine?.getBlueprint !== "function") {
        return mcpJsonResponse(
          rpcError(id, -32602, "Built-in world specs removed from Edge Worker; inspect user sites or run locally."),
        );
      }
      const worldId = String(args.worldId || resolveDefaultWorldId(engine));
      return mcpJsonResponse(rpcResult(id, toolContent({ worldId, blueprint: engine.getBlueprint(worldId) })));
    }
    if (toolName === "compile_lsl_spec") {
      const lslSource = typeof args.lslSource === "string" ? args.lslSource : "";
      if (lslSource.length > MAX_LSL_SOURCE_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "lslSource exceeds 128 KB limit."));
      }
      try {
        const res =
          typeof engine?.compileLsl === "function"
            ? engine.compileLsl(lslSource)
            : validateLslSource(lslSource);
        return mcpJsonResponse(rpcResult(id, toolContent(res, !res?.ok)));
      } catch (err) {
        return mcpJsonResponse(
          rpcResult(id, toolContent({ ok: false, errors: [{ line: 1, column: 1, message: err?.message || "Invalid #lang lsl source." }] }, true)),
        );
      }
    }
    if (toolName === "search_world") {
      const query = String(args.query || "");
      const kind = typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : null;
      const customLsl = typeof args.lslSource === "string" && args.lslSource.trim() ? args.lslSource : "";
      if (customLsl.length > MAX_LSL_SOURCE_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "lslSource exceeds 128 KB limit."));
      }
      if (typeof engine?.initWorld === "function" && typeof engine?.searchWorld === "function") {
        let st;
        try {
          st = customLsl
            ? engine.initCustomWorld(customLsl, "custom")
            : engine.initWorld(String(args.worldId || resolveDefaultWorldId(engine)));
        } catch (err) {
          return mcpJsonResponse(rpcError(id, -32602, err?.message || "Unable to initialize world."));
        }
        const hits = engine.searchWorld(st, query, kind);
        return mcpJsonResponse(rpcResult(id, toolContent({ query, count: hits.length, hits })));
      }
      if (!customLsl) {
        return mcpJsonResponse(rpcError(id, -32602, "Provide lslSource for thin Edge Worker search_world."));
      }
      const validated = validateLslSource(customLsl);
      if (!validated.ok) {
        return mcpJsonResponse(rpcError(id, -32602, validated.errors?.[0]?.message || "Invalid lslSource."));
      }
      const qLower = query.trim().toLowerCase();
      const things = Array.isArray(validated.blueprint?.initialThings) ? validated.blueprint.initialThings : [];
      const hits = things.filter((t) => {
        if (!t) return false;
        if (kind && t.kind !== kind) return false;
        if (!qLower) return true;
        const hay = `${t.id || ""} ${t.name || ""} ${t.description || ""} ${JSON.stringify(t.properties || {})}`.toLowerCase();
        return hay.includes(qLower);
      });
      return mcpJsonResponse(rpcResult(id, toolContent({ query, count: hits.length, hits })));
    }
    if (toolName === "run_world_command") {
      if (typeof args.lslSource === "string" && args.lslSource.length > MAX_LSL_SOURCE_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "lslSource exceeds 128 KB limit."));
      }
      if (args.stateSnapshot && typeof args.stateSnapshot === "object") {
        const snapLsl = typeof args.stateSnapshot.lslSource === "string" ? args.stateSnapshot.lslSource : "";
        if (snapLsl.length > MAX_LSL_SOURCE_BYTES) {
          return mcpJsonResponse(rpcError(id, -32602, "stateSnapshot.lslSource exceeds 128 KB limit."));
        }
        const snapJsonLen = JSON.stringify(args.stateSnapshot).length;
        if (snapJsonLen > MAX_STATE_JSON_BYTES) {
          return mcpJsonResponse(rpcError(id, -32602, "stateSnapshot exceeds 512 KB limit."));
        }
      }
      if (typeof engine?.initWorld === "function" && typeof engine?.runAction === "function") {
        let st;
        try {
          if (args.stateSnapshot && typeof args.stateSnapshot === "object") {
            st = engine.importState(args.stateSnapshot, args.worldId || undefined);
          } else if (typeof args.lslSource === "string" && args.lslSource.trim()) {
            st = engine.initCustomWorld(args.lslSource, "custom");
          } else {
            st = engine.initWorld(String(args.worldId || resolveDefaultWorldId(engine)));
          }
        } catch (err) {
          return mcpJsonResponse(rpcError(id, -32602, err?.message || "Unable to load world state."));
        }
        const res =
          typeof args.command === "string" && args.command.trim()
            ? engine.runCommand(st, args.command)
            : engine.runAction(st, String(args.verb || "look"), args.direct ?? false, args.indirect ?? false, args.payload && typeof args.payload === "object" ? args.payload : {});
        const outState = res?.state ? engine.exportState(res.state) : null;
        return mcpJsonResponse(
          rpcResult(
            id,
            toolContent(
              { ok: Boolean(res?.ok), status: Number(res?.status || 200), messages: res?.messages || [], diffs: res?.diffs || [], scene: res?.scene || null, ...(outState ? { stateSnapshot: outState } : {}) },
              !res?.ok,
            ),
          ),
        );
      }
      const rawLsl =
        (typeof args.lslSource === "string" && args.lslSource.trim()) ||
        (typeof args.stateSnapshot?.lslSource === "string" && args.stateSnapshot.lslSource.trim()) ||
        "";
      const bp = rawLsl ? validateLslSource(rawLsl)?.blueprint || null : null;
      const baseState =
        args.stateSnapshot && typeof args.stateSnapshot === "object"
          ? structuredClone(args.stateSnapshot)
          : defaultStateForWorld(String(args.worldId || "custom"), bp);
      const res = applyStructuredAction(
        baseState,
        {
          verb: String(args.verb || "look"),
          direct: args.direct ?? false,
          indirect: args.indirect ?? false,
          payload: args.payload && typeof args.payload === "object" ? args.payload : {},
        },
        null,
        bp,
      );
      const outState = res?.state ? stripTransientSessionFlags(res.state) : null;
      const outScene = outState ? buildPureScene(outState, bp) : null;
      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent(
            { ok: Boolean(res?.ok), status: Number(res?.status || 200), messages: res?.messages || [], diffs: res?.diffs || [], scene: outScene, ...(outState ? { stateSnapshot: outState } : {}) },
            !res?.ok,
          ),
        ),
      );
    }
    if (toolName === "list_published_sites") {
      const handleFilter = typeof args.handle === "string" && args.handle.trim() ? args.handle.trim().toLowerCase() : null;
      const stmt = handleFilter
        ? env.DB.prepare("SELECT s.slug, s.title, s.world_template, s.updated_at, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.published = 1 AND u.handle = ? ORDER BY s.updated_at DESC LIMIT 50").bind(handleFilter)
        : env.DB.prepare("SELECT s.slug, s.title, s.world_template, s.updated_at, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.published = 1 ORDER BY s.updated_at DESC LIMIT 50");
      const rows = await stmt.all();
      const sites = (rows?.results || []).map((r) => ({
        handle: r.handle,
        displayName: r.display_name,
        slug: r.slug,
        title: r.title,
        worldTemplate: r.world_template,
        url: `/u/${r.handle}/${r.slug}`,
        mcpUrl: `/u/${r.handle}/${r.slug}/mcp`,
        updatedAt: r.updated_at,
      }));
      return mcpJsonResponse(rpcResult(id, toolContent({ sites })));
    }
    if (toolName === "save_site_spec") {
      if (authCtx?.via === "session") {
        const originErr = assertSameOrigin(request, env);
        if (originErr) return originErr;
      }
      const slug = String(args.slug || "").trim().toLowerCase();
      if (!SLUG_RE.test(slug)) return mcpJsonResponse(rpcError(id, -32602, "Invalid site slug."));
      const gate = assertWriteAuth(authCtx, slug);
      if (!gate.ok) return mcpJsonResponse(rpcError(id, gate.code, gate.message));
      const user = authCtx.user;
      const hasLsl = typeof args.lslSource === "string" && args.lslSource.trim().length > 0;
      if (hasLsl && args.lslSource.length > MAX_LSL_SOURCE_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "lslSource exceeds 128 KB limit."));
      }
      const normFn = typeof engine?.normalizeWorldTemplate === "function" ? engine.normalizeWorldTemplate : normalizeWorldTemplate;
      const defaultStateFn = typeof engine?.defaultStateForWorld === "function" ? engine.defaultStateForWorld : defaultStateForWorld;
      const stripFn = typeof engine?.stripTransientSessionFlags === "function" ? engine.stripTransientSessionFlags : stripTransientSessionFlags;
      const upsertSpecFn = typeof engine?.upsertSiteSpecSource === "function" ? engine.upsertSiteSpecSource : upsertSiteSpecSource;
      const syncTablesFn = typeof engine?.syncNormalizedTables === "function" ? engine.syncNormalizedTables : syncNormalizedTables;

      const worldTemplate =
        normFn(args.worldTemplate) ||
        (hasLsl ? "custom" : resolveDefaultWorldId(engine));
      if (worldTemplate === "custom" && !hasLsl) return mcpJsonResponse(rpcError(id, -32602, "Custom sites require lslSource."));

      let compiled = null;
      let initExport = defaultStateFn(worldTemplate);
      try {
        if (hasLsl) {
          compiled =
            typeof engine?.compileLsl === "function"
              ? engine.compileLsl(args.lslSource)
              : validateLslSource(args.lslSource);
          if (!compiled?.ok) {
            return mcpJsonResponse(rpcResult(id, toolContent({ ok: false, status: 422, errors: compiled?.errors || [] }, true)));
          }
          initExport =
            typeof engine?.initCustomWorld === "function" && typeof engine?.exportState === "function"
              ? stripFn(engine.exportState(engine.initCustomWorld(args.lslSource, worldTemplate)))
              : stripFn(defaultStateFn(worldTemplate, compiled.blueprint));
        } else if (typeof engine?.initWorld === "function" && typeof engine?.exportState === "function") {
          initExport = stripFn(engine.exportState(engine.initWorld(worldTemplate)));
        } else {
          initExport = stripFn(defaultStateFn(worldTemplate));
        }
      } catch (err) {
        return mcpJsonResponse(rpcError(id, -32602, err?.message || "Invalid #lang lsl specification."));
      }

      const serializedState = JSON.stringify(initExport);
      if (serializedState.length > MAX_STATE_JSON_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "Compiled state exceeds 512 KB limit."));
      }

      const existing = await env.DB.prepare("SELECT * FROM sites WHERE owner_user_id = ? AND slug = ?").bind(user.id, slug).first();
      const published = typeof args.published === "boolean" ? (args.published ? 1 : 0) : existing ? Number(existing.published) : 0;
      const title = typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 120) : compiled?.blueprint?.title || existing?.title || slug;

      if (existing) {
        await env.DB.prepare("UPDATE sites SET title = ?, world_template = ?, state_json = ?, published = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?")
          .bind(title, worldTemplate, serializedState, published, existing.id)
          .run();
        if (hasLsl) await upsertSpecFn(env, existing.id, args.lslSource);
        await syncTablesFn(env, existing.id, initExport);
      } else {
        const maxSites = Number.isFinite(Number(env?.MAX_SITES_PER_USER)) && Number(env?.MAX_SITES_PER_USER) > 0
          ? Math.floor(Number(env.MAX_SITES_PER_USER))
          : DEFAULT_MAX_SITES_PER_USER;
        const userSitesRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM sites WHERE owner_user_id = ?").bind(user.id).first();
        if (Number(userSitesRow?.cnt || 0) >= maxSites) {
          return mcpJsonResponse(rpcError(id, -32003, "Maximum sites per user quota reached."));
        }
        const siteId = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)")
          .bind(siteId, user.id, slug, title, worldTemplate, serializedState, published)
          .run();
        if (hasLsl) await upsertSpecFn(env, siteId, args.lslSource);
        await syncTablesFn(env, siteId, initExport);
      }

      return mcpJsonResponse(
        rpcResult(id, toolContent({ ok: true, slug, title, worldTemplate, published: Boolean(published), url: `/u/${user.handle}/${slug}`, mcpUrl: `/u/${user.handle}/${slug}/mcp` })),
      );
    }
    if (toolName === "run_site_action") {
      if (authCtx?.via === "session") {
        const originErr = assertSameOrigin(request, env);
        if (originErr) return originErr;
      }
      const slug = String(args.slug || "").trim().toLowerCase();
      if (!SLUG_RE.test(slug)) return mcpJsonResponse(rpcError(id, -32602, "Invalid site slug."));
      const gate = assertWriteAuth(authCtx, slug);
      if (!gate.ok) return mcpJsonResponse(rpcError(id, gate.code, gate.message));
      const siteRow = await env.DB.prepare("SELECT * FROM sites WHERE owner_user_id = ? AND slug = ?").bind(authCtx.user.id, slug).first();
      if (!siteRow) return mcpJsonResponse(rpcError(id, -32004, `Site '${slug}' not found for authenticated user.`));
      const effectiveRole =
        authCtx?.user?.role === "admin" || authCtx?.user?.role === "super_admin"
          ? authCtx.user.role
          : "owner";
      const userCtx = {
        id: authCtx.user.id,
        handle: authCtx.user.handle,
        role: effectiveRole,
      };
      const hydrateFn = typeof engine?.hydrateSiteState === "function" ? engine.hydrateSiteState : hydrateSiteState;
      const stripFn = typeof engine?.stripTransientSessionFlags === "function" ? engine.stripTransientSessionFlags : stripTransientSessionFlags;
      const syncTablesFn = typeof engine?.syncNormalizedTables === "function" ? engine.syncNormalizedTables : syncNormalizedTables;
      const hydrated = await hydrateFn(env, siteRow, userCtx);

      let execRes;
      let outScene = null;
      if (hydrated.wrapped && typeof engine?.runAction === "function") {
        execRes =
          typeof args.command === "string" && args.command.trim()
            ? engine.runCommand(hydrated.wrapped, args.command)
            : engine.runAction(hydrated.wrapped, String(args.verb || "look"), args.direct ?? false, args.indirect ?? false, args.payload && typeof args.payload === "object" ? args.payload : {});
        outScene = execRes?.scene || null;
      } else {
        if (typeof args.command === "string" && args.command.trim() && !args.verb) {
          return mcpJsonResponse(rpcError(id, -32602, "Thin Edge MCP run_site_action requires structured verb/direct/payload."));
        }
        execRes = applyStructuredAction(
          hydrated.state,
          {
            verb: String(args.verb || "look"),
            direct: args.direct ?? false,
            indirect: args.indirect ?? false,
            payload: args.payload && typeof args.payload === "object" ? args.payload : {},
          },
          userCtx,
          hydrated.blueprint || null,
        );
        outScene = execRes?.state ? buildPureScene(execRes.state, hydrated.blueprint || null) : null;
      }

      const diffs = Array.isArray(execRes?.diffs) ? execRes.diffs : [];
      const verbLower = typeof args.verb === "string" ? args.verb.trim().toLowerCase() : "";
      const isReadOnlyNoDiff =
        diffs.length === 0 &&
        args.command === undefined &&
        MCP_READ_ONLY_VERBS.has(verbLower);
      if (execRes?.ok && execRes.state && !isReadOnlyNoDiff) {
        const nextExport = hydrated.wrapped && typeof engine?.exportState === "function"
          ? stripFn(engine.exportState(execRes.state))
          : stripFn(execRes.state);
        const serializedNext = JSON.stringify(nextExport);
        if (serializedNext.length > MAX_STATE_JSON_BYTES) {
          return mcpJsonResponse(rpcError(id, -32602, "Resulting state exceeds 512 KB limit."));
        }
        await env.DB.prepare("UPDATE sites SET state_json = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?")
          .bind(serializedNext, siteRow.id)
          .run();
        await syncTablesFn(env, siteRow.id, nextExport);
      }
      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent({ ok: Boolean(execRes?.ok), status: Number(execRes?.status || 200), messages: execRes?.messages || [], diffs: execRes?.diffs || [], scene: outScene }, !execRes?.ok),
        ),
      );
    }

    return mcpJsonResponse(rpcError(id, -32601, `Unknown MCP tool: ${toolName}`));
  }

  return mcpJsonResponse(rpcError(id, -32601, `Unsupported MCP method: ${msg.method}`));
}
