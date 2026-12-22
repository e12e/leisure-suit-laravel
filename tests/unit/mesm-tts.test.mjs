import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  MESM_DEFAULT_VOICE,
  MESM_SAMPLE_RATE,
  MESM_UNSUPPORTED_STATUS,
  encodeFloat32AsWav,
  getVoiceCatalog,
  isWasmSimdSupported,
  resolveMesmVoice,
  speakWithMesmTts,
  synthesizeSpeech,
} from "../../adapters/browser/web/tts-engine.js";
import {
  computeVoiceClipHash,
  initSpeechControls,
  resolveAndPlaySpeechAudio,
} from "../../adapters/browser/web/speech.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TTS_DIR = path.join(REPO_ROOT, "adapters/browser/web/assets/tts");

function makeMiniDom() {
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    return {
      tagName: String(tag || "div").toUpperCase(),
      id: "",
      name: "",
      className: "",
      textContent: "",
      value: "",
      disabled: false,
      hidden: false,
      selected: false,
      children: [],
      options: [],
      selectedIndex: 0,
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      append(...nodes) {
        for (const n of nodes) {
          this.children.push(n);
          if (this.tagName === "SELECT") this.options.push(n);
        }
      },
      replaceChildren(...nodes) {
        this.children = [...nodes];
        if (this.tagName === "SELECT") this.options = [...nodes];
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        for (const fn of listeners.get("click") || []) fn({ preventDefault() {} });
      },
      querySelector() {
        return null;
      },
    };
  };
  return {
    createElement: makeEl,
    querySelector: () => null,
    getElementById: () => null,
  };
}

test("vendored mesm-tts bundle matches MANIFEST.json SHA-256 and contains zero speechSynthesis", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(TTS_DIR, "MANIFEST.json"), "utf8"));
  const v3Path = path.join(TTS_DIR, "weights/v3.pdn");
  assert.equal(fs.existsSync(v3Path), true, "weights/v3.pdn must exist (not models/v3.pdn)");
  assert.equal(fs.existsSync(path.join(TTS_DIR, "models")), false, "models/ dir is forbidden by check-hygiene");

  const actualHash = crypto.createHash("sha256").update(fs.readFileSync(v3Path)).digest("hex");
  assert.equal(actualHash, manifest.files["models/v3.pdn"].sha256);

  for (const rel of [
    "adapters/browser/web/speech.js",
    "adapters/browser/web/pub-audio.js",
    "adapters/browser/web/tts-engine.js",
  ]) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.equal(src.includes("speechSynthesis"), false, `${rel} must not reference speechSynthesis`);
    assert.equal(src.includes("SpeechSynthesisUtterance"), false, `${rel} must not reference SpeechSynthesisUtterance`);
    assert.equal(src.includes("voice-manifest.json"), false, `${rel} must not reference voice-manifest.json`);
    assert.equal(src.includes("/api/ai/tts"), false, `${rel} must not reference /api/ai/tts`);
    assert.equal(src.includes("/api/tts"), false, `${rel} must not reference /api/tts`);
  }
});

test("tts-engine voice catalog, speaker mapping, and WAV encoding", () => {
  const catalog = getVoiceCatalog();
  assert.ok(catalog.length >= 10);
  assert.equal(catalog[0].id, MESM_DEFAULT_VOICE);
  assert.equal(catalog[0].bundled, true);

  const narrator = resolveMesmVoice("narrator", "");
  assert.equal(narrator.voiceId, "v3");
  assert.equal(narrator.speedMultiplier, 1.0);

  const merchant = resolveMesmVoice("merchant", "maeve");
  assert.equal(merchant.voiceId, "maeve");
  assert.ok(merchant.speedMultiplier < 1.0);

  const wav = encodeFloat32AsWav(new Float32Array([0, 0.5, -0.5, 0]), MESM_SAMPLE_RATE);
  assert.equal(wav.byteLength, 44 + 8);
  assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), "RIFF");
  assert.equal(new TextDecoder().decode(wav.subarray(8, 12)), "WAVE");
});

