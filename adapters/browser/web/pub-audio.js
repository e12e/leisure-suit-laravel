/**
 * External CSP-safe Web Speech accessibility script for published /u/:handle/:slug pages.
 */
(() => {
  const VOICE_STORAGE_KEY = "lsl_speech_voice";
  const statusEl = document.getElementById("pub-audio-status");
  const rateEl = document.getElementById("pub-rate-select");
  const voiceEl = document.getElementById("pub-voice-select");
  const readBtn = document.getElementById("pub-read-btn");
  const stopBtn = document.getElementById("pub-stop-btn");
  const describeBtn = document.getElementById("pub-describe-btn");
  const voiceBtn = document.getElementById("pub-voice-btn");
  const synth =
    typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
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

  function rankVoices(voices) {
    if (!Array.isArray(voices)) return [];
    const noveltyRe = /(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|kathy|ralph)/i;
    const neuralRe = /(neural|natural|online|enhanced|siri|google|microsoft)/i;
    return voices
      .filter((v) => v && typeof v.name === "string")
      .map((v, idx) => {
        let score = 0;
        const lang = String(v.lang || "").toLowerCase();
        const name = String(v.name || "");
        if (lang.startsWith("en")) score += 100;
        if (/(natural|neural|online)/i.test(name)) score += 60;
        else if (neuralRe.test(name)) score += 35;
        if (!v.localService) score += 10;
        if (noveltyRe.test(name)) score -= 60;
        if (v.default) score += 5;
        return { v, score, idx };
      })
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((item) => item.v);
  }

  let selectedVoiceKey = "";
  try {
    selectedVoiceKey = typeof localStorage !== "undefined" ? localStorage.getItem(VOICE_STORAGE_KEY) || "" : "";
  } catch {
    selectedVoiceKey = "";
  }

  function getAvailableVoices() {
    if (!synth || typeof synth.getVoices !== "function") return [];
    try {
      return rankVoices(synth.getVoices());
    } catch {
      return [];
    }
  }

  function populateVoices() {
    if (!voiceEl) return;
    const ranked = getAvailableVoices();
    const current = selectedVoiceKey;
    voiceEl.replaceChildren();
    if (ranked.length > 0) {
      for (const v of ranked) {
        const opt = document.createElement("option");
        const key = v.voiceURI || v.name;
        opt.value = key;
        opt.textContent = `${v.name}${v.lang ? ` (${v.lang})` : ""}`;
        voiceEl.append(opt);
      }
      const autoOpt = document.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = "Auto (Best Voice)";
      voiceEl.append(autoOpt);
      const matched = current && ranked.find((v) => (v.voiceURI || v.name) === current);
      const targetKey = matched
        ? matched.voiceURI || matched.name
        : ranked[0].voiceURI || ranked[0].name;
      voiceEl.value = targetKey;
      for (const opt of voiceEl.options) {
        if (opt.value === targetKey) opt.selected = true;
      }
    } else {
      const autoOpt = document.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = "Auto (System)";
      autoOpt.selected = true;
      voiceEl.append(autoOpt);
      voiceEl.value = "";
    }
  }

  populateVoices();
  if (synth && typeof synth.addEventListener === "function") {
    synth.addEventListener("voiceschanged", populateVoices);
  } else if (synth && "onvoiceschanged" in synth) {
    synth.onvoiceschanged = populateVoices;
  }

  voiceEl?.addEventListener("change", () => {
    selectedVoiceKey = voiceEl.value || "";
    try {
      localStorage.setItem(VOICE_STORAGE_KEY, selectedVoiceKey);
    } catch {
      // Ignore storage errors
    }
  });

  let speakToken = 0;

  function speak(text) {
    const clean = sanitizeForSpeech(text);
    if (!clean) return;
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
      if (statusEl) statusEl.textContent = clean;
      return;
    }
    const chunks = chunkTextBySentence(clean, 240);
    if (chunks.length === 0) return;
    speakToken += 1;
    const token = speakToken;
    synth.cancel();
    const ranked = getAvailableVoices();
    const chosenVoice =
      (selectedVoiceKey && ranked.find((v) => (v.voiceURI || v.name) === selectedVoiceKey)) ||
      ranked[0] ||
      null;
    const rate = Number(rateEl?.value || 1) || 1;
    if (statusEl) statusEl.textContent = "Speaking...";

    let idx = 0;
    const speakNext = () => {
      if (token !== speakToken) return;
      if (idx >= chunks.length) {
        if (statusEl) statusEl.textContent = "Audio ready";
        return;
      }
      const u = new SpeechSynthesisUtterance(chunks[idx]);
      idx += 1;
      u.rate = rate;
      if (chosenVoice) {
        u.voice = chosenVoice;
        if (chosenVoice.lang) u.lang = chosenVoice.lang;
      } else {
        u.lang = "en-US";
      }
      u.onend = () => speakNext();
      u.onerror = () => {
        if (token === speakToken && statusEl) statusEl.textContent = "Audio ready";
      };
      synth.speak(u);
    };
    speakNext();
  }

  function buildSummary() {
    const h1 = document.querySelector("h1")?.textContent || "Published site";
    const cards = Array.from(document.querySelectorAll("#pub-records-grid article.card h3")).map(
      (el) => el.textContent,
    );
    return `${h1}. ${cards.length} published records${cards.length ? `: ${cards.join(", ")}` : "."}`;
  }

  readBtn?.addEventListener("click", () => {
    const mainText = document.getElementById("site-main")?.innerText || buildSummary();
    speak(mainText.slice(0, 4000));
  });
  stopBtn?.addEventListener("click", () => {
    speakToken += 1;
    synth?.cancel();
    if (statusEl) statusEl.textContent = "Speech stopped";
  });
  describeBtn?.addEventListener("click", () => speak(buildSummary()));
  voiceBtn?.addEventListener("click", () => {
    if (!Rec) {
      if (statusEl) statusEl.textContent = "Web Speech recognition is not available in this browser.";
      return;
    }
    const r = new Rec();
    r.lang = "en-US";
    if (statusEl) statusEl.textContent = "Listening...";
    r.onresult = (ev) => {
      const cmd = String(ev.results?.[0]?.[0]?.transcript || "")
        .trim()
        .toLowerCase();
      if (cmd.includes("stop")) {
        synth?.cancel();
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
      if (statusEl) statusEl.textContent = `Voice error: ${ev?.error || "unknown"}`;
    };
    try {
      r.start();
    } catch {
      if (statusEl) statusEl.textContent = "Could not start voice input.";
    }
  });
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      synth?.cancel();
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

  if (typeof navigator !== "undefined" && navigator.serviceWorker?.register && window.location?.protocol !== "file:") {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => null);
  }

  const installBtn = document.getElementById("pub-install-btn");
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
})();
