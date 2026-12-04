/**
 * Optional browser voice interface and localhost AI intent bridge
 * for Lefty's CRUD Bar.
 */

const LOCAL_AI_INTENT_URL = "http://127.0.0.1:8080/api/intent";
const IN_APP_BROWSER_RE =
  /(?:\bwv\)|FBAN|FBAV|Instagram|Line\/|Discord|MicroMessenger|Telegram)/i;

export function isLikelyInAppBrowser(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
) {
  if (typeof userAgent !== "string" || !userAgent) {
    return false;
  }
  return IN_APP_BROWSER_RE.test(userAgent);
}

/**
 * Map a Web Speech API error code and runtime environment into an actionable
 * mobile/desktop diagnostic message and indicate whether Unlock Mic can help.
 */
export function classifyMicError(errCode, context = {}) {
  const code = String(errCode || "unknown").trim().toLowerCase();
  const isSecureContext = context.isSecureContext !== false;
  const inAppBrowser = Boolean(context.inAppBrowser);
  const micPermissionState = String(context.micPermissionState || "unknown").toLowerCase();
  const hasGetUserMedia = Boolean(context.hasGetUserMedia);

  if (!isSecureContext) {
    return {
      code,
      message: "Mic denied: voice input requires HTTPS (or localhost).",
      showUnlock: false,
    };
  }

  if (inAppBrowser && (code === "not-allowed" || code === "service-not-allowed")) {
    return {
      code,
      message:
        "Mic denied in in-app browser. Open this link in Chrome or Safari and allow Microphone.",
      showUnlock: false,
    };
  }

  if (code === "service-not-allowed") {
    return {
      code,
      message:
        "Mic blocked by OS speech service (on iOS, enable Settings > Keyboard > Dictation and use Safari).",
      showUnlock: hasGetUserMedia && micPermissionState !== "denied" && micPermissionState !== "granted",
    };
  }

  if (code === "not-allowed" || code === "permission-denied") {
    if (micPermissionState === "denied") {
      return {
        code,
        message:
          "Mic blocked in browser settings. Allow Microphone for this site in your browser settings.",
        showUnlock: false,
      };
    }
    return {
      code,
      message: hasGetUserMedia
        ? "Mic access denied. Tap Unlock Mic or allow Microphone in browser site settings."
        : "Mic access denied. Allow Microphone for this site in your browser settings.",
      showUnlock: hasGetUserMedia,
    };
  }

  if (code === "audio-capture") {
    return {
      code,
      message: "No microphone detected or mic is busy in another app.",
      showUnlock: hasGetUserMedia && micPermissionState !== "granted",
    };
  }

  if (code === "no-speech") {
    return {
      code,
      message: "No speech detected — tap Push to Talk and speak clearly.",
      showUnlock: false,
    };
  }

  return {
    code,
    message: `Mic error: ${code}`,
    showUnlock: false,
  };
}

function createTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

function resolveRecognitionConstructor(windowObj) {
  if (!windowObj) {
    return null;
  }
  return windowObj.SpeechRecognition || windowObj.webkitSpeechRecognition || null;
}

function resolveSpeechSynthesis(windowObj) {
  if (!windowObj || !("speechSynthesis" in windowObj)) {
    return null;
  }
  return windowObj.speechSynthesis || null;
}

function speakResponseMessages(synth, windowObj, response) {
  const UtteranceCtor = windowObj?.SpeechSynthesisUtterance;
  if (!synth || !response || typeof UtteranceCtor === "undefined") {
    return;
  }
  const messages = Array.isArray(response.messages)
    ? response.messages.map((item) => String(item).trim()).filter(Boolean)
    : [];
  if (messages.length === 0) {
    return;
  }
  synth.cancel();
  const utterance = new UtteranceCtor(messages.join(" "));
  utterance.lang = "en-US";
  utterance.rate = 1.0;
  synth.speak(utterance);
}

