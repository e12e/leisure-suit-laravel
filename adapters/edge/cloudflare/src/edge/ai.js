/**
 * Allowlisted Server-Side AI Proxy (Gemini v1beta/interactions + OpenRouter chat/completions).
 * Enforces zero-SSRF host allowlist, model allowlists, secret scrubbing, and R2 asset validation.
 */

import { assertSameOrigin, ensureTrackCSchema, getSessionUser } from "./auth.js";
import {
  ALLOWED_IMAGE_MIMES,
  MAX_ASSET_BYTES,
  detectImageFormat,
  storeVerifiedSiteAsset,
} from "./assets.js";
import {
  SLUG_RE,
  assertAllowedUpstreamUrl,
  checkEdgeRateLimit,
  hasForbiddenEndpointOverride,
  jsonResponse,
  readJsonBody,
  scrubBoundedDetail,
  scrubSecrets,
} from "./security.js";
import { findOwnedSiteOrError } from "./sites.js";
import { base64ToBytes, isMasterKeyConfigured, resolveProviderSecret } from "./vault.js";

export const GEMINI_INTERACTIONS_URL =
  "https://generativelanguage.googleapis.com/v1beta/interactions";
export const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

export const IMAGE_MODELS = new Set(["gemini-3.1-flash-image", "gemini-3-pro-image"]);
export const TTS_MODELS = new Set([
  "gemini-2.5-flash-preview-tts",
  "gemini-2.5-pro-preview-tts",
  "gemini-3.8-flash-tts",
  "gemini-3.8-flash-lite-tts",
]);
export const DEFAULT_TTS_MODEL = "gemini-3.8-flash-tts";
export const DEFAULT_TTS_VOICE = "Kore";
export const GEMINI_DRAFT_MODELS = new Set(["gemini-4-hydrogen"]);
export const OPENROUTER_DRAFT_MODELS = new Set([
  "anthropic/claude-3.5-sonnet",
  "anthropic/claude-3.7-sonnet",
  "google/gemini-2.5-flash",
  "google/gemini-2.5-pro",
  "openai/gpt-4o",
  "openai/gpt-4o-mini",
  "meta-llama/llama-3.3-70b-instruct",
  "deepseek/deepseek-chat",
  "qwen/qwen-2.5-72b-instruct",
]);

const ASSET_KINDS = new Set(["plate", "sprite", "attachment", "poster"]);
const DRAFT_MODES = new Set(["markdown", "lsl"]);
const TTS_VOICE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TTS_TEXT_CHARS = 4000;
const MAX_TTS_STYLE_CHARS = 200;
const MAX_TTS_AUDIO_BYTES = 10 * 1024 * 1024;

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function isRiffWave(bytes) {
  return (
    bytes instanceof Uint8Array &&
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  );
}

export function wrapPcm16AsWav(pcmBytes, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const dataLen = pcmBytes.byteLength;
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  header.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + dataLen, true);
  header.set([0x57, 0x41, 0x56, 0x45], 8);
  header.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  const blockAlign = (channels * bitsPerSample) >> 3;
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  header.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, dataLen, true);
  const out = new Uint8Array(44 + dataLen);
  out.set(header, 0);
  out.set(pcmBytes, 44);
  return out;
}

function extractGeminiTtsAudio(payload) {
  if (!payload || typeof payload !== "object") return null;

  if (payload.output_audio && typeof payload.output_audio === "object") {
    const rawB64 = typeof payload.output_audio.data === "string" ? payload.output_audio.data : null;
    if (rawB64) {
      return {
        data: rawB64,
        mimeType:
          payload.output_audio.mime_type ||
          payload.output_audio.mimeType ||
          "audio/wav",
      };
    }
  }

  const candidates = [];
  if (Array.isArray(payload.steps)) {
    for (const step of payload.steps) {
      if (Array.isArray(step?.content)) candidates.push(...step.content);
      if (Array.isArray(step?.outputs)) candidates.push(...step.outputs);
    }
  }
  if (Array.isArray(payload.outputs)) {
    candidates.push(...payload.outputs);
  }
  if (Array.isArray(payload.candidates)) {
    for (const cand of payload.candidates) {
      if (Array.isArray(cand?.content?.parts)) {
        candidates.push(...cand.content.parts);
      }
    }
  }

  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.data === "string" && item.data && (item.type === "audio" || !item.type)) {
      return {
        data: item.data,
        mimeType: item.mime_type || item.mimeType || "audio/wav",
      };
    }
    const inlineObj = item.inlineData || item.inline_data;
    if (inlineObj && typeof inlineObj === "object" && typeof inlineObj.data === "string" && inlineObj.data) {
      return {
        data: inlineObj.data,
        mimeType: inlineObj.mimeType || inlineObj.mime_type || "audio/wav",
      };
    }
  }
  return null;
}

