/**
 * Server-Side BYOK AI Chat Companion Turn Proxy (Google AI Studio Gemini + OpenRouter).
 *
 * Architectural Invariant #3:
 * - Strictly translator/advisor-only: returns validated { reply, proposedAction }
 *   and never emits SQL, mutates state directly, or bypasses Before/Check rulebooks.
 * - Zero-SSRF allowlisted HTTPS upstreams with redirect: "manual" and secret scrubbing.
 */

import { assertSameOrigin, ensureTrackCSchema, getSessionUser } from "./auth.js";
import {
  assertAllowedUpstreamUrl,
  checkEdgeRateLimit,
  hasForbiddenEndpointOverride,
  jsonResponse,
  readJsonBody,
  scrubBoundedDetail,
  scrubSecrets,
} from "./security.js";
import { isMasterKeyConfigured, resolveProviderSecret } from "./vault.js";
import {
  MAX_COMPANION_PROMPT_CHARS,
  MAX_USER_TEXT_CHARS,
  buildCompanionContext,
  buildCompanionSystemPrompt,
  normalizeVocabulary,
  parseCompanionModelOutput,
  validateProposedAction,
} from "../../../../browser/web/chat-companion.js";

export const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

export const GEMINI_CHAT_MODELS = new Set([
  "gemini-2.5-flash",
  "gemini-2.5-pro",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-4-hydrogen",
]);
export const DEFAULT_GEMINI_CHAT_MODEL = "gemini-2.5-flash";

export const OPENROUTER_CHAT_MODELS = new Set([
  "google/gemini-2.5-flash",
  "google/gemini-2.5-pro",
  "anthropic/claude-3.5-sonnet",
  "anthropic/claude-3.7-sonnet",
  "openai/gpt-4o",
  "openai/gpt-4o-mini",
  "meta-llama/llama-3.3-70b-instruct",
  "deepseek/deepseek-chat",
  "qwen/qwen-2.5-72b-instruct",
]);
export const DEFAULT_OPENROUTER_CHAT_MODEL = "google/gemini-2.5-flash";

export function buildGeminiGenerateContentUrl(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

function extractGeminiChatText(payload) {
  if (!payload || typeof payload !== "object") return "";
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text;
  }
  const candParts = payload?.candidates?.[0]?.content?.parts;
  if (Array.isArray(candParts)) {
    const joined = candParts
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
    if (joined) return joined;
  }
  if (Array.isArray(payload.outputs)) {
    const outText = payload.outputs
      .map((item) => (typeof item?.text === "string" ? item.text : ""))
      .join("\n")
      .trim();
    if (outText) return outText;
  }
  return "";
}

async function readUpstreamErrorDetail(response, secretsToScrub) {
  let raw = "";
  try {
    raw = await response.text();
  } catch {
    raw = "";
  }
  const bounded = raw.slice(0, 16384);
  const scrubbed = scrubBoundedDetail(bounded, secretsToScrub, 500);
  return scrubbed || `Upstream provider returned HTTP ${response.status}.`;
}

function isStrictProviderHost(provider, targetUrl) {
  if (!assertAllowedUpstreamUrl(targetUrl)) return false;
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    if (provider === "gemini") {
      return host === "generativelanguage.googleapis.com";
    }
    if (provider === "openrouter") {
      return host === "openrouter.ai";
    }
    return false;
  } catch {
    return false;
  }
}

