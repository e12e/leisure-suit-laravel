/**
 * Cloudflare Workers Entry Router for Leisure Suit Laravel Edge.
 * Delegates domain logic to src/edge/{auth,sites,assets,deploy,mcp-tokens,security}.js
 * and MCP JSON-RPC 2.0 requests to src/mcp/{main-tools,site-tools}.js.
 */

import { handleMainMcpRequest, handleSiteMcpRequest } from "./mcp.js";
import {
  getSessionUser,
  handleDeletePasskey,
  handleEmailRecoveryStart,
  handleEmailRecoveryVerify,
  handleEmailRegisterStart,
  handleEmailRegisterVerify,
  handleListPasskeys,
  handleLoginOptions,
  handleLoginVerify,
  handleLogout,
  handleLogoutAll,
  handleMe,
  handleRecoveryVerify,
  handleRegenerateRecoveryCodes,
  handleRegisterOptions,
  handleRegisterVerify,
  handleStepUpOptions,
  handleStepUpVerify,
} from "./edge/auth.js";
import {
  handleAdminDeleteSite,
  handleAdminListSites,
  handleAdminListUsers,
  handleAdminOverview,
  handleAdminUpdateSite,
  handleAdminUpdateUserRole,
  handleAdminWafApprove,
  handleAdminWafDismiss,
  handleAdminWafExport,
  handleAdminWafMode,
  handleAdminWafStatus,
} from "./edge/admin.js";
import { handleGenerateDraft, handleGenerateImage } from "./edge/ai.js";
import { handleAiChatTurn } from "./edge/chat-turn.js";
import {
  handleCreateVoiceoverPack,
  handleDeleteSiteVoiceover,
  handleGetSiteAsset,
  handleGetSiteVoiceover,
  handleListPublicVoiceoverPacks,
  handleListSiteVoiceoverPacks,
  handleListSiteVoiceovers,
  handleUploadSiteAsset,
  handleUploadSiteStatic,
  handleUploadSiteVoiceover,
} from "./edge/assets.js";
import { handleForkSite, handleGetPublicStage, handleTranscludeRecord } from "./edge/forks.js";
import {
  handleAdminQuarantine,
  handleAdminSetTrustTier,
  handleCreateModerationReport,
} from "./edge/moderation.js";
import {
  handleCreatePatch,
  handleExportPatch,
  handleListPatches,
  handleMergePatch,
  handleRollbackPatch,
} from "./edge/patches.js";
import { handleTicketsRequest } from "./edge/tickets.js";
import { handleDeploySite, handleListDeployments } from "./edge/deploy.js";
import { handleRssFetch, handleSiteRssSync, syncScheduledRssSites } from "./edge/rss.js";
import { handleDeleteOwnedSite, handleDeleteSiteAsset } from "./edge/site-delete.js";
import { handleAdminLogs, handleAdminMetrics, recordEdgeRequestTelemetry } from "./edge/telemetry.js";
import {
  handleAdminConsolidateVotes,
  handleAdminListVoteDigests,
  handleAdminUpdateVote,
  handleCreateVote,
  handleListVotes,
  handleUpvoteSuggestion,
  runScheduledVoteDigest,
} from "./edge/votes.js";
import {
  handleDeleteVaultKey,
  handleListVaultKeys,
  handlePutVaultKey,
} from "./edge/vault.js";
import {
  handleCreateMcpToken,
  handleListMcpTokens,
  handleRevokeMcpToken,
  resolveMcpAuth,
} from "./edge/mcp-tokens.js";
import {
  evaluateEdgeWafRequest,
  jsonResponse,
  safeDecodeURIComponent,
} from "./edge/security.js";
import {
  SITE_ENGINE_HELPERS,
  handleCreateSite,
  handleGetPublicSiteJson,
  handleGetSite,
  handleListPublicSites,
  handleListSites,
  handlePublicSiteComment,
  handlePublicSiteFeed,
  handlePublicSiteManifest,
  handlePublicUserArticle,
  handlePublicUserSite,
  handlePublicWikiEdit,
  handleServeUserSite,
  handleSiteAction,
} from "./edge/sites.js";

