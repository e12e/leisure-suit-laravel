/**
 * Browser Web Audio 80s Chiptune Tracker & Vintage ProTracker .MOD Player.
 * Consumes pure soundtrack definitions from RacketScript js-entry.js and decodes
 * ProTracker .MOD sample modules via ./mod-parser.js.
 */

import { parseModBuffer, periodToFrequency, decodeMaybeGzipModBuffer } from "./mod-parser.js";
import { createModBrowserController } from "./mod-browser.js";

const BUILTIN_MOD_URL = "./assets/leftys-theme.mod";
const SAMPLE_RATE_AMIGA = 8287;
const TRACK_PAN_4CH = [-0.45, 0.45, 0.35, -0.35];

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
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item) => item && typeof item === "object" && item.id);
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

  return scene?.theme === "noir" ? "la-midnight-rain" : "leftys-lounge";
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
  let delaySendGain = null;
  let noiseBuffer = null;

  let isPlaying = false;
  let selectionMode = "auto"; // "auto" | "builtin-mod" | "custom-mod" | songId
  let synthEngine = (() => {
    try {
      const saved = globalThis.localStorage?.getItem?.("lsl_synth_engine");
      return saved === "amiga" ? "amiga" : "mt32";
    } catch {
      return "mt32";
    }
  })();
  let activeSongData = null;
  let builtinModModule = null;
  let customModModule = null;
  let customModName = "";
  let cachedModBuffers = new Map();

  let timerId = null;
  let nextNoteTime = 0;
  let currentOrderIdx = 0;
  let currentRow = 0;
  let currentBpm = 108;
  let currentSpeed = 6;
  let volumeLevel = 0.38;
  let ducked = false;

  function applyEffectiveVolume() {
    if (masterGain && audioCtx) {
      const targetGain = ducked ? Math.max(0.02, volumeLevel * 0.18) : volumeLevel;
      masterGain.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.04);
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
  playBtn.textContent = "Play 80s Music";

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
  engineLabel.textContent = "Synth";
  const engineSelect = document.createElement("select");
  engineSelect.id = "tracker-engine-select";
  engineSelect.name = "synthEngine";
  engineSelect.className = "tracker-select";
  const mt32Opt = document.createElement("option");
  mt32Opt.value = "mt32";
  mt32Opt.textContent = "MT-32 / 90s LA";
  const amigaOpt = document.createElement("option");
  amigaOpt.value = "amiga";
  amigaOpt.textContent = "Amiga 8-bit";
  engineSelect.append(mt32Opt, amigaOpt);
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
      masterGain = audioCtx.createGain();
      masterGain.gain.value = ducked ? Math.max(0.02, volumeLevel * 0.18) : volumeLevel;
      compressor.connect(masterGain);
      masterGain.connect(audioCtx.destination);
      noiseBuffer = makeNoiseBuffer(audioCtx, 0.45);

      if (typeof audioCtx.createDelay === "function") {
        delaySendGain = audioCtx.createGain();
        delaySendGain.gain.value = 0.22;
        const delayNode = audioCtx.createDelay(0.6);
        delayNode.delayTime.value = 0.24;
        const feedback = audioCtx.createGain();
        feedback.gain.value = 0.28;
        const dampFilter = audioCtx.createBiquadFilter();
        dampFilter.type = "lowpass";
        dampFilter.frequency.value = 2100;
        delaySendGain.connect(delayNode);
        delayNode.connect(dampFilter);
        dampFilter.connect(feedback);
        feedback.connect(delayNode);
        dampFilter.connect(compressor);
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

  function connectWithPan(node, ch, totalChannels = 4) {
    if (!audioCtx || !compressor) {
      return;
    }
    if (typeof audioCtx.createStereoPanner === "function") {
      const panner = audioCtx.createStereoPanner();
      panner.pan.value = getPanForChannel(ch, totalChannels);
      node.connect(panner);
      panner.connect(compressor);
    } else {
      node.connect(compressor);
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
      osc.frequency.setValueAtTime(145, time);
      osc.frequency.exponentialRampToValueAtTime(42, time + 0.14);
      gain.gain.setValueAtTime(0.45, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
      osc.connect(gain);
      connectWithPan(gain, 3, 4);
      osc.start(time);
      osc.stop(time + 0.17);
      return;
    }
    if (type === "S") {
      const src = audioCtx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 1800;
      filter.Q.value = 0.8;
      const gain = audioCtx.createGain();
      gain.gain.setValueAtTime(0.28, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
      src.connect(filter);
      filter.connect(gain);
      connectWithPan(gain, 3, 4);
      src.start(time);
      src.stop(time + 0.17);

      const body = audioCtx.createOscillator();
      const bodyGain = audioCtx.createGain();
      body.type = "triangle";
      body.frequency.setValueAtTime(190, time);
      body.frequency.exponentialRampToValueAtTime(95, time + 0.08);
      bodyGain.gain.setValueAtTime(0.22, time);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
      body.connect(bodyGain);
      connectWithPan(bodyGain, 3, 4);
      body.start(time);
      body.stop(time + 0.1);
      return;
    }

    // Closed / Open Hi-Hat
    const open = type === "OH";
    const dur = open ? Math.min(0.28, rowDuration * 1.6) : 0.055;
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;
    const hp = audioCtx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 6500;
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(open ? 0.14 : 0.09, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(hp);
    hp.connect(gain);
    connectWithPan(gain, 3, 4);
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

    if (channelIdx === 3) {
      if (cell.sample === 4) {
        triggerSynthDrum("K", time, rowDuration);
      } else if (cell.sample === 5) {
        triggerSynthDrum("S", time, rowDuration);
      } else if (cell.effect === 12) {
        triggerSynthDrum("OH", time, rowDuration);
      } else {
        triggerSynthDrum("H", time, rowDuration);
      }
      return;
    }

    const osc = audioCtx.createOscillator();
    const filter = audioCtx.createBiquadFilter();
    const gain = audioCtx.createGain();

    let dur = rowDuration * 1.45;
    let peak = 0.16;

    if (channelIdx === 0) {
      osc.type =
        synthEngine === "mt32"
          ? preset === "lounge" || preset === "velvet"
            ? "triangle"
            : "sawtooth"
          : preset === "lounge" || preset === "velvet"
            ? "triangle"
            : "square";
      filter.type = "lowpass";
      if (synthEngine === "mt32") {
        filter.Q.value = 2.6;
        filter.frequency.setValueAtTime(520, time);
        filter.frequency.linearRampToValueAtTime(preset === "noir-mt32" ? 2900 : 3400, time + 0.045);
        filter.frequency.exponentialRampToValueAtTime(1100, time + rowDuration * 1.75);
      } else {
        filter.frequency.value = preset === "velvet" ? 1800 : 2800;
      }
      dur = synthEngine === "mt32" ? rowDuration * 2.15 : rowDuration * 1.85;
      peak = preset === "velvet" || preset === "noir-mt32" ? 0.19 : 0.14;
    } else if (channelIdx === 1) {
      osc.type =
        synthEngine === "mt32"
          ? "sawtooth"
          : preset === "space" || preset === "rolodex"
            ? "square"
            : "sawtooth";
      filter.type = "lowpass";
      if (synthEngine === "mt32") {
        filter.Q.value = 1.4;
        filter.frequency.setValueAtTime(750, time);
        filter.frequency.exponentialRampToValueAtTime(1950, time + rowDuration * 0.5);
      } else {
        filter.frequency.value = 1650;
      }
      dur = synthEngine === "mt32" ? rowDuration * 1.5 : rowDuration * 0.92;
      peak = synthEngine === "mt32" ? 0.095 : 0.085;
    } else {
      osc.type = preset === "lounge" ? "triangle" : "sawtooth";
      filter.type = "lowpass";
      filter.frequency.value = synthEngine === "mt32" ? 680 : preset === "lounge" ? 720 : 960;
      dur = rowDuration * 0.95;
      peak = 0.23;
    }

    osc.frequency.setValueAtTime(baseHz, time);

    let detuneOsc = null;
    if (synthEngine === "mt32" && (channelIdx === 0 || channelIdx === 1)) {
      detuneOsc = audioCtx.createOscillator();
      detuneOsc.type = channelIdx === 0 ? "triangle" : "sawtooth";
      detuneOsc.frequency.setValueAtTime(baseHz * (channelIdx === 0 ? 1.0045 : 0.9955), time);
      detuneOsc.connect(filter);
    }

    // Classic 0xy arpeggio support on synth channels
    if (cell.effect === 0 && cell.param > 0) {
      const semi1 = (cell.param >> 4) & 0x0f;
      const semi2 = cell.param & 0x0f;
      const t1 = time + rowDuration * 0.33;
      const t2 = time + rowDuration * 0.66;
      if (semi1 > 0) {
        osc.frequency.setValueAtTime(baseHz * Math.pow(2, semi1 / 12), t1);
        detuneOsc?.frequency.setValueAtTime(baseHz * Math.pow(2, semi1 / 12) * 1.004, t1);
      }
      if (semi2 > 0) {
        osc.frequency.setValueAtTime(baseHz * Math.pow(2, semi2 / 12), t2);
        detuneOsc?.frequency.setValueAtTime(baseHz * Math.pow(2, semi2 / 12) * 0.996, t2);
      }
    }

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(peak, time + (synthEngine === "mt32" ? 0.022 : 0.012));
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(filter);
    filter.connect(gain);
    connectWithPan(gain, channelIdx, 4);
    if (synthEngine === "mt32" && delaySendGain && channelIdx < 2) {
      gain.connect(delaySendGain);
    }

    osc.start(time);
    osc.stop(time + dur + 0.02);
    if (detuneOsc) {
      detuneOsc.start(time);
      detuneOsc.stop(time + dur + 0.02);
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
    if (chState?.source) {
      try {
        chState.source.stop(time);
      } catch {
        // Ignore already stopped buffer source
      }
      chState.source = null;
    }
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

      // Tone trigger (skip retrigger on effect 3xx unless no active voice)
      if (cell.period > 0 && (cell.effect !== 0x03 || !chState.source)) {
        stopModChannel(chState, time);
        chState.period = cell.period;
        const audioBuf = ensureModSampleAudioBuffer(mod, chState.sampleIdx);
        if (audioBuf) {
          const smp = mod.samples[chState.sampleIdx - 1];
          const src = audioCtx.createBufferSource();
          src.buffer = audioBuf;
          const playbackRate =
            periodToFrequency(cell.period, chState.finetune) / SAMPLE_RATE_AMIGA;
          src.playbackRate.setValueAtTime(Math.max(0.05, Math.min(16, playbackRate)), time);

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
          gain.gain.setValueAtTime(gainVal, time);

          // Simple Paula effect envelopes (1xx/2xx pitch, 0xy arpeggio, Axy vol slide)
          if (cell.effect === 0x00 && cell.param > 0) {
            const s1 = (cell.param >> 4) & 0x0f;
            const s2 = cell.param & 0x0f;
            if (s1 > 0) {
              src.playbackRate.setValueAtTime(
                playbackRate * Math.pow(2, s1 / 12),
                time + rowDuration * 0.33,
              );
            }
            if (s2 > 0) {
              src.playbackRate.setValueAtTime(
                playbackRate * Math.pow(2, s2 / 12),
                time + rowDuration * 0.66,
              );
            }
          } else if (cell.effect === 0x01 && cell.param > 0) {
            const targetPeriod = Math.max(113, cell.period - cell.param * 2);
            const targetRate =
              periodToFrequency(targetPeriod, chState.finetune) / SAMPLE_RATE_AMIGA;
            src.playbackRate.linearRampToValueAtTime(targetRate, time + rowDuration);
          } else if (cell.effect === 0x02 && cell.param > 0) {
            const targetPeriod = Math.min(856, cell.period + cell.param * 2);
            const targetRate =
              periodToFrequency(targetPeriod, chState.finetune) / SAMPLE_RATE_AMIGA;
            src.playbackRate.linearRampToValueAtTime(targetRate, time + rowDuration);
          } else if (cell.effect === 0x0a && cell.param > 0) {
            const up = (cell.param >> 4) & 0x0f;
            const down = cell.param & 0x0f;
            const nextVol = Math.max(0, Math.min(64, chState.volume + (up - down) * 2));
            gain.gain.linearRampToValueAtTime((nextVol / 64) * 0.28, time + rowDuration);
            chState.volume = nextVol;
          }

          src.connect(gain);
          connectWithPan(gain, ch, mod.channels);
          src.start(time);
          if (!src.loop) {
            const maxDur = Math.max(0.05, audioBuf.duration / playbackRate + 0.05);
            src.stop(time + maxDur);
          }
          chState.source = src;
          chState.gain = gain;
        }
      } else if (cell.effect === 0x0c && chState.gain) {
        chState.gain.gain.setValueAtTime((chState.volume / 64) * 0.28, time);
      } else if (cell.effect === 0x03 && cell.period > 0 && chState.source) {
        const targetRate =
          periodToFrequency(cell.period, chState.finetune) / SAMPLE_RATE_AMIGA;
        chState.source.playbackRate.linearRampToValueAtTime(targetRate, time + rowDuration);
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
      if (activeMod()) {
        const mod = activeMod();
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
            activeSongData.synthPreset || "lounge",
          );
        }
        updateStatusReadout(
          activeSongData.title || "80s Synth",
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
    if (selectionMode === "builtin-mod" && builtinModModule) {
      return builtinModModule;
    }
    return null;
  }

  async function loadBuiltinMod() {
    if (builtinModModule) {
      return builtinModModule;
    }
    const resp = await fetch(BUILTIN_MOD_URL);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} loading ${BUILTIN_MOD_URL}`);
    }
    const buf = await resp.arrayBuffer();
    builtinModModule = parseModBuffer(buf);
    return builtinModModule;
  }

  function getTrackLabel() {
    return activeMod()?.title || activeSongData?.title || "80s Tracker";
  }

  function emitAudioState() {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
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

  async function resolveTrackData(modeValue) {
    if (modeValue === "custom-mod" && customModModule) {
      currentOrderIdx = 0;
      currentRow = 0;
      currentBpm = 108;
      currentSpeed = 6;
      emitAudioState();
      return;
    }
    if (modeValue === "builtin-mod") {
      const mod = await loadBuiltinMod();
      currentOrderIdx = 0;
      currentRow = 0;
      currentBpm = 108;
      currentSpeed = 6;
      updateStatusReadout(mod.title, mod.channels, 0, 0);
      emitAudioState();
      return;
    }

    const mod = await ensureJsEntry();

    let songId = modeValue;
    if (modeValue === "auto") {
      songId = resolveAutoSongId(mod, app);
    }

    if (typeof mod?.getSoundtrack === "function") {
      activeSongData = mod.getSoundtrack(songId);
    }
    if (activeSongData) {
      currentBpm = activeSongData.bpm || 108;
      currentSpeed = activeSongData.speed || 6;
      currentRow = 0;
      currentOrderIdx = 0;
      updateStatusReadout(activeSongData.title || songId, 4, 0, 0);
    }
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
    playBtn.textContent = "Play 80s Music";
    updateStatusReadout(getTrackLabel(), activeMod()?.channels || 4, 0, 0);
    emitAudioState();
  }

  async function populateTrackSelector() {
    const mod = await ensureJsEntry();
    const songs =
      typeof mod?.listSoundtracks === "function"
        ? normalizeSoundtrackList(mod.listSoundtracks())
        : [];
    const options = [];

    const autoOpt = document.createElement("option");
    autoOpt.value = "auto";
    autoOpt.textContent = "Auto (Follow Room)";
    options.push(autoOpt);

    const modOpt = document.createElement("option");
    modOpt.value = "builtin-mod";
    modOpt.textContent = ".MOD: leftys-theme.mod";
    options.push(modOpt);

    for (const s of songs) {
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = `80s Synth: ${s.title}`;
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
    synthEngine = engineSelect.value === "amiga" ? "amiga" : "mt32";
    try {
      globalThis.localStorage?.setItem?.("lsl_synth_engine", synthEngine);
    } catch {
      // Ignore storage error
    }
    if (typeof app?.announce === "function") {
      app.announce(`Synth engine set to ${synthEngine === "mt32" ? "MT-32 / 90s LA" : "Amiga 8-bit"}.`);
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
    await resolveTrackData("auto");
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
