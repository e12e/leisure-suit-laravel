import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  VOICE_CACHE_NAME,
  VOICE_FALLBACK_STATUS,
  computeVoiceClipHash,
  computeTextOnlyHash,
  detectSpeakerFromLine,
  resolveVoiceProfile,
  setVoiceManifest,
  getVoiceManifest,
  resolveAndPlaySpeechAudio,
  generateSiteVoicePack,
  initSpeechControls,
} from "../../adapters/browser/web/speech.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeMemoryCacheStorage() {
  const buckets = new Map();
  return {
    buckets,
    async open(name) {
      if (!buckets.has(name)) {
        buckets.set(name, new Map());
      }
      const store = buckets.get(name);
      return {
        async match(key) {
          return store.get(String(key)) || undefined;
        },
        async put(key, resp) {
          store.set(String(key), resp);
        },
      };
    },
  };
}

function makeMemoryIdb() {
  const records = new Map();
  return {
    records,
    async get(key) {
      return records.get(key) || null;
    },
    async put(rec) {
      records.set(rec.hash, rec);
    },
  };
}

test("computeVoiceClipHash matches SHA-256 of <speaker>|<normalizedText> with and without SubtleCrypto", async () => {
  const raw = "  # Welcome\nRead **bold** [[post-1|First Post]]   now!  ";
  const expectedNormalized = "Welcome. Read bold First Post now!";
  const expectedHex = crypto
    .createHash("sha256")
    .update(`barkeep|${expectedNormalized}`, "utf8")
    .digest("hex");

  const hashWithSubtle = await computeVoiceClipHash(raw, "Barkeep");
  assert.equal(hashWithSubtle, expectedHex);

  const subtleDesc = Object.getOwnPropertyDescriptor(globalThis.crypto, "subtle");
  try {
    Object.defineProperty(globalThis.crypto, "subtle", {
      value: undefined,
      configurable: true,
    });
    const hashFallback = await computeVoiceClipHash(raw, "Barkeep");
    assert.equal(hashFallback, expectedHex);
  } finally {
    if (subtleDesc) {
      Object.defineProperty(globalThis.crypto, "subtle", subtleDesc);
    }
  }
});

test("detectSpeakerFromLine and resolveVoiceProfile detect speakers generically without showcase literals", () => {
  assert.equal(detectSpeakerFromLine("You step into a dimly lit tavern."), "narrator");
  assert.equal(detectSpeakerFromLine("Portal: Next Room."), "narrator");
  assert.equal(detectSpeakerFromLine("Clue verified: Look east."), "narrator");
  assert.equal(detectSpeakerFromLine('Barkeep: "Show some ID."'), "barkeep");
  assert.equal(detectSpeakerFromLine('The hawker nods: "Take this license."'), "hawker");
  assert.equal(detectSpeakerFromLine('Reporter: "Breaking bulletin on the wire."'), "reporter");
  assert.equal(detectSpeakerFromLine('Narrator-Alt: "Meanwhile across town."'), "narrator-alt");
  assert.equal(
    detectSpeakerFromLine("Any line", { entity: { kind: "person", properties: { voice: "seller" } } }),
    "seller",
  );
  assert.equal(
    detectSpeakerFromLine("Jordan smiles warmly.", {
      scene: {
        things: [{ id: "npc-1", kind: "person", name: "Jordan", description: "A quiet visitor." }],
      },
    }),
    "patron",
  );

  assert.deepEqual(resolveVoiceProfile("narrator"), {
    speaker: "narrator",
    profile: "narrator",
    geminiVoice: "Kore",
    edgeVoice: "en-GB-SoniaNeural",
  });
  assert.deepEqual(resolveVoiceProfile("barkeep"), {
    speaker: "barkeep",
    profile: "merchant",
    geminiVoice: "Charon",
    edgeVoice: "en-GB-RyanNeural",
  });
  assert.deepEqual(resolveVoiceProfile("visitor"), {
    speaker: "visitor",
    profile: "patron",
    geminiVoice: "Puck",
    edgeVoice: "en-US-GuyNeural",
  });
  assert.deepEqual(resolveVoiceProfile("reporter"), {
    speaker: "reporter",
    profile: "narrator-alt",
    geminiVoice: "Aoede",
    edgeVoice: "en-US-AriaNeural",
  });
});