function extractGeminiImageBase64(payload) {
  if (!payload || typeof payload !== "object") return null;

  const candidates = [];
  if (Array.isArray(payload.outputs)) {
    candidates.push(...payload.outputs);
  }
  if (Array.isArray(payload.steps)) {
    for (const step of payload.steps) {
      if (Array.isArray(step?.outputs)) candidates.push(...step.outputs);
      if (Array.isArray(step?.content)) candidates.push(...step.content);
    }
  }
  if (payload.output_image && typeof payload.output_image === "object") {
    candidates.push(payload.output_image);
  }

  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const rawB64 =
      (typeof item.data === "string" && item.data) ||
      (typeof item.inlineData?.data === "string" && item.inlineData.data) ||
      (typeof item.inline_data?.data === "string" && item.inline_data.data) ||
      null;
    if (rawB64) {
      return rawB64;
    }
  }
  return null;
}

function extractGeminiDraftText(payload) {
  if (!payload || typeof payload !== "object") return "";
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text;
  }

  const parts = [];
  const collectFrom = (items) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.text === "string" && item.text) {
        parts.push(item.text);
      } else if (typeof item.content === "string" && item.content) {
        parts.push(item.content);
      }
    }
  };

  collectFrom(payload.outputs);
  if (parts.length === 0 && Array.isArray(payload.steps)) {
    for (const step of payload.steps) {
      collectFrom(step?.outputs);
      collectFrom(step?.content);
    }
  }
  return parts.join("\n").trim();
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