test("speakWithMesmTts fails cleanly when WebAssembly SIMD is unavailable", async () => {
  const statuses = [];
  const res = await speakWithMesmTts("Hello world.", {
    isWasmSimdSupported: () => false,
    onStatus: (msg) => statuses.push(msg),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "wasm-simd-unsupported");
  assert.equal(statuses[0], MESM_UNSUPPORTED_STATUS);
});

test("live Node 24 mesm-tts Heart v3 synthesis produces non-empty 24 kHz audio", async () => {
  assert.equal(isWasmSimdSupported(), true, "Node 24 must support WebAssembly SIMD");
  const res = await synthesizeSpeech("Lefty pours a cold drink.", {
    voice: "v3",
    useWorker: false,
  });
  assert.equal(res.voice, "v3");
  assert.equal(res.sampleRate, 24000);
  assert.ok(res.samples instanceof Float32Array);
  assert.ok(res.samples.length > 2400, `Expected >0.1s audio, got ${res.samples.length} samples`);
  const wav = encodeFloat32AsWav(res.samples, res.sampleRate);
  assert.equal(wav.byteLength, 44 + res.samples.length * 2);
});

test("speech.js 2-tier cascade prioritizes Tier 0 human voiceover over Tier 1 mesm-tts", async () => {
  const text = "Welcome back to Leftys.";
  const hash = await computeVoiceClipHash(text, "narrator");
  const events = [];
  const resHuman = await resolveAndPlaySpeechAudio(text, {
    speaker: "narrator",
    readHumanVoiceover: async () => ({
      bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
      mimeType: "audio/wav",
    }),
    synthesizeSpeech: async () => {
      throw new Error("mesm-tts must not run when human voiceover exists");
    },
    playAudio: async (_src, meta) => {
      events.push(meta);
      return true;
    },
  });
  assert.equal(resHuman.ok, true);
  assert.equal(resHuman.tier, 0);
  assert.equal(resHuman.source, "human-voiceover");
  assert.equal(resHuman.hash, hash);
  assert.equal(events[0].tier, 0);

  const synthEvents = [];
  const resMesm = await resolveAndPlaySpeechAudio(text, {
    speaker: "narrator",
    disableHumanVoiceover: true,
    isWasmSimdSupported: () => true,
    synthesizeSpeech: async () => ({
      samples: new Float32Array([0, 0.1, -0.1, 0]),
      sampleRate: 24000,
      voice: "v3",
    }),
    playAudio: async (wav, meta) => {
      synthEvents.push({ wav, meta });
      return true;
    },
  });
  assert.equal(resMesm.ok, true);
  assert.equal(resMesm.tier, 1);
  assert.equal(resMesm.source, "mesm-tts");
  assert.equal(synthEvents.length, 1);
  assert.equal(synthEvents[0].meta.source, "mesm-tts");
});

test("initSpeechControls populates Heart v3 voice catalog and disables cleanly without WASM SIMD", () => {
  const doc = makeMiniDom();
  const slot = doc.createElement("div");
  const ctrl = initSpeechControls(
    { announce() {} },
    { doc, windowObj: { document: doc }, slotEl: slot, ttsAvailable: false, RecognitionCtor: null },
  );
  assert.equal(ctrl.isTtsAvailable(), false);
  const voiceSelect = slot.children.flatMap((c) => [c, ...(c.children || [])]).find((el) => el.id === "voice-select");
  assert.ok(voiceSelect);
  assert.equal(voiceSelect.disabled, true);
  assert.equal(voiceSelect.options[0].value, "v3");
});

test("pub-audio.js resolves Tier 0 and Tier 1 mesm-tts without speechSynthesis", async () => {
  const code = fs.readFileSync(path.join(REPO_ROOT, "adapters/browser/web/pub-audio.js"), "utf8");
  const sandbox = {
    console,
    URL,
    Blob,
    Uint8Array,
    Float32Array,
    DataView,
    window: { location: { href: "https://example.test/u/larry/bar", protocol: "https:" }, addEventListener() {} },
    document: { currentScript: { src: "https://example.test/pub-audio.js" }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "pub-audio.js" });

  const api = sandbox.__lslPubAudio;
  assert.ok(api);
  const statuses = [];
  const resNoSimd = await api.resolveAndPlaySpeechAudio("Hello published page.", {
    isWasmSimdSupported: () => false,
    ttsEngine: { isWasmSimdSupported: () => false, speakWithMesmTts },
    onStatus: (s) => statuses.push(s),
  });
  assert.equal(resNoSimd.ok, false);
  assert.equal(resNoSimd.reason, "wasm-simd-unsupported");
  assert.equal(statuses[0], MESM_UNSUPPORTED_STATUS);
});
