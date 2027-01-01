import test from "node:test";
import assert from "node:assert/strict";

import {
  createMediaCaptureController,
  deleteCustomPoster,
  deleteHumanVoiceover,
  diagnoseMediaPermissionError,
  encodePcmFloatToWav,
  isSafePosterDisplayUrl,
  listAudioInputDevices,
  listCustomPostersForThing,
  parsePosterCustomizeCommand,
  pickBestAudioRecorderMime,
  readCustomPoster,
  saveCustomPoster,
  saveHumanVoiceover,
  stopMediaStream,
} from "../../adapters/browser/web/media-capture.js";
import {
  computeVoiceClipHash,
  isLikelyInAppBrowser,
  resolveAndPlaySpeechAudio,
} from "../../adapters/browser/web/speech.js";
import { deleteUserMedia, loadUserMedia } from "../../adapters/browser/web/storage.js";
import { compileStaticBundle, createStoredZipBytes } from "../../adapters/browser/web/static-bundle.js";

test("pickBestAudioRecorderMime prefers ogg/opus then webm/opus then mp4", () => {
  const oggFirst = pickBestAudioRecorderMime({
    isTypeSupported: (mime) => mime === "audio/ogg;codecs=opus" || mime === "audio/webm;codecs=opus",
  });
  assert.equal(oggFirst.mimeType, "audio/ogg;codecs=opus");
  assert.equal(oggFirst.ext, "ogg");

  const webmFallback = pickBestAudioRecorderMime({
    isTypeSupported: (mime) => mime === "audio/webm;codecs=opus",
  });
  assert.equal(webmFallback.mimeType, "audio/webm;codecs=opus");
  assert.equal(webmFallback.ext, "webm");

  const mp4Fallback = pickBestAudioRecorderMime({
    isTypeSupported: (mime) => mime === "audio/mp4",
  });
  assert.equal(mp4Fallback.mimeType, "audio/mp4");
  assert.equal(mp4Fallback.ext, "m4a");
});

test("encodePcmFloatToWav writes a valid 44-byte RIFF/WAVE header + 16-bit PCM samples", () => {
  const wav = encodePcmFloatToWav([0, 0.5, -0.5, 1, -1], 24000);
  assert.equal(wav.byteLength, 44 + 10);
  assert.equal(Buffer.from(wav.slice(0, 4)).toString("ascii"), "RIFF");
  assert.equal(Buffer.from(wav.slice(8, 12)).toString("ascii"), "WAVE");
  assert.equal(Buffer.from(wav.slice(12, 16)).toString("ascii"), "fmt ");
  assert.equal(Buffer.from(wav.slice(36, 40)).toString("ascii"), "data");
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint32(4, true), 36 + 10);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(40, true), 10);
});

test("saveHumanVoiceover overrides AI voice packs at Tier 0 and deleteHumanVoiceover restores fallback", async () => {
  const sampleText = "A wet cobblestone alley beside Lefty's Bar.";
  const speaker = "narrator";
  const clipHash = await computeVoiceClipHash(sampleText, speaker);
  const wavBytes = encodePcmFloatToWav([0.1, -0.1, 0.2, -0.2], 24000);

  await saveHumanVoiceover({
    text: sampleText,
    speaker,
    bytes: wavBytes,
    mimeType: "audio/wav",
    targetLabel: "Test Alley",
  });

  const savedRec = await loadUserMedia(`voiceover:clip:${clipHash}`);
  assert.ok(savedRec);
  assert.equal(savedRec.mimeType, "audio/wav");

  const playbackLog = [];
  const resTier0 = await resolveAndPlaySpeechAudio(sampleText, {
    speaker,
    fetchImpl: async () => ({ ok: false }),
    manifest: {
      baseUrl: "./assets/voice/",
      clips: {
        [clipHash]: { hash: clipHash, file: `${clipHash}.ogg`, mimeType: "audio/ogg" },
      },
    },
    playAudio: async (_src, meta) => {
      playbackLog.push(meta);
      return true;
    },
  });
  assert.equal(resTier0.ok, true);
  assert.equal(resTier0.tier, 0);
  assert.equal(resTier0.source, "human-voiceover");
  assert.equal(playbackLog[0].tier, 0);

  await deleteHumanVoiceover(sampleText, speaker);
  await deleteUserMedia(`voiceover:clip:${clipHash}`);

  const playbackAfter = [];
  const resTier1 = await resolveAndPlaySpeechAudio(sampleText, {
    speaker,
    isWasmSimdSupported: () => true,
    synthesizeSpeech: async () => ({
      samples: new Float32Array([0, 0.2, -0.2, 0]),
      sampleRate: 24000,
      voice: "v3",
    }),
    playAudio: async (_src, meta) => {
      playbackAfter.push(meta);
      return true;
    },
  });
  assert.equal(resTier1.ok, true);
  assert.equal(resTier1.tier, 1);
  assert.equal(resTier1.source, "mesm-tts");
  assert.equal(playbackAfter[0].tier, 1);
});