export async function handleGenerateImage(request, env) {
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

  const rawSiteSlug = typeof body.siteSlug === "string" ? body.siteSlug.trim().toLowerCase() : "";
  if (rawSiteSlug && !SLUG_RE.test(rawSiteSlug)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid siteSlug." }, 400);
  }
  const siteSlug = rawSiteSlug;
  const persistToR2 = Boolean(siteSlug);

  const model =
    typeof body.model === "string" && body.model.trim()
      ? body.model.trim()
      : "gemini-3.1-flash-image";
  if (!IMAGE_MODELS.has(model)) {
    return jsonResponse(
      { ok: false, status: 400, code: "DISALLOWED_MODEL", error: `Unsupported image model: ${model}` },
      400,
    );
  }

  const assetKind =
    typeof body.assetKind === "string" && body.assetKind.trim()
      ? body.assetKind.trim()
      : "plate";
  if (!ASSET_KINDS.has(assetKind)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid assetKind." }, 400);
  }

  const roomId = typeof body.roomId === "string" ? body.roomId.trim().slice(0, 128) : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > 4000) {
    return jsonResponse(
      { ok: false, status: 400, error: "prompt must be a non-empty string up to 4000 characters." },
      400,
    );
  }

  const rate = await checkEdgeRateLimit(env, "RL_AI", `ai-img:${user.id}`, 30, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Image generation rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  await ensureTrackCSchema(env.DB);
  if (persistToR2) {
    const owned = await findOwnedSiteOrError(env, user, siteSlug);
    if (owned.errorResponse) return owned.errorResponse;

    if (!env?.SITE_ASSETS || typeof env.SITE_ASSETS.put !== "function") {
      return jsonResponse(
        {
          ok: false,
          status: 503,
          code: "R2_UNCONFIGURED",
          error: "R2 SITE_ASSETS bucket is not configured.",
        },
        503,
      );
    }
  }

  const secret = await resolveProviderSecret(env, user, "gemini");
  if (!secret.ok) {
    return jsonResponse(
      { ok: false, status: secret.status, code: secret.code, error: secret.error },
      secret.status,
    );
  }

  if (!assertAllowedUpstreamUrl(GEMINI_INTERACTIONS_URL)) {
    return jsonResponse({ ok: false, status: 400, error: "Disallowed upstream host." }, 400);
  }

  let upstreamRes;
  try {
    upstreamRes = await fetch(GEMINI_INTERACTIONS_URL, {
      method: "POST",
      redirect: "manual",
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": secret.apiKey,
      },
      body: JSON.stringify({
        model,
        input: [{ type: "text", text: prompt }],
      }),
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        status: 502,
        error: scrubSecrets(err?.message || "Upstream image generation failed.", [secret.apiKey]),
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
        error: `Gemini image request failed (${upstreamRes.status}): ${detail}`,
      },
      502,
    );
  }

  let payload;
  try {
    payload = await upstreamRes.json();
  } catch {
    return jsonResponse({ ok: false, status: 502, error: "Invalid JSON from Gemini API." }, 502);
  }

  const b64Image = extractGeminiImageBase64(payload);
  if (!b64Image) {
    return jsonResponse(
      { ok: false, status: 422, code: "INVALID_IMAGE_BYTES", error: "Upstream response contained no image bytes." },
      422,
    );
  }
  const maxB64Len = Math.ceil((MAX_ASSET_BYTES * 4) / 3) + 16;
  if (b64Image.length > maxB64Len) {
    return jsonResponse(
      { ok: false, status: 413, code: "IMAGE_TOO_LARGE", error: "Upstream generated image exceeds 2 MB cap." },
      413,
    );
  }

  let imgBytes;
  try {
    imgBytes = base64ToBytes(b64Image);
  } catch {
    return jsonResponse(
      { ok: false, status: 422, code: "INVALID_IMAGE_BYTES", error: "Upstream image base64 decoding failed." },
      422,
    );
  }

  let assetPayload;
  if (persistToR2) {
    const stored = await storeVerifiedSiteAsset(env, {
      user,
      siteSlug,
      roomId,
      assetKind: assetKind === "poster" ? "attachment" : assetKind,
      bytes: imgBytes,
      promptSummary: prompt.slice(0, 200),
      provider: "gemini",
      model,
    });
    if (!stored.ok) {
      return jsonResponse(
        { ok: false, status: stored.status, code: stored.code, error: stored.error },
        stored.status,
      );
    }
    assetPayload = stored.asset;
  } else {
    if (imgBytes.byteLength === 0 || imgBytes.byteLength > MAX_ASSET_BYTES) {
      return jsonResponse(
        { ok: false, status: 413, code: "IMAGE_TOO_LARGE", error: "Upstream generated image size out of bounds." },
        413,
      );
    }
    const detected = detectImageFormat(imgBytes);
    if (!detected || !ALLOWED_IMAGE_MIMES.has(detected.mimeType)) {
      return jsonResponse(
        { ok: false, status: 422, code: "INVALID_IMAGE_BYTES", error: "Upstream image must be verified PNG, JPEG, or WebP." },
        422,
      );
    }
    assetPayload = {
      id: `local-${crypto.randomUUID()}`,
      assetKind,
      mimeType: detected.mimeType,
      byteSize: imgBytes.byteLength,
      dataUrl: `data:${detected.mimeType};base64,${bytesToBase64(imgBytes)}`,
      ephemeral: true,
    };
  }

  await env.DB.prepare(
    "UPDATE user_secrets SET last_used_at = datetime('now') WHERE user_id = ? AND provider = 'gemini'",
  )
    .bind(user.id)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    asset: assetPayload,
  });
}

