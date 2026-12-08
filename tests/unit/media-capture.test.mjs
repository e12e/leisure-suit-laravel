import test from "node:test";
import assert from "node:assert/strict";

import {
  createMediaCaptureController,
  deleteHumanVoiceover,
  encodePcmFloatToWav,
  pickBestAudioRecorderMime,
  saveHumanVoiceover,
  stopMediaStream,
} from "../../adapters/browser/web/media-capture.js";
import { computeVoiceClipHash, resolveAndPlaySpeechAudio } from "../../adapters/browser/web/speech.js";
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
    fetchImpl: async () => ({ ok: false }),
    manifest: {
      baseUrl: "./assets/voice/",
      clips: {
        [clipHash]: { hash: clipHash, file: `${clipHash}.ogg`, mimeType: "audio/ogg" },
      },
    },
    playAudio: async (_src, meta) => {
      playbackAfter.push(meta);
      return true;
    },
  });
  assert.equal(resTier1.ok, true);
  assert.equal(resTier1.tier, 1);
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
  const html = Buffer.from(bundle.files["index.html"]).toString("utf8");
  assert.ok(html.includes(`./${mediaKeys[0]}`), "Hero HTML should link extracted ./assets/media/ file");
  assert.equal(html.includes("data:image/png;base64"), false, "Exported HTML must not embed raw base64");

  const zipBytes = createStoredZipBytes(bundle.files);
  assert.ok(zipBytes.byteLength > 200);
});