test("stopMediaStream and media capture controller stop every active track on close", () => {
  let stoppedA = 0;
  let stoppedB = 0;
  stopMediaStream({
    getTracks: () => [{ stop: () => { stoppedA += 1; } }, { stop: () => { stoppedB += 1; } }],
  });
  assert.equal(stoppedA, 1);
  assert.equal(stoppedB, 1);

  const listeners = new Map();
  let dialogOpen = true;
  const mockDialog = {
    open: true,
    returnValue: "saved",
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    close: () => {
      dialogOpen = false;
      mockDialog.open = false;
      listeners.get("close")?.();
    },
    showModal: () => {
      dialogOpen = true;
      mockDialog.open = true;
    },
  };
  const ctrl = createMediaCaptureController({ dialogEl: mockDialog });
  ctrl.close();
  assert.equal(dialogOpen, false);
  assert.equal(mockDialog.returnValue, "");
});

test("compileStaticBundle extracts data:image hero and contact photos into ./assets/media/ binary ZIP entries", () => {
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const dataUri = `data:image/png;base64,${pngBytes.toString("base64")}`;

  const bundle = compileStaticBundle({
    worldId: "tiny-linkedin",
    slug: "ada-network",
    title: "Ada Network",
    sitePresentation: "standard-web",
    themePreset: "swiss-business",
    heroImageUrl: dataUri,
    scene: {
      title: "Ada Network",
      allThings: [
        {
          id: "home",
          kind: "page",
          name: "Home",
          description: "Welcome.",
          properties: { title: "Home", slug: "home", body: "Hello." },
        },
        {
          id: "ada-contact",
          kind: "contact",
          name: "Ada",
          description: "Systems architect",
          properties: { name: "Ada", title: "Ada", slug: "ada", photo: dataUri },
        },
      ],
    },
  });

  const mediaKeys = Object.keys(bundle.files).filter((k) => k.startsWith("assets/media/") && k.endsWith(".png"));
  assert.equal(mediaKeys.length, 1);
  assert.equal(Object.hasOwn(bundle.files, "index.html"), false);
  const snapJson = Buffer.from(bundle.files["snapshot.json"]).toString("utf8");
  assert.ok(snapJson.includes(`./${mediaKeys[0]}`), "Snapshot should link extracted ./assets/media/ file");
  assert.equal(snapJson.includes("data:image/png;base64"), false, "Exported snapshot must not embed raw base64");

  const zipBytes = createStoredZipBytes(bundle.files);
  assert.ok(zipBytes.byteLength > 200);
});

test("diagnoseMediaPermissionError distinguishes policy-blocked, in-app-browser, and site-settings denied", () => {
  const policyRes = diagnoseMediaPermissionError("microphone", { name: "NotAllowedError" }, {
    doc: { permissionsPolicy: { allowsFeature: (feat) => feat !== "microphone" } },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
  });
  assert.equal(policyRes.reason, "policy-blocked");
  assert.equal(policyRes.showReload, true);
  assert.match(policyRes.message, /Reload Page/);

  const webViewRes = diagnoseMediaPermissionError("microphone", { name: "NotAllowedError" }, {
    doc: { permissionsPolicy: { allowsFeature: () => true } },
    userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Discord/245.0 Mobile Safari/537.36",
  });
  assert.equal(webViewRes.reason, "in-app-browser");
  assert.equal(webViewRes.showReload, false);
  assert.match(webViewRes.message, /Safari or Chrome/i);

  const deniedRes = diagnoseMediaPermissionError("microphone", { name: "NotAllowedError" }, {
    doc: { permissionsPolicy: { allowsFeature: () => true } },
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  });
  assert.equal(deniedRes.reason, "denied");
  assert.equal(deniedRes.showReload, false);
  assert.match(deniedRes.message, /Upload \/ Record Audio File/);
});