const MCP_ENGINE_CTX = {
  ...SITE_ENGINE_HELPERS,
};

async function routeEdgeRequest(request, env, ctx = null) {
    const wafDecision = evaluateEdgeWafRequest(request, env);
    if (!wafDecision.allow) {
      return jsonResponse(
        {
          ok: false,
          status: wafDecision.status,
          ruleId: wafDecision.ruleId,
          wafMode: wafDecision.mode,
          error: wafDecision.reason,
        },
        wafDecision.status,
      );
    }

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

    if (pathname === "/api/auth/email/register/start" && method === "POST") {
      return handleEmailRegisterStart(request, env);
    }
    if (pathname === "/api/auth/email/register/verify" && method === "POST") {
      return handleEmailRegisterVerify(request, env);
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
    if (pathname === "/api/auth/logout-all" && method === "POST") {
      return handleLogoutAll(request, env);
    }
    if (pathname === "/api/auth/me" && method === "GET") {
      return handleMe(request, env);
    }
    if (pathname === "/api/auth/passkeys" && method === "GET") {
      return handleListPasskeys(request, env);
    }
    const passkeyMatch = pathname.match(/^\/api\/auth\/passkeys\/([^/]+)$/);
    if (passkeyMatch && method === "DELETE") {
      const decodedId = safeDecodeURIComponent(passkeyMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleDeletePasskey(request, env, decodedId);
    }
    if (pathname === "/api/auth/recovery/email/start" && method === "POST") {
      return handleEmailRecoveryStart(request, env);
    }
    if (pathname === "/api/auth/recovery/email/verify" && method === "POST") {
      return handleEmailRecoveryVerify(request, env);
    }
    if (pathname === "/api/auth/recovery/verify" && method === "POST") {
      return handleRecoveryVerify(request, env);
    }
    if (pathname === "/api/auth/recovery-codes/regenerate" && method === "POST") {
      return handleRegenerateRecoveryCodes(request, env);
    }
    if (pathname === "/api/auth/step-up/options" && method === "POST") {
      return handleStepUpOptions(request, env);
    }
    if (pathname === "/api/auth/step-up/verify" && method === "POST") {
      return handleStepUpVerify(request, env);
    }
    if (pathname === "/api/admin/overview" && method === "GET") {
      return handleAdminOverview(request, env);
    }
    if (pathname === "/api/admin/metrics" && method === "GET") {
      return handleAdminMetrics(request, env);
    }
    if (pathname === "/api/admin/logs" && method === "GET") {
      return handleAdminLogs(request, env);
    }
    if (pathname === "/api/admin/waf/status" && method === "GET") {
      return handleAdminWafStatus(request, env);
    }
    if (pathname === "/api/admin/waf/mode" && method === "POST") {
      return handleAdminWafMode(request, env);
    }
    if (pathname === "/api/admin/waf/approve" && method === "POST") {
      return handleAdminWafApprove(request, env);
    }
    if (pathname === "/api/admin/waf/dismiss" && method === "POST") {
      return handleAdminWafDismiss(request, env);
    }
    if (pathname === "/api/admin/waf/export" && method === "GET") {
      return handleAdminWafExport(request, env);
    }
    if (pathname === "/api/admin/users" && method === "GET") {
      return handleAdminListUsers(request, env);
    }
    const adminUserTrustMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/trust-tier$/);
    if (adminUserTrustMatch && method === "POST") {
      const decodedId = safeDecodeURIComponent(adminUserTrustMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleAdminSetTrustTier(request, env, decodedId);
    }
    if (pathname === "/api/admin/quarantine" && method === "POST") {
      return handleAdminQuarantine(request, env);
    }
    if (pathname === "/api/reports" && method === "POST") {
      return handleCreateModerationReport(request, env);
    }
    const adminUserRoleMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/role$/);
    if (adminUserRoleMatch && (method === "PATCH" || method === "PUT")) {
      const decodedId = safeDecodeURIComponent(adminUserRoleMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleAdminUpdateUserRole(request, env, decodedId);
    }
    if (pathname === "/api/admin/sites" && method === "GET") {
      return handleAdminListSites(request, env);
    }
    const adminSiteMatch = pathname.match(/^\/api\/admin\/sites\/([^/]+)$/);
    if (adminSiteMatch && (method === "PATCH" || method === "PUT")) {
      const decodedId = safeDecodeURIComponent(adminSiteMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleAdminUpdateSite(request, env, decodedId);
    }
    if (adminSiteMatch && method === "DELETE") {
      const decodedId = safeDecodeURIComponent(adminSiteMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleAdminDeleteSite(request, env, decodedId);
    }
    if (pathname === "/api/vault/keys" && method === "GET") {
      return handleListVaultKeys(request, env);
    }
    const vaultKeyMatch = pathname.match(/^\/api\/vault\/keys\/([^/]+)$/);
    if (vaultKeyMatch && (method === "PUT" || method === "DELETE")) {
      const decodedProvider = safeDecodeURIComponent(vaultKeyMatch[1]);
      if (decodedProvider === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return method === "PUT"
        ? handlePutVaultKey(request, env, decodedProvider)
        : handleDeleteVaultKey(request, env, decodedProvider);
    }
    if (pathname === "/api/ai/generate-image" && method === "POST") {
      return handleGenerateImage(request, env);
    }
    if (pathname === "/api/ai/generate-draft" && method === "POST") {
      return handleGenerateDraft(request, env);
    }
    if (pathname === "/api/ai/chat-turn" && method === "POST") {
      return handleAiChatTurn(request, env);
    }
    if (pathname === "/api/rss/fetch" && method === "POST") {
      return handleRssFetch(request, env);
    }
    const siteRssSyncMatch = pathname.match(/^\/api\/sites\/([^/]+)\/rss\/sync$/);
    if (siteRssSyncMatch && method === "POST") {
      const decodedSlug = safeDecodeURIComponent(siteRssSyncMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleSiteRssSync(request, env, decodedSlug.trim().toLowerCase(), MCP_ENGINE_CTX);
    }
    if (pathname === "/api/sites" && method === "GET") {
      return handleListSites(request, env);
    }
    if (pathname === "/api/sites" && method === "POST") {
      return handleCreateSite(request, env);
    }

    if (pathname === "/api/sites/public" && method === "GET") {
      return handleListPublicSites(request, env);
    }

    const publicSiteWikiEditMatch = pathname.match(/^\/api\/sites\/public\/([^/]+)\/([^/]+)\/wiki-edit$/);
    if (publicSiteWikiEditMatch && method === "POST") {
      return handlePublicWikiEdit(request, env, publicSiteWikiEditMatch[1], publicSiteWikiEditMatch[2]);
    }

    const publicSiteCommentMatch = pathname.match(/^\/api\/sites\/public\/([^/]+)\/([^/]+)\/comment$/);
    if (publicSiteCommentMatch && method === "POST") {
      return handlePublicSiteComment(request, env, publicSiteCommentMatch[1], publicSiteCommentMatch[2]);
    }

    const publicSiteTranscludeMatch = pathname.match(/^\/api\/sites\/public\/([^/]+)\/([^/]+)\/transclude\/([^/]+)$/);
    if (publicSiteTranscludeMatch && method === "GET") {
      return handleTranscludeRecord(
        request,
        env,
        publicSiteTranscludeMatch[1],
        publicSiteTranscludeMatch[2],
        publicSiteTranscludeMatch[3],
      );
    }

    const publicSiteStageMatch = pathname.match(/^\/api\/sites\/public\/([^/]+)\/([^/]+)\/stage$/);
    if (publicSiteStageMatch && method === "GET") {
      return handleGetPublicStage(request, env, publicSiteStageMatch[1], publicSiteStageMatch[2]);
    }

    const publicSiteVoPacksMatch = pathname.match(/^\/api\/sites\/public\/([^/]+)\/([^/]+)\/voiceover-packs$/);
    if (publicSiteVoPacksMatch && method === "GET") {
      return handleListPublicVoiceoverPacks(request, env, publicSiteVoPacksMatch[1], publicSiteVoPacksMatch[2]);
    }

    const publicSiteApiMatch = pathname.match(/^\/api\/sites\/public\/([^/]+)\/([^/]+)$/);
    if (publicSiteApiMatch && method === "GET") {
      return handleGetPublicSiteJson(request, env, publicSiteApiMatch[1], publicSiteApiMatch[2]);
    }

    const siteForkMatch = pathname.match(/^\/api\/sites\/([^/]+)\/fork$/);
    if (siteForkMatch && method === "POST") {
      return handleForkSite(request, env, siteForkMatch[1]);
    }

    const siteVoPacksMatch = pathname.match(/^\/api\/sites\/([^/]+)\/voiceover-packs$/);
    if (siteVoPacksMatch && method === "GET") {
      return handleListSiteVoiceoverPacks(request, env, siteVoPacksMatch[1]);
    }
    if (siteVoPacksMatch && method === "POST") {
      return handleCreateVoiceoverPack(request, env, siteVoPacksMatch[1]);
    }

    const siteTicketsMatch = pathname.match(/^\/api\/sites\/([^/]+)\/tickets(?:\/|$)/);
    if (siteTicketsMatch) {
      const decSiteId = safeDecodeURIComponent(siteTicketsMatch[1]);
      if (decSiteId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      const authUser = await getSessionUser(request, env);
      const isSuperAdmin = Boolean(authUser && authUser.role === "super_admin");
      const siteRow = await env.DB.prepare("SELECT owner_user_id FROM sites WHERE id = ?")
        .bind(decSiteId)
        .first()
        .catch(() => null);
      return handleTicketsRequest({
        request,
        url,
        env,
        db: env.DB,
        authUser,
        isSuperAdmin,
        siteOwnerId: siteRow?.owner_user_id || null,
        siteId: decSiteId,
      });
    }

    const sitePatchesMatch = pathname.match(/^\/api\/sites\/([^/]+)\/patches$/);
    if (sitePatchesMatch && method === "GET") {
      return handleListPatches(request, env, sitePatchesMatch[1]);
    }
    if (sitePatchesMatch && method === "POST") {
      return handleCreatePatch(request, env, sitePatchesMatch[1]);
    }

    const sitePatchExportMatch = pathname.match(/^\/api\/sites\/([^/]+)\/patches\/([^/]+)\/export$/);
    if (sitePatchExportMatch && method === "GET") {
      const decPatchId = safeDecodeURIComponent(sitePatchExportMatch[2]);
      if (decPatchId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleExportPatch(request, env, sitePatchExportMatch[1], decPatchId);
    }

    const sitePatchMergeMatch = pathname.match(/^\/api\/sites\/([^/]+)\/patches\/([^/]+)\/merge$/);
    if (sitePatchMergeMatch && method === "POST") {
      const decPatchId = safeDecodeURIComponent(sitePatchMergeMatch[2]);
      if (decPatchId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleMergePatch(request, env, sitePatchMergeMatch[1], decPatchId);
    }

    const sitePatchRollbackMatch = pathname.match(/^\/api\/sites\/([^/]+)\/patches\/([^/]+)\/rollback$/);
    if (sitePatchRollbackMatch && method === "POST") {
      const decPatchId = safeDecodeURIComponent(sitePatchRollbackMatch[2]);
      if (decPatchId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleRollbackPatch(request, env, sitePatchRollbackMatch[1], decPatchId);
    }

    const siteActionMatch = pathname.match(/^\/api\/sites\/([^/]+)\/action$/);
    if (siteActionMatch && method === "PUT") {
      const decodedSlug = safeDecodeURIComponent(siteActionMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleSiteAction(request, env, decodedSlug.trim().toLowerCase());
    }

    const siteDeployMatch = pathname.match(/^\/api\/sites\/([^/]+)\/deploy\/([^/]+)$/);
    if (siteDeployMatch && method === "POST") {
      const decodedSlug = safeDecodeURIComponent(siteDeployMatch[1]);
      const decodedTarget = safeDecodeURIComponent(siteDeployMatch[2]);
      if (decodedSlug === null || decodedTarget === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleDeploySite(request, env, decodedSlug, decodedTarget);
    }

    const siteDeploymentsMatch = pathname.match(/^\/api\/sites\/([^/]+)\/deployments$/);
    if (siteDeploymentsMatch && method === "GET") {
      const decodedSlug = safeDecodeURIComponent(siteDeploymentsMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleListDeployments(request, env, decodedSlug);
    }

    const siteAssetsUploadMatch = pathname.match(/^\/api\/sites\/([^/]+)\/assets$/);
    if (siteAssetsUploadMatch && method === "POST") {
      return handleUploadSiteAsset(request, env, siteAssetsUploadMatch[1]);
    }

    const siteAssetDeleteMatch = pathname.match(/^\/api\/sites\/([^/]+)\/assets\/([^/]+)$/);
    if (siteAssetDeleteMatch && method === "DELETE") {
      return handleDeleteSiteAsset(request, env, siteAssetDeleteMatch[1], siteAssetDeleteMatch[2]);
    }

    const siteVoiceoversMatch = pathname.match(/^\/api\/sites\/([^/]+)\/voiceovers$/);
    if (siteVoiceoversMatch && method === "GET") {
      return handleListSiteVoiceovers(request, env, siteVoiceoversMatch[1]);
    }
    if (siteVoiceoversMatch && method === "POST") {
      return handleUploadSiteVoiceover(request, env, siteVoiceoversMatch[1]);
    }

    const siteVoiceoverItemMatch = pathname.match(/^\/api\/sites\/([^/]+)\/voiceovers\/([^/]+)$/);
    if (siteVoiceoverItemMatch && method === "DELETE") {
      return handleDeleteSiteVoiceover(
        request,
        env,
        siteVoiceoverItemMatch[1],
        siteVoiceoverItemMatch[2],
      );
    }

    const siteStaticMatch = pathname.match(/^\/api\/sites\/([^/]+)\/static$/);
    if (siteStaticMatch && (method === "PUT" || method === "POST")) {
      return handleUploadSiteStatic(request, env, siteStaticMatch[1]);
    }

    const siteMatch = pathname.match(/^\/api\/sites\/([^/]+)$/);
    if (siteMatch && method === "GET") {
      const decodedSlug = safeDecodeURIComponent(siteMatch[1]);
      if (decodedSlug === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleGetSite(request, env, decodedSlug.trim().toLowerCase());
    }
    if (siteMatch && method === "DELETE") {
      return handleDeleteOwnedSite(request, env, siteMatch[1]);
    }

    const publicVoiceoverMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/voiceovers\/([^/]+)$/);
    if (publicVoiceoverMatch && method === "GET") {
      return handleGetSiteVoiceover(
        request,
        env,
        publicVoiceoverMatch[1],
        publicVoiceoverMatch[2],
        publicVoiceoverMatch[3],
        ctx,
      );
    }

    const publicAssetMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/assets\/([^/]+)$/);
    if (publicAssetMatch && method === "GET") {
      return handleGetSiteAsset(
        request,
        env,
        publicAssetMatch[1],
        publicAssetMatch[2],
        publicAssetMatch[3],
        ctx,
      );
    }

    const publicManifestMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/manifest\.webmanifest$/);
    if (publicManifestMatch && method === "GET") {
      return handlePublicSiteManifest(request, env, publicManifestMatch[1], publicManifestMatch[2]);
    }

    const publicFeedMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/(?:feed|rss)\.xml$/);
    if (publicFeedMatch && method === "GET") {
      return handlePublicSiteFeed(request, env, publicFeedMatch[1], publicFeedMatch[2]);
    }

    const publicArticleMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/p\/([^/]+)\/?$/);
    if (publicArticleMatch && (method === "GET" || method === "HEAD")) {
      const res = await handlePublicUserArticle(
        request,
        env,
        publicArticleMatch[1],
        publicArticleMatch[2],
        publicArticleMatch[3],
      );
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    const publicSiteMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/?$/);
    if (publicSiteMatch && (method === "GET" || method === "HEAD")) {
      const res = await handlePublicUserSite(request, env, publicSiteMatch[1], publicSiteMatch[2]);
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    const publicSiteStaticSubpathMatch = pathname.match(/^\/u\/([^/]+)\/([^/]+)\/(.+)$/);
    if (publicSiteStaticSubpathMatch && (method === "GET" || method === "HEAD")) {
      const res = await handleServeUserSite(
        request,
        env,
        publicSiteStaticSubpathMatch[1],
        publicSiteStaticSubpathMatch[2],
        publicSiteStaticSubpathMatch[3],
      );
      return method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }

    if (pathname === "/api/votes" && (method === "GET" || method === "HEAD")) {
      const res = await handleListVotes(request, env);
      if (method === "HEAD") {
        return new Response(null, { status: res.status, headers: res.headers });
      }
      return res;
    }
    if (pathname === "/api/votes" && method === "POST") {
      return handleCreateVote(request, env);
    }
    const voteUpvoteMatch = pathname.match(/^\/api\/votes\/([^/]+)\/upvote$/);
    if (voteUpvoteMatch && method === "POST") {
      const decodedId = safeDecodeURIComponent(voteUpvoteMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleUpvoteSuggestion(request, env, decodedId);
    }
    if (pathname === "/api/admin/votes/digests" && method === "GET") {
      return handleAdminListVoteDigests(request, env);
    }
    if (pathname === "/api/admin/votes/consolidate" && method === "POST") {
      return handleAdminConsolidateVotes(request, env);
    }
    const adminVoteMatch = pathname.match(/^\/api\/admin\/votes\/([^/]+)$/);
    if (adminVoteMatch && (method === "PATCH" || method === "PUT")) {
      const decodedId = safeDecodeURIComponent(adminVoteMatch[1]);
      if (decodedId === null) {
        return jsonResponse({ ok: false, status: 400, error: "Malformed URL encoding" }, 400);
      }
      return handleAdminUpdateVote(request, env, decodedId);
    }
    if (pathname.startsWith("/api/") || pathname.startsWith("/u/")) {
      return jsonResponse({ ok: false, status: 404, error: "Route not found." }, 404);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse({ ok: false, status: 404, error: "Not found." }, 404);
}

export default {
  async fetch(request, env, ctx = null) {
    const startedAt = Date.now();
    let response = null;
    let errorMessage = "";
    try {
      response = await routeEdgeRequest(request, env, ctx);
      return response;
    } catch (err) {
      errorMessage = err?.message || "Unhandled worker exception.";
      response = jsonResponse({ ok: false, status: 500, error: "Internal server error." }, 500);
      return response;
    } finally {
      void recordEdgeRequestTelemetry(request, env, {
        statusCode: response?.status ?? 500,
        durationMs: Math.max(0, Date.now() - startedAt),
        errorMessage,
        ctx,
      }).catch(() => {});
    }
  },

  async scheduled(_event, env) {
    if (!env?.DB) return;
    const now = Date.now();
    const stmts = [
      env.DB.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM step_up_grants WHERE expires_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM email_tokens WHERE expires_at <= ?").bind(now),
    ];
    if (typeof env.DB.batch === "function") {
      await env.DB.batch(stmts);
    } else {
      for (const s of stmts) {
        await s.run();
      }
    }
    await syncScheduledRssSites(env, MCP_ENGINE_CTX).catch(() => {});
    await runScheduledVoteDigest(env, "hourly").catch(() => {});
  },
};