export async function handleAiChatTurn(request, env) {
  if (request.method && request.method.toUpperCase() !== "POST") {
    return jsonResponse({ ok: false, status: 405, error: "Method not allowed." }, 405);
  }

  const user = await getSessionUser(request, env);
  if (!user) {
    return jsonResponse({ ok: false, status: 401, error: "Authentication required." }, 401);
  }
  const originErr = assertSameOrigin(request, env);
  if (originErr) return originErr;

  if (!isMasterKeyConfigured(env)) {
    return jsonResponse(
      {
        ok: false,
        status: 503,
        code: "MASTER_KEY_UNCONFIGURED",
        error: "BYOK vault master key is not configured.",
      },
      503,
    );
  }

  const body = await readJsonBody(request);
  if (!body) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid JSON body." }, 400);
  }

  if (hasForbiddenEndpointOverride(body)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        code: "SSRF_FORBIDDEN",
        error: "Custom upstream endpoints are not permitted.",
      },
      400,
    );
  }

  const provider =
    typeof body.provider === "string" && body.provider.trim()
      ? body.provider.trim().toLowerCase()
      : "gemini";
  if (provider !== "gemini" && provider !== "openrouter") {
    return jsonResponse({ ok: false, status: 400, error: "Unsupported AI chat provider." }, 400);
  }

  const model =
    typeof body.model === "string" && body.model.trim()
      ? body.model.trim()
      : provider === "gemini"
        ? DEFAULT_GEMINI_CHAT_MODEL
        : DEFAULT_OPENROUTER_CHAT_MODEL;
  const allowedModels = provider === "gemini" ? GEMINI_CHAT_MODELS : OPENROUTER_CHAT_MODELS;
  if (!allowedModels.has(model)) {
    return jsonResponse(
      { ok: false, status: 400, code: "DISALLOWED_MODEL", error: `Unsupported chat model: ${model}` },
      400,
    );
  }

  if (typeof body.userText !== "string") {
    return jsonResponse({ ok: false, status: 400, error: "userText must be a string." }, 400);
  }
  const userText = body.userText.trim();
  if (!userText || userText.length > MAX_USER_TEXT_CHARS) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: `userText must be a non-empty string up to ${MAX_USER_TEXT_CHARS} characters.`,
      },
      400,
    );
  }

  let companionPrompt = "";
  if (body.companionPrompt !== undefined && body.companionPrompt !== null) {
    if (typeof body.companionPrompt !== "string") {
      return jsonResponse({ ok: false, status: 400, error: "companionPrompt must be a string." }, 400);
    }
    companionPrompt = body.companionPrompt.trim();
    if (companionPrompt.length > MAX_COMPANION_PROMPT_CHARS) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          error: `companionPrompt must not exceed ${MAX_COMPANION_PROMPT_CHARS} characters.`,
        },
        400,
      );
    }
  }

  let worldTitle = "";
  if (body.worldTitle !== undefined && body.worldTitle !== null) {
    if (typeof body.worldTitle !== "string") {
      return jsonResponse({ ok: false, status: 400, error: "worldTitle must be a string." }, 400);
    }
    worldTitle = body.worldTitle.trim().slice(0, 200);
  }

  let roomName = "";
  if (body.roomName !== undefined && body.roomName !== null) {
    if (typeof body.roomName !== "string") {
      return jsonResponse({ ok: false, status: 400, error: "roomName must be a string." }, 400);
    }
    roomName = body.roomName.trim().slice(0, 200);
  }

  if (body.history !== undefined && body.history !== null && !Array.isArray(body.history)) {
    return jsonResponse({ ok: false, status: 400, error: "history must be an array." }, 400);
  }

  if (
    body.vocabulary !== undefined &&
    body.vocabulary !== null &&
    (typeof body.vocabulary !== "object" || Array.isArray(body.vocabulary))
  ) {
    return jsonResponse({ ok: false, status: 400, error: "vocabulary must be an object." }, 400);
  }

  const rate = await checkEdgeRateLimit(env, "RL_AI", `ai-chat:${user.id}`, 45, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "AI chat rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  await ensureTrackCSchema(env.DB);
  const secret = await resolveProviderSecret(env, user, provider);
  if (!secret.ok) {
    const errStatus =
      secret.code === "VAULT_KEY_MISSING" ? 422 : Number(secret.status || 422);
    return jsonResponse(
      { ok: false, status: errStatus, code: secret.code, error: secret.error },
      errStatus,
    );
  }

  const targetUrl =
    provider === "gemini" ? buildGeminiGenerateContentUrl(model) : OPENROUTER_CHAT_URL;
  if (!isStrictProviderHost(provider, targetUrl)) {
    return jsonResponse({ ok: false, status: 400, error: "Disallowed upstream host." }, 400);
  }

  const context = buildCompanionContext({
    worldTitle,
    roomName,
    companionPrompt,
    vocabulary: normalizeVocabulary(body.vocabulary),
    userText,
    history: body.history || [],
  });
  const systemPrompt = buildCompanionSystemPrompt(context);

  const reqInit =
    provider === "gemini"
      ? {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": secret.apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [
              ...context.history.map((turn) => ({
                role: turn.role === "assistant" ? "model" : "user",
                parts: [{ text: turn.text }],
              })),
              { role: "user", parts: [{ text: context.userText }] },
            ],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.2,
              maxOutputTokens: 512,
            },
          }),
        }
      : {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${secret.apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            max_tokens: 512,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              ...context.history.map((turn) => ({
                role: turn.role === "assistant" ? "assistant" : "user",
                content: turn.text,
              })),
              { role: "user", content: context.userText },
            ],
          }),
        };

  let upstreamRes;
  try {
    upstreamRes = await fetch(targetUrl, {
      ...reqInit,
      redirect: "manual",
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        status: 502,
        error: scrubSecrets(err?.message || "Upstream AI chat request failed.", [secret.apiKey]),
      },
      502,
    );
  }

  if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
    return jsonResponse(
      {
        ok: false,
        status: 502,
        error: `Upstream AI provider returned unexpected redirect (${upstreamRes.status}).`,
      },
      502,
    );
  }

  if (!upstreamRes.ok) {
    const detail = await readUpstreamErrorDetail(upstreamRes, [secret.apiKey]);
    return jsonResponse(
      {
        ok: false,
        status: 502,
        error: `AI chat request failed (${upstreamRes.status}): ${detail}`,
      },
      502,
    );
  }

  let payload;
  try {
    payload = await upstreamRes.json();
  } catch {
    return jsonResponse({ ok: false, status: 502, error: "Invalid JSON from upstream AI API." }, 502);
  }

  const rawText =
    provider === "gemini"
      ? extractGeminiChatText(payload)
      : String(payload?.choices?.[0]?.message?.content || "").trim();

  if (!rawText) {
    return jsonResponse({ ok: false, status: 502, error: "Upstream AI returned empty content." }, 502);
  }

  const parsed = parseCompanionModelOutput(rawText, context.vocabulary);
  const scrubbedReply = scrubSecrets(parsed.reply, [secret.apiKey]);
  let scrubbedAction = parsed.proposedAction;
  if (scrubbedAction) {
    scrubbedAction = validateProposedAction(
      {
        verb: scrubSecrets(scrubbedAction.verb, [secret.apiKey]),
        direct: scrubbedAction.direct ? scrubSecrets(scrubbedAction.direct, [secret.apiKey]) : null,
        indirect: scrubbedAction.indirect
          ? scrubSecrets(scrubbedAction.indirect, [secret.apiKey])
          : null,
        commandText: scrubSecrets(scrubbedAction.commandText, [secret.apiKey]),
      },
      context.vocabulary,
    );
  }

  try {
    await env.DB.prepare(
      "UPDATE user_secrets SET last_used_at = datetime('now') WHERE user_id = ? AND provider = ?",
    )
      .bind(user.id, provider)
      .run();
  } catch {
    // Ignore non-fatal timestamp update errors on minimal DB stubs
  }

  return jsonResponse({
    ok: true,
    status: 200,
    provider,
    model,
    reply: scrubbedReply,
    proposedAction: scrubbedAction,
    confidence: parsed.confidence,
  });
}
