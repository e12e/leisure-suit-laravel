/**
 * Shared MCP JSON-RPC 2.0 Protocol Helpers & Prototype-Safe Request Parsing.
 */

import { sanitizePlainObject } from "../edge/security.js";

export const PROTOCOL_VERSION = "2024-11-05";
export const SERVER_INFO = {
  name: "leisure-suit-laravel-mcp",
  version: "4.0.0",
};
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

export function mcpOptionsResponse() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}

export function mcpJsonResponse(payload, status = 200) {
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

export function rpcResult(id, result) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    result,
  };
}

export function rpcError(id, code, message, data = undefined) {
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

export function toolContent(payload, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

export function assertWriteAuth(authCtx, requiredSlug = null) {
  if (!authCtx || !authCtx.user) {
    return {
      ok: false,
      code: -32001,
      message: "Authentication required (Passkey session or MCP Bearer token).",
    };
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

export const MAX_MCP_BODY_BYTES = 256 * 1024;

export async function parseSafeRpcRequest(request, { maxBytes = MAX_MCP_BODY_BYTES } = {}) {
  const clHeader = request.headers?.get?.("content-length");
  if (clHeader !== null && clHeader !== undefined && clHeader !== "") {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return {
        errorResponse: mcpJsonResponse(
          rpcError(null, -32600, "MCP request payload exceeds 256 KB limit."),
          413,
        ),
      };
    }
  }
  let msg;
  try {
    const raw = await request.text();
    if (raw.length > maxBytes) {
      return {
        errorResponse: mcpJsonResponse(
          rpcError(null, -32600, "MCP request payload exceeds 256 KB limit."),
          413,
        ),
      };
    }
    msg = sanitizePlainObject(JSON.parse(raw));
  } catch {
    return { errorResponse: mcpJsonResponse(rpcError(null, -32700, "Parse error: invalid JSON.")) };
  }
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      errorResponse: mcpJsonResponse(rpcError(msg?.id ?? null, -32600, "Invalid JSON-RPC 2.0 request.")),
    };
  }
  return { msg };
}
