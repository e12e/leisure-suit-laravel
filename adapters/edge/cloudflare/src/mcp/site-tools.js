/**
 * Per-Generated-Site MCP Server Handler (/u/:handle/:slug/mcp).
 * Includes normalized revision history and wikilink backlink tools.
 */

import { computeBacklinks } from "../../../../browser/web/modes/markdown.js";
import { assertSameOrigin } from "../edge/auth.js";
import {
  buildTicketPatchAndTest,
  ensureTicketsTable,
  evalTier1InTicket,
  redactTicketData,
} from "../edge/tickets.js";
import {
  MAX_LSL_SOURCE_BYTES,
  MAX_STATE_JSON_BYTES,
  applyStructuredAction,
  buildPureScene,
  buildPureVocabulary,
  defaultStateForWorld,
  filterPublicSiteData,
  hydrateSiteState,
  recordNormalizedRevision,
  stripTransientSessionFlags,
  syncNormalizedTables,
  upsertSiteSpecSource,
  validateLslSource,
} from "../edge/sites.js";
import {
  PROTOCOL_VERSION,
  SERVER_INFO,
  assertWriteAuth,
  mcpJsonResponse,
  mcpOptionsResponse,
  parseSafeRpcRequest,
  rpcError,
  rpcResult,
  toolContent,
} from "./protocol.js";

const SITE_MCP_READ_ONLY_VERBS = new Set(["look", "examine", "travel", "help", "inventory", "search"]);