test("4-tier cascade: Tier 1 manifest hit, lazy manifest load + graceful 404", async () => {
  setVoiceManifest(null);
  const text = "Welcome to the tavern.";
  const hash = await computeVoiceClipHash(text, "narrator");

  const playedSources = [];
  const statuses = [];
  let fetchCalls = 0;

  const manifestFetch = async (url) => {
    fetchCalls += 1;
    assert.equal(url, "./assets/voice/voice-manifest.json");
    return new Response(
      JSON.stringify({
        version: 1,
        clips: {
          [hash]: { file: `${hash}.mp3`, speaker: "narrator", mimeType: "audio/mpeg" },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const res1 = await resolveAndPlaySpeechAudio(text, {
    fetchImpl: manifestFetch,
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    playAudio: async (src) => {
      playedSources.push(src);
      return true;
    },
    onStatus: (s) => statuses.push(s),
  });

  assert.equal(res1.ok, true);
  assert.equal(res1.tier, 1);
  assert.equal(playedSources[0], `./assets/voice/${hash}.mp3`);
  assert.equal(fetchCalls, 1);
  assert.ok(getVoiceManifest()?.clips?.[hash]);

  // Graceful 404 on missing voice-manifest.json cascades cleanly to Tier 4
  setVoiceManifest(null, "./missing-voice/");
  const spoken = [];
  class MockUtt {
    constructor(t) {
      this.text = t;
      this.onend = null;
    }
  }
  const res404 = await resolveAndPlaySpeechAudio("Fallback line after 404.", {
    voiceBaseUrl: "./missing-voice/",
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    UtteranceCtor: MockUtt,
    synth: {
      getVoices: () => [],
      cancel() {},
      speak(u) {
        spoken.push(u.text);
        u.onend?.();
      },
    },
    onStatus: (s) => statuses.push(s),
  });
  assert.equal(res404.tier, 4);
  assert.equal(res404.fallback, true);
  assert.equal(spoken[0], "Fallback line after 404.");
  assert.equal(statuses.at(-1), VOICE_FALLBACK_STATUS);

  setVoiceManifest(null);
});

test("4-tier cascade: Tier 2 Cache API and IndexedDB hits skip Tier 3 synthesis", async () => {
  setVoiceManifest(null);
  const cacheStorage = makeMemoryCacheStorage();
  const idb = makeMemoryIdb();
  const text = 'Merchant: "Fresh supplies just arrived."';
  const speaker = detectSpeakerFromLine(text);
  const hash = await computeVoiceClipHash(text, speaker);

  let ttsFetchCount = 0;
  const fakeAudioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x04]);

  // Pre-populate Cache API bucket
  const cache = await cacheStorage.open(VOICE_CACHE_NAME);
  await cache.put(
    `https://lsl-voice.local/v1/${hash}`,
    new Response(new Blob([fakeAudioBytes], { type: "audio/mpeg" }), {
      status: 200,
      headers: { "Content-Type": "audio/mpeg" },
    }),
  );

  const played = [];
  const resCache = await resolveAndPlaySpeechAudio(text, {
    manifest: { clips: {} },
    cacheStorage,
    indexedDB: idb,
    edgeTtsUrl: "./api/ai/tts",
    fetchImpl: async () => {
      ttsFetchCount += 1;
      return new Response("{}", { status: 500 });
    },
    playAudio: async (src, meta) => {
      played.push({ src, meta });
      return true;
    },
  });
  assert.equal(resCache.ok, true);
  assert.equal(resCache.tier, 2);
  assert.equal(resCache.source, "cache-api");
  assert.equal(ttsFetchCount, 0);
  assert.equal(played.length, 1);

  // Now verify IndexedDB-only hit
  const text2 = "IndexedDB stored line.";
  const hash2 = await computeVoiceClipHash(text2, "narrator");
  await idb.put({
    hash: hash2,
    mimeType: "audio/mpeg",
    bytes: fakeAudioBytes,
  });
  const resIdb = await resolveAndPlaySpeechAudio(text2, {
    manifest: { clips: {} },
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: idb,
    edgeTtsUrl: "./api/ai/tts",
    fetchImpl: async () => {
      ttsFetchCount += 1;
      return new Response("{}", { status: 500 });
    },
    playAudio: async () => true,
  });
  assert.equal(resIdb.ok, true);
  assert.equal(resIdb.tier, 2);
  assert.equal(resIdb.source, "indexeddb");
  assert.equal(ttsFetchCount, 0);
});

test("4-tier cascade: Tier 3 single-shot live Edge/local TTS fetch caches into Tier 2 so same line never synthesizes twice", async () => {
  setVoiceManifest(null);
  const cacheStorage = makeMemoryCacheStorage();
  const idb = makeMemoryIdb();
  const line = 'Barkeep: "Show some ID before ordering."';
  const capturedPayloads = [];
  const sampleWav = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "binary");

  const edgeFetch = async (url, init) => {
    if (url.endsWith("voice-manifest.json")) {
      return new Response("Not Found", { status: 404 });
    }
    capturedPayloads.push({ url, body: JSON.parse(init.body) });
    return new Response(
      JSON.stringify({
        ok: true,
        status: 200,
        voice: "Charon",
        mimeType: "audio/wav",
        audioBase64: sampleWav.toString("base64"),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  // Concurrent calls for the exact same line coalesce into 1 fetch
  const [first, secondConcurrent] = await Promise.all([
    resolveAndPlaySpeechAudio(line, {
      manifest: { clips: {} },
      cacheStorage,
      indexedDB: idb,
      edgeTtsUrl: "./api/ai/tts",
      fetchImpl: edgeFetch,
      playAudio: async () => true,
    }),
    resolveAndPlaySpeechAudio(line, {
      manifest: { clips: {} },
      cacheStorage,
      indexedDB: idb,
      edgeTtsUrl: "./api/ai/tts",
      fetchImpl: edgeFetch,
      playAudio: async () => true,
    }),
  ]);

  assert.equal(first.ok, true);
  assert.equal(first.tier, 3);
  assert.equal(secondConcurrent.ok, true);
  assert.equal(capturedPayloads.length, 1);
  assert.equal(capturedPayloads[0].url, "./api/ai/tts");
  assert.equal(capturedPayloads[0].body.voice, "Charon");

  // Third call hits Tier 2 cache with 0 additional fetches
  const thirdCached = await resolveAndPlaySpeechAudio(line, {
    manifest: { clips: {} },
    cacheStorage,
    indexedDB: idb,
    edgeTtsUrl: "./api/ai/tts",
    fetchImpl: edgeFetch,
    playAudio: async () => true,
  });
  assert.equal(thirdCached.ok, true);
  assert.equal(thirdCached.tier, 2);
  assert.equal(capturedPayloads.length, 1);

  // Also test local native /api/tts binary response
  const localCalls = [];
  const localRes = await resolveAndPlaySpeechAudio("Native local narration line.", {
    manifest: { clips: {} },
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    localTtsUrl: "./api/tts",
    fetchImpl: async (url, init) => {
      localCalls.push({ url, body: JSON.parse(init.body) });
      return new Response(sampleWav, {
        status: 200,
        headers: { "Content-Type": "audio/wav" },
      });
    },
    playAudio: async () => true,
  });
  assert.equal(localRes.ok, true);
  assert.equal(localRes.tier, 3);
  assert.equal(localRes.source, "local-tts");
  assert.equal(localCalls[0].url, "./api/tts");
  assert.equal(localCalls[0].body.voice, "en-GB-SoniaNeural");
});

test("initSpeechControls Tier 4 fallback updates #speech-status honestly", async () => {
  setVoiceManifest(null);
  const byId = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: String(tag).toUpperCase(),
      id: "",
      className: "",
      children: [],
      attributes: new Map(),
      options: [],
      selectedIndex: 0,
      textContent: "",
      value: "",
      disabled: false,
      hidden: false,
      append(...nodes) {
        for (const n of nodes) {
          this.children.push(n);
          if (this.tagName === "SELECT" && n.tagName === "OPTION") {
            this.options.push(n);
          }
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        if (this.tagName === "SELECT") this.options = [];
        this.append(...nodes);
      },
      setAttribute(k, v) {
        this.attributes.set(k, String(v));
      },
      addEventListener() {},
      closest() {
        return null;
      },
    };
    return el;
  };
  const doc = {
    createElement: (tag) => makeEl(tag),
    querySelector: () => null,
  };
  const slot = makeEl("div");
  const spoken = [];
  class MockUtt {
    constructor(t) {
      this.text = t;
      this.onend = null;
    }
  }
  const win = {
    isSecureContext: true,
    SpeechSynthesisUtterance: MockUtt,
  };

  const ctrl = initSpeechControls(
    {
      announce() {},
      getScene: () => ({ title: "Test", room: { name: "Hall", route: "/" }, things: [], inventory: [] }),
    },
    {
      doc,
      windowObj: win,
      slotEl: slot,
      RecognitionCtor: null,
      enableNeuralCascade: true,
      voiceManifest: { clips: {} },
      cacheStorage: makeMemoryCacheStorage(),
      indexedDB: makeMemoryIdb(),
      synth: {
        getVoices: () => [{ name: "Test Voice", lang: "en-US", voiceURI: "tv" }],
        cancel() {},
        speak(u) {
          spoken.push(u.text);
          u.onend?.();
        },
      },
    },
  );

  for (const child of slot.children) {
    if (child.id) byId.set(child.id, child);
  }
  const res = await ctrl.resolveAndPlay("Hall description fallback test.");
  assert.equal(res.tier, 4);
  assert.equal(spoken[0], "Hall description fallback test.");
  assert.equal(byId.get("speech-status").textContent, VOICE_FALLBACK_STATUS);
});

test("generateSiteVoicePack synthesizes, deduplicates, caches, and optionally uploads clips", async () => {
  const sampleWav = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "binary");
  const cacheStorage = makeMemoryCacheStorage();
  const idb = makeMemoryIdb();
  const ttsCalls = [];
  const uploadCalls = [];

  const result = await generateSiteVoicePack({
    title: "Northwind Studio",
    siteSlug: "northwind",
    provider: "edge",
    uploadUrl: "./api/sites/northwind/assets",
    pages: [
      { title: "Home", body: 'Reporter: "Launching our new audio guide."' },
      { title: "Duplicate", body: "Northwind Studio" },
    ],
    cacheStorage,
    indexedDB: idb,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith("/assets")) {
        uploadCalls.push(body);
        return new Response(
          JSON.stringify({ ok: true, url: `./u/ada/northwind/assets/${body.hash}` }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      ttsCalls.push(body);
      return new Response(
        JSON.stringify({
          ok: true,
          mimeType: "audio/wav",
          audioBase64: sampleWav.toString("base64"),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  assert.equal(result.ok, true);
  assert.equal(ttsCalls.length, 4);
  assert.equal(uploadCalls.length, 4);
  assert.equal(result.clips.length, 4);
  assert.equal(result.uploadedAssets.length, 4);
  assert.equal(Object.keys(result.manifest.clips).length, 4);
});

test("pub-audio.js runs cleanly as classic script with matching hashes and 4-tier cascade", async () => {
  const pubAudioCode = fs.readFileSync(
    path.join(repoRoot, "adapters/browser/web/pub-audio.js"),
    "utf8",
  );
  const statusEl = { textContent: "Audio ready" };
  const byId = new Map([["pub-audio-status", statusEl]]);
  const spoken = [];
  class MockUtt {
    constructor(t) {
      this.text = t;
      this.onend = null;
    }
  }
  const win = {
    speechSynthesis: {
      getVoices: () => [],
      cancel() {},
      speak(u) {
        spoken.push(u.text);
        u.onend?.();
      },
    },
    SpeechSynthesisUtterance: MockUtt,
    addEventListener() {},
  };
  const sandbox = {
    window: win,
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    SpeechSynthesisUtterance: MockUtt,
    Blob,
    Response,
    TextEncoder,
    crypto: globalThis.crypto,
    globalThis: null,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(pubAudioCode, sandbox);

  const api = sandbox.__lslPubAudio;
  assert.ok(api);

  const line = 'Barkeep: "Last call at the rail."';
  const hSpeech = await computeVoiceClipHash(line, detectSpeakerFromLine(line));
  const hPub = await api.computeVoiceClipHash(line, api.detectSpeakerFromLine(line));
  assert.equal(hPub, hSpeech);

  const res4 = await api.resolveAndPlaySpeechAudio(line, {
    manifest: { clips: {} },
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
  });
  assert.equal(res4.tier, 4);
  assert.equal(statusEl.textContent, VOICE_FALLBACK_STATUS);
  assert.equal(spoken[0], line);
});

test("scripts/generate_voice_pack.py --dry-run extracts lines and matches JS SHA-256 hashes", async () => {
  const stdout = execFileSync(
    "python3",
    ["scripts/generate_voice_pack.py", "--world", "examples/leftys-crud-bar.lsl", "--dry-run"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.format, "opus");
  assert.ok(parsed.totalUniqueClips >= 50);
  assert.ok(Array.isArray(parsed.sampleClips) && parsed.sampleClips.length > 0);

  const first = parsed.sampleClips[0];
  const jsHash = await computeVoiceClipHash(first.textPreview, first.speaker);
  assert.equal(first.hash, jsHash);
});

test("Tier 1 voice manifest matches room summaries to bare room description Opus clip", async () => {
  setVoiceManifest(null);
  const roomDesc = "A rain-slick alley behind Lefty's neon doorway, stacked with wooden crates and flapping flyers.";
  const bareHash = await computeVoiceClipHash(roomDesc, "narrator");
  const summaryText = `The Back Alley: ${roomDesc} You see: PowerBuilder Hawker, PowerBuilder Sign. Exits: west.`;

  const played = [];
  const res = await resolveAndPlaySpeechAudio(summaryText, {
    manifest: {
      version: 1,
      clips: {
        [bareHash]: {
          hash: bareHash,
          file: `${bareHash}.ogg`,
          mimeType: "audio/ogg",
        },
      },
    },
    voiceBaseUrl: "./assets/voice/",
    scene: {
      room: {
        name: "The Back Alley",
        description: roomDesc,
      },
    },
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    playAudio: async (src, meta) => {
      played.push({ src, meta });
      return true;
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.tier, 1);
  assert.equal(res.hash, bareHash);
  assert.equal(res.mimeType, "audio/ogg");
  assert.equal(res.url, `./assets/voice/${bareHash}.ogg`);
  assert.equal(played.length, 1);
  assert.equal(played[0].meta.mimeType, "audio/ogg");
});

test("Tier 1 voice manifest matches speaker-hashed NPC dialogue via byTextHash", async () => {
  setVoiceManifest(null);
  const line = "Lefty polishes a glass. No ID, no tab. Check The Back Alley east of here if you dropped yours.";
  const barkeepHash = await computeVoiceClipHash(line, "barkeep");
  const textHash = await computeTextOnlyHash(line);
  const played = [];
  const res = await resolveAndPlaySpeechAudio(line, {
    manifest: {
      version: 1,
      byTextHash: {
        [textHash]: barkeepHash,
      },
      clips: {
        [barkeepHash]: {
          hash: barkeepHash,
          textHash,
          speaker: "barkeep",
          file: `${barkeepHash}.ogg`,
          mimeType: "audio/ogg",
          mp3File: `${barkeepHash}.mp3`,
          mp3MimeType: "audio/mpeg",
        },
      },
    },
    voiceBaseUrl: "./assets/voice/",
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    playAudio: async (src, meta) => {
      played.push({ src, meta });
      return true;
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.tier, 1);
  assert.equal(res.hash, barkeepHash);
  assert.equal(played.length, 1);
});

test("Safari/iOS without Ogg Opus support selects companion mp3File directly without Tier 4 fallback", async () => {
  setVoiceManifest(null);
  const line = "The Back Alley rain glistens beside a dented dumpster.";
  const hash = await computeVoiceClipHash(line, "narrator");
  class SafariAudioMock {
    canPlayType(mime) {
      if (String(mime).includes("mpeg")) return "probably";
      return "";
    }
  }
  const played = [];
  const res = await resolveAndPlaySpeechAudio(line, {
    windowObj: { Audio: SafariAudioMock },
    manifest: {
      version: 1,
      clips: {
        [hash]: {
          hash,
          file: `${hash}.ogg`,
          mimeType: "audio/ogg",
          mp3File: `${hash}.mp3`,
          mp3MimeType: "audio/mpeg",
        },
      },
    },
    voiceBaseUrl: "./assets/voice/",
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    playAudio: async (src, meta) => {
      played.push({ src, meta });
      return true;
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.tier, 1);
  assert.equal(res.mimeType, "audio/mpeg");
  assert.equal(res.url, `./assets/voice/${hash}.mp3`);
  assert.equal(played.length, 1);
  assert.equal(played[0].src, `./assets/voice/${hash}.mp3`);
});

test("Opus decode failure automatically retries companion mp3File before falling back to Tier 4", async () => {
  setVoiceManifest(null);
  const line = "Decode fallback test line.";
  const hash = await computeVoiceClipHash(line, "narrator");
  const attempts = [];
  const res = await resolveAndPlaySpeechAudio(line, {
    manifest: {
      version: 1,
      clips: {
        [hash]: {
          hash,
          file: `${hash}.ogg`,
          mimeType: "audio/ogg",
          mp3File: `${hash}.mp3`,
          mp3MimeType: "audio/mpeg",
        },
      },
    },
    voiceBaseUrl: "./assets/voice/",
    cacheStorage: makeMemoryCacheStorage(),
    indexedDB: makeMemoryIdb(),
    playAudio: async (src, meta) => {
      attempts.push({ src, mimeType: meta.mimeType });
      return String(src).endsWith(".mp3");
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.tier, 1);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].src, `./assets/voice/${hash}.ogg`);
  assert.equal(attempts[1].src, `./assets/voice/${hash}.mp3`);
  assert.equal(res.mimeType, "audio/mpeg");
});
