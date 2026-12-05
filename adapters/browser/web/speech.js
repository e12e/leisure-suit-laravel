/**
 * Accessible Audio I/O & Voice Interface for Leisure Suit Laravel:
 * - Screen-reader-friendly TTS Read Aloud with configurable rate & Stop Speaking
 * - Describe Scene summary for blind / low-vision players
 * - Web Audio synthesized earcons (audio cues for navigation, success, refusal)
 * - Automatic background tracker ducking while speaking or listening
 * - Web Speech API Push-to-Talk + Mobile Unlock Mic + localhost Whisper/AI bridge
 * - Global keyboard shortcuts: Alt+R (Read Aloud), Alt+D (Describe),
 *   Alt+V (Voice Input), Alt+C (Audio Cues), Escape (Stop Speaking)
 */

const LOCAL_AI_INTENT_URL = "http://127.0.0.1:8080/api/intent";
const LOCAL_AI_VOICE_URL = "http://127.0.0.1:8080/api/voice";
const SPEECH_RATE_KEY = "lsl_speech_rate";
const SPEECH_TTS_KEY = "lsl_read_aloud";
const SPEECH_EARCONS_KEY = "lsl_audio_cues";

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

function readPref(storage, key, fallback = null) {
  try {
    const val = storage?.getItem?.(key);
    return val === null || val === undefined ? fallback : val;
  } catch {
    return fallback;
  }
}

