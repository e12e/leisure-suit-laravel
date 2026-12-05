import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  AMIGA_PAL_CLOCK,
  parseModBuffer,
  periodToFrequency,
  periodToNoteName,
} from "../adapters/browser/web/mod-parser.js";
import {
  listSoundtracks,
  getSoundtrack,
  soundtrackForRoom,
} from "../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function buildSyntheticMod({
  title = "Synthetic Test",
  tag = "M.K.",
  channels = 4,
  sampleCount = 31,
} = {}) {
  const headerSize = sampleCount === 31 ? 1084 : 600;
  const patternSize = 64 * channels * 4;
  const smpBytesLen = 64;
  const buf = new Uint8Array(headerSize + patternSize + smpBytesLen);

  for (let i = 0; i < Math.min(20, title.length); i += 1) {
    buf[i] = title.charCodeAt(i);
  }

  // Configure Sample 1: length=64 bytes (32 words), volume=48, loop=0..64 (32 words)
  const sOff = 20;
  buf[sOff] = 65; // 'A'
  buf[sOff + 22] = 0;
  buf[sOff + 23] = 32;
  buf[sOff + 25] = 48;
  buf[sOff + 26] = 0;
  buf[sOff + 27] = 0;
  buf[sOff + 28] = 0;
  buf[sOff + 29] = 32;

  const orderOff = 20 + sampleCount * 30;
  buf[orderOff] = 1; // songLength
  buf[orderOff + 1] = 127;
  buf[orderOff + 2] = 0;

  if (sampleCount === 31) {
    for (let i = 0; i < 4; i += 1) {
      buf[1080 + i] = tag.charCodeAt(i);
    }
  }

  // Row 0, ch 0: sample 1, period 428 (0x1AC), effect F (bpm 120 = 0x78)
  buf[headerSize] = 0x01;
  buf[headerSize + 1] = 0xac;
  buf[headerSize + 2] = 0x1f;
  buf[headerSize + 3] = 0x78;

  // Fill 64 signed PCM bytes (+64 / -64 square)
  for (let i = 0; i < smpBytesLen; i += 1) {
    const val = i < 32 ? 64 : 256 - 64;
    buf[headerSize + patternSize + i] = val;
  }

  return buf;
}

// 1. Period/note math checks
assert.equal(periodToNoteName(428), "C-2");
assert.equal(periodToNoteName(214), "C-3");
assert.equal(periodToNoteName(0), "---");
assert.ok(Math.abs(periodToFrequency(428) - AMIGA_PAL_CLOCK / 856) < 0.01);

// 2. Generated leftys-theme.mod asset parses cleanly
const demoModPath = path.join(
  repoRoot,
  "adapters",
  "browser",
  "web",
  "assets",
  "leftys-theme.mod",
);
const demoBytes = fs.readFileSync(demoModPath);
const demoParsed = parseModBuffer(demoBytes);
assert.equal(demoParsed.signature, "M.K.");
assert.equal(demoParsed.channels, 4);
assert.equal(demoParsed.songLength, 1);
assert.equal(demoParsed.patterns.length, 1);
assert.equal(demoParsed.patterns[0].length, 64);
assert.equal(demoParsed.title, "Lefty's Last Call");
assert.ok(demoParsed.samples[0].pcm.length === 32);
assert.equal(demoParsed.samples[0].repeatLength, 32);

// 3. Synthetic 8CHN and ST15 .MOD parsing checks
const eightCh = parseModBuffer(
  buildSyntheticMod({ title: "Eight Chans", tag: "8CHN", channels: 8, sampleCount: 31 }),
);
assert.equal(eightCh.signature, "8CHN");
assert.equal(eightCh.channels, 8);
assert.equal(eightCh.patterns[0][0].length, 8);
assert.equal(eightCh.patterns[0][0][0].sample, 1);
assert.equal(eightCh.patterns[0][0][0].period, 428);
assert.equal(eightCh.patterns[0][0][0].note, "C-2");
assert.equal(eightCh.patterns[0][0][0].effect, 0x0f);
assert.equal(eightCh.patterns[0][0][0].param, 0x78);

const st15 = parseModBuffer(
  buildSyntheticMod({ title: "Old 15 Smp", sampleCount: 15, channels: 4 }),
);
assert.equal(st15.signature, "ST15");
assert.equal(st15.sampleCount, 15);
assert.equal(st15.channels, 4);

// 4. Compiled RacketScript soundtrack exports check
const songs = listSoundtracks();
assert.equal(songs.length, 6);
assert.ok(songs.some((s) => s.id === "la-midnight-rain"));
assert.equal(soundtrackForRoom("leftys-bar", "back-alley"), "alley-vice");
assert.equal(soundtrackForRoom("leftys-bar", "vip-lounge"), "vip-velvet");
assert.equal(soundtrackForRoom("custom", "midnight-street"), "la-midnight-rain");
const viceSong = getSoundtrack("alley-vice");
assert.equal(viceSong.id, "alley-vice");
assert.equal(viceSong.bpm, 112);
assert.equal(viceSong.rows.length, 64);
assert.equal(viceSong.rows[0].length, 4);
const noirSong = getSoundtrack("la-midnight-rain");
assert.equal(noirSong.id, "la-midnight-rain");
assert.equal(noirSong.bpm, 88);
assert.equal(noirSong.rows.length, 64);

console.log("test-tracker-mod.mjs: all assertions passed");
