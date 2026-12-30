/**
 * Browser Web Audio ProTracker .MOD Lounge Player & Pattern Synth Fallback.
 * Consumes pure soundtrack definitions from RacketScript js-entry.js and decodes
 * multi-pattern ProTracker .MOD modules via ./mod-parser.js.
 */

import { parseModBuffer, periodToFrequency, decodeMaybeGzipModBuffer } from "./mod-parser.js";
import { createModBrowserController } from "./mod-browser.js";

const SAMPLE_RATE_AMIGA = 8287;
const TRACK_PAN_4CH = [-0.45, 0.45, 0.35, -0.35];

const FALLBACK_SOUNDTRACKS = [
  {
    id: "concorde-first-class",
    title: "Concorde First Class",
    subtitle: "Supersonic Cabin / Fmaj9 Lounge",
    bpm: 92,
    speed: 6,
    channels: 4,
    synthPreset: "concorde",
    modAsset: "./assets/music/concorde-first-class.mod",
  },
  {
    id: "pina-colada-cove",
    title: "Pina Colada Cove",
    subtitle: "Sunlit Loft / Ebmaj9 Bossa",
    bpm: 96,
    speed: 6,
    channels: 4,
    synthPreset: "cove",
    modAsset: "./assets/music/pina-colada-cove.mod",
  },
  {
    id: "mach2-midnight",
    title: "Mach 2 Midnight",
    subtitle: "Noir Night Flight / Fm9 Rhodes",
    bpm: 86,
    speed: 6,
    channels: 4,
    synthPreset: "mach2",
    modAsset: "./assets/music/mach2-midnight.mod",
  },
];

function findFallbackSoundtrack(songId) {
  return (
    FALLBACK_SOUNDTRACKS.find((s) => s.id === songId) ||
    FALLBACK_SOUNDTRACKS[0]
  );
}

function makeNoiseBuffer(ctx, durationSec = 0.4) {
  const frameCount = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(1, frameCount, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < frameCount; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  return buf;
}

function normalizeSoundtrackList(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    return FALLBACK_SOUNDTRACKS;
  }
  const filtered = raw.filter((item) => item && typeof item === "object" && item.id);
  return filtered.length > 0 ? filtered : FALLBACK_SOUNDTRACKS;
}

function hasNoirMotif(worldId, roomId) {
  const hay = `${String(worldId || "").toLowerCase()} ${String(roomId || "").toLowerCase()}`;
  return /(noir|night|rain|street|diner|midnight|vip|alley)/.test(hay);
}

function hasCoveMotif(worldId, roomId) {
  const hay = `${String(worldId || "").toLowerCase()} ${String(roomId || "").toLowerCase()}`;
  return /(daylight|loft|office|web|editorial|cove|patio|terrace|blog|wiki|rss|chirper|linkedin|catalog|corporate|client-homepage|browse)/.test(
    hay,
  );
}

function resolveAutoSongId(mod, app, detail = null) {
  const scene = detail?.scene || (typeof app?.getScene === "function" ? app.getScene() : null);
  const worldId =
    detail?.worldId || (typeof app?.getWorldId === "function" ? app.getWorldId() : "default");
  const roomId = scene?.room?.id || "";

  const roomTrack =
    typeof scene?.room?.soundtrack === "string" && scene.room.soundtrack.trim()
      ? scene.room.soundtrack.trim()
      : "";
  if (roomTrack) {
    return roomTrack;
  }

  const worldTrack =
    typeof scene?.soundtrack === "string" && scene.soundtrack.trim()
      ? scene.soundtrack.trim()
      : "";
  if (worldTrack) {
    return worldTrack;
  }

  const transportState = app?.getTransport?.()?.state || null;
  if (typeof mod?.soundtrackForRoom === "function") {
    const resolved = mod.soundtrackForRoom(transportState || worldId, roomId);
    if (typeof resolved === "string" && resolved.trim()) {
      return resolved.trim();
    }
  }

  if (scene?.theme === "noir" || hasNoirMotif(worldId, roomId)) {
    return "mach2-midnight";
  }
  if (
    scene?.defaultMode === "browse" ||
    scene?.theme === "editorial" ||
    hasCoveMotif(worldId, roomId)
  ) {
    return "pina-colada-cove";
  }
  return "concorde-first-class";
}