export async function handleGenerateDraft(request, env) {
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
    return jsonResponse({ ok: false, status: 400, error: "Unsupported AI draft provider." }, 400);
  }

  const model =
    typeof body.model === "string" && body.model.trim()
      ? body.model.trim()
      : provider === "gemini"
        ? "gemini-4-hydrogen"
        : "anthropic/claude-3.5-sonnet";

  const allowedModels = provider === "gemini" ? GEMINI_DRAFT_MODELS : OPENROUTER_DRAFT_MODELS;
  if (!allowedModels.has(model)) {
    return jsonResponse(
      { ok: false, status: 400, code: "DISALLOWED_MODEL", error: `Unsupported draft model: ${model}` },
      400,
    );
  }

  const mode =
    typeof body.mode === "string" && body.mode.trim()
      ? body.mode.trim().toLowerCase()
      : "markdown";
  if (!DRAFT_MODES.has(mode)) {
    return jsonResponse({ ok: false, status: 400, error: "Invalid draft mode." }, 400);
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > 8000) {
    return jsonResponse(
      { ok: false, status: 400, error: "prompt must be a non-empty string up to 8000 characters." },
      400,
    );
  }

  const rate = await checkEdgeRateLimit(env, "RL_AI", `ai-draft:${user.id}`, 60, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "Draft generation rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  await ensureTrackCSchema(env.DB);
  if (body.siteSlug !== undefined && body.siteSlug !== null && String(body.siteSlug).trim() !== "") {
    const siteSlug = String(body.siteSlug).trim().toLowerCase();
    const owned = await findOwnedSiteOrError(env, user, siteSlug);
    if (owned.errorResponse) return owned.errorResponse;
  }

  const secret = await resolveProviderSecret(env, user, provider);
  if (!secret.ok) {
    return jsonResponse(
      { ok: false, status: secret.status, code: secret.code, error: secret.error },
      secret.status,
    );
  }

  const systemInstruction =
    mode === "lsl"
      ? "Generate clean #lang lsl world specification syntax only. Do not include secrets or executable HTML."
      : "Generate clean Markdown wiki prose with optional [[slug|Label]] wikilinks. Do not include executable HTML or scripts.";

  const targetUrl = provider === "gemini" ? GEMINI_INTERACTIONS_URL : OPENROUTER_CHAT_URL;
  if (!assertAllowedUpstreamUrl(targetUrl)) {
    return jsonResponse({ ok: false, status: 400, error: "Disallowed upstream host." }, 400);
  }

  const reqInit =
    provider === "gemini"
      ? {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": secret.apiKey,
          },
          body: JSON.stringify({
            model,
            system_instruction: systemInstruction,
            input: prompt,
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
            messages: [
              { role: "system", content: systemInstruction },
              { role: "user", content: prompt },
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
        error: scrubSecrets(err?.message || "Upstream draft request failed.", [secret.apiKey]),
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
        error: `AI draft request failed (${upstreamRes.status}): ${detail}`,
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

  const content =
    provider === "gemini"
      ? extractGeminiDraftText(payload)
      : String(payload?.choices?.[0]?.message?.content || "").trim();

  if (!content) {
    return jsonResponse({ ok: false, status: 502, error: "Upstream AI returned empty content." }, 502);
  }

  await env.DB.prepare(
    "UPDATE user_secrets SET last_used_at = datetime('now') WHERE user_id = ? AND provider = ?",
  )
    .bind(user.id, provider)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    mode,
    content,
    model,
    provider,
  });
}

export async function handleGenerateTts(request, env) {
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

  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > MAX_TTS_TEXT_CHARS) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        error: `text must be a non-empty string up to ${MAX_TTS_TEXT_CHARS} characters.`,
      },
      400,
    );
  }

  const hasExplicitModel = typeof body.model === "string" && body.model.trim().length > 0;
  let model = hasExplicitModel ? body.model.trim() : DEFAULT_TTS_MODEL;
  if (!TTS_MODELS.has(model)) {
    return jsonResponse(
      { ok: false, status: 400, code: "DISALLOWED_MODEL", error: `Unsupported TTS model: ${model}` },
      400,
    );
  }

  let voice = DEFAULT_TTS_VOICE;
  if (body.voice !== undefined && body.voice !== null) {
    if (typeof body.voice !== "string") {
      return jsonResponse({ ok: false, status: 400, error: "voice must be a string." }, 400);
    }
    if (/[\r\n\0]/.test(body.voice)) {
      return jsonResponse({ ok: false, status: 400, error: "Invalid TTS voice identifier." }, 400);
    }
    const trimmedVoice = body.voice.trim();
    if (trimmedVoice) {
      if (!TTS_VOICE_RE.test(trimmedVoice)) {
        return jsonResponse({ ok: false, status: 400, error: "Invalid TTS voice identifier." }, 400);
      }
      voice = trimmedVoice;
    }
  }

  let style = "";
  if (body.style !== undefined && body.style !== null) {
    if (typeof body.style !== "string") {
      return jsonResponse({ ok: false, status: 400, error: "style must be a string." }, 400);
    }
    style = body.style.trim();
    if (style.length > MAX_TTS_STYLE_CHARS) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          error: `style must not exceed ${MAX_TTS_STYLE_CHARS} characters.`,
        },
        400,
      );
    }
  }

  const rate = await checkEdgeRateLimit(env, "RL_AI", `ai-tts:${user.id}`, 60, 60_000);
  if (!rate.ok) {
    return jsonResponse(
      { ok: false, status: 429, error: "TTS generation rate limit exceeded." },
      429,
      { "Retry-After": String(rate.retryAfterSeconds || 60) },
    );
  }

  await ensureTrackCSchema(env.DB);
  const secret = await resolveProviderSecret(env, user, "gemini");
  if (!secret.ok) {
    return jsonResponse(
      { ok: false, status: secret.status, code: secret.code, error: secret.error },
      secret.status,
    );
  }

  const callGeminiTtsUpstream = async (targetModel) => {
    const useInteractions = targetModel.startsWith("gemini-3.8-");
    const targetUrl = useInteractions
      ? GEMINI_INTERACTIONS_URL
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;

    if (!assertAllowedUpstreamUrl(targetUrl)) {
      return {
        ok: false,
        response: jsonResponse({ ok: false, status: 400, error: "Disallowed upstream host." }, 400),
      };
    }

    const upstreamPayload = useInteractions
      ? {
          model: targetModel,
          input: [
            {
              type: "user_input",
              content: [
                {
                  type: "text",
                  text,
                  ...(style ? { annotations: [{ type: "speech_metadata", style }] } : {}),
                },
              ],
            },
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [{ voice }],
          },
        }
      : {
          contents: [
            {
              parts: [{ text: style ? `${style}: ${text}` : text }],
            },
          ],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: voice,
                },
              },
            },
          },
        };

    try {
      const res = await fetch(targetUrl, {
        method: "POST",
        redirect: "manual",
        ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(25_000) } : {}),
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": secret.apiKey,
        },
        body: JSON.stringify(upstreamPayload),
      });
      return { ok: true, res };
    } catch (err) {
      return {
        ok: false,
        response: jsonResponse(
          {
            ok: false,
            status: 502,
            error: scrubBoundedDetail(err?.message || "Upstream TTS generation failed.", [secret.apiKey], 500),
          },
          502,
        ),
      };
    }
  };

  let attempt = await callGeminiTtsUpstream(model);
  if (!attempt.ok) {
    return attempt.response;
  }
  let upstreamRes = attempt.res;
  if (
    !hasExplicitModel &&
    upstreamRes.status === 429 &&
    model !== "gemini-2.5-flash-preview-tts"
  ) {
    const fallbackModel = "gemini-2.5-flash-preview-tts";
    const fallbackAttempt = await callGeminiTtsUpstream(fallbackModel);
    if (!fallbackAttempt.ok) {
      return fallbackAttempt.response;
    }
    model = fallbackModel;
    upstreamRes = fallbackAttempt.res;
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
        error: `Gemini TTS request failed (${upstreamRes.status}): ${detail}`,
      },
      502,
    );
  }

  let payload;
  try {
    payload = await upstreamRes.json();
  } catch {
    return jsonResponse({ ok: false, status: 502, error: "Invalid JSON from Gemini API." }, 502);
  }

  const extracted = extractGeminiTtsAudio(payload);
  if (!extracted) {
    return jsonResponse(
      {
        ok: false,
        status: 422,
        code: "INVALID_AUDIO_BYTES",
        error: "Upstream response contained no audio data.",
      },
      422,
    );
  }

  const maxB64Len = Math.ceil((MAX_TTS_AUDIO_BYTES * 4) / 3) + 16;
  if (extracted.data.length > maxB64Len) {
    return jsonResponse(
      {
        ok: false,
        status: 413,
        code: "AUDIO_TOO_LARGE",
        error: "Upstream generated audio exceeds 10 MB cap.",
      },
      413,
    );
  }

  let audioBytes;
  try {
    audioBytes = base64ToBytes(extracted.data);
  } catch {
    return jsonResponse(
      {
        ok: false,
        status: 422,
        code: "INVALID_AUDIO_BYTES",
        error: "Upstream audio base64 decoding failed.",
      },
      422,
    );
  }
  if (audioBytes.byteLength === 0) {
    return jsonResponse(
      {
        ok: false,
        status: 422,
        code: "INVALID_AUDIO_BYTES",
        error: "Upstream response contained empty audio bytes.",
      },
      422,
    );
  }

  const rawMime = String(extracted.mimeType || "").trim().toLowerCase();
  const baseMime = (rawMime.split(";")[0] || "").trim();
  let mimeType = baseMime || "audio/wav";
  let outBytes = audioBytes;
  if (
    (baseMime === "audio/l16" || baseMime === "audio/pcm") &&
    !isRiffWave(audioBytes)
  ) {
    const rateMatch = rawMime.match(/;\s*rate=(\d+)/i);
    const parsedRate = rateMatch ? Number(rateMatch[1]) : 24000;
    const sampleRate =
      Number.isInteger(parsedRate) && parsedRate >= 8000 && parsedRate <= 96000
        ? parsedRate
        : 24000;
    outBytes = wrapPcm16AsWav(audioBytes, sampleRate, 1, 16);
    mimeType = "audio/wav";
  } else if (isRiffWave(audioBytes)) {
    mimeType = "audio/wav";
  }

  await env.DB.prepare(
    "UPDATE user_secrets SET last_used_at = datetime('now') WHERE user_id = ? AND provider = 'gemini'",
  )
    .bind(user.id)
    .run();

  return jsonResponse({
    ok: true,
    status: 200,
    model,
    voice,
    mimeType,
    audioBase64: bytesToBase64(outBytes),
  });
}
