/**
 * Cloudflare Workers Entry Router for Leisure Suit Laravel Edge.
 * Delegates domain logic to src/edge/{auth,sites,render,mcp-tokens,security}.js
 * and MCP JSON-RPC 2.0 requests to src/mcp/{main-tools,site-tools}.js.
 */

import {
  listWorlds,
  compileLsl,
  initCustomWorld,
  initWorld,
  getScene,
  getVocabulary,
  getSitemap,
  searchWorld,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
  setSessionContext,
} from "../../../../dist/js-entry.js";
import { handleMainMcpRequest, handleSiteMcpRequest } from "./mcp.js";
import {
  handleLoginOptions,
  handleLoginVerify,
  handleLogout,
  handleMe,
  handleRegisterOptions,
  handleRegisterVerify,
} from "./edge/auth.js";
import {
  handleCreateMcpToken,
  handleListMcpTokens,
  handleRevokeMcpToken,
  resolveMcpAuth,
} from "./edge/mcp-tokens.js";
import { jsonResponse, safeDecodeURIComponent } from "./edge/security.js";
import {
  SITE_ENGINE_HELPERS,
  handleCreateSite,
  handleGetPublicSiteJson,
  handleGetSite,
  handleListSites,
  handlePublicSiteManifest,
  handlePublicUserArticle,
  handlePublicUserSite,
  handleSiteAction,
} from "./edge/sites.js";

const MCP_ENGINE_CTX = {
  listWorlds,
  compileLsl,
  initCustomWorld,
  initWorld,
  getScene,
  getVocabulary,
  getSitemap,
  searchWorld,
  runCommand,
  runAction,
  getBlueprint,
  exportState,
  importState,
  setSessionContext,
  ...SITE_ENGINE_HELPERS,
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (pathname === "/api/mcp") {
      const authCtx = method === "OPTIONS" ? null : await resolveMcpAuth(request, env);
      return handleMainMcpRequest(request, env, authCtx, MCP_ENGINE_CTX);
    }
    if (pathname === "/api/mcp/tokens" && method === "GET") {
      return handleListMcpTokens(request, env);
    }
    if (pathname === "/api/mcp/tokens" && method === "POST") {
      return handleCreateMcpToken(request, env);
    }
    const mcpTokenMatch = pathname.match(/^\/api\/mcp\/tokens\/([^/]+)$/);
    if (mcpTokenMatch && method === "DELETE") {
      const decodedId = safeDecodeURIComponent(mcpTokenMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleRevokeMcpToken(request, env, decodedId.trim());
    }

    const siteMcpMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/mcp\/?$/);
    if (siteMcpMatch) {
      const decHandle = safeDecodeURIComponent(siteMcpMatch[1]);
      const decSlug = safeDecodeURIComponent(siteMcpMatch[2]);
      if (decHandle === null || decSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      const authCtx = method === "OPTIONS" ? null : await resolveMcpAuth(request, env);
      return handleSiteMcpRequest(request, env, decHandle, decSlug, authCtx, MCP_ENGINE_CTX);
    }

    if (pathname === "/api/auth/register/options" && method === "POST") {
      return handleRegisterOptions(request, env);
    }
    if (pathname === "/api/auth/register/verify" && method === "POST") {
      return handleRegisterVerify(request, env);
    }
    if (pathname === "/api/auth/login/options" && method === "POST") {
      return handleLoginOptions(request, env);
    }
    if (pathname === "/api/auth/login/verify" && method === "POST") {
      return handleLoginVerify(request, env);
    }
    if (pathname === "/api/auth/logout" && method === "POST") {
      return handleLogout(request, env);
    }
    if (pathname === "/api/auth/me" && method === "GET") {
      return handleMe(request, env);
    }
    if (pathname === "/api/sites" && method === "GET") {
      return handleListSites(request, env);
    }
    if (pathname === "/api/sites" && method === "POST") {
      return handleCreateSite(request, env);
    }

    const publicSiteApiMatch = pathname.match(/^\/api\/sites\/public\/([^/]+)\/([^/]+)$/);
    if (publicSiteApiMatch && method === "GET") {
      return handleGetPublicSiteJson(request, env, publicSiteApiMatch[1], publicSiteApiMatch[2]);
    }

    const siteActionMatch = pathname.match(/^\/api\/sites\/([^/]+)\/action$/);
    if (siteActionMatch && method === "PUT") {
      const decodedSlug = safeDecodeURIComponent(siteActionMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleSiteAction(request, env, decodedSlug.trim().toLowerCase());
    }

    const siteMatch = pathname.match(/^\/api\/sites\/([^/]+)$/);
    if (siteMatch && method === "GET") {
      const decodedSlug = safeDecodeURIComponent(siteMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleGetSite(request, env, decodedSlug.trim().toLowerCase());
    }

    const publicManifestMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/manifest\.webmanifest$/);
    if (publicManifestMatch && method === "GET") {
      return handlePublicSiteManifest(request, env, publicManifestMatch[1], publicManifestMatch[2]);
    }

    const publicArticleMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/p\/([^/]+)\/?$/);
    if (publicArticleMatch && method === "GET") {
      return handlePublicUserArticle(
        request,
        env,
        publicArticleMatch[1],
        publicArticleMatch[2],
        publicArticleMatch[3],
      );
    }

    const publicSiteMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/?$/);
    if (publicSiteMatch && method === "GET") {
      return handlePublicUserSite(request, env, publicSiteMatch[1], publicSiteMatch[2]);
    }

    if (pathname.startsWith("/api/") || pathname.startsWith("/u/")) {
      return jsonResponse({ ok: false, status: 404, error: "Route not found." }, 404);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse({ ok: false, status: 404, error: "Not found." }, 404);
  },
};
