/**
 * MCP (Model Context Protocol) JSON-RPC 2.0 handler for both:
 *  - Main project endpoint (/api/mcp)
 *  - Per-generated-site endpoint (/u/:handle/:slug/mcp)
 *
 * Strictly executes all mutations through compiled RacketScript core/ rulebooks
 * and field validators rather than raw SQL mutations.
 */

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = {
  name: "leisure-suit-laravel-mcp",
  version: "3.0.0",
};

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

function mcpJsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}

function rpcResult(id, result) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    result,
  };
}

function rpcError(id, code, message, data = undefined) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function toolContent(payload, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

function mainToolDefinitions() {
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
            description: "World ID (leftys-bar, blog-wiki, tiny-linkedin, oregon-trail, where-is-larry).",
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
        properties: {
          worldId: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "compile_lsl_spec",
      description: "Compile and typecheck #lang lsl source text into routes, models, and rulebooks.",
      inputSchema: {
        type: "object",
        required: ["lslSource"],
        properties: {
          lslSource: { type: "string" },
        },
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
        properties: {
          handle: { type: "string" },
        },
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

function siteToolDefinitions() {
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
        properties: {
          roomId: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "list_records",
      description: "List all records/entities stored in this site, optionally filtered by kind or roomId.",
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string" },
          roomId: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "search_site",
      description: "Full-text search across records in this generated site.",
      inputSchema: {
        type: "object",
        required: ["query"],
        properties: {
          query: { type: "string" },
          kind: { type: "string" },
        },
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
        properties: {
          id: { type: "string" },
          payload: { type: "object" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "delete_record",
      description: "Delete a record via core/ rulebooks and ownership guards (requires owner auth).",
      inputSchema: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string" },
        },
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
  ];
}

function assertWriteAuth(authCtx, requiredSlug = null) {
  if (!authCtx || !authCtx.user) {
    return { ok: false, code: -32001, message: "Authentication required (Passkey session or MCP Bearer token)." };
  }
  if (authCtx.scope === "read") {
    return { ok: false, code: -32003, message: "Forbidden: token scope is read-only." };
  }
  if (requiredSlug && authCtx.siteSlug && authCtx.siteSlug !== requiredSlug) {
    return {
      ok: false,
      code: -32003,
      message: `Forbidden: MCP token is scoped to site '${authCtx.siteSlug}', not '${requiredSlug}'.`,
    };
  }
  return { ok: true };
}

export async function handleMainMcpRequest(request, env, authCtx, engine) {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
    });
  }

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

  let msg;
  try {
    msg = await request.json();
  } catch {
    return mcpJsonResponse(rpcError(null, -32700, "Parse error: invalid JSON."));
  }
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return mcpJsonResponse(rpcError(msg?.id ?? null, -32600, "Invalid JSON-RPC 2.0 request."));
  }

  const id = Object.hasOwn(msg, "id") ? msg.id : undefined;
  const isNotification = id === undefined;

  if (msg.method === "notifications/initialized" || msg.method === "initialized") {
    return isNotification ? new Response(null, { status: 202 }) : mcpJsonResponse(rpcResult(id, {}));
  }
  if (msg.method === "ping") {
    return mcpJsonResponse(rpcResult(id, {}));
  }
  if (msg.method === "initialize") {
    return mcpJsonResponse(
      rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER_INFO,
      }),
    );
  }
  if (msg.method === "tools/list") {
    return mcpJsonResponse(rpcResult(id, { tools }));
  }

  if (msg.method === "resources/list") {
    const worlds = engine.listWorlds();
    const resources = [];
    for (const w of worlds) {
      resources.push(
        {
          uri: `lsl://worlds/${w.id}/spec`,
          name: `${w.title} (.lsl Spec)`,
          mimeType: "text/plain",
        },
        {
          uri: `lsl://worlds/${w.id}/scene`,
          name: `${w.title} (Initial Scene JSON)`,
          mimeType: "application/json",
        },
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
      const bp = engine.getBlueprint(worldSpecMatch[1]);
      return mcpJsonResponse(
        rpcResult(id, {
          contents: [{ uri, mimeType: "text/plain", text: bp?.lslSource || "" }],
        }),
      );
    }
    const worldSceneMatch = uri.match(/^lsl:\/\/worlds\/([^/]+)\/scene$/);
    if (worldSceneMatch) {
      const st = engine.initWorld(worldSceneMatch[1]);
      return mcpJsonResponse(
        rpcResult(id, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(engine.getScene(st), null, 2),
            },
          ],
        }),
      );
    }
    const siteMatch = uri.match(/^lsl:\/\/sites\/([^/]+)\/([^/]+)$/);
    if (siteMatch) {
      const row = await env.DB.prepare(
        "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ? AND s.published = 1",
      )
        .bind(siteMatch[1].toLowerCase(), siteMatch[2].toLowerCase())
        .first();
      if (!row) {
        return mcpJsonResponse(rpcError(id, -32004, `Resource not found: ${uri}`));
      }
      const hydrated = await engine.hydrateSiteState(env, row, null);
      return mcpJsonResponse(
        rpcResult(id, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(
                {
                  handle: row.handle,
                  slug: row.slug,
                  title: row.title,
                  worldTemplate: row.world_template,
                  state: hydrated.state,
                  lslSource: hydrated.lslSource,
                },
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
      return mcpJsonResponse(rpcResult(id, toolContent({ worlds: engine.listWorlds() })));
    }

    if (toolName === "get_world_scene") {
      const worldId = String(args.worldId || "leftys-bar");
      const st = engine.initWorld(worldId);
      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent({
            worldId,
            scene: engine.getScene(st),
            sitemap: engine.getSitemap(st),
            vocabulary: engine.getVocabulary(st),
          }),
        ),
      );
    }

    if (toolName === "inspect_lsl_spec") {
      const worldId = String(args.worldId || "leftys-bar");
      const bp = engine.getBlueprint(worldId);
      return mcpJsonResponse(rpcResult(id, toolContent({ worldId, blueprint: bp })));
    }

    if (toolName === "compile_lsl_spec") {
      const src = typeof args.lslSource === "string" ? args.lslSource : "";
      const res = engine.compileLsl(src);
      return mcpJsonResponse(rpcResult(id, toolContent(res, !res?.ok)));
    }

    if (toolName === "search_world") {
      const query = String(args.query || "");
      const kind = typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : null;
      const st =
        typeof args.lslSource === "string" && args.lslSource.trim()
          ? engine.initCustomWorld(args.lslSource, "custom")
          : engine.initWorld(String(args.worldId || "leftys-bar"));
      const hits = engine.searchWorld(st, query, kind);
      return mcpJsonResponse(rpcResult(id, toolContent({ query, count: hits.length, hits })));
    }

    if (toolName === "run_world_command") {
      let st;
      if (args.stateSnapshot && typeof args.stateSnapshot === "object") {
        st = engine.importState(args.stateSnapshot, args.worldId || undefined);
      } else if (typeof args.lslSource === "string" && args.lslSource.trim()) {
        st = engine.initCustomWorld(args.lslSource, "custom");
      } else {
        st = engine.initWorld(String(args.worldId || "leftys-bar"));
      }
      const res =
        typeof args.command === "string" && args.command.trim()
          ? engine.runCommand(st, args.command)
          : engine.runAction(
              st,
              String(args.verb || "look"),
              args.direct ?? false,
              args.indirect ?? false,
              args.payload && typeof args.payload === "object" ? args.payload : {},
            );
      const outState = res?.state ? engine.exportState(res.state) : null;
      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent(
            {
              ok: Boolean(res?.ok),
              status: Number(res?.status || 200),
              messages: res?.messages || [],
              diffs: res?.diffs || [],
              scene: res?.scene || null,
              ...(outState ? { stateSnapshot: outState } : {}),
            },
            !res?.ok,
          ),
        ),
      );
    }

    if (toolName === "list_published_sites") {
      const handleFilter =
        typeof args.handle === "string" && args.handle.trim() ? args.handle.trim().toLowerCase() : null;
      const stmt = handleFilter
        ? env.DB.prepare(
            "SELECT s.slug, s.title, s.world_template, s.updated_at, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.published = 1 AND u.handle = ? ORDER BY s.updated_at DESC",
          ).bind(handleFilter)
        : env.DB.prepare(
            "SELECT s.slug, s.title, s.world_template, s.updated_at, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE s.published = 1 ORDER BY s.updated_at DESC LIMIT 50",
          );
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
      const slug = String(args.slug || "").trim().toLowerCase();
      if (!SLUG_RE.test(slug)) {
        return mcpJsonResponse(rpcError(id, -32602, "Invalid site slug."));
      }
      const gate = assertWriteAuth(authCtx, slug);
      if (!gate.ok) {
        return mcpJsonResponse(rpcError(id, gate.code, gate.message));
      }
      const user = authCtx.user;
      const hasLsl = typeof args.lslSource === "string" && args.lslSource.trim().length > 0;
      const worldTemplate =
        engine.normalizeWorldTemplate(args.worldTemplate) || (hasLsl ? "custom" : "leftys-bar");
      if (worldTemplate === "custom" && !hasLsl) {
        return mcpJsonResponse(rpcError(id, -32602, "Custom sites require lslSource."));
      }

      let compiled = null;
      let initExport = engine.defaultStateForWorld(worldTemplate);
      if (hasLsl) {
        compiled = engine.compileLsl(args.lslSource);
        if (!compiled?.ok) {
          return mcpJsonResponse(
            rpcResult(id, toolContent({ ok: false, status: 422, errors: compiled?.errors || [] }, true)),
          );
        }
        initExport = engine.stripTransientSessionFlags(
          engine.exportState(engine.initCustomWorld(args.lslSource, worldTemplate)),
        );
      } else {
        const w = engine.initWorld(worldTemplate);
        initExport = engine.stripTransientSessionFlags(engine.exportState(w));
      }

      const existing = await env.DB.prepare(
        "SELECT * FROM sites WHERE owner_user_id = ? AND slug = ?",
      )
        .bind(user.id, slug)
        .first();
      const published = typeof args.published === "boolean" ? (args.published ? 1 : 0) : existing ? Number(existing.published) : 0;
      const title =
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim().slice(0, 120)
          : compiled?.blueprint?.title || existing?.title || slug;

      if (existing) {
        await env.DB.prepare(
          "UPDATE sites SET title = ?, world_template = ?, state_json = ?, published = ?, updated_at = datetime('now') WHERE id = ?",
        )
          .bind(title, worldTemplate, JSON.stringify(initExport), published, existing.id)
          .run();
        if (hasLsl) {
          await engine.upsertSiteSpecSource(env, existing.id, args.lslSource);
        }
      } else {
        const siteId = crypto.randomUUID();
        await env.DB.prepare(
          "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
          .bind(siteId, user.id, slug, title, worldTemplate, JSON.stringify(initExport), published)
          .run();
        if (hasLsl) {
          await engine.upsertSiteSpecSource(env, siteId, args.lslSource);
        }
      }

      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent({
            ok: true,
            slug,
            title,
            worldTemplate,
            published: Boolean(published),
            url: `/u/${user.handle}/${slug}`,
            mcpUrl: `/u/${user.handle}/${slug}/mcp`,
          }),
        ),
      );
    }

    if (toolName === "run_site_action") {
      const slug = String(args.slug || "").trim().toLowerCase();
      if (!SLUG_RE.test(slug)) {
        return mcpJsonResponse(rpcError(id, -32602, "Invalid site slug."));
      }
      const gate = assertWriteAuth(authCtx, slug);
      if (!gate.ok) {
        return mcpJsonResponse(rpcError(id, gate.code, gate.message));
      }
      const siteRow = await env.DB.prepare(
        "SELECT * FROM sites WHERE owner_user_id = ? AND slug = ?",
      )
        .bind(authCtx.user.id, slug)
        .first();
      if (!siteRow) {
        return mcpJsonResponse(rpcError(id, -32004, `Site '${slug}' not found for authenticated user.`));
      }
      const hydrated = await engine.hydrateSiteState(env, siteRow, {
        id: authCtx.user.id,
        handle: authCtx.user.handle,
      });
      if (!hydrated.wrapped) {
        return mcpJsonResponse(rpcError(id, -32603, "Unable to hydrate site runtime."));
      }
      const execRes =
        typeof args.command === "string" && args.command.trim()
          ? engine.runCommand(hydrated.wrapped, args.command)
          : engine.runAction(
              hydrated.wrapped,
              String(args.verb || "look"),
              args.direct ?? false,
              args.indirect ?? false,
              args.payload && typeof args.payload === "object" ? args.payload : {},
            );
      if (execRes?.ok && execRes.state) {
        const nextExport = engine.stripTransientSessionFlags(engine.exportState(execRes.state));
        await env.DB.prepare("UPDATE sites SET state_json = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(JSON.stringify(nextExport), siteRow.id)
          .run();
      }
      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent(
            {
              ok: Boolean(execRes?.ok),
              status: Number(execRes?.status || 200),
              messages: execRes?.messages || [],
              diffs: execRes?.diffs || [],
              scene: execRes?.scene || null,
            },
            !execRes?.ok,
          ),
        ),
      );
    }

    return mcpJsonResponse(rpcError(id, -32601, `Unknown MCP tool: ${toolName}`));
  }

  return mcpJsonResponse(rpcError(id, -32601, `Unsupported MCP method: ${msg.method}`));
}