test("openVoiceoverRecorder renders #media-voice-file-input and loads uploaded audio clip for preview + Save Voiceover", async () => {
  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.listeners = new Map();
      this.id = "";
      this.type = "";
      this.accept = "";
      this.className = "";
      this.textContent = "";
      this.value = "";
      this.src = "";
      this.href = "";
      this.download = "";
      this.files = [];
      this.open = false;
      this.attributes = new Map();
      this.ownerDocument = null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        n.ownerDocument = this.ownerDocument;
        this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    }
    dispatchEvent(ev) {
      for (const fn of this.listeners.get(ev.type) || []) {
        fn(ev);
      }
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
    }
  }

  function findById(root, id) {
    if (!root) return null;
    if (root.id === id) return root;
    for (const ch of root.children || []) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  }

  const doc = {
    createElement(tag) {
      const el = new MiniEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    getElementById(id) {
      return findById(bodyEl, id);
    },
  };
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  const bodyEl = doc.createElement("div");

  const ctrl = createMediaCaptureController({ dialogEl, titleEl, bodyEl });
  await ctrl.openVoiceoverRecorder({
    text: "Uploaded mobile test clip line.",
    speaker: "narrator",
    label: "Mobile Clip",
  });

  const fileInput = doc.getElementById("media-voice-file-input");
  assert.ok(fileInput, "Expected #media-voice-file-input in recorder dialog");
  assert.equal(fileInput.accept, "audio/*");

  const wavBytes = encodePcmFloatToWav([0.1, -0.1, 0.2, -0.2], 24000);
  const uploadedBlob = new Blob([wavBytes], { type: "audio/wav" });
  uploadedBlob.name = "mobile-memo.wav";
  fileInput.files = [uploadedBlob];
  fileInput.dispatchEvent({ type: "change" });

  assert.ok(doc.getElementById("media-voice-preview-audio"), "Expected audio preview after file selection");
  assert.ok(doc.getElementById("media-voice-save-btn"), "Expected Save Voiceover button after file selection");
  assert.match(doc.getElementById("media-voice-status").textContent, /Loaded mobile-memo\.wav/);
});

test("poster customization URL validation, command parser, and IndexedDB override round-trip", async () => {
  assert.equal(isSafePosterDisplayUrl("./assets/posters/powerbuilder-sign.webp"), true);
  assert.equal(isSafePosterDisplayUrl("./u/ada/bar/assets/a1.webp"), true);
  assert.equal(isSafePosterDisplayUrl("data:image/webp;base64,UklGRh4AAABXRUJQVlA4"), true);
  assert.equal(isSafePosterDisplayUrl("data:image/svg+xml;base64,PHN2Zz4="), false);
  assert.equal(isSafePosterDisplayUrl("javascript:alert(1)"), false);
  assert.equal(isSafePosterDisplayUrl("../secret.png"), false);

  assert.deepEqual(
    parsePosterCustomizeCommand("Well I want to change this poster to a 1993 Amiga flyer"),
    { matched: true, targetNeedle: "", prompt: "a 1993 Amiga flyer" },
  );
  assert.deepEqual(
    parsePosterCustomizeCommand("Well I want to change this poster to something else"),
    { matched: true, targetNeedle: "", prompt: "" },
  );
  assert.deepEqual(
    parsePosterCustomizeCommand("change PowerBuilder Sign to a hand-drawn soup coupon"),
    { matched: true, targetNeedle: "powerbuilder sign", prompt: "a hand-drawn soup coupon" },
  );
  assert.deepEqual(
    parsePosterCustomizeCommand("replace OS2 Warp Ad with a retro NeXTSTEP poster"),
    { matched: true, targetNeedle: "os2 warp ad", prompt: "a retro NeXTSTEP poster" },
  );
  assert.equal(parsePosterCustomizeCommand("examine PowerBuilder Sign").matched, false);
  assert.equal(parsePosterCustomizeCommand("update post title to hello").matched, false);

  const saved = await saveCustomPoster({
    worldId: "leftys-crud-bar",
    thingId: "powerbuilder-sign",
    slideIndex: 0,
    url: "data:image/png;base64,iVBORw0KGgo=",
    source: "user-upload",
    prompt: "",
    label: "PowerBuilder Sign",
  });
  assert.equal(saved.thingId, "powerbuilder-sign");
  assert.equal(saved.source, "user-upload");

  const loaded = await readCustomPoster("leftys-crud-bar", "powerbuilder-sign", 0);
  assert.ok(loaded);
  assert.equal(loaded.url, "data:image/png;base64,iVBORw0KGgo=");

  const map = await listCustomPostersForThing("leftys-crud-bar", "powerbuilder-sign");
  assert.equal(map.size, 1);
  assert.equal(map.get(0).url, "data:image/png;base64,iVBORw0KGgo=");

  await deleteCustomPoster("leftys-crud-bar", "powerbuilder-sign", 0);
  assert.equal(await readCustomPoster("leftys-crud-bar", "powerbuilder-sign", 0), null);
});