export function initTrackerControls(app) {
  const slot =
    typeof app?.getMusicSlot === "function"
      ? app.getMusicSlot()
      : document.getElementById("music-controls-slot");
  if (!slot) {
    return null;
  }

  let jsEntryModule = null;
  let audioCtx = null;
  let masterGain = null;
  let compressor = null;
  let modToneFilter = null;
  let loungeDelaySend = null;
  let noiseBuffer = null;

  let isPlaying = false;
  let selectionMode = "auto"; // "auto" | "custom-mod" | songId
  let synthEngine = (() => {
    try {
      const saved = globalThis.localStorage?.getItem?.("lsl_synth_engine");
      return saved === "amiga" ? "amiga" : "lounge";
    } catch {
      return "lounge";
    }
  })();
  let activeSongData = null;
  let activeBuiltinMod = null;
  let customModModule = null;
  let customModName = "";
  const builtinModAssetCache = new Map();
  const cachedModBuffers = new Map();

  let timerId = null;
  let nextNoteTime = 0;
  let currentOrderIdx = 0;
  let currentRow = 0;
  let currentBpm = 92;
  let currentSpeed = 6;
  let volumeLevel = 0.38;
  let ducked = false;

  function applyEffectiveVolume() {
    if (masterGain && audioCtx) {
      const targetGain = ducked ? Math.max(0.02, volumeLevel * 0.18) : volumeLevel;
      masterGain.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.04);
    }
  }

  function applyToneMode() {
    if (!audioCtx) {
      return;
    }
    const now = audioCtx.currentTime;
    const isLounge = synthEngine === "lounge";
    if (modToneFilter) {
      modToneFilter.frequency.setTargetAtTime(isLounge ? 6500 : 18000, now, 0.03);
    }
    if (loungeDelaySend) {
      loungeDelaySend.gain.setTargetAtTime(isLounge ? 0.16 : 0, now, 0.03);
    }
  }

  // Per-channel tracker state for .MOD effect continuity
  const modChannels = [];

  // UI elements
  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.id = "tracker-play-btn";
  playBtn.className = "action-btn tracker-btn";
  playBtn.setAttribute("aria-pressed", "false");
  playBtn.textContent = "Play Music";

  const trackWrap = document.createElement("div");
  trackWrap.className = "tracker-select-wrap";
  const trackLabel = document.createElement("label");
  trackLabel.htmlFor = "tracker-track-select";
  trackLabel.textContent = "BGM";

  const trackSelect = document.createElement("select");
  trackSelect.id = "tracker-track-select";
  trackSelect.name = "bgmTrack";
  trackSelect.className = "tracker-select";

  trackWrap.append(trackLabel, trackSelect);

  const engineWrap = document.createElement("div");
  engineWrap.className = "tracker-select-wrap";
  const engineLabel = document.createElement("label");
  engineLabel.htmlFor = "tracker-engine-select";
  engineLabel.textContent = "Tone";
  const engineSelect = document.createElement("select");
  engineSelect.id = "tracker-engine-select";
  engineSelect.name = "synthEngine";
  engineSelect.className = "tracker-select";
  const loungeOpt = document.createElement("option");
  loungeOpt.value = "lounge";
  loungeOpt.textContent = "Warm Lounge";
  const amigaOpt = document.createElement("option");
  amigaOpt.value = "amiga";
  amigaOpt.textContent = "Amiga 8-bit";
  engineSelect.append(loungeOpt, amigaOpt);
  engineSelect.value = synthEngine;
  engineWrap.append(engineLabel, engineSelect);

  const volWrap = document.createElement("div");
  volWrap.className = "tracker-vol-wrap";
  const volLabel = document.createElement("label");
  volLabel.htmlFor = "tracker-volume";
  volLabel.textContent = "Vol";
  const volRange = document.createElement("input");
  volRange.type = "range";
  volRange.id = "tracker-volume";
  volRange.min = "0";
  volRange.max = "100";
  volRange.value = String(Math.round(volumeLevel * 100));
  volRange.className = "tracker-volume";
  volWrap.append(volLabel, volRange);

  const loadModBtn = document.createElement("button");
  loadModBtn.type = "button";
  loadModBtn.id = "tracker-load-mod-btn";
  loadModBtn.className = "action-btn tracker-btn";
  loadModBtn.textContent = "Load .MOD";

  const browseModBtn = document.createElement("button");
  browseModBtn.type = "button";
  browseModBtn.id = "tracker-browse-mod-btn";
  browseModBtn.className = "action-btn tracker-btn";
  browseModBtn.textContent = "Browse .MODs";

  const modFileInput = document.createElement("input");
  modFileInput.type = "file";
  modFileInput.id = "tracker-mod-file";
  modFileInput.accept = ".mod,.MOD,.gz";
  modFileInput.className = "visually-hidden";
  modFileInput.tabIndex = -1;

  const statusSpan = document.createElement("span");
  statusSpan.id = "tracker-status";
  statusSpan.className = "tracker-status";
  statusSpan.textContent = "TRACKER READY | CH 1-4";

  slot.replaceChildren(
    playBtn,
    trackWrap,
    engineWrap,
    volWrap,
    loadModBtn,
    browseModBtn,
    modFileInput,
    statusSpan,
  );

  async function ensureJsEntry() {
    if (jsEntryModule) {
      return jsEntryModule;
    }
    try {
      jsEntryModule = await import("./js-entry.js");
    } catch {
      jsEntryModule = null;
    }
    return jsEntryModule;
  }

  function ensureAudioContext() {
    if (!audioCtx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) {
        return null;
      }
      audioCtx = new Ctor();
      compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.ratio.value = 4;

      modToneFilter = audioCtx.createBiquadFilter();
      modToneFilter.type = "lowpass";
      modToneFilter.Q.value = 0.7;
      modToneFilter.frequency.value = synthEngine === "lounge" ? 6500 : 18000;

      masterGain = audioCtx.createGain();
      masterGain.gain.value = ducked ? Math.max(0.02, volumeLevel * 0.18) : volumeLevel;

      modToneFilter.connect(compressor);
      compressor.connect(masterGain);
      masterGain.connect(audioCtx.destination);
      noiseBuffer = makeNoiseBuffer(audioCtx, 0.45);

      if (typeof audioCtx.createDelay === "function") {
        loungeDelaySend = audioCtx.createGain();
        loungeDelaySend.gain.value = synthEngine === "lounge" ? 0.16 : 0;

        const leftDelay = audioCtx.createDelay(0.6);
        leftDelay.delayTime.value = 0.19;
        const rightDelay = audioCtx.createDelay(0.6);
        rightDelay.delayTime.value = 0.27;

        const leftFeedback = audioCtx.createGain();
        leftFeedback.gain.value = 0.22;
        const rightFeedback = audioCtx.createGain();
        rightFeedback.gain.value = 0.22;

        const dampLeft = audioCtx.createBiquadFilter();
        dampLeft.type = "lowpass";
        dampLeft.frequency.value = 3100;
        const dampRight = audioCtx.createBiquadFilter();
        dampRight.type = "lowpass";
        dampRight.frequency.value = 2800;

        loungeDelaySend.connect(leftDelay);
        loungeDelaySend.connect(rightDelay);
        leftDelay.connect(dampLeft);
        rightDelay.connect(dampRight);
        dampLeft.connect(leftFeedback);
        leftFeedback.connect(rightDelay);
        dampRight.connect(rightFeedback);
        rightFeedback.connect(leftDelay);

        if (typeof audioCtx.createStereoPanner === "function") {
          const leftPan = audioCtx.createStereoPanner();
          leftPan.pan.value = -0.55;
          const rightPan = audioCtx.createStereoPanner();
          rightPan.pan.value = 0.55;
          dampLeft.connect(leftPan);
          dampRight.connect(rightPan);
          leftPan.connect(modToneFilter);
          rightPan.connect(modToneFilter);
        } else {
          dampLeft.connect(modToneFilter);
          dampRight.connect(modToneFilter);
        }
      }
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => null);
    }
    return audioCtx;
  }

  function getPanForChannel(ch, totalChannels = 4) {
    if (totalChannels === 4) {
      return TRACK_PAN_4CH[ch % 4];
    }
    return ch % 2 === 0 ? -0.38 : 0.38;
  }

  function connectWithPan(node, ch, totalChannels = 4, sendStereoDelay = true) {
    if (!audioCtx || !compressor) {
      return;
    }
    const target = modToneFilter || compressor;
    if (typeof audioCtx.createStereoPanner === "function") {
      const panner = audioCtx.createStereoPanner();
      panner.pan.value = getPanForChannel(ch, totalChannels);
      node.connect(panner);
      panner.connect(target);
    } else {
      node.connect(target);
    }
    if (sendStereoDelay && loungeDelaySend && ch < 3) {
      node.connect(loungeDelaySend);
    }
  }

  function triggerSynthDrum(type, time, rowDuration) {
    if (!audioCtx || !noiseBuffer) {
      return;
    }
    if (type === "K") {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(125, time);
      osc.frequency.exponentialRampToValueAtTime(44, time + 0.14);
      gain.gain.setValueAtTime(0.42, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
      osc.connect(gain);
      connectWithPan(gain, 3, 4, false);
      osc.start(time);
      osc.stop(time + 0.17);
      return;
    }
    if (type === "S") {
      const src = audioCtx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 1650;
      filter.Q.value = 1.2;
      const gain = audioCtx.createGain();
      gain.gain.setValueAtTime(0.24, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
      src.connect(filter);
      filter.connect(gain);
      connectWithPan(gain, 3, 4, false);
      src.start(time);
      src.stop(time + 0.12);
      return;
    }

    const open = type === "OH";
    const dur = open ? Math.min(0.24, rowDuration * 1.4) : 0.05;
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;
    const hp = audioCtx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 6200;
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(open ? 0.12 : 0.08, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(hp);
    hp.connect(gain);
    connectWithPan(gain, 3, 4, false);
    src.start(time);
    src.stop(time + dur + 0.01);
  }

  function triggerSynthVoice(cell, channelIdx, time, rowDuration, preset) {
    if (!audioCtx || !cell || !cell.period || cell.period <= 0) {
      return;
    }
    const baseHz = periodToFrequency(cell.period, 0);
    if (!Number.isFinite(baseHz) || baseHz <= 0) {
      return;
    }

    const isDelayed = cell.effect === 0x0e && ((cell.param >> 4) & 0x0f) === 0x0d;
    const delayTicks = isDelayed ? cell.param & 0x0f : 0;
    const noteTime =
      isDelayed && delayTicks > 0
        ? time + Math.min(rowDuration * 0.92, (rowDuration / Math.max(1, currentSpeed)) * delayTicks)
        : time;

    if (channelIdx === 3) {
      if (cell.sample === 8 || cell.sample === 4) {
        triggerSynthDrum("K", noteTime, rowDuration);
      } else if (cell.sample === 6 || cell.sample === 5) {
        triggerSynthDrum("S", noteTime, rowDuration);
      } else if (cell.effect === 12 && cell.param >= 45) {
        triggerSynthDrum("OH", noteTime, rowDuration);
      } else {
        triggerSynthDrum("H", noteTime, rowDuration);
      }
      return;
    }

    const osc = audioCtx.createOscillator();
    const filter = audioCtx.createBiquadFilter();
    const gain = audioCtx.createGain();
    const isLounge = synthEngine === "lounge";

    let dur = rowDuration * 1.65;
    let peak = 0.16;

    if (channelIdx === 0) {
      osc.type = isLounge ? "triangle" : preset === "mach2" ? "triangle" : "square";
      filter.type = "lowpass";
      if (isLounge) {
        filter.Q.value = 1.6;
        filter.frequency.setValueAtTime(580, noteTime);
        filter.frequency.linearRampToValueAtTime(preset === "mach2" ? 2600 : 3200, noteTime + 0.04);
        filter.frequency.exponentialRampToValueAtTime(1150, noteTime + rowDuration * 1.75);
      } else {
        filter.frequency.value = 2600;
      }
      dur = isLounge ? rowDuration * 2.1 : rowDuration * 1.75;
      peak = 0.16;
    } else if (channelIdx === 1) {
      osc.type = "sawtooth";
      filter.type = "lowpass";
      filter.frequency.value = isLounge ? 1450 : 1750;
      dur = rowDuration * 2.4;
      peak = 0.08;
    } else {
      osc.type = "triangle";
      filter.type = "lowpass";
      filter.frequency.value = isLounge ? 620 : 880;
      dur = rowDuration * 1.1;
      peak = 0.22;
    }

    osc.frequency.setValueAtTime(baseHz, noteTime);

    let detuneOsc = null;
    if (isLounge && (channelIdx === 0 || channelIdx === 1)) {
      detuneOsc = audioCtx.createOscillator();
      detuneOsc.type = channelIdx === 0 ? "triangle" : "sawtooth";
      detuneOsc.frequency.setValueAtTime(baseHz * (channelIdx === 0 ? 1.0035 : 0.9965), noteTime);
      detuneOsc.connect(filter);
    }

    gain.gain.setValueAtTime(0.001, noteTime);
    gain.gain.linearRampToValueAtTime(peak, noteTime + (isLounge ? 0.02 : 0.01));
    gain.gain.exponentialRampToValueAtTime(0.001, noteTime + dur);

    osc.connect(filter);
    filter.connect(gain);
    connectWithPan(gain, channelIdx, 4, channelIdx < 2);

    osc.start(noteTime);
    osc.stop(noteTime + dur + 0.02);
    if (detuneOsc) {
      detuneOsc.start(noteTime);
      detuneOsc.stop(noteTime + dur + 0.02);
    }
  }

  function ensureModSampleAudioBuffer(mod, sampleIdx) {
    if (!audioCtx || sampleIdx < 1 || sampleIdx > mod.samples.length) {
      return null;
    }
    let modCache = cachedModBuffers.get(mod);
    if (!modCache) {
      modCache = new Map();
      cachedModBuffers.set(mod, modCache);
    }
    if (modCache.has(sampleIdx)) {
      return modCache.get(sampleIdx);
    }
    const smp = mod.samples[sampleIdx - 1];
    if (!smp || !smp.pcm || smp.pcm.length === 0) {
      return null;
    }
    const buf = audioCtx.createBuffer(1, smp.pcm.length, SAMPLE_RATE_AMIGA);
    buf.getChannelData(0).set(smp.pcm);
    modCache.set(sampleIdx, buf);
    return buf;
  }

  function stopModChannel(chState, time) {
    if (chState?.vibratoOsc) {
      try {
        chState.vibratoOsc.stop(time);
      } catch {
        // Ignore already stopped LFO
      }
      chState.vibratoOsc = null;
      chState.vibratoGain = null;
    }
    if (chState?.source) {
      try {
        chState.source.stop(time);
      } catch {
        // Ignore already stopped buffer source
      }
      chState.source = null;
    }
  }

  function attachRowVibrato(chState, source, param, noteTime, rowDuration) {
    if (!audioCtx || !source || !source.detune) {
      return;
    }
    const vx = (param >> 4) & 0x0f;
    const vy = param & 0x0f;
    if (vx > 0) {
      chState.vibratoSpeed = vx;
    }
    if (vy > 0) {
      chState.vibratoDepth = vy;
    }
    const effVx = chState.vibratoSpeed || 5;
    const effVy = chState.vibratoDepth || 2;
    if (effVy <= 0) {
      return;
    }
    if (chState.vibratoOsc) {
      try {
        chState.vibratoOsc.stop(noteTime);
      } catch {
        // Ignore already stopped LFO
      }
      chState.vibratoOsc = null;
      chState.vibratoGain = null;
    }
    const lfo = audioCtx.createOscillator();
    const lfoGain = audioCtx.createGain();
    lfo.type = "sine";
    const vibHz = Math.max(2.0, Math.min(14.0, (effVx * currentBpm) / (Math.max(1, currentSpeed) * 14)));
    const vibCents = Math.min(75, effVy * 7);
    lfo.frequency.setValueAtTime(vibHz, noteTime);
    lfoGain.gain.setValueAtTime(vibCents, noteTime);
    lfo.connect(lfoGain);
    lfoGain.connect(source.detune);
    lfo.start(noteTime);
    lfo.stop(noteTime + rowDuration + 0.015);
    chState.vibratoOsc = lfo;
    chState.vibratoGain = lfoGain;
  }

  function scheduleModRow(mod, rowIndex, time, rowDuration) {
    const patternIdx = mod.orders[currentOrderIdx] ?? 0;
    const pattern = mod.patterns[patternIdx];
    if (!pattern || !pattern[rowIndex]) {
      return { jumpOrder: null, breakRow: null };
    }
    const rowCells = pattern[rowIndex];
    let jumpOrder = null;
    let breakRow = null;

    while (modChannels.length < mod.channels) {
      modChannels.push({
        source: null,
        gain: null,
        sampleIdx: 0,
        period: 0,
        volume: 64,
        finetune: 0,
        vibratoSpeed: 5,
        vibratoDepth: 2,
        vibratoOsc: null,
        vibratoGain: null,
      });
    }

    for (let ch = 0; ch < mod.channels; ch += 1) {
      const cell = rowCells[ch];
      const chState = modChannels[ch];
      if (!cell) {
        continue;
      }

      if (cell.sample > 0 && cell.sample <= mod.samples.length) {
        chState.sampleIdx = cell.sample;
        const smp = mod.samples[cell.sample - 1];
        chState.volume = smp.volume;
        chState.finetune = smp.finetune;
      }

      if (cell.effect === 0x0f && cell.param > 0) {
        if (cell.param <= 31) {
          currentSpeed = cell.param;
        } else {
          currentBpm = cell.param;
        }
      } else if (cell.effect === 0x0c) {
        chState.volume = Math.max(0, Math.min(64, cell.param));
      } else if (cell.effect === 0x0b) {
        jumpOrder = cell.param < mod.songLength ? cell.param : 0;
      } else if (cell.effect === 0x0d) {
        const hi = (cell.param >> 4) & 0x0f;
        const lo = cell.param & 0x0f;
        breakRow = Math.min(63, hi * 10 + lo);
      }

      // EDx: Note delay in ticks within current row
      const isNoteDelay = cell.effect === 0x0e && ((cell.param >> 4) & 0x0f) === 0x0d;
      const delayTicks = isNoteDelay ? cell.param & 0x0f : 0;
      if (isNoteDelay && delayTicks >= Math.max(1, currentSpeed)) {
        continue;
      }
      const noteTime =
        isNoteDelay && delayTicks > 0
          ? time + Math.min(rowDuration * 0.92, (rowDuration / Math.max(1, currentSpeed)) * delayTicks)
          : time;

      // Tone trigger (skip retrigger on effect 3xx unless no active voice)
      if (cell.period > 0 && (cell.effect !== 0x03 || !chState.source)) {
        stopModChannel(chState, noteTime);
        chState.period = cell.period;
        const audioBuf = ensureModSampleAudioBuffer(mod, chState.sampleIdx);
        if (audioBuf) {
          const smp = mod.samples[chState.sampleIdx - 1];
          const src = audioCtx.createBufferSource();
          src.buffer = audioBuf;
          const playbackRate =
            periodToFrequency(cell.period, chState.finetune) / SAMPLE_RATE_AMIGA;
          const clampedRate = Math.max(0.05, Math.min(16, playbackRate));
          src.playbackRate.setValueAtTime(clampedRate, noteTime);

          if (smp.repeatLength > 2 && smp.repeatOffset < smp.pcm.length) {
            src.loop = true;
            src.loopStart = smp.repeatOffset / SAMPLE_RATE_AMIGA;
            src.loopEnd = Math.min(
              smp.pcm.length / SAMPLE_RATE_AMIGA,
              (smp.repeatOffset + smp.repeatLength) / SAMPLE_RATE_AMIGA,
            );
          }

          const gain = audioCtx.createGain();
          const gainVal = (chState.volume / 64) * 0.28;
          gain.gain.setValueAtTime(gainVal, noteTime);

          // Paula effect envelopes (0xy arpeggio, 1xx/2xx pitch, 4xy vibrato, Axy vol slide)
          if (cell.effect === 0x00 && cell.param > 0) {
            const s1 = (cell.param >> 4) & 0x0f;
            const s2 = cell.param & 0x0f;
            if (s1 > 0) {
              src.playbackRate.setValueAtTime(
                clampedRate * Math.pow(2, s1 / 12),
                noteTime + rowDuration * 0.33,
              );
            }
            if (s2 > 0) {
              src.playbackRate.setValueAtTime(
                clampedRate * Math.pow(2, s2 / 12),
                noteTime + rowDuration * 0.66,
              );
            }
          } else if (cell.effect === 0x01 && cell.param > 0) {
            const targetPeriod = Math.max(113, cell.period - cell.param * 2);
            const targetRate =
              periodToFrequency(targetPeriod, chState.finetune) / SAMPLE_RATE_AMIGA;
            src.playbackRate.linearRampToValueAtTime(
              Math.max(0.05, Math.min(16, targetRate)),
              noteTime + rowDuration,
            );
          } else if (cell.effect === 0x02 && cell.param > 0) {
            const targetPeriod = Math.min(856, cell.period + cell.param * 2);
            const targetRate =
              periodToFrequency(targetPeriod, chState.finetune) / SAMPLE_RATE_AMIGA;
            src.playbackRate.linearRampToValueAtTime(
              Math.max(0.05, Math.min(16, targetRate)),
              noteTime + rowDuration,
            );
          } else if (cell.effect === 0x04) {
            attachRowVibrato(chState, src, cell.param, noteTime, rowDuration);
          } else if (cell.effect === 0x0a && cell.param > 0) {
            const up = (cell.param >> 4) & 0x0f;
            const down = cell.param & 0x0f;
            const nextVol = Math.max(0, Math.min(64, chState.volume + (up - down) * 2));
            gain.gain.linearRampToValueAtTime((nextVol / 64) * 0.28, noteTime + rowDuration);
            chState.volume = nextVol;
          }

          src.connect(gain);
          connectWithPan(gain, ch, mod.channels, ch < 3);
          src.start(noteTime);
          if (!src.loop) {
            const maxDur = Math.max(0.05, audioBuf.duration / clampedRate + 0.05);
            src.stop(noteTime + maxDur);
          }
          chState.source = src;
          chState.gain = gain;
        }
      } else if (cell.effect === 0x0c && chState.gain) {
        chState.gain.gain.setValueAtTime((chState.volume / 64) * 0.28, noteTime);
      } else if (cell.effect === 0x0a && cell.param > 0 && chState.gain) {
        const up = (cell.param >> 4) & 0x0f;
        const down = cell.param & 0x0f;
        const nextVol = Math.max(0, Math.min(64, chState.volume + (up - down) * 2));
        chState.gain.gain.linearRampToValueAtTime((nextVol / 64) * 0.28, noteTime + rowDuration);
        chState.volume = nextVol;
      } else if (cell.effect === 0x04 && chState.source) {
        attachRowVibrato(chState, chState.source, cell.param, noteTime, rowDuration);
      } else if (cell.effect === 0x03 && cell.period > 0 && chState.source) {
        const targetRate =
          periodToFrequency(cell.period, chState.finetune) / SAMPLE_RATE_AMIGA;
        chState.source.playbackRate.linearRampToValueAtTime(
          Math.max(0.05, Math.min(16, targetRate)),
          noteTime + rowDuration,
        );
        chState.period = cell.period;
      }
    }

    return { jumpOrder, breakRow };
  }

  function rowDurationSeconds() {
    // Standard ProTracker timing: tick = 2.5 / BPM seconds
    return (2.5 / Math.max(32, currentBpm)) * Math.max(1, currentSpeed);
  }

  function updateStatusReadout(title, chCount, patIdx, rowIdx) {
    const pStr = String(patIdx).padStart(2, "0");
    const rStr = String(rowIdx).padStart(2, "0");
    statusSpan.textContent = isPlaying
      ? `${title} | CH ${chCount} | PAT ${pStr} ROW ${rStr} | ${currentBpm} BPM`
      : `READY | ${title} | CH ${chCount}`;
  }

  function schedulerTick() {
    if (!isPlaying || !audioCtx) {
      return;
    }
    const lookahead = 0.1;
    while (nextNoteTime < audioCtx.currentTime + lookahead) {
      const dur = rowDurationSeconds();
      const mod = activeMod();
      if (mod) {
        const pat = mod.orders[currentOrderIdx] ?? 0;
        const { jumpOrder, breakRow } = scheduleModRow(mod, currentRow, nextNoteTime, dur);
        updateStatusReadout(mod.title, mod.channels, pat, currentRow);
        nextNoteTime += dur;
        if (jumpOrder !== null) {
          currentOrderIdx = jumpOrder;
          currentRow = 0;
        } else if (breakRow !== null) {
          currentOrderIdx = (currentOrderIdx + 1) % mod.songLength;
          currentRow = breakRow;
        } else {
          currentRow += 1;
          if (currentRow >= 64) {
            currentRow = 0;
            currentOrderIdx = (currentOrderIdx + 1) % mod.songLength;
          }
        }
      } else if (activeSongData && Array.isArray(activeSongData.rows)) {
        const rows = activeSongData.rows;
        const rowCells = rows[currentRow % rows.length] || [];
        for (let ch = 0; ch < Math.min(4, rowCells.length); ch += 1) {
          triggerSynthVoice(
            rowCells[ch],
            ch,
            nextNoteTime,
            dur,
            activeSongData.synthPreset || "concorde",
          );
        }
        updateStatusReadout(
          activeSongData.title || "Lounge Synth",
          4,
          0,
          currentRow,
        );
        nextNoteTime += dur;
        currentRow = (currentRow + 1) % Math.max(1, rows.length);
      } else {
        break;
      }
    }
  }

  function activeMod() {
    if (selectionMode === "custom-mod" && customModModule) {
      return customModModule;
    }
    if (activeBuiltinMod) {
      return activeBuiltinMod;
    }
    return null;
  }

  async function loadBuiltinModAsset(modAssetUrl) {
    if (!modAssetUrl) {
      return null;
    }
    if (builtinModAssetCache.has(modAssetUrl)) {
      return builtinModAssetCache.get(modAssetUrl);
    }
    const resp = await fetch(modAssetUrl);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} loading ${modAssetUrl}`);
    }
    const buf = await resp.arrayBuffer();
    const parsed = parseModBuffer(buf);
    builtinModAssetCache.set(modAssetUrl, parsed);
    return parsed;
  }

  function getTrackLabel() {
    return activeMod()?.title || activeSongData?.title || "Concorde First Class";
  }

  function emitAudioState() {
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      window.dispatchEvent(
        new CustomEvent("lsl:audio-state", {
          detail: {
            musicPlaying: isPlaying,
            trackLabel: getTrackLabel(),
          },
        }),
      );
    }
  }

  async function resolveTrackData(modeValue, detail = null) {
    if (modeValue === "custom-mod" && customModModule) {
      currentOrderIdx = 0;
      currentRow = 0;
      currentBpm = 125;
      currentSpeed = 6;
      updateStatusReadout(customModModule.title, customModModule.channels, 0, 0);
      emitAudioState();
      return;
    }

    const mod = await ensureJsEntry();

    let songId = modeValue;
    if (modeValue === "auto") {
      songId = resolveAutoSongId(mod, app, detail);
    }

    const fallback = findFallbackSoundtrack(songId);
    const compiledSong =
      typeof mod?.getSoundtrack === "function" ? mod.getSoundtrack(songId) : null;
    activeSongData = compiledSong || fallback;
    const resolvedId = activeSongData?.id || fallback.id;
    const modAssetUrl =
      activeSongData?.modAsset || `./assets/music/${resolvedId}.mod`;

    try {
      activeBuiltinMod = await loadBuiltinModAsset(modAssetUrl);
    } catch {
      // Offline or uncached .mod asset falls back to pattern synth rows
      activeBuiltinMod = null;
    }

    currentBpm = activeSongData?.bpm || fallback.bpm || 92;
    currentSpeed = activeSongData?.speed || fallback.speed || 6;
    currentRow = 0;
    currentOrderIdx = 0;
    const active = activeMod();
    updateStatusReadout(
      active?.title || activeSongData?.title || resolvedId,
      active?.channels || activeSongData?.channels || 4,
      0,
      0,
    );
    emitAudioState();
  }

  async function startPlayback() {
    const ctx = ensureAudioContext();
    if (!ctx) {
      statusSpan.textContent = "Web Audio unavailable in this browser";
      return;
    }
    stopModVoicesNow();
    await resolveTrackData(selectionMode);
    isPlaying = true;
    playBtn.setAttribute("aria-pressed", "true");
    playBtn.textContent = "Stop Music";
    nextNoteTime = ctx.currentTime + 0.04;
    if (timerId) {
      clearInterval(timerId);
    }
    timerId = setInterval(schedulerTick, 25);
    schedulerTick();
    emitAudioState();
  }

  function stopModVoicesNow() {
    const now = audioCtx ? audioCtx.currentTime : 0;
    for (const chState of modChannels) {
      stopModChannel(chState, now);
    }
  }

  function stopPlayback() {
    isPlaying = false;
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    stopModVoicesNow();
    playBtn.setAttribute("aria-pressed", "false");
    playBtn.textContent = "Play Music";
    updateStatusReadout(getTrackLabel(), activeMod()?.channels || 4, 0, 0);
    emitAudioState();
  }

  async function populateTrackSelector() {
    const mod = await ensureJsEntry();
    const songs =
      typeof mod?.listSoundtracks === "function"
        ? normalizeSoundtrackList(mod.listSoundtracks())
        : FALLBACK_SOUNDTRACKS;
    const options = [];

    const autoOpt = document.createElement("option");
    autoOpt.value = "auto";
    autoOpt.textContent = "Auto (Follow Room)";
    options.push(autoOpt);

    for (const s of songs) {
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = `.MOD: ${s.title}`;
      options.push(opt);
    }

    if (customModModule) {
      const customOpt = document.createElement("option");
      customOpt.value = "custom-mod";
      customOpt.textContent = `Custom .MOD: ${customModName || customModModule.title}`;
      options.push(customOpt);
    }

    trackSelect.replaceChildren(...options);
    trackSelect.value = selectionMode;
  }

  async function loadModArrayBuffer(buf, name = "uploaded.mod", opts = {}) {
    const decoded = await decodeMaybeGzipModBuffer(buf);
    const parsed = parseModBuffer(decoded);
    customModModule = parsed;
    customModName = name;
    selectionMode = "custom-mod";
    await populateTrackSelector();
    if (typeof app?.announce === "function") {
      app.announce(`Loaded ProTracker module ${parsed.title} (${parsed.channels} channels).`);
    }
    if (opts.autoplay || isPlaying) {
      await startPlayback();
    } else {
      updateStatusReadout(parsed.title, parsed.channels, 0, 0);
    }
    return parsed;
  }

  async function loadUserModFile(file) {
    if (!file) {
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      await loadModArrayBuffer(buf, file.name, { autoplay: isPlaying });
    } catch (err) {
      statusSpan.textContent = `MOD error: ${err?.message || "Invalid file"}`;
    }
  }

  const modBrowserDialog =
    typeof document !== "undefined" ? document.getElementById("mod-browser-dialog") : null;
  const modBrowser = modBrowserDialog
    ? createModBrowserController({
        dialogEl: modBrowserDialog,
        tracker: { loadModArrayBuffer },
        app,
      })
    : null;

  browseModBtn.addEventListener("click", () => {
    if (modBrowser) {
      void modBrowser.open();
    }
  });

  playBtn.addEventListener("click", () => {
    if (isPlaying) {
      stopPlayback();
    } else {
      startPlayback().catch((err) => {
        statusSpan.textContent = `Audio error: ${err?.message || "failed"}`;
      });
    }
  });

  trackSelect.addEventListener("change", async () => {
    selectionMode = trackSelect.value;
    stopModVoicesNow();
    await resolveTrackData(selectionMode);
    if (typeof app?.announce === "function") {
      const selectedText = trackSelect.selectedOptions?.[0]?.textContent || selectionMode;
      app.announce(`Music track set to ${selectedText}.`);
    }
    if (isPlaying && audioCtx) {
      nextNoteTime = audioCtx.currentTime + 0.04;
      schedulerTick();
    }
  });

  engineSelect.addEventListener("change", () => {
    synthEngine = engineSelect.value === "amiga" ? "amiga" : "lounge";
    applyToneMode();
    try {
      globalThis.localStorage?.setItem?.("lsl_synth_engine", synthEngine);
    } catch {
      // Ignore storage error
    }
    if (typeof app?.announce === "function") {
      app.announce(`Audio tone set to ${synthEngine === "lounge" ? "Warm Lounge" : "Amiga 8-bit"}.`);
    }
  });

  volRange.addEventListener("input", () => {
    volumeLevel = Math.max(0, Math.min(1, Number(volRange.value) / 100));
    applyEffectiveVolume();
  });

  loadModBtn.addEventListener("click", () => {
    modFileInput.click();
  });

  modFileInput.addEventListener("change", () => {
    const file = modFileInput.files?.[0];
    if (file) {
      loadUserModFile(file);
    }
    modFileInput.value = "";
  });

  slot.addEventListener("dragover", (event) => {
    event.preventDefault();
    slot.dataset.dragover = "true";
  });

  slot.addEventListener("dragleave", () => {
    delete slot.dataset.dragover;
  });

  slot.addEventListener("drop", (event) => {
    event.preventDefault();
    delete slot.dataset.dragover;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      loadUserModFile(file);
    }
  });

  window.addEventListener("lsl:scene", async (event) => {
    if (selectionMode !== "auto") {
      return;
    }
    const detail = event?.detail || {};
    const mod = await ensureJsEntry();
    const nextSongId = resolveAutoSongId(mod, app, detail);
    if (activeSongData?.id === nextSongId) {
      return;
    }
    stopModVoicesNow();
    await resolveTrackData("auto", detail);
    if (isPlaying && audioCtx) {
      nextNoteTime = audioCtx.currentTime + 0.04;
      schedulerTick();
    }
  });

  emitAudioState();
  populateTrackSelector().then(() => resolveTrackData("auto")).catch(() => null);

  return {
    isPlaying: () => isPlaying,
    isDucked: () => ducked,
    getTrackLabel,
    setDucking: (active) => {
      ducked = Boolean(active);
      applyEffectiveVolume();
    },
    toggle: () => (isPlaying ? (stopPlayback(), Promise.resolve(false)) : startPlayback().then(() => true)),
    start: startPlayback,
    stop: stopPlayback,
    loadModArrayBuffer,
    openModBrowser: () => modBrowser?.open?.(),
    loadModBuffer: (buf, name = "uploaded.mod") => {
      customModModule = parseModBuffer(buf);
      customModName = name;
      selectionMode = "custom-mod";
      return populateTrackSelector();
    },
  };
}