export function siteToolDefinitions() {
  return [
    {
      name: "get_site_overview",
      description: "Get title, author handle, template, routes, and record summary for this generated site.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "list_rooms",
      description: "List compiled rooms, routes, exits, and entity counts for this site.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "get_room_scene",
      description: "Get room details, things, kinds schema, and vocabulary (optionally traveling in-memory to roomId).",
      inputSchema: {
        type: "object",
        properties: { roomId: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "list_records",
      description: "List all records/entities stored in this site, optionally filtered by kind or roomId.",
      inputSchema: {
        type: "object",
        properties: { kind: { type: "string" }, roomId: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "get_record_revisions",
      description: "Inspect saved revision snapshots for a record ID.",
      inputSchema: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "list_backlinks",
      description: "List records that link to a target record via [[wikilinks]].",
      inputSchema: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "search_site",
      description: "Full-text search across records in this generated site.",
      inputSchema: {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string" }, kind: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "get_lsl_spec",
      description: "Read the underlying #lang lsl specification and blueprint for this site.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "run_action",
      description:
        "Run a natural-language command or structured action on this site via #lang lsl rulebooks (requires owner auth).",
      inputSchema: {
        type: "object",
        properties: {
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
      name: "create_record",
      description: "Create a validated record of `kind` via core/ rulebooks and field validators (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["kind"],
        properties: {
          kind: { type: "string" },
          roomId: { type: "string" },
          payload: { type: "object" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "update_record",
      description: "Update an existing record via core/ rulebooks, ownership checks, and validators (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["id", "payload"],
        properties: { id: { type: "string" }, payload: { type: "object" } },
        additionalProperties: false,
      },
    },
    {
      name: "delete_record",
      description: "Delete a record via core/ rulebooks and ownership guards (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "update_lsl_spec",
      description: "Compile and update this site's #lang lsl specification and metadata (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["lslSource"],
        properties: {
          lslSource: { type: "string" },
          title: { type: "string" },
          published: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "list_tickets",
      description: "List halted or pending Seaside execution tickets for this site (requires owner auth).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "inspect_ticket",
      description: "Inspect a redacted execution ticket snapshot and rule trace (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["ticketId"],
        properties: { ticketId: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "eval_in_ticket",
      description: "Run Tier 1 sandboxed declarative #lang lsl / IR evaluation against a ticket snapshot (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["ticketId", "expr"],
        properties: { ticketId: { type: "string" }, expr: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "hotfix_ticket",
      description: "Validate and store a patched #lang lsl source fix for a halted ticket (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["ticketId", "lslSource"],
        properties: { ticketId: { type: "string" }, lslSource: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "resume_ticket",
      description: "Mark a patched execution ticket ready to resume for the user session (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["ticketId"],
        properties: { ticketId: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "export_ticket_patch",
      description: "Export a redacted unified Git patch and regression test for a ticket (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["ticketId"],
        properties: { ticketId: { type: "string" }, lslSource: { type: "string" } },
        additionalProperties: false,
      },
    },
  ];
}

function filterGuestVocabulary(vocab, scene) {
  if (!vocab || typeof vocab !== "object") return vocab;
  const visiblePool = Array.isArray(scene?.things)
    ? [...scene.things, ...(Array.isArray(scene?.inventory) ? scene.inventory : [])]
    : Array.isArray(scene?.allThings)
      ? scene.allThings
      : [];
  const invPool = Array.isArray(scene?.inventory)
    ? scene.inventory
    : Array.isArray(scene?.allThings)
      ? scene.allThings
      : [];
  const visibleIds = new Set(visiblePool.map((t) => String(t?.id ?? "")));
  const invIds = new Set(invPool.map((t) => String(t?.id ?? "")));
  return {
    ...vocab,
    ...(Array.isArray(vocab["visible-things"])
      ? {
          "visible-things": vocab["visible-things"].filter(
            (entry) => Array.isArray(entry) && visibleIds.has(String(entry[0] ?? "")),
          ),
        }
      : {}),
    ...(Array.isArray(vocab.inventory)
      ? {
          inventory: vocab.inventory.filter(
            (entry) => Array.isArray(entry) && invIds.has(String(entry[0] ?? "")),
          ),
        }
      : {}),
  };
}

export async function handleSiteMcpRequest(request, env, rawHandle, rawSlug, authCtx, engine) {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return mcpOptionsResponse();

  const handle = String(rawHandle || "").trim().toLowerCase();
  const slug = String(rawSlug || "").trim().toLowerCase();
  const row = await env.DB.prepare(
    "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ?",
  )
    .bind(handle, slug)
    .first();
  if (!row) return mcpJsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);

  const isOwner = Boolean(
    authCtx?.user &&
      authCtx.user.id === row.owner_user_id &&
      (!authCtx.siteSlug || authCtx.siteSlug === slug),
  );
  if (!row.published && !isOwner) {
    return mcpJsonResponse({ ok: false, status: 404, error: "Published site not found." }, 404);
  }

  const tools = siteToolDefinitions();
  if (method === "GET") {
    return mcpJsonResponse({
      ok: true,
      protocol: "mcp",
      protocolVersion: PROTOCOL_VERSION,
      endpoint: `/u/${handle}/${slug}/mcp`,
      scope: "site",
      handle,
      slug,
      title: row.title,
      published: Boolean(row.published),
      ownerAuthenticated: isOwner,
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
        serverInfo: { ...SERVER_INFO, site: `${handle}/${slug}` },
      }),
    );
  }
  if (msg.method === "tools/list") return mcpJsonResponse(rpcResult(id, { tools }));

  if (msg.method === "resources/list") {
    return mcpJsonResponse(
      rpcResult(id, {
        resources: [
          { uri: `lsl://site/${handle}/${slug}/spec`, name: `${row.title} Spec`, mimeType: "text/plain" },
          { uri: `lsl://site/${handle}/${slug}/scene`, name: `${row.title} Scene`, mimeType: "application/json" },
          { uri: `lsl://site/${handle}/${slug}/sitemap`, name: `${row.title} Sitemap`, mimeType: "application/json" },
        ],
      }),
    );
  }

  const effectiveRole =
    authCtx?.user?.role === "admin" || authCtx?.user?.role === "super_admin"
      ? authCtx.user.role
      : "owner";
  const userCtx = isOwner
    ? { id: authCtx.user.id, handle: authCtx.user.handle, role: effectiveRole }
    : null;
  const hydrateFn = typeof engine?.hydrateSiteState === "function" ? engine.hydrateSiteState : hydrateSiteState;
  const hydrated = await hydrateFn(env, row, userCtx);
  const guestFilter =
    typeof engine?.filterPublicSiteData === "function"
      ? engine.filterPublicSiteData
      : filterPublicSiteData;
  const visibleHydrated = isOwner ? hydrated : guestFilter(hydrated, engine);
  const visibleThingIds = new Set(
    (Array.isArray(visibleHydrated.state?.things) ? visibleHydrated.state.things : []).map((t) =>
      String(t.id),
    ),
  );

  if (msg.method === "resources/read") {
    const uri = String(msg.params?.uri || "");
    if (uri === `lsl://site/${handle}/${slug}/spec`) {
      return mcpJsonResponse(
        rpcResult(id, { contents: [{ uri, mimeType: "text/plain", text: hydrated.lslSource || hydrated.blueprint?.lslSource || "" }] }),
      );
    }
    if (uri === `lsl://site/${handle}/${slug}/scene`) {
      return mcpJsonResponse(
        rpcResult(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(visibleHydrated.scene || visibleHydrated.state, null, 2) }] }),
      );
    }
    if (uri === `lsl://site/${handle}/${slug}/sitemap`) {
      return mcpJsonResponse(
        rpcResult(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(hydrated.sitemap || { rooms: [] }, null, 2) }] }),
      );
    }
    return mcpJsonResponse(rpcError(id, -32004, `Unknown site resource URI: ${uri}`));
  }

  if (msg.method === "tools/call") {
    const toolName = String(msg.params?.name || "");
    const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {};

    if (toolName === "get_site_overview") {
      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent({
            handle,
            author: row.display_name,
            slug,
            title: row.title,
            worldTemplate: row.world_template,
            published: Boolean(row.published),
            currentRoom: visibleHydrated.state?.currentRoom || "",
            recordCount: Array.isArray(visibleHydrated.state?.things) ? visibleHydrated.state.things.length : 0,
            routes: hydrated.sitemap?.rooms || [],
            mcpEndpoint: `/u/${handle}/${slug}/mcp`,
          }),
        ),
      );
    }
    if (toolName === "list_rooms") {
      return mcpJsonResponse(rpcResult(id, toolContent({ rooms: hydrated.sitemap?.rooms || hydrated.blueprint?.routes || [] })));
    }
    if (toolName === "get_room_scene") {
      if (hydrated.wrapped && typeof engine?.runAction === "function") {
        let targetWrapped = hydrated.wrapped;
        if (typeof args.roomId === "string" && args.roomId.trim()) {
          const moved = engine.runAction(targetWrapped, "travel", args.roomId.trim(), false, {});
          if (!moved?.ok) {
            return mcpJsonResponse(rpcResult(id, toolContent({ ok: false, status: moved?.status || 404, messages: moved?.messages || ["Unable to view room."] }, true)));
          }
          targetWrapped = moved.state;
        }
        const rawScene = engine.getScene(targetWrapped);
        const scene = isOwner
          ? rawScene
          : guestFilter({ wrapped: targetWrapped, sitemap: hydrated.sitemap, state: visibleHydrated.state, scene: rawScene }, engine).scene;
        const rawVocab = typeof engine?.getVocabulary === "function" ? engine.getVocabulary(targetWrapped) : null;
        const vocab = !isOwner && rawVocab ? filterGuestVocabulary(rawVocab, scene) : rawVocab;
        return mcpJsonResponse(rpcResult(id, toolContent({ scene, vocabulary: vocab })));
      }

      const targetRoomId =
        typeof args.roomId === "string" && args.roomId.trim()
          ? args.roomId.trim()
          : visibleHydrated.state?.currentRoom || "lobby";
      const roomsList = Array.isArray(hydrated.sitemap?.rooms) ? hydrated.sitemap.rooms : [];
      const roomMeta = roomsList.find((r) => r && String(r.id) === targetRoomId);
      if (roomsList.length > 0 && !roomMeta && typeof args.roomId === "string" && args.roomId.trim()) {
        return mcpJsonResponse(
          rpcResult(id, toolContent({ ok: false, status: 404, messages: [`Room '${targetRoomId}' not found.`] }, true)),
        );
      }
      if (!isOwner && roomMeta?.locked === true) {
        return mcpJsonResponse(
          rpcResult(id, toolContent({ ok: false, status: 403, messages: ["Access denied."] }, true)),
        );
      }
      const nextStateForRoom = { ...(visibleHydrated.state || {}), currentRoom: targetRoomId };
      const rawScene = buildPureScene(nextStateForRoom, hydrated.blueprint || null);
      const scene = isOwner
        ? rawScene
        : guestFilter({ wrapped: null, sitemap: hydrated.sitemap, state: nextStateForRoom, scene: rawScene }, engine).scene;
      const rawVocab = buildPureVocabulary(scene, hydrated.blueprint || null);
      const vocab = !isOwner && rawVocab ? filterGuestVocabulary(rawVocab, scene) : rawVocab;
      return mcpJsonResponse(rpcResult(id, toolContent({ scene, vocabulary: vocab })));
    }
    if (toolName === "list_records") {
      const things = Array.isArray(visibleHydrated.state?.things) ? visibleHydrated.state.things : [];
      const kindFilter = typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : null;
      const roomFilter = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : null;
      const filtered = things.filter((t) => (!kindFilter || t.kind === kindFilter) && (!roomFilter || t.roomId === roomFilter));
      return mcpJsonResponse(rpcResult(id, toolContent({ count: filtered.length, records: filtered })));
    }
    if (toolName === "get_record_revisions") {
      const recId = String(args.id || "").trim();
      if (!recId) return mcpJsonResponse(rpcError(id, -32602, "Record id is required."));
      if (!isOwner && !visibleThingIds.has(recId)) {
        return mcpJsonResponse(rpcResult(id, toolContent({ id: recId, count: 0, revisions: [] })));
      }
      const dbRevs = await env.DB.prepare(
        "SELECT version, snapshot_json, created_at FROM site_revisions WHERE site_id = ? AND record_id = ? ORDER BY version DESC LIMIT 50",
      )
        .bind(row.id, recId)
        .all()
        .catch(() => ({ results: [] }));
      const fromDb = (dbRevs?.results || []).map((r) => {
        if (!isOwner) {
          return { version: r.version, createdAt: r.created_at };
        }
        try {
          return { ...JSON.parse(r.snapshot_json), createdAt: r.created_at };
        } catch {
          return { version: r.version, createdAt: r.created_at };
        }
      });
      const stateRevs = Array.isArray(visibleHydrated.state?.revisions?.[recId])
        ? isOwner
          ? visibleHydrated.state.revisions[recId]
          : visibleHydrated.state.revisions[recId].map((rev) => ({
              version: rev?.version ?? null,
              createdAt: rev?.createdAt ?? rev?.timestamp ?? null,
            }))
        : [];
      const revisions = fromDb.length > 0 ? fromDb : stateRevs;
      return mcpJsonResponse(rpcResult(id, toolContent({ id: recId, count: revisions.length, revisions })));
    }
    if (toolName === "list_backlinks") {
      const targetId = String(args.id || "").trim();
      if (!targetId) return mcpJsonResponse(rpcError(id, -32602, "Record id is required."));
      if (!isOwner && !visibleThingIds.has(targetId)) {
        return mcpJsonResponse(rpcResult(id, toolContent({ id: targetId, count: 0, backlinks: [] })));
      }
      const things = Array.isArray(visibleHydrated.state?.things) ? visibleHydrated.state.things : [];
      const backlinks = computeBacklinks(things).get(targetId) || [];
      return mcpJsonResponse(rpcResult(id, toolContent({ id: targetId, count: backlinks.length, backlinks })));
    }
    if (toolName === "search_site") {
      const query = String(args.query || "");
      const kind = typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : null;
      let rawHits;
      if (hydrated.wrapped && typeof engine?.searchWorld === "function") {
        rawHits = engine.searchWorld(hydrated.wrapped, query, kind);
      } else {
        const qLower = query.trim().toLowerCase();
        const things = Array.isArray(visibleHydrated.state?.things) ? visibleHydrated.state.things : [];
        rawHits = things.filter((t) => {
          if (!t) return false;
          if (kind && t.kind !== kind) return false;
          if (!qLower) return true;
          const hay = `${t.id || ""} ${t.name || ""} ${t.description || ""} ${JSON.stringify(t.properties || {})}`.toLowerCase();
          return hay.includes(qLower);
        });
      }
      const hits = isOwner ? rawHits : rawHits.filter((h) => visibleThingIds.has(String(h?.id || "")));
      return mcpJsonResponse(rpcResult(id, toolContent({ query, count: hits.length, hits })));
    }
    if (toolName === "get_lsl_spec") {
      return mcpJsonResponse(
        rpcResult(id, toolContent({ worldTemplate: row.world_template, lslSource: hydrated.lslSource || hydrated.blueprint?.lslSource || "", blueprint: hydrated.blueprint || null })),
      );
    }

    if (authCtx?.via === "session") {
      const originErr = assertSameOrigin(request, env);
      if (originErr) return originErr;
    }
    const writeGate = assertWriteAuth(authCtx, slug);
    if (!writeGate.ok) return mcpJsonResponse(rpcError(id, writeGate.code, writeGate.message));
    if (!isOwner) return mcpJsonResponse(rpcError(id, -32003, "Forbidden: only the site owner can modify this site."));

    const stripFn = typeof engine?.stripTransientSessionFlags === "function" ? engine.stripTransientSessionFlags : stripTransientSessionFlags;
    const upsertSpecFn = typeof engine?.upsertSiteSpecSource === "function" ? engine.upsertSiteSpecSource : upsertSiteSpecSource;
    const syncTablesFn = typeof engine?.syncNormalizedTables === "function" ? engine.syncNormalizedTables : syncNormalizedTables;
    const recordRevFn = typeof engine?.recordNormalizedRevision === "function" ? engine.recordNormalizedRevision : recordNormalizedRevision;

    if (toolName === "update_lsl_spec") {
      const src = typeof args.lslSource === "string" ? args.lslSource : "";
      if (src.length > MAX_LSL_SOURCE_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "lslSource exceeds 128 KB limit."));
      }
      let compiled;
      let nextState;
      try {
        compiled =
          typeof engine?.compileLsl === "function"
            ? engine.compileLsl(src)
            : validateLslSource(src);
        if (!compiled?.ok) {
          return mcpJsonResponse(rpcResult(id, toolContent({ ok: false, status: 422, errors: compiled?.errors || [] }, true)));
        }
        nextState =
          typeof engine?.initCustomWorld === "function" && typeof engine?.exportState === "function"
            ? stripFn(engine.exportState(engine.initCustomWorld(src, "custom")))
            : stripFn(defaultStateForWorld("custom", compiled.blueprint));
      } catch (err) {
        return mcpJsonResponse(rpcError(id, -32602, err?.message || "Invalid #lang lsl specification."));
      }
      const nextTemplate = "custom";
      const serializedState = JSON.stringify(nextState);
      if (serializedState.length > MAX_STATE_JSON_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "Compiled state exceeds 512 KB limit."));
      }
      const nextTitle = typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 120) : compiled?.blueprint?.title || row.title;
      const nextPub = typeof args.published === "boolean" ? (args.published ? 1 : 0) : row.published;
      await upsertSpecFn(env, row.id, src);
      await env.DB.prepare("UPDATE sites SET title = ?, world_template = ?, state_json = ?, published = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?")
        .bind(nextTitle, nextTemplate, serializedState, nextPub, row.id)
        .run();
      await syncTablesFn(env, row.id, nextState);
      return mcpJsonResponse(rpcResult(id, toolContent({ ok: true, status: 200, title: nextTitle, worldTemplate: nextTemplate })));
    }

    let execRes;
    let outScene = null;
    if (hydrated.wrapped && typeof engine?.runAction === "function") {
      if (toolName === "run_action") {
        execRes =
          typeof args.command === "string" && args.command.trim()
            ? engine.runCommand(hydrated.wrapped, args.command)
            : engine.runAction(hydrated.wrapped, String(args.verb || "look"), args.direct ?? false, args.indirect ?? false, args.payload && typeof args.payload === "object" ? args.payload : {});
      } else if (toolName === "create_record") {
        let curState = hydrated.wrapped;
        if (typeof args.roomId === "string" && args.roomId.trim()) {
          const travelRes = engine.runAction(curState, "travel", args.roomId.trim(), false, {});
          if (!travelRes?.ok) {
            return mcpJsonResponse(rpcResult(id, toolContent({ ok: false, status: travelRes?.status || 403, messages: travelRes?.messages || [] }, true)));
          }
          curState = travelRes.state;
        }
        execRes = engine.runAction(curState, "create", String(args.kind || "thing"), false, args.payload && typeof args.payload === "object" ? args.payload : {});
      } else if (toolName === "update_record") {
        execRes = engine.runAction(hydrated.wrapped, "update", String(args.id || ""), false, args.payload && typeof args.payload === "object" ? args.payload : {});
      } else if (toolName === "delete_record") {
        execRes = engine.runAction(hydrated.wrapped, "delete", String(args.id || ""), false, {});
      } else {
        return mcpJsonResponse(rpcError(id, -32601, `Unknown site MCP tool: ${toolName}`));
      }
      outScene = execRes?.scene || null;
    } else {
      const payloadObj = args.payload && typeof args.payload === "object" ? args.payload : {};
      if (toolName === "run_action") {
        if (typeof args.command === "string" && args.command.trim() && !args.verb) {
          return mcpJsonResponse(rpcError(id, -32602, "Thin Edge MCP run_action requires structured verb/direct/payload."));
        }
        execRes = applyStructuredAction(
          hydrated.state,
          {
            verb: String(args.verb || "look"),
            direct: args.direct ?? false,
            indirect: args.indirect ?? false,
            payload: payloadObj,
          },
          userCtx,
          hydrated.blueprint || null,
        );
      } else if (toolName === "create_record") {
        let curState = hydrated.state;
        if (typeof args.roomId === "string" && args.roomId.trim()) {
          const travelRes = applyStructuredAction(
            curState,
            { verb: "travel", direct: args.roomId.trim(), indirect: false, payload: {} },
            userCtx,
            hydrated.blueprint || null,
          );
          if (!travelRes?.ok) {
            return mcpJsonResponse(rpcResult(id, toolContent({ ok: false, status: travelRes?.status || 403, messages: travelRes?.messages || [] }, true)));
          }
          curState = travelRes.state;
        }
        execRes = applyStructuredAction(
          curState,
          { verb: "create", direct: String(args.kind || "thing"), indirect: false, payload: payloadObj },
          userCtx,
          hydrated.blueprint || null,
        );
      } else if (toolName === "update_record") {
        execRes = applyStructuredAction(
          hydrated.state,
          { verb: "update", direct: String(args.id || ""), indirect: false, payload: payloadObj },
          userCtx,
          hydrated.blueprint || null,
        );
      } else if (toolName === "delete_record") {
        execRes = applyStructuredAction(
          hydrated.state,
          { verb: "delete", direct: String(args.id || ""), indirect: false, payload: {} },
          userCtx,
          hydrated.blueprint || null,
        );
      } else if (
        toolName === "list_tickets" ||
        toolName === "inspect_ticket" ||
        toolName === "eval_in_ticket" ||
        toolName === "hotfix_ticket" ||
        toolName === "resume_ticket" ||
        toolName === "export_ticket_patch"
      ) {
        await ensureTicketsTable(env.DB);
        if (toolName === "list_tickets") {
          const rows = await env.DB.prepare(
            "SELECT ticket_id, site_id, route, error_message, status, created_at FROM site_tickets WHERE site_id = ? ORDER BY created_at DESC LIMIT 100",
          )
            .bind(row.id)
            .all();
          return mcpJsonResponse(rpcResult(id, toolContent({ ok: true, tickets: redactTicketData(rows?.results || []) })));
        }
        const tid = String(args.ticketId || "").trim();
        const tRow = await env.DB.prepare("SELECT * FROM site_tickets WHERE site_id = ? AND ticket_id = ?")
          .bind(row.id, tid)
          .first();
        if (!tRow) {
          return mcpJsonResponse(rpcResult(id, toolContent({ ok: false, status: 404, error: "Ticket not found." }, true)));
        }
        const ticketObj = {
          ticketId: tRow.ticket_id,
          siteId: tRow.site_id,
          sessionId: tRow.session_id,
          route: tRow.route,
          actionTuple: JSON.parse(tRow.action_tuple || "[]"),
          worldStateSnapshot: JSON.parse(tRow.state_snapshot || "{}"),
          ruleTrace: JSON.parse(tRow.rule_trace || "[]"),
          errorMessage: tRow.error_message,
          status: tRow.status,
          patchedSource: tRow.patched_source || "",
          createdAt: tRow.created_at,
        };
        if (toolName === "inspect_ticket") {
          return mcpJsonResponse(rpcResult(id, toolContent({ ok: true, ticket: redactTicketData(ticketObj) })));
        }
        if (toolName === "eval_in_ticket") {
          const evalRes = evalTier1InTicket(ticketObj, String(args.expr || ""), engine?.compileLsl || null);
          return mcpJsonResponse(rpcResult(id, toolContent(evalRes, !evalRes.ok)));
        }
        if (toolName === "hotfix_ticket") {
          const nextSrc = String(args.lslSource || "");
          if (typeof engine?.compileLsl === "function") {
            const cRes = engine.compileLsl(nextSrc);
            if (!cRes?.ok) {
              return mcpJsonResponse(rpcResult(id, toolContent({ ok: false, errors: cRes?.errors || ["Compile failed."] }, true)));
            }
          }
          await env.DB.prepare(
            "UPDATE site_tickets SET patched_source = ?, status = 'patched', updated_at = datetime('now') WHERE site_id = ? AND ticket_id = ?",
          )
            .bind(nextSrc, row.id, tid)
            .run();
          return mcpJsonResponse(rpcResult(id, toolContent({ ok: true, ticketId: tid, status: "patched" })));
        }
        if (toolName === "resume_ticket") {
          await env.DB.prepare(
            "UPDATE site_tickets SET status = 'resumed', updated_at = datetime('now') WHERE site_id = ? AND ticket_id = ?",
          )
            .bind(row.id, tid)
            .run();
          return mcpJsonResponse(rpcResult(id, toolContent({ ok: true, ticketId: tid, status: "resumed" })));
        }
        const exported = buildTicketPatchAndTest(
          ticketObj,
          String(row.lsl_source || ""),
          String(args.lslSource || ticketObj.patchedSource || row.lsl_source || ""),
        );
        return mcpJsonResponse(rpcResult(id, toolContent({ ok: true, ...exported })));
      } else {
        return mcpJsonResponse(rpcError(id, -32601, `Unknown site MCP tool: ${toolName}`));
      }
      outScene = execRes?.state ? buildPureScene(execRes.state, hydrated.blueprint || null) : null;
    }

    const actionDiffs = Array.isArray(execRes?.diffs) ? execRes.diffs : [];
    const verbLower = typeof args.verb === "string" ? args.verb.trim().toLowerCase() : "";
    const isReadOnlyNoDiff =
      toolName === "run_action" &&
      actionDiffs.length === 0 &&
      args.command === undefined &&
      SITE_MCP_READ_ONLY_VERBS.has(verbLower);
    if (execRes?.ok && execRes.state && !isReadOnlyNoDiff) {
      const nextExport = hydrated.wrapped && typeof engine?.exportState === "function"
        ? stripFn(engine.exportState(execRes.state))
        : stripFn(execRes.state);
      const serializedNext = JSON.stringify(nextExport);
      if (serializedNext.length > MAX_STATE_JSON_BYTES) {
        return mcpJsonResponse(rpcError(id, -32602, "Resulting state exceeds 512 KB limit."));
      }
      await env.DB.prepare("UPDATE sites SET state_json = ?, version = version + 1, updated_at = datetime('now') WHERE id = ?")
        .bind(serializedNext, row.id)
        .run();
      await syncTablesFn(env, row.id, nextExport);
      for (const d of actionDiffs) {
        if (d?.type === "update" && d.id && Array.isArray(nextExport.revisions?.[d.id]) && nextExport.revisions[d.id][0]) {
          await recordRevFn(env, row.id, d.id, nextExport.revisions[d.id][0]);
        }
      }
    }

    return mcpJsonResponse(
      rpcResult(
        id,
        toolContent({ ok: Boolean(execRes?.ok), status: Number(execRes?.status || 200), messages: execRes?.messages || [], diffs: execRes?.diffs || [], scene: outScene }, !execRes?.ok),
      ),
    );
  }

  return mcpJsonResponse(rpcError(id, -32601, `Unsupported MCP method: ${msg.method}`));
}