export async function handleSiteMcpRequest(request, env, rawHandle, rawSlug, authCtx, engine) {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
    });
  }

  const handle = String(rawHandle || "").trim().toLowerCase();
  const slug = String(rawSlug || "").trim().toLowerCase();
  const row = await env.DB.prepare(
    "SELECT s.*, u.handle, u.display_name FROM sites s JOIN users u ON u.id = s.owner_user_id WHERE u.handle = ? AND s.slug = ?",
  )
    .bind(handle, slug)
    .first();
  if (!row) {
    return mcpJsonResponse({ ok: false, status: 404, error: "Site not found." }, 404);
  }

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

  let msg;
  try {
    msg = await request.json();
  } catch {
    return mcpJsonResponse(rpcError(null, -32700, "Parse error: invalid JSON."));
  }
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return mcpJsonResponse(rpcError(msg?.id ?? null, -32600, "Invalid JSON-RPC 2.0 request."));
  }

  const id = Object.hasOwn(msg, "id") ? msg.id : undefined;
  const isNotification = id === undefined;
  if (msg.method === "notifications/initialized" || msg.method === "initialized") {
    return isNotification ? new Response(null, { status: 202 }) : mcpJsonResponse(rpcResult(id, {}));
  }
  if (msg.method === "ping") {
    return mcpJsonResponse(rpcResult(id, {}));
  }
  if (msg.method === "initialize") {
    return mcpJsonResponse(
      rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {} },
        serverInfo: { ...SERVER_INFO, site: `${handle}/${slug}` },
      }),
    );
  }
  if (msg.method === "tools/list") {
    return mcpJsonResponse(rpcResult(id, { tools }));
  }

  const userCtx = isOwner ? { id: authCtx.user.id, handle: authCtx.user.handle } : null;
  const hydrated = await engine.hydrateSiteState(env, row, userCtx);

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

  if (msg.method === "resources/read") {
    const uri = String(msg.params?.uri || "");
    if (uri === `lsl://site/${handle}/${slug}/spec`) {
      return mcpJsonResponse(
        rpcResult(id, {
          contents: [
            {
              uri,
              mimeType: "text/plain",
              text: hydrated.lslSource || hydrated.blueprint?.lslSource || "",
            },
          ],
        }),
      );
    }
    if (uri === `lsl://site/${handle}/${slug}/scene`) {
      return mcpJsonResponse(
        rpcResult(id, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(hydrated.scene || hydrated.state, null, 2),
            },
          ],
        }),
      );
    }
    if (uri === `lsl://site/${handle}/${slug}/sitemap`) {
      return mcpJsonResponse(
        rpcResult(id, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(hydrated.sitemap || { rooms: [] }, null, 2),
            },
          ],
        }),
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
            currentRoom: hydrated.state?.currentRoom || "",
            recordCount: Array.isArray(hydrated.state?.things) ? hydrated.state.things.length : 0,
            routes: hydrated.sitemap?.rooms || [],
            mcpEndpoint: `/u/${handle}/${slug}/mcp`,
          }),
        ),
      );
    }

    if (toolName === "list_rooms") {
      return mcpJsonResponse(
        rpcResult(id, toolContent({ rooms: hydrated.sitemap?.rooms || hydrated.blueprint?.routes || [] })),
      );
    }

    if (toolName === "get_room_scene") {
      let targetWrapped = hydrated.wrapped;
      if (targetWrapped && typeof args.roomId === "string" && args.roomId.trim()) {
        const moved = engine.runAction(targetWrapped, "travel", args.roomId.trim(), false, {});
        if (!moved?.ok) {
          return mcpJsonResponse(
            rpcResult(
              id,
              toolContent(
                { ok: false, status: moved?.status || 404, messages: moved?.messages || ["Unable to view room."] },
                true,
              ),
            ),
          );
        }
        targetWrapped = moved.state;
      }
      const scene = targetWrapped ? engine.getScene(targetWrapped) : hydrated.state;
      const vocab = targetWrapped ? engine.getVocabulary(targetWrapped) : null;
      return mcpJsonResponse(rpcResult(id, toolContent({ scene, vocabulary: vocab })));
    }

    if (toolName === "list_records") {
      const things = Array.isArray(hydrated.state?.things) ? hydrated.state.things : [];
      const kindFilter = typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : null;
      const roomFilter = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : null;
      const filtered = things.filter(
        (t) => (!kindFilter || t.kind === kindFilter) && (!roomFilter || t.roomId === roomFilter),
      );
      return mcpJsonResponse(rpcResult(id, toolContent({ count: filtered.length, records: filtered })));
    }

    if (toolName === "search_site") {
      const query = String(args.query || "");
      const kind = typeof args.kind === "string" && args.kind.trim() ? args.kind.trim() : null;
      const hits = hydrated.wrapped ? engine.searchWorld(hydrated.wrapped, query, kind) : [];
      return mcpJsonResponse(rpcResult(id, toolContent({ query, count: hits.length, hits })));
    }

    if (toolName === "get_lsl_spec") {
      return mcpJsonResponse(
        rpcResult(
          id,
          toolContent({
            worldTemplate: row.world_template,
            lslSource: hydrated.lslSource || hydrated.blueprint?.lslSource || "",
            blueprint: hydrated.blueprint || null,
          }),
        ),
      );
    }

    // Mutating tools strictly require owner write access + go through core/ rulebooks
    const writeGate = assertWriteAuth(authCtx, slug);
    if (!writeGate.ok) {
      return mcpJsonResponse(rpcError(id, writeGate.code, writeGate.message));
    }
    if (!isOwner) {
      return mcpJsonResponse(rpcError(id, -32003, "Forbidden: only the site owner can modify this site."));
    }

    if (toolName === "update_lsl_spec") {
      const src = typeof args.lslSource === "string" ? args.lslSource : "";
      const compiled = engine.compileLsl(src);
      if (!compiled?.ok) {
        return mcpJsonResponse(
          rpcResult(id, toolContent({ ok: false, status: 422, errors: compiled?.errors || [] }, true)),
        );
      }
      const nextTemplate = "custom";
      const nextState = engine.stripTransientSessionFlags(
        engine.exportState(engine.initCustomWorld(src, nextTemplate)),
      );
      const nextTitle =
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim().slice(0, 120)
          : compiled?.blueprint?.title || row.title;
      const nextPub = typeof args.published === "boolean" ? (args.published ? 1 : 0) : row.published;
      await engine.upsertSiteSpecSource(env, row.id, src);
      await env.DB.prepare(
        "UPDATE sites SET title = ?, world_template = ?, state_json = ?, published = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(nextTitle, nextTemplate, JSON.stringify(nextState), nextPub, row.id)
        .run();
      return mcpJsonResponse(
        rpcResult(id, toolContent({ ok: true, status: 200, title: nextTitle, worldTemplate: nextTemplate })),
      );
    }

    if (!hydrated.wrapped) {
      return mcpJsonResponse(rpcError(id, -32603, "Site world runtime is unavailable."));
    }

    let execRes;
    if (toolName === "run_action") {
      execRes =
        typeof args.command === "string" && args.command.trim()
          ? engine.runCommand(hydrated.wrapped, args.command)
          : engine.runAction(
              hydrated.wrapped,
              String(args.verb || "look"),
              args.direct ?? false,
              args.indirect ?? false,
              args.payload && typeof args.payload === "object" ? args.payload : {},
            );
    } else if (toolName === "create_record") {
      let curState = hydrated.wrapped;
      if (typeof args.roomId === "string" && args.roomId.trim()) {
        const travelRes = engine.runAction(curState, "travel", args.roomId.trim(), false, {});
        if (!travelRes?.ok) {
          return mcpJsonResponse(
            rpcResult(
              id,
              toolContent(
                { ok: false, status: travelRes?.status || 403, messages: travelRes?.messages || [] },
                true,
              ),
            ),
          );
        }
        curState = travelRes.state;
      }
      const payloadObj = args.payload && typeof args.payload === "object" ? args.payload : {};
      execRes = engine.runAction(curState, "create", String(args.kind || "thing"), false, payloadObj);
    } else if (toolName === "update_record") {
      const payloadObj = args.payload && typeof args.payload === "object" ? args.payload : {};
      execRes = engine.runAction(hydrated.wrapped, "update", String(args.id || ""), false, payloadObj);
    } else if (toolName === "delete_record") {
      execRes = engine.runAction(hydrated.wrapped, "delete", String(args.id || ""), false, {});
    } else {
      return mcpJsonResponse(rpcError(id, -32601, `Unknown site MCP tool: ${toolName}`));
    }

    if (execRes?.ok && execRes.state) {
      const nextExport = engine.stripTransientSessionFlags(engine.exportState(execRes.state));
      await env.DB.prepare("UPDATE sites SET state_json = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(JSON.stringify(nextExport), row.id)
        .run();
    }

    return mcpJsonResponse(
      rpcResult(
        id,
        toolContent(
          {
            ok: Boolean(execRes?.ok),
            status: Number(execRes?.status || 200),
            messages: execRes?.messages || [],
            diffs: execRes?.diffs || [],
            scene: execRes?.scene || null,
          },
          !execRes?.ok,
        ),
      ),
    );
  }

  return mcpJsonResponse(rpcError(id, -32601, `Unsupported MCP method: ${msg.method}`));
}
