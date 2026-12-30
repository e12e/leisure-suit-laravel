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

const EXPECTED_INSTRUMENTS = [
  "Rhodes Mk1 Warm",
  "Concorde Pad",
  "Fretless Bass",
  "Beach Marimba",
  "Flugelhorn Air",
  "Bossa Rimshot",
  "Surf Shaker",
  "Felt Kick",
];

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

// 2. All 3 generated .mod assets in assets/music/ parse cleanly
const builtinMods = [
  {
    id: "concorde-first-class",
    title: "Concorde First Class",
    bpm: 92,
    songLength: 6,
    orders: [0, 1, 2, 3, 4, 5],
  },
  {
    id: "pina-colada-cove",
    title: "Pina Colada Cove",
    bpm: 96,
    songLength: 4,
    orders: [0, 1, 2, 3],
  },
  {
    id: "mach2-midnight",
    title: "Mach 2 Midnight",
    bpm: 86,
    songLength: 4,
    orders: [0, 1, 2, 3],
  },
];

for (const spec of builtinMods) {
  const modPath = path.join(
    repoRoot,
    "adapters",
    "browser",
    "web",
    "assets",
    "music",
    `${spec.id}.mod`,
  );
  const bytes = fs.readFileSync(modPath);
  const parsed = parseModBuffer(bytes);
  assert.equal(parsed.signature, "M.K.");
  assert.equal(parsed.channels, 4);
  assert.equal(parsed.title, spec.title);
  assert.equal(parsed.songLength, spec.songLength);
  assert.deepEqual(parsed.orders, spec.orders);
  assert.equal(parsed.patterns.length, spec.songLength);
  assert.ok(parsed.patterns.length >= 4 && parsed.patterns.length <= 8);

  for (const pat of parsed.patterns) {
    assert.equal(pat.length, 64);
    for (const row of pat) {
      assert.equal(row.length, 4);
    }
  }

  // Verify row 0 Fxx speed=6 and BPM match
  assert.equal(parsed.patterns[0][0][2].effect, 0x0f);
  assert.equal(parsed.patterns[0][0][2].param, 6);
  assert.equal(parsed.patterns[0][0][3].effect, 0x0f);
  assert.equal(parsed.patterns[0][0][3].param, spec.bpm);

  // Verify ProTracker lounge effects Cxx, Axy, 4xy, 3xx, EDx appear
  const effects = new Set();
  for (const pat of parsed.patterns) {
    for (const row of pat) {
      for (const cell of row) {
        if (cell.effect > 0) {
          effects.add(cell.effect);
        }
      }
    }
  }
  for (const eff of [0x0c, 0x0a, 0x04, 0x03, 0x0e]) {
    assert.ok(effects.has(eff), `${spec.id}.mod missing effect 0x${eff.toString(16)}`);
  }

  // Verify 8 exact PCM instrument names, valid loop bounds, zero-crossing, non-clipping
  for (let i = 0; i < EXPECTED_INSTRUMENTS.length; i += 1) {
    const smp = parsed.samples[i];
    assert.equal(smp.name, EXPECTED_INSTRUMENTS[i]);
    assert.ok(smp.lengthBytes > 0 && smp.lengthBytes % 2 === 0);
    assert.equal(smp.pcm.length, smp.lengthBytes);
    assert.ok(smp.repeatOffset + smp.repeatLength <= smp.lengthBytes);
    for (let s = 0; s < smp.pcm.length; s += 1) {
      assert.ok(Math.abs(smp.pcm[s]) < 0.96, `${spec.id} sample ${smp.name} clipped at ${s}`);
    }
    if (i < 5) {
      assert.ok(smp.repeatLength > 2, `${spec.id} melodic sample ${smp.name} must loop`);
      assert.equal(smp.pcm[smp.repeatOffset], 0);
      assert.ok(smp.pcm[smp.repeatOffset + smp.repeatLength - 1] < 0);
    } else {
      assert.equal(smp.repeatLength, 2);
    }
  }
}

const assetsModFiles = fs
  .readdirSync(path.join(repoRoot, "adapters", "browser", "web", "assets"))
  .filter((name) => name.endsWith(".mod"));
assert.deepEqual(assetsModFiles, []);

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
assert.equal(songs.length, 3);
assert.deepEqual(
  songs.map((s) => s.id),
  ["concorde-first-class", "pina-colada-cove", "mach2-midnight"],
);
assert.equal(soundtrackForRoom("leftys-bar", "leftys-bar"), "concorde-first-class");
assert.equal(soundtrackForRoom("leftys-bar", "back-alley"), "mach2-midnight");
assert.equal(soundtrackForRoom("leftys-bar", "larrys-office"), "pina-colada-cove");
assert.equal(soundtrackForRoom("leftys-bar", "vip-lounge"), "mach2-midnight");
assert.equal(soundtrackForRoom("custom", "midnight-street"), "mach2-midnight");
assert.equal(soundtrackForRoom("custom", "daylight-loft"), "pina-colada-cove");
assert.equal(soundtrackForRoom("custom", "concorde-cabin"), "concorde-first-class");

const concordeSong = getSoundtrack("concorde-first-class");
assert.equal(concordeSong.id, "concorde-first-class");
assert.equal(concordeSong.bpm, 92);
assert.equal(concordeSong.modAsset, "./assets/music/concorde-first-class.mod");
assert.equal(concordeSong.rows.length, 64);
assert.equal(concordeSong.rows[0].length, 4);
assert.equal(concordeSong.patterns.length, 6);
assert.deepEqual(concordeSong.order, [0, 1, 2, 3, 4, 5]);

const coveSong = getSoundtrack("pina-colada-cove");
assert.equal(coveSong.id, "pina-colada-cove");
assert.equal(coveSong.bpm, 96);
assert.equal(coveSong.modAsset, "./assets/music/pina-colada-cove.mod");
assert.equal(coveSong.patterns.length, 4);

const noirSong = getSoundtrack("mach2-midnight");
assert.equal(noirSong.id, "mach2-midnight");
assert.equal(noirSong.bpm, 86);
assert.equal(noirSong.modAsset, "./assets/music/mach2-midnight.mod");
assert.equal(noirSong.rows.length, 64);
assert.equal(noirSong.patterns.length, 4);

console.log("test-tracker-mod.mjs: all assertions passed");
