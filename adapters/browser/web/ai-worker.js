/**
 * Dedicated ES Module Web Worker for Opt-In Browser WASM AI Translation (ADR 0027).
 *
 * Supports:
 *   - Tier 1A ("rank"):   Quantized ONNX sentence encoder (~23 MB) via Transformers.js WASM
 *                         with instant lexical n-gram fallback when offline or blocked.
 *   - Tier 1B ("generate"): Tiny instruct LLM (~105 MB / ~230 MB) via wllama (llama.cpp WASM)
 *                         constrained by dynamic room-scoped GBNF grammar, with lexical fallback.
 */

import { rankCandidatesLexical } from "./ai-intent.js";

const TRANSFORMERS_CDN = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";
const WLLAMA_CDN = "https://cdn.jsdelivr.net/npm/@wllama/wllama@2.3.5/esm/index.js";

let rankerPipeline = null;
let wllamaInstance = null;
let loadedLlmModelId = "";

function postProgress(percent, message) {
  self.postMessage({ type: "progress", percent, message });
}

function dotCosine(a, b) {
  let dot = 0;
  let ma = 0;
  let mb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    dot += a[i] * b[i];
    ma += a[i] * a[i];
    mb += b[i] * b[i];
  }
  return ma === 0 || mb === 0 ? 0 : dot / (Math.sqrt(ma) * Math.sqrt(mb));
}

async function ensureRanker() {
  if (rankerPipeline) return rankerPipeline;
  postProgress(10, "Loading ONNX WASM ranker (~23 MB)...");
  const mod = await import(/* @vite-ignore */ TRANSFORMERS_CDN);
  if (mod?.env) {
    mod.env.allowLocalModels = false;
    mod.env.useBrowserCache = true;
  }
  rankerPipeline = await mod.pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
    dtype: "q8",
    progress_callback: (info) => {
      if (typeof info?.progress === "number") {
        postProgress(Math.round(info.progress), `Downloading ranker ${Math.round(info.progress)}%`);
      }
    },
  });
  postProgress(100, "Ranker ready");
  return rankerPipeline;
}

async function runRanker(text, candidates) {
  try {
    const extractor = await ensureRanker();
    const qOut = await extractor(text, { pooling: "mean", normalize: true });
    const qVec = Array.from(qOut.data || []);
    let best = null;
    let bestScore = -1;
    for (const cand of candidates) {
      const cOut = await extractor(cand.phrase, { pooling: "mean", normalize: true });
      const score = dotCosine(qVec, Array.from(cOut.data || []));
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    if (best && bestScore >= 0.35) {
      return {
        ok: true,
        intent: { verb: best.verb, direct: best.direct, indirect: null, name: null },
        confidence: Number(bestScore.toFixed(3)),
        source: "wasm-onnx-ranker",
      };
    }
  } catch {
    // Fall through to deterministic lexical candidate scorer
  }
  const ranked = rankCandidatesLexical(text, candidates);
  if (ranked.length > 0 && ranked[0].score >= 0.42) {
    const top = ranked[0].candidate;
    return {
      ok: true,
      intent: { verb: top.verb, direct: top.direct, indirect: null, name: null },
      confidence: Number(ranked[0].score.toFixed(3)),
      source: "lexical-ranker-fallback",
    };
  }
  return { ok: false, error: "No matching legal room action." };
}

async function ensureWllama(modelId) {
  if (wllamaInstance && loadedLlmModelId === modelId) {
    return wllamaInstance;
  }
  postProgress(5, `Loading wllama WASM (${modelId.includes("360M") ? "~230 MB" : "~105 MB"})...`);
  const mod = await import(/* @vite-ignore */ WLLAMA_CDN);
  const Wllama = mod.Wllama || mod.default;
  const instance = new Wllama({
    "single-thread/wllama.wasm":
      "https://cdn.jsdelivr.net/npm/@wllama/wllama@2.3.5/esm/single-thread/wllama.wasm",
    "multi-thread/wllama.wasm":
      "https://cdn.jsdelivr.net/npm/@wllama/wllama@2.3.5/esm/multi-thread/wllama.wasm",
  });
  const [org, repo, ...rest] = String(modelId || "").split("/");
  const filePath = rest.join("/");
  await instance.loadModelFromHF(`${org}/${repo}`, filePath, {
    progressCallback: ({ loaded, total }) => {
      if (total > 0) {
        const pct = Math.round((loaded / total) * 100);
        postProgress(pct, `Downloading LLM ${pct}%`);
      }
    },
  });
  wllamaInstance = instance;
  loadedLlmModelId = modelId;
  postProgress(100, "Tiny LLM ready");
  return instance;
}

async function runTinyLlm(msg) {
  try {
    const wllama = await ensureWllama(msg.modelId);
    const fullPrompt = `<|im_start|>system\n${msg.prompt.system}<|im_end|>\n<|im_start|>user\n${msg.prompt.user}<|im_end|>\n<|im_start|>assistant\n`;
    const rawOut = await wllama.createCompletion(fullPrompt, {
      nPredict: 48,
      sampling: {
        temp: 0.1,
        top_k: 20,
        top_p: 0.9,
        grammar: msg.grammar,
      },
    });
    const parsed = JSON.parse(String(rawOut || "").trim());
    return {
      ok: true,
      intent: parsed,
      confidence: 0.86,
      source: "wasm-wllama-gbnf",
    };
  } catch {
    return runRanker(msg.text, msg.candidates || []);
  }
}

self.onmessage = async (ev) => {
  const msg = ev?.data || {};
  const id = msg.id;
  try {
    if (msg.type === "clear-cache") {
      rankerPipeline = null;
      if (wllamaInstance?.exit) {
        await wllamaInstance.exit();
      }
      wllamaInstance = null;
      loadedLlmModelId = "";
      self.postMessage({ id, ok: true });
      return;
    }
    if (msg.type === "rank") {
      const res = await runRanker(msg.text, msg.candidates || []);
      self.postMessage({ id, ...res });
      return;
    }
    if (msg.type === "generate") {
      const res = await runTinyLlm(msg);
      self.postMessage({ id, ...res });
      return;
    }
    self.postMessage({ id, ok: false, error: `Unknown worker message type: ${msg.type}` });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || "Worker execution failed." });
  }
};