function createVoiceTestDom() {
  class MiniEl {
    constructor(tag, doc) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.listeners = new Map();
      this.id = "";
      this.type = "";
      this.accept = "";
      this.className = "";
      this.textContent = "";
      this.value = "";
      this.src = "";
      this.href = "";
      this.download = "";
      this.preload = "";
      this.disabled = false;
      this.selected = false;
      this.min = 0;
      this.max = 1;
      this.low = 0;
      this.high = 1;
      this.files = [];
      this.open = false;
      this.attributes = new Map();
      this.ownerDocument = doc;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        n.ownerDocument = this.ownerDocument;
        this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    }
    async dispatchEvent(ev) {
      for (const fn of this.listeners.get(ev.type) || []) {
        await fn(ev);
      }
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
    }
  }

  let bodyEl = null;
  function findById(root, id) {
    if (!root) return null;
    if (root.id === id) return root;
    for (const ch of root.children || []) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  }

  const doc = {
    createElement(tag) {
      return new MiniEl(tag, doc);
    },
    getElementById(id) {
      return findById(bodyEl, id);
    },
  };
  const dialogEl = doc.createElement("dialog");
  const titleEl = doc.createElement("h2");
  bodyEl = doc.createElement("div");
  return { doc, dialogEl, titleEl, bodyEl };
}

test("stopRecordingGracefully flushes async MediaRecorder chunk before stopping tracks, populates devices, and exposes capture input", async () => {
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevMediaRec = globalThis.MediaRecorder;
  const prevIsSecure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");

  let trackStoppedCount = 0;
  let stopOrder = [];
  let requestedConstraints = [];

  class FakeMediaRecorder {
    static isTypeSupported(mime) {
      return mime === "audio/webm;codecs=opus";
    }
    constructor(_stream, opts = {}) {
      this.mimeType = opts.mimeType || "audio/webm";
      this.state = "inactive";
      this.ondataavailable = null;
      this.onstop = null;
      this.onerror = null;
    }
    start(_timeslice) {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      // Assert stream track has NOT been killed synchronously before async flush!
      assert.equal(trackStoppedCount, 0, "Tracks must remain live until MediaRecorder.onstop fires");
      stopOrder.push("recorder.stop");
      setTimeout(() => {
        stopOrder.push("ondataavailable");
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }) });
        stopOrder.push("onstop");
        this.onstop?.();
      }, 15);
    }
  }

  Object.defineProperty(globalThis, "isSecureContext", {
    value: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) Chrome/131.0.0.0 Safari/537.36",
      mediaDevices: {
        async enumerateDevices() {
          return [
            { kind: "audioinput", deviceId: "builtin-mic", label: "MacBook Pro Microphone" },
            { kind: "videoinput", deviceId: "cam-1", label: "FaceTime Camera" },
            { kind: "audioinput", deviceId: "usb-mic", label: "USB Headset Mic" },
          ];
        },
        async getUserMedia(constraints) {
          requestedConstraints.push(constraints);
          return {
            getTracks() {
              return this.getAudioTracks();
            },
            getAudioTracks() {
              return [
                {
                  label: "MacBook Pro Microphone",
                  muted: false,
                  stop() {
                    trackStoppedCount += 1;
                    stopOrder.push("track.stop");
                  },
                },
              ];
            },
          };
        },
      },
    },
    configurable: true,
    writable: true,
  });
  globalThis.MediaRecorder = FakeMediaRecorder;

  const { doc, dialogEl, titleEl, bodyEl } = createVoiceTestDom();
  const ctrl = createMediaCaptureController({ dialogEl, titleEl, bodyEl });
  try {
    const enumerated = await listAudioInputDevices(globalThis.navigator.mediaDevices);
    assert.deepEqual(enumerated, [
      { deviceId: "builtin-mic", label: "MacBook Pro Microphone" },
      { deviceId: "usb-mic", label: "USB Headset Mic" },
    ]);

    await ctrl.openVoiceoverRecorder({
      text: "Check recording flush order on macOS.",
      speaker: "narrator",
      label: "Mac Flush Test",
    });

    // Wait a tick for non-blocking enumerateDevices refresh
    await new Promise((resolve) => setTimeout(resolve, 10));

    const captureInput = doc.getElementById("media-voice-capture-input");
    assert.ok(captureInput, "Expected #media-voice-capture-input for mobile native capture");
    assert.equal(captureInput.accept, "audio/*");
    assert.equal(captureInput.getAttribute("capture"), "user");

    const deviceSelect = doc.getElementById("media-voice-device-select");
    assert.ok(deviceSelect, "Expected #media-voice-device-select picker");
    assert.equal(deviceSelect.children.length, 3);
    deviceSelect.value = "usb-mic";
    await deviceSelect.dispatchEvent({ type: "change" });

    const startBtn = doc.getElementById("media-voice-record-btn");
    assert.equal(startBtn.textContent, "Start Recording");
    await startBtn.dispatchEvent({ type: "click" });

    assert.deepEqual(requestedConstraints[0], { audio: { deviceId: { exact: "usb-mic" } } });
    const stopBtn = doc.getElementById("media-voice-record-btn");
    assert.equal(stopBtn.textContent, "Stop Recording");

    await stopBtn.dispatchEvent({ type: "click" });
    assert.equal(trackStoppedCount, 0, "Track must not stop synchronously on Stop Recording click");
    assert.equal(doc.getElementById("media-voice-record-btn").textContent, "Finalizing...");
    assert.equal(doc.getElementById("media-voice-record-btn").disabled, true);

    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(trackStoppedCount, 1, "Track should stop once MediaRecorder.onstop runs");
    assert.deepEqual(stopOrder, ["recorder.stop", "ondataavailable", "onstop", "track.stop"]);
    assert.ok(doc.getElementById("media-voice-preview-audio"), "Expected audio preview after async stop flush");
    assert.ok(doc.getElementById("media-voice-save-btn"), "Expected Save Voiceover after async stop flush");
    assert.match(doc.getElementById("media-voice-status").textContent, /MacBook Pro Microphone/);
  } finally {
    ctrl.close();
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
    else delete globalThis.navigator;
    if (prevMediaRec === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = prevMediaRec;
    if (prevIsSecure) Object.defineProperty(globalThis, "isSecureContext", prevIsSecure);
    else delete globalThis.isSecureContext;
  }
});