export function initSpeechControls(app, options = {}) {
  const doc = options.doc || (typeof document !== "undefined" ? document : null);
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const navigatorObj = options.navigatorObj || (typeof navigator !== "undefined" ? navigator : null);

  const slot =
    options.slotEl ||
    (typeof app?.getSpeechSlot === "function"
      ? app.getSpeechSlot()
      : doc?.getElementById?.("speech-controls-slot") || null);
  if (!slot || !doc) {
    return null;
  }

  const RecognitionCtor =
    options.RecognitionCtor !== undefined
      ? options.RecognitionCtor
      : resolveRecognitionConstructor(windowObj);
  const synth =
    options.synth !== undefined ? options.synth : resolveSpeechSynthesis(windowObj);
  const isSecureContext = windowObj?.isSecureContext !== false;
  const userAgent =
    typeof options.userAgent === "string"
      ? options.userAgent
      : navigatorObj?.userAgent || "";
  const inAppBrowser = isLikelyInAppBrowser(userAgent);
  const mediaDevices = navigatorObj?.mediaDevices || null;
  const hasGetUserMedia = typeof mediaDevices?.getUserMedia === "function";

  let listening = false;
  let ttsEnabled = false;
  let bridgeEnabled = false;
  let activeRecognition = null;
  let micPermissionState = "unknown";

  const micCanRun = Boolean(RecognitionCtor && isSecureContext);

  const pttBtn = doc.createElement("button");
  pttBtn.type = "button";
  pttBtn.id = "voice-ptt-btn";
  pttBtn.className = "action-btn speech-btn";
  pttBtn.setAttribute("aria-pressed", "false");
  pttBtn.textContent = micCanRun
    ? "Push to Talk"
    : !isSecureContext
      ? "Mic Needs HTTPS"
      : "Mic Unavailable";
  if (!micCanRun) {
    pttBtn.disabled = true;
    pttBtn.title = !isSecureContext
      ? "Microphone requires HTTPS (or localhost)."
      : "Web Speech SpeechRecognition is not available in this browser.";
  }

  const unlockBtn = doc.createElement("button");
  unlockBtn.type = "button";
  unlockBtn.id = "voice-mic-unlock-btn";
  unlockBtn.className = "action-btn speech-btn";
  unlockBtn.textContent = "Unlock Mic";
  unlockBtn.hidden = true;

  const ttsBtn = doc.createElement("button");
  ttsBtn.type = "button";
  ttsBtn.id = "voice-tts-btn";
  ttsBtn.className = "action-btn speech-btn";
  ttsBtn.setAttribute("aria-pressed", "false");
  ttsBtn.textContent = synth ? "Read Aloud: Off" : "TTS Unavailable";
  if (!synth) {
    ttsBtn.disabled = true;
    ttsBtn.title = "Web Speech synthesis is not available in this browser.";
  }

  const bridgeBtn = doc.createElement("button");
  bridgeBtn.type = "button";
  bridgeBtn.id = "voice-bridge-btn";
  bridgeBtn.className = "action-btn speech-btn";
  bridgeBtn.setAttribute("aria-pressed", "false");
  bridgeBtn.textContent = "Local AI Bridge: Off";

  const statusSpan = doc.createElement("span");
  statusSpan.id = "speech-status";
  statusSpan.className = "speech-status";
  statusSpan.textContent = !isSecureContext
    ? "Microphone requires HTTPS (or localhost)."
    : RecognitionCtor
      ? "Voice ready"
      : "Voice recognition unavailable";

  slot.replaceChildren(pttBtn, unlockBtn, ttsBtn, bridgeBtn, statusSpan);

  function setStatus(text) {
    statusSpan.textContent = text;
  }

  function updatePttButton(isListening) {
    listening = isListening;
    pttBtn.setAttribute("aria-pressed", String(isListening));
    if (micCanRun) {
      pttBtn.textContent = isListening ? "Listening... (Stop)" : "Push to Talk";
    }
  }

  if (micCanRun && typeof navigatorObj?.permissions?.query === "function") {
    try {
      Promise.resolve(navigatorObj.permissions.query({ name: "microphone" }))
        .then((permStatus) => {
          if (permStatus && typeof permStatus.state === "string") {
            micPermissionState = permStatus.state;
            if (micPermissionState === "denied") {
              setStatus(
                "Mic blocked in browser settings. Allow Microphone for this site.",
              );
              unlockBtn.hidden = true;
            }
          }
          if (typeof permStatus?.addEventListener === "function") {
            permStatus.addEventListener("change", () => {
              micPermissionState = permStatus.state;
              if (micPermissionState === "granted") {
                unlockBtn.hidden = true;
                setStatus("Microphone allowed — tap Push to Talk");
              }
            });
          }
        })
        .catch(() => {
          // Safari and some mobile browsers throw on { name: "microphone" }
        });
    } catch {
      // Ignore synchronous Permissions API refusal
    }
  }

  unlockBtn.addEventListener("click", async () => {
    if (!hasGetUserMedia) {
      setStatus("Allow Microphone access in your browser site settings.");
      unlockBtn.hidden = true;
      return;
    }
    try {
      const stream = await mediaDevices.getUserMedia({ audio: true });
      if (stream && typeof stream.getTracks === "function") {
        for (const track of stream.getTracks()) {
          track?.stop?.();
        }
      }
      micPermissionState = "granted";
      unlockBtn.hidden = true;
      setStatus("Microphone unlocked — tap Push to Talk");
    } catch (err) {
      const errName = err?.name || "";
      if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
        micPermissionState = "denied";
      }
      unlockBtn.hidden = false;
      setStatus(
        inAppBrowser
          ? "Mic denied in in-app browser. Open this link in Chrome or Safari and allow Microphone."
          : "Mic permission still denied. Check browser site settings for Microphone access.",
      );
    }
  });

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
    if (!micCanRun) {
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
      unlockBtn.hidden = true;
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
      const classified = classifyMicError(event?.error, {
        isSecureContext,
        inAppBrowser,
        micPermissionState,
        hasGetUserMedia,
      });
      unlockBtn.hidden = !classified.showUnlock;
      setStatus(classified.message);
    };

    recognition.onend = () => {
      updatePttButton(false);
      activeRecognition = null;
    };

    // Invoke synchronously inside click handler to preserve iOS Safari user activation
    try {
      recognition.start();
    } catch {
      updatePttButton(false);
      activeRecognition = null;
      setStatus(
        inAppBrowser
          ? "Could not start microphone in in-app browser. Open in Chrome or Safari."
          : "Could not start microphone",
      );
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
      speakResponseMessages(synth, windowObj, last);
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

  if (typeof windowObj?.addEventListener === "function") {
    windowObj.addEventListener("lsl:turn", (event) => {
      if (!ttsEnabled || !synth) {
        return;
      }
      const label = String(event?.detail?.label || "");
      if (label.startsWith("[INIT")) {
        return;
      }
      speakResponseMessages(synth, windowObj, event?.detail?.response);
    });
  }

  return {
    isTtsEnabled: () => ttsEnabled,
    isBridgeEnabled: () => bridgeEnabled,
    getMicPermissionState: () => micPermissionState,
    handleSpokenTranscript,
  };
}
