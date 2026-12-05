/**
 * External CSP-safe Web Speech accessibility script for published /u/:handle/:slug pages.
 */
(() => {
  const statusEl = document.getElementById("pub-audio-status");
  const rateEl = document.getElementById("pub-rate-select");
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

  function speak(text) {
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
      if (statusEl) statusEl.textContent = text;
      return;
    }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = Number(rateEl?.value || 1) || 1;
    if (statusEl) statusEl.textContent = "Speaking...";
    u.onend = () => {
      if (statusEl) statusEl.textContent = "Audio ready";
    };
    synth.speak(u);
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