function writePref(storage, key, val) {
  try {
    storage?.setItem?.(key, String(val));
  } catch {
    // Ignore storage restriction
  }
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

export function buildSceneDescriptionText(app) {
  const scene = typeof app?.getScene === "function" ? app.getScene() : null;
  if (!scene || !scene.room) {
    return "Scene not loaded yet.";
  }
  const room = scene.room;
  const things = Array.isArray(scene.things) ? scene.things : [];
  const inventory = Array.isArray(scene.inventory) ? scene.inventory : [];
  const exits = room.exits && typeof room.exits === "object" ? Object.keys(room.exits) : [];
  const auth = Boolean(scene.flags?.authenticated);

  const parts = [
    `${room.name || room.id} (route ${room.route || "/"}).`,
    room.description ? `${room.description}` : "",
    exits.length ? `Exits: ${exits.join(", ")}.` : "No exits listed.",
    things.length
      ? `Visible objects (${things.length}): ${things.map((t) => t.name || t.id).join(", ")}.`
      : "No objects visible in this room.",
    inventory.length
      ? `Inventory: ${inventory.map((t) => t.name || t.id).join(", ")}.`
      : "Inventory is empty.",
    `Authentication status: ${auth ? "authenticated" : "not authenticated"}.`,
  ];
  return parts.filter(Boolean).join(" ");
}

export function initSpeechControls(app, options = {}) {
  const doc = options.doc || (typeof document !== "undefined" ? document : null);
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  const navigatorObj = options.navigatorObj || (typeof navigator !== "undefined" ? navigator : null);
  const storage = options.storage || windowObj?.localStorage || null;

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
  const hasMediaRecorder = typeof windowObj?.MediaRecorder === "function" && hasGetUserMedia;

  let listening = false;
  let ttsEnabled = Boolean(synth && readPref(storage, SPEECH_TTS_KEY, "false") === "true");
  let earconsEnabled = readPref(storage, SPEECH_EARCONS_KEY, "true") !== "false";
  let speechRate = Number(readPref(storage, SPEECH_RATE_KEY, "1")) || 1;
  if (![0.85, 1, 1.25, 1.5].includes(speechRate)) {
    speechRate = 1;
  }
  let bridgeEnabled = false;
  let activeRecognition = null;
  let activeRecorder = null;
  let micPermissionState = "unknown";
  let cueAudioCtx = null;

  const webSpeechMicCanRun = Boolean(RecognitionCtor && isSecureContext);
  const micCanRun = Boolean(webSpeechMicCanRun || (hasMediaRecorder && isSecureContext));

  function setBgmDucking(active) {
    try {
      app?.getTrackerController?.()?.setDucking?.(Boolean(active));
    } catch {
      // Optional tracker integration
    }
  }

  function playEarcon(kind = "ok") {
    if (!earconsEnabled) {
      return;
    }
    const Ctor = windowObj?.AudioContext || windowObj?.webkitAudioContext;
    if (!Ctor) {
      return;
    }
    try {
      if (!cueAudioCtx) {
        cueAudioCtx = new Ctor();
      }
      if (cueAudioCtx.state === "suspended") {
        cueAudioCtx.resume?.().catch(() => null);
      }
      const now = cueAudioCtx.currentTime;
      const notes =
        kind === "error"
          ? [220, 165]
          : kind === "nav"
            ? [440, 554.37, 659.25]
            : [523.25, 659.25];
      notes.forEach((freq, idx) => {
        const osc = cueAudioCtx.createOscillator();
        const gain = cueAudioCtx.createGain();
        osc.type = kind === "error" ? "sawtooth" : "triangle";
        osc.frequency.setValueAtTime(freq, now + idx * 0.055);
        gain.gain.setValueAtTime(0.08, now + idx * 0.055);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.11);
        osc.connect(gain);
        gain.connect(cueAudioCtx.destination);
        osc.start(now + idx * 0.055);
        osc.stop(now + idx * 0.055 + 0.12);
      });
    } catch {
      // Ignore Web Audio cue errors
    }
  }

  function speakText(text) {
    const clean = String(text || "").trim();
    if (!clean) {
      return false;
    }
    const UtteranceCtor = windowObj?.SpeechSynthesisUtterance;
    if (!synth || typeof UtteranceCtor === "undefined") {
      app?.announce?.(clean);
      return false;
    }
    synth.cancel();
    const utterance = new UtteranceCtor(clean);
    utterance.lang = "en-US";
    utterance.rate = speechRate;
    setBgmDucking(true);
    utterance.onend = () => setBgmDucking(false);
    utterance.onerror = () => setBgmDucking(false);
    synth.speak(utterance);
    return true;
  }

  function speakResponseMessages(response) {
    if (!response) {
      return;
    }
    const messages = Array.isArray(response.messages)
      ? response.messages.map((item) => String(item).trim()).filter(Boolean)
      : [];
    if (messages.length === 0) {
      return;
    }
    speakText(messages.join(" "));
  }

  function stopSpeaking() {
    if (synth) {
      synth.cancel();
    }
    setBgmDucking(listening);
    setStatus("Speech stopped");
  }

  const pttBtn = doc.createElement("button");
  pttBtn.type = "button";
  pttBtn.id = "voice-ptt-btn";
  pttBtn.className = "action-btn speech-btn";
  pttBtn.setAttribute("aria-pressed", "false");
  pttBtn.title = "Voice command input (Alt+V)";
  pttBtn.textContent = micCanRun
    ? "Push to Talk"
    : !isSecureContext
      ? "Mic Needs HTTPS"
      : "Mic Unavailable";
  if (!micCanRun) {
    pttBtn.disabled = true;
    pttBtn.title = !isSecureContext
      ? "Microphone requires HTTPS (or localhost)."
      : "Speech recognition is not available in this browser.";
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
  ttsBtn.setAttribute("aria-pressed", String(ttsEnabled));
  ttsBtn.title = "Toggle automatic read-aloud of game responses (Alt+R)";
  ttsBtn.textContent = !synth
    ? "TTS Unavailable"
    : ttsEnabled
      ? "Read Aloud: On"
      : "Read Aloud: Off";
  if (!synth) {
    ttsBtn.disabled = true;
    ttsBtn.title = "Web Speech synthesis is not available in this browser.";
  }

  const stopBtn = doc.createElement("button");
  stopBtn.type = "button";
  stopBtn.id = "voice-stop-btn";
  stopBtn.className = "action-btn speech-btn";
  stopBtn.title = "Stop speaking immediately (Escape)";
  stopBtn.textContent = "Stop Speech";

  const describeBtn = doc.createElement("button");
  describeBtn.type = "button";
  describeBtn.id = "voice-describe-btn";
  describeBtn.className = "action-btn speech-btn";
  describeBtn.title = "Describe current room, exits, objects, and inventory (Alt+D)";
  describeBtn.textContent = "Describe Scene";

  const rateWrap = doc.createElement("span");
  rateWrap.className = "speech-rate-wrap";
  const rateLabel = doc.createElement("label");
  rateLabel.htmlFor = "voice-rate-select";
  rateLabel.textContent = "Rate";
  const rateSelect = doc.createElement("select");
  rateSelect.id = "voice-rate-select";
  rateSelect.className = "speech-rate-select";
  for (const val of ["0.85", "1", "1.25", "1.5"]) {
    const opt = doc.createElement("option");
    opt.value = val;
    opt.textContent = `${val === "1" ? "1.0" : val}x`;
    if (Number(val) === speechRate) {
      opt.selected = true;
    }
    rateSelect.append(opt);
  }
  rateSelect.value = String(speechRate);
  rateWrap.append(rateLabel, rateSelect);

  const earconsBtn = doc.createElement("button");
  earconsBtn.type = "button";
  earconsBtn.id = "voice-earcons-btn";
  earconsBtn.className = "action-btn speech-btn";
  earconsBtn.setAttribute("aria-pressed", String(earconsEnabled));
  earconsBtn.title = "Toggle subtle Web Audio cues for navigation, success, and errors (Alt+C)";
  earconsBtn.textContent = earconsEnabled ? "Audio Cues: On" : "Audio Cues: Off";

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
    : webSpeechMicCanRun
      ? "Audio & Voice ready (Alt+D describe, Alt+R read)"
      : hasMediaRecorder
        ? "Audio cues & local Whisper mic ready"
        : "Screen-reader & audio cues ready (Alt+D describe)";

  slot.replaceChildren(
    describeBtn,
    ttsBtn,
    stopBtn,
    rateWrap,
    pttBtn,
    unlockBtn,
    earconsBtn,
    bridgeBtn,
    statusSpan,
  );

  function setStatus(text) {
    statusSpan.textContent = text;
  }

  function updatePttButton(isListening) {
    listening = isListening;
    pttBtn.setAttribute("aria-pressed", String(isListening));
    setBgmDucking(isListening);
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

  async function runMediaRecorderFallback() {
    if (!hasMediaRecorder) {
      return;
    }
    if (listening && activeRecorder) {
      activeRecorder.stop();
      updatePttButton(false);
      setStatus("Uploading voice clip to local Whisper...");
      return;
    }
    try {
      const stream = await mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      const recorder = new windowObj.MediaRecorder(stream);
      activeRecorder = recorder;
      updatePttButton(true);
      setStatus("Recording voice for local Whisper (tap again to send)...");

      recorder.ondataavailable = (ev) => {
        if (ev?.data?.size > 0) {
          chunks.push(ev.data);
        }
      };
      recorder.onstop = async () => {
        activeRecorder = null;
        updatePttButton(false);
        stream.getTracks().forEach((t) => t?.stop?.());
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
          const fd = new FormData();
          fd.append("audio", blob, "voice.webm");
          const transport = typeof app?.getTransport === "function" ? app.getTransport() : null;
          const endpoint = transport?.mode === "server" ? "./api/voice" : LOCAL_AI_VOICE_URL;
          const resp = await fetch(endpoint, { method: "POST", body: fd });
          const data = await resp.json().catch(() => null);
          if (data?.transcript) {
            await handleSpokenTranscript(data.transcript);
          } else if (data?.messages && typeof app?.renderScene === "function") {
            app.renderScene(data);
          } else {
            setStatus("Local Whisper endpoint did not return a transcript.");
          }
        } catch {
          setStatus("Local Whisper endpoint (127.0.0.1:8080/api/voice) unreachable.");
        }
      };
      recorder.start();
    } catch (err) {
      updatePttButton(false);
      const classified = classifyMicError(err?.name || "not-allowed", {
        isSecureContext,
        inAppBrowser,
        micPermissionState,
        hasGetUserMedia,
      });
      unlockBtn.hidden = !classified.showUnlock;
      setStatus(classified.message);
    }
  }

  pttBtn.addEventListener("click", () => {
    if (!micCanRun) {
      return;
    }
    if (!webSpeechMicCanRun && hasMediaRecorder) {
      void runMediaRecorderFallback();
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

  function toggleTts() {
    if (!synth) {
      return;
    }
    ttsEnabled = !ttsEnabled;
    writePref(storage, SPEECH_TTS_KEY, String(ttsEnabled));
    ttsBtn.setAttribute("aria-pressed", String(ttsEnabled));
    ttsBtn.textContent = ttsEnabled ? "Read Aloud: On" : "Read Aloud: Off";
    if (!ttsEnabled) {
      stopSpeaking();
      setStatus("Read aloud off");
      return;
    }
    setStatus("Read aloud on");
    const last = typeof app?.getLastResponse === "function" ? app.getLastResponse() : null;
    if (last) {
      speakResponseMessages(last);
    }
  }

  function describeScene() {
    const summary = buildSceneDescriptionText(app);
    setStatus("Described current scene");
    app?.announce?.(summary);
    if (synth) {
      speakText(summary);
    }
    return summary;
  }

  function toggleEarcons() {
    earconsEnabled = !earconsEnabled;
    writePref(storage, SPEECH_EARCONS_KEY, String(earconsEnabled));
    earconsBtn.setAttribute("aria-pressed", String(earconsEnabled));
    earconsBtn.textContent = earconsEnabled ? "Audio Cues: On" : "Audio Cues: Off";
    setStatus(earconsEnabled ? "Audio cues on" : "Audio cues off");
    if (earconsEnabled) {
      playEarcon("ok");
    }
  }

  ttsBtn.addEventListener("click", toggleTts);
  stopBtn.addEventListener("click", stopSpeaking);
  describeBtn.addEventListener("click", describeScene);
  earconsBtn.addEventListener("click", toggleEarcons);

  rateSelect.addEventListener("change", () => {
    const val = Number(rateSelect.value) || 1;
    speechRate = val;
    writePref(storage, SPEECH_RATE_KEY, String(val));
    setStatus(`Speech rate ${val}x`);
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
      const label = String(event?.detail?.label || "");
      const res = event?.detail?.response;
      if (!label.startsWith("[INIT")) {
        const hasMoveDiff = Array.isArray(res?.diffs) && res.diffs.some((d) => d?.type === "enter");
        if (res && res.ok === false) {
          playEarcon("error");
        } else if (hasMoveDiff) {
          playEarcon("nav");
        } else if (res) {
          playEarcon("ok");
        }
      }
      if (!ttsEnabled || !synth || label.startsWith("[INIT")) {
        return;
      }
      speakResponseMessages(res);
    });

    windowObj.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        stopSpeaking();
        return;
      }
      if (!event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      const tag = String(event.target?.tagName || "").toUpperCase();
      const editingText =
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        (tag === "INPUT" &&
          !["button", "submit", "checkbox", "radio"].includes(
            String(event.target?.type || "").toLowerCase(),
          ));
      if (editingText) {
        return;
      }
      const k = String(event.key || "").toLowerCase();
      if (k === "r") {
        event.preventDefault();
        toggleTts();
      } else if (k === "d") {
        event.preventDefault();
        describeScene();
      } else if (k === "v" && micCanRun) {
        event.preventDefault();
        pttBtn.click();
      } else if (k === "c") {
        event.preventDefault();
        toggleEarcons();
      }
    });
  }

  return {
    isTtsEnabled: () => ttsEnabled,
    isEarconsEnabled: () => earconsEnabled,
    isBridgeEnabled: () => bridgeEnabled,
    getSpeechRate: () => speechRate,
    getMicPermissionState: () => micPermissionState,
    describeScene,
    stopSpeaking,
    playEarcon,
    handleSpokenTranscript,
  };
}
