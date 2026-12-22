/**
 * External CSP-safe accessibility audio script for published /u/:handle/:slug pages.
 * Uses optional Tier 0 human voiceover overrides + bundled on-device mesm-tts (Heart v3, Apache-2.0).
 * Zero dependency on browser Web Speech synthesis, server TTS, or edge TTS APIs.
 */
(() => {
  const VOICE_STORAGE_KEY = "lsl_speech_voice";
  const MESM_DEFAULT_VOICE = "v3";
  const MESM_UNSUPPORTED_STATUS =
    "On-device neural TTS requires WebAssembly SIMD in this browser.";

  const scriptSrc =
    typeof document !== "undefined" ? document.currentScript?.src || "" : "";
  const scriptBase =
    scriptSrc ||
    (typeof window !== "undefined" && window.location?.href
      ? window.location.href
      : "http://localhost/");

  const statusEl =
    typeof document !== "undefined" ? document.getElementById("pub-audio-status") : null;
  const rateEl =
    typeof document !== "undefined" ? document.getElementById("pub-rate-select") : null;
  const voiceEl =
    typeof document !== "undefined" ? document.getElementById("pub-voice-select") : null;
  const readBtn =
    typeof document !== "undefined" ? document.getElementById("pub-read-btn") : null;
  const stopBtn =
    typeof document !== "undefined" ? document.getElementById("pub-stop-btn") : null;
  const describeBtn =
    typeof document !== "undefined" ? document.getElementById("pub-describe-btn") : null;
  const voiceBtn =
    typeof document !== "undefined" ? document.getElementById("pub-voice-btn") : null;
  const Rec =
    typeof window !== "undefined"
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  const savedRate =
    typeof localStorage !== "undefined" ? localStorage.getItem("lsl_speech_rate") : null;
  if (savedRate && rateEl) rateEl.value = savedRate;
  rateEl?.addEventListener("change", () => {
    try {
      localStorage.setItem("lsl_speech_rate", rateEl.value);
    } catch {
      // Ignore storage errors
    }
  });

  function sanitizeForSpeech(raw) {
    let text = String(raw || "");
    text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1");
    text = text.replace(/`([^`]*)`/g, "$1");
    text = text.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2");
    text = text.replace(/\[\[([^\]]+)\]\]/g, (_m, slug) => String(slug).replace(/[-_]+/g, " "));
    text = text.replace(/!\[([^\]]*)\]\((?:\((?:[^()\n]|\([^()\n]*\))*\)|[^()\n])+\)/g, "$1");
    text = text.replace(/\[([^\]]+)\]\((?:\((?:[^()\n]|\([^()\n]*\))*\)|[^()\n])+\)/g, "$1");
    text = text.replace(/\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s+\/[^\s)]*/g, "");
    text = text.replace(/\bHTTP\s+\d{3}\b[:\-]?/gi, "");
    text = text.replace(/^\s*#{1,6}\s+(.+)$/gm, "$1.");
    text = text.replace(/^\s*>\s?/gm, "");
    text = text.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "");
    text = text.replace(/(\*\*|__|\*|_|~~)/g, "");
    text = text.replace(/"([A-Za-z0-9_-]+)"\s*:/g, "$1:");
    text = text.replace(/[{}\[\]]/g, " ");
    return text.replace(/\s+/g, " ").trim();
  }

  function chunkTextBySentence(text, maxLen = 240) {
    const clean = String(text || "").trim();
    if (!clean) return [];
    const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
    const chunks = [];
    let current = "";
    const pushPart = (part) => {
      if (part.length <= maxLen) {
        if (!current) {
          current = part;
        } else if (current.length + 1 + part.length <= maxLen) {
          current = `${current} ${part}`;
        } else {
          chunks.push(current);
          current = part;
        }
        return;
      }
      if (current) {
        chunks.push(current);
        current = "";
      }
      const words = part.split(/\s+/).filter(Boolean);
      for (const word of words) {
        if (word.length > maxLen) {
          if (current) {
            chunks.push(current);
            current = "";
          }
          for (let i = 0; i < word.length; i += maxLen) {
            chunks.push(word.slice(i, i + maxLen));
          }
        } else if (!current) {
          current = word;
        } else if (current.length + 1 + word.length <= maxLen) {
          current = `${current} ${word}`;
        } else {
          chunks.push(current);
          current = word;
        }
      }
    };
    for (const s of sentences) {
      pushPart(s);
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function normalizeSpeechText(raw) {
    return sanitizeForSpeech(raw).replace(/\s+/g, " ").trim();
  }

  function normalizeSpeakerId(speaker) {
    const clean = String(speaker || "narrator")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return clean || "narrator";
  }

  let selectedVoiceKey = MESM_DEFAULT_VOICE;
  try {
    selectedVoiceKey =
      (typeof localStorage !== "undefined" && localStorage.getItem(VOICE_STORAGE_KEY)) ||
      MESM_DEFAULT_VOICE;
  } catch {
    selectedVoiceKey = MESM_DEFAULT_VOICE;
  }

  let engineModulePromise = null;
  function loadTtsEngine(override = null) {
    if (override) return Promise.resolve(override);
    if (!engineModulePromise) {
      const url = new URL("./tts-engine.js", scriptBase).href;
      engineModulePromise = import(url);
    }
    return engineModulePromise;
  }

  function populateVoices(catalog = null) {
    if (!voiceEl) return;
    const list =
      Array.isArray(catalog) && catalog.length > 0
        ? catalog
        : [{ id: MESM_DEFAULT_VOICE, label: "Heart v3 (Built-in Offline)" }];
    voiceEl.replaceChildren();
    for (const v of list) {
      const opt = document.createElement("option");
      opt.value = v.id;
      opt.textContent = v.label;
      voiceEl.append(opt);
    }
    const matched = list.find((v) => v.id === selectedVoiceKey);
    const target = matched ? matched.id : list[0].id;
    selectedVoiceKey = target;
    voiceEl.value = target;
    for (const opt of voiceEl.options) {
      if (opt.value === target) opt.selected = true;
    }
  }

  populateVoices();
  if (voiceEl) {
    loadTtsEngine()
      .then((mod) => {
        if (typeof mod?.getVoiceCatalog === "function") {
          populateVoices(mod.getVoiceCatalog());
        }
      })
      .catch(() => {
        // Keep built-in Heart v3 option
      });
  }

  voiceEl?.addEventListener("change", () => {
    selectedVoiceKey = voiceEl.value || MESM_DEFAULT_VOICE;
    try {
      localStorage.setItem(VOICE_STORAGE_KEY, selectedVoiceKey);
    } catch {
      // Ignore storage errors
    }
  });

  let speakToken = 0;
  let activeAudioStop = null;
  let activeEngine = null;

  function setStatus(text) {
    if (statusEl) {
      statusEl.textContent = text;
    } else if (typeof document !== "undefined") {
      const alt = document.getElementById?.("speech-status");
      if (alt) alt.textContent = text;
    }
  }

  const pubSharedAudioStateByCtor = new WeakMap();
  const SILENT_WAV_DATA_URI =
    "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

  function getPubSharedAudioState(windowObj = null) {
    const AudioCtor =
      windowObj?.Audio || (typeof globalThis.Audio === "function" ? globalThis.Audio : null);
    if (typeof AudioCtor !== "function") return null;
    let state = pubSharedAudioStateByCtor.get(AudioCtor);
    if (!state) {
      state = { AudioCtor, element: null, unlocked: false, activeToken: 0 };
      pubSharedAudioStateByCtor.set(AudioCtor, state);
    }
    return state;
  }

  function unlockPubSharedAudio(windowObj = null) {
    const state = getPubSharedAudioState(windowObj);
    if (!state || state.unlocked) return false;
    try {
      if (!state.element) state.element = new state.AudioCtor();
      const el = state.element;
      if (!el || typeof el.play !== "function") return false;
      el.muted = true;
      el.src = SILENT_WAV_DATA_URI;
      state.unlocked = true;
      const ret = el.play();
      if (ret && typeof ret.then === "function") {
        ret
          .then(() => {
            if (state.activeToken === 0) {
              try {
                el.pause?.();
                el.muted = false;
              } catch {
                // Ignore
              }
            }
          })
          .catch(() => {
            state.unlocked = false;
            try {
              el.muted = false;
            } catch {
              // Ignore
            }
          });
      } else {
        el.muted = false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async function playAudioSource(
    source,
    { rate = 1, mimeType = "audio/mpeg", windowObj = null, isCancelled = null, onRegisterStop = null } = {},
  ) {
    const AudioCtor = windowObj?.Audio || globalThis.Audio;
    if (typeof AudioCtor !== "function") return false;
    const urlApi = windowObj?.URL || globalThis.URL;
    let objectUrl = "";
    let srcUrl = "";
    if (typeof source === "string") {
      srcUrl = source;
    } else if (urlApi && typeof urlApi.createObjectURL === "function") {
      const blob =
        typeof Blob !== "undefined" && !(source instanceof Blob)
          ? new Blob([source], { type: mimeType || "audio/mpeg" })
          : source;
      objectUrl = urlApi.createObjectURL(blob);
      srcUrl = objectUrl;
    } else {
      return false;
    }

    return new Promise((resolve) => {
      let settled = false;
      const shared = getPubSharedAudioState(windowObj);
      let audio;
      let playToken = 0;
      if (shared && shared.AudioCtor === AudioCtor) {
        if (!shared.element) shared.element = new AudioCtor();
        audio = shared.element;
        shared.activeToken += 1;
        playToken = shared.activeToken;
        try {
          audio.pause?.();
          audio.muted = false;
          audio.src = srcUrl;
        } catch {
          audio = new AudioCtor(srcUrl);
        }
      } else {
        audio = new AudioCtor(srcUrl);
      }
      if ("playbackRate" in audio) audio.playbackRate = Number(rate) || 1;
      const cleanup = () => {
        if (shared && playToken && shared.activeToken === playToken) {
          shared.activeToken = 0;
        }
        if (objectUrl && urlApi && typeof urlApi.revokeObjectURL === "function") {
          try {
            urlApi.revokeObjectURL(objectUrl);
          } catch {
            // Ignore
          }
          objectUrl = "";
        }
      };
      const stop = () => {
        try {
          audio.pause?.();
          if ("currentTime" in audio) audio.currentTime = 0;
        } catch {
          // Ignore
        }
        audio.onended = null;
        audio.onerror = null;
        cleanup();
        if (!settled) {
          settled = true;
          resolve(true);
        }
      };
      onRegisterStop?.(stop);
      if (isCancelled?.()) {
        stop();
        return;
      }
      audio.onended = () => {
        if (shared && playToken && shared.activeToken !== playToken) return;
        audio.onended = null;
        audio.onerror = null;
        cleanup();
        if (!settled) {
          settled = true;
          resolve(true);
        }
      };
      audio.onerror = () => {
        if (shared && playToken && shared.activeToken !== playToken) return;
        audio.onended = null;
        audio.onerror = null;
        cleanup();
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };
      try {
        const p = audio.play?.();
        if (p && typeof p.then === "function") {
          p.catch(() => {
            if (shared && playToken && shared.activeToken !== playToken) return;
            audio.onended = null;
            audio.onerror = null;
            cleanup();
            if (!settled) {
              settled = true;
              resolve(false);
            }
          });
        }
      } catch {
        audio.onended = null;
        audio.onerror = null;
        cleanup();
        if (!settled) {
          settled = true;
          resolve(false);
        }
      }
    });
  }

  async function resolveAndPlaySpeechAudio(text, options = {}) {
    const cleanText = normalizeSpeechText(text);
    if (!cleanText) {
      return { ok: false, tier: 0, reason: "empty", speaker: "narrator", text: "" };
    }
    const speaker = normalizeSpeakerId(options.speaker || "narrator");
    const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
    const statusCb = typeof options.onStatus === "function" ? options.onStatus : setStatus;
    const rate = Number(options.rate || rateEl?.value || 1) || 1;

    const playSource = async (src, meta = {}) => {
      if (typeof options.playAudio === "function") {
        const ok = await options.playAudio(src, { ...meta, speaker, rate });
        return ok !== false;
      }
      return playAudioSource(src, {
        rate,
        mimeType: meta.mimeType || "audio/mpeg",
        windowObj,
        isCancelled: options.isCancelled,
        onRegisterStop: options.onRegisterStop,
      });
    };

    // Tier 0: Optional human-recorded voiceover override
    if (typeof options.readHumanVoiceover === "function") {
      const human = await options.readHumanVoiceover(cleanText, speaker, options);
      if (human && (human.blob || human.bytes || human.remoteUrl)) {
        const mimeType = human.mimeType || "audio/webm";
        const src = human.blob || human.bytes || human.remoteUrl;
        statusCb("Human voiceover");
        const played = await playSource(src, { tier: 0, mimeType, source: "human-voiceover" });
        if (played) {
          return { ok: true, tier: 0, source: "human-voiceover", speaker, text: cleanText, mimeType };
        }
      }
    }

    // Tier 1: On-device mesm-tts WASM synthesis
    let engine;
    try {
      engine = await loadTtsEngine(options.ttsEngine || null);
      activeEngine = engine;
    } catch (err) {
      statusCb(MESM_UNSUPPORTED_STATUS);
      return {
        ok: false,
        tier: 1,
        reason: "engine-load-failed",
        source: "mesm-tts",
        error: err?.message || String(err),
      };
    }

    const simdOk =
      typeof options.isWasmSimdSupported === "function"
        ? Boolean(options.isWasmSimdSupported())
        : typeof engine?.isWasmSimdSupported === "function"
          ? Boolean(engine.isWasmSimdSupported())
          : false;
    if (!simdOk) {
      statusCb(MESM_UNSUPPORTED_STATUS);
      return { ok: false, tier: 1, reason: "wasm-simd-unsupported", source: "mesm-tts" };
    }

    const res = await engine.speakWithMesmTts(cleanText, {
      speaker,
      selectedVoiceKey: options.selectedVoiceKey || selectedVoiceKey || MESM_DEFAULT_VOICE,
      rate,
      windowObj,
      ttsBaseUrl: options.ttsBaseUrl || new URL("./assets/tts/", scriptBase).href,
      useWorker: options.useWorker,
      cacheStorage: options.cacheStorage,
      isWasmSimdSupported: () => simdOk,
      synthesizeSpeech: options.synthesizeSpeech,
      playAudio: typeof options.playAudio === "function" ? options.playAudio : null,
      playWavBlob: (wavBytes, meta) =>
        playAudioSource(wavBytes, {
          rate: meta?.rate || 1,
          mimeType: meta?.mimeType || "audio/wav",
          windowObj,
          isCancelled: options.isCancelled,
          onRegisterStop: options.onRegisterStop,
        }),
      isCancelled: options.isCancelled,
      onRegisterStop: options.onRegisterStop,
      onStatus: statusCb,
    });
    return { ...res, tier: 1, speaker, text: cleanText };
  }

  function stopActiveAudio() {
    try {
      activeEngine?.stopActiveSynthesis?.();
    } catch {
      // Ignore
    }
    if (typeof activeAudioStop === "function") {
      try {
        activeAudioStop();
      } catch {
        // Ignore stop errors
      }
      activeAudioStop = null;
    }
  }

  function speak(text) {
    const clean = sanitizeForSpeech(text);
    if (!clean) return;
    speakToken += 1;
    const token = speakToken;
    stopActiveAudio();
    void resolveAndPlaySpeechAudio(text, {
      isCancelled: () => token !== speakToken,
      onRegisterStop: (fn) => {
        activeAudioStop = fn;
      },
      onStatus: setStatus,
    });
  }

  const pubAudioApi = {
    MESM_DEFAULT_VOICE,
    MESM_UNSUPPORTED_STATUS,
    sanitizeForSpeech,
    normalizeSpeechText,
    normalizeSpeakerId,
    chunkTextBySentence,
    resolveAndPlaySpeechAudio,
  };
  if (typeof globalThis !== "undefined") {
    globalThis.__lslPubAudio = pubAudioApi;
  }
  if (typeof window !== "undefined") {
    window.__lslPubAudio = pubAudioApi;
  }

  function buildSummary() {
    const h1 =
      typeof document !== "undefined"
        ? document.querySelector?.("h1")?.textContent || "Published site"
        : "Published site";
    const cards =
      typeof document !== "undefined"
        ? Array.from(document.querySelectorAll?.("#pub-records-grid article.card h3") || []).map(
            (el) => el.textContent,
          )
        : [];
    return `${h1}. ${cards.length} published records${cards.length ? `: ${cards.join(", ")}` : "."}`;
  }

  readBtn?.addEventListener("click", () => {
    unlockPubSharedAudio(window);
    const mainText = document.getElementById("site-main")?.innerText || buildSummary();
    speak(mainText.slice(0, 4000));
  });
  stopBtn?.addEventListener("click", () => {
    speakToken += 1;
    stopActiveAudio();
    setStatus("Speech stopped");
  });
  describeBtn?.addEventListener("click", () => {
    unlockPubSharedAudio(window);
    speak(buildSummary());
  });
  voiceBtn?.addEventListener("click", () => {
    if (!Rec) {
      setStatus("Web Speech recognition is not available in this browser.");
      return;
    }
    const r = new Rec();
    r.lang = "en-US";
    setStatus("Listening...");
    r.onresult = (ev) => {
      const cmd = String(ev.results?.[0]?.[0]?.transcript || "")
        .trim()
        .toLowerCase();
      if (cmd.includes("stop")) {
        speakToken += 1;
        stopActiveAudio();
        return;
      }
      if (cmd.includes("describe") || cmd.includes("summary")) {
        speak(buildSummary());
        return;
      }
      if (cmd.includes("read")) {
        speak(document.getElementById("site-main")?.innerText || buildSummary());
        return;
      }
      const matches = Array.from(
        document.querySelectorAll("#pub-records-grid article.card"),
      ).filter((c) => c.innerText.toLowerCase().includes(cmd));
      speak(
        matches.length
          ? `Found ${matches.length} matching records: ${matches.map((m) => m.querySelector("h3")?.textContent).join(", ")}`
          : `No records matching ${cmd}`,
      );
    };
    r.onerror = (ev) => {
      setStatus(`Voice error: ${ev?.error || "unknown"}`);
    };
    try {
      r.start();
    } catch {
      setStatus("Could not start voice input.");
    }
  });
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        speakToken += 1;
        stopActiveAudio();
        return;
      }
      if (ev.altKey && ev.key.toLowerCase() === "d") {
        ev.preventDefault();
        describeBtn?.click();
      }
      if (ev.altKey && ev.key.toLowerCase() === "r") {
        ev.preventDefault();
        readBtn?.click();
      }
    });

    if (
      typeof navigator !== "undefined" &&
      navigator.serviceWorker?.register &&
      window.location?.protocol !== "file:"
    ) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => null);
    }

    const installBtn =
      typeof document !== "undefined" ? document.getElementById?.("pub-install-btn") : null;
    let deferredPrompt = null;
    window.addEventListener("beforeinstallprompt", (ev) => {
      ev.preventDefault();
      deferredPrompt = ev;
      if (installBtn) {
        installBtn.hidden = false;
      }
    });
    installBtn?.addEventListener("click", async () => {
      if (!deferredPrompt) return;
      try {
        await deferredPrompt.prompt();
        await deferredPrompt.userChoice;
      } catch {
        // Ignore prompt cancellation
      }
      deferredPrompt = null;
      installBtn.hidden = true;
    });
  }
})();