test("diagnoseMediaPermissionError and isLikelyInAppBrowser classify Android OS denials, busy mic, and WebViews accurately", () => {
  const androidChromeUa =
    "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const androidFirefoxUa =
    "Mozilla/5.0 (Android 15; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0";
  const androidSamsungUa =
    "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36";

  assert.equal(isLikelyInAppBrowser(androidChromeUa), false);
  assert.equal(isLikelyInAppBrowser(androidFirefoxUa), false);
  assert.equal(isLikelyInAppBrowser(androidSamsungUa), false);
  assert.equal(isLikelyInAppBrowser("Mozilla/5.0 (Linux; Android 14) GSA/15.49.38 Mobile Safari/537.36"), true);
  assert.equal(isLikelyInAppBrowser("Mozilla/5.0 (Linux; Android 14) WhatsApp/2.24.20 Mobile"), true);
  assert.equal(isLikelyInAppBrowser("Mozilla/5.0 (Linux; Android 14) Reddit/Version 2024.40.0"), true);

  const androidOsDenied = diagnoseMediaPermissionError(
    "microphone",
    { name: "NotAllowedError", message: "Permission denied by system" },
    {
      doc: { permissionsPolicy: { allowsFeature: () => true } },
      userAgent: androidChromeUa,
      permissionState: "prompt",
      isSecureContext: true,
    },
  );
  assert.equal(androidOsDenied.reason, "denied");
  assert.match(androidOsDenied.message, /Android Settings > Apps/i);
  assert.match(androidOsDenied.detail, /NotAllowedError: Permission denied by system/);

  const busyRes = diagnoseMediaPermissionError(
    "microphone",
    { name: "NotReadableError", message: "Could not start audio source" },
    {
      doc: { permissionsPolicy: { allowsFeature: () => true } },
      userAgent: androidChromeUa,
      isSecureContext: true,
    },
  );
  assert.equal(busyRes.reason, "busy");
  assert.match(busyRes.message, /busy in another app/i);

  const insecureRes = diagnoseMediaPermissionError(
    "microphone",
    { name: "NotSupportedError", message: "Secure context required" },
    {
      doc: { permissionsPolicy: { allowsFeature: () => true } },
      userAgent: androidChromeUa,
      isSecureContext: false,
    },
  );
  assert.equal(insecureRes.reason, "insecure-context");
  assert.match(insecureRes.message, /HTTPS/i);
});
