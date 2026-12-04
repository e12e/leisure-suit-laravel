/**
 * Optional browser voice interface and localhost AI intent bridge
 * for Lefty's CRUD Bar.
 */

const LOCAL_AI_INTENT_URL = "http://127.0.0.1:8080/api/intent";

function createTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

function resolveRecognitionConstructor() {
  if (typeof window === "undefined") {
    return null;
  }
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function resolveSpeechSynthesis() {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return null;
  }
  return window.speechSynthesis || null;
}

function speakResponseMessages(synth, response) {
  if (!synth || !response || typeof SpeechSynthesisUtterance === "undefined") {
    return;
  }
  const messages = Array.isArray(response.messages)
    ? response.messages.map((item) => String(item).trim()).filter(Boolean)
    : [];
  if (messages.length === 0) {
    return;
  }
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(messages.join(" "));
  utterance.lang = "en-US";
  utterance.rate = 1.0;
  synth.speak(utterance);
}

export function initSpeechControls(app) {
  const slot =
    typeof app?.getSpeechSlot === "function"
      ? app.getSpeechSlot()
      : document.getElementById("speech-controls-slot");
  if (!slot) {
    return null;
  }

  const RecognitionCtor = resolveRecognitionConstructor();
  const synth = resolveSpeechSynthesis();

  let listening = false;
  let ttsEnabled = false;
  let bridgeEnabled = false;
  let activeRecognition = null;

  const pttBtn = document.createElement("button");
  pttBtn.type = "button";
  pttBtn.id = "voice-ptt-btn";
  pttBtn.className = "action-btn speech-btn";
  pttBtn.setAttribute("aria-pressed", "false");
  pttBtn.textContent = RecognitionCtor ? "Push to Talk" : "Mic Unavailable";
  if (!RecognitionCtor) {
    pttBtn.disabled = true;
    pttBtn.title = "Web Speech SpeechRecognition is not available in this browser.";
  }

  const ttsBtn = document.createElement("button");
  ttsBtn.type = "button";
  ttsBtn.id = "voice-tts-btn";
  ttsBtn.className = "action-btn speech-btn";
  ttsBtn.setAttribute("aria-pressed", "false");
  ttsBtn.textContent = synth ? "Read Aloud: Off" : "TTS Unavailable";
  if (!synth) {
    ttsBtn.disabled = true;
    ttsBtn.title = "Web Speech synthesis is not available in this browser.";
  }

  const bridgeBtn = document.createElement("button");
  bridgeBtn.type = "button";
  bridgeBtn.id = "voice-bridge-btn";
  bridgeBtn.className = "action-btn speech-btn";
  bridgeBtn.setAttribute("aria-pressed", "false");
  bridgeBtn.textContent = "Local AI Bridge: Off";

  const statusSpan = document.createElement("span");
  statusSpan.id = "speech-status";
  statusSpan.className = "speech-status";
  statusSpan.textContent = RecognitionCtor
    ? "Voice ready"
    : "Voice recognition unavailable";

  slot.replaceChildren(pttBtn, ttsBtn, bridgeBtn, statusSpan);

  function setStatus(text) {
    statusSpan.textContent = text;
  }

  function updatePttButton(isListening) {
    listening = isListening;
    pttBtn.setAttribute("aria-pressed", String(isListening));
    if (RecognitionCtor) {
      pttBtn.textContent = isListening ? "Listening... (Stop)" : "Push to Talk";
    }
  }

  async function tryLocalAiIntent(transcript) {
    const transport = typeof app?.getTransport === "function" ? app.getTransport() : null;
    const endpoint = transport?.mode === "server" ? "./api/intent" : LOCAL_AI_INTENT_URL;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ text: transcript }),
      signal: createTimeoutSignal(3500),
    });
    const data = await resp.json();
    return { status: resp.status, ok: resp.ok, data };
  }

  async function handleSpokenTranscript(transcript) {
    const clean = String(transcript || "").trim();
    if (!clean || !app) {
      return;
    }

    if (!bridgeEnabled) {
      setStatus(`Recognized: "${clean}"`);
      await app.runCommand(clean);
      return;
    }

    setStatus(`Bridging "${clean}" to localhost AI...`);
    try {
      const result = await tryLocalAiIntent(clean);
      const payload = result.data;
      if (payload?.action?.verb && typeof app.runAction === "function") {
        setStatus(`AI bridged "${clean}"`);
        await app.runAction(
          payload.action.verb,
          payload.action.direct ?? null,
          payload.action.indirect ?? null,
          payload.action.payload ?? {},
          `[VOICE AI] ${clean}`,
        );
        return;
      }
      if (payload?.scene && typeof app.renderScene === "function") {
        setStatus(`AI executed "${clean}"`);
        app.renderScene(payload);
        if (typeof app.appendTranscriptEntry === "function") {
          app.appendTranscriptEntry(`[VOICE AI] ${clean}`, payload);
        }
        return;
      }
    } catch {
      setStatus(`Local AI unavailable; parsed "${clean}" locally`);
      await app.runCommand(clean);
      return;
    }

    setStatus(`Parsed "${clean}" locally`);
    await app.runCommand(clean);
  }

  pttBtn.addEventListener("click", () => {
    if (!RecognitionCtor) {
      return;
    }
    if (listening && activeRecognition) {
      activeRecognition.stop();
      updatePttButton(false);
      setStatus("Microphone stopped");
      return;
    }

    const recognition = new RecognitionCtor();
    activeRecognition = recognition;
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    updatePttButton(true);
    setStatus("Listening for voice command...");

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      if (transcript.trim()) {
        handleSpokenTranscript(transcript);
      } else {
        setStatus("No speech transcript detected");
      }
    };

    recognition.onerror = (event) => {
      updatePttButton(false);
      activeRecognition = null;
      const errCode = event?.error ? String(event.error) : "unknown";
      setStatus(`Mic error: ${errCode}`);
    };

    recognition.onend = () => {
      updatePttButton(false);
      activeRecognition = null;
    };

    try {
      recognition.start();
    } catch {
      updatePttButton(false);
      activeRecognition = null;
      setStatus("Could not start microphone");
    }
  });

  ttsBtn.addEventListener("click", () => {
    if (!synth) {
      return;
    }
    ttsEnabled = !ttsEnabled;
    ttsBtn.setAttribute("aria-pressed", String(ttsEnabled));
    ttsBtn.textContent = ttsEnabled ? "Read Aloud: On" : "Read Aloud: Off";
    if (!ttsEnabled) {
      synth.cancel();
      setStatus("Read aloud off");
      return;
    }
    setStatus("Read aloud on");
    const last = typeof app?.getLastResponse === "function" ? app.getLastResponse() : null;
    if (last) {
      speakResponseMessages(synth, last);
    }
  });

  bridgeBtn.addEventListener("click", () => {
    bridgeEnabled = !bridgeEnabled;
    bridgeBtn.setAttribute("aria-pressed", String(bridgeEnabled));
    bridgeBtn.textContent = bridgeEnabled ? "Local AI Bridge: On" : "Local AI Bridge: Off";
    setStatus(
      bridgeEnabled
        ? "Bridge enabled (127.0.0.1:8080/api/intent)"
        : "Bridge disabled (local parser active)",
    );
  });

  window.addEventListener("lsl:turn", (event) => {
    if (!ttsEnabled || !synth) {
      return;
    }
    const label = String(event?.detail?.label || "");
    if (label.startsWith("[INIT")) {
      return;
    }
    speakResponseMessages(synth, event?.detail?.response);
  });

  return {
    isTtsEnabled: () => ttsEnabled,
    isBridgeEnabled: () => bridgeEnabled,
    handleSpokenTranscript,
  };
}
