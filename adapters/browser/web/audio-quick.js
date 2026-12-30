/**
 * Quick Audio Controls (audio-quick.js):
 * - Inline monochrome toolbar over the Game stage (#stage-audio-toolbar)
 * - Cross-mode header Read Aloud / Music toggles on desktop Web & Build modes
 * - Top-layer anchored Audio popover (#header-audio-popover) for all viewports
 * - Roving-tabindex fallback when native focusgroup is unavailable
 * - Anchor-positioning & popover fallbacks for non-Chromium browsers
 */

function isElementOpenPopover(el) {
  if (!el) return false;
  try {
    if (typeof el.matches === "function" && el.matches(":popover-open")) {
      return true;
    }
  } catch {
    // Ignore unsupported :popover-open selector in older browsers
  }
  return Boolean(el.classList?.contains?.("is-open"));
}

function positionPopoverFallback(trigger, popover, windowObj) {
  if (!trigger || !popover || !windowObj) return;
  const triggerRect = trigger.getBoundingClientRect?.();
  const popRect = popover.getBoundingClientRect?.();
  if (!triggerRect || !popRect || popRect.width <= 0 || popRect.height <= 0) return;

  const innerW = Number(windowObj.innerWidth) || 390;
  const innerH = Number(windowObj.innerHeight) || 844;
  const gap = 6;
  const openBelow = triggerRect.bottom + gap + popRect.height <= innerH - 8;
  const top = openBelow
    ? triggerRect.bottom + gap
    : Math.max(8, triggerRect.top - gap - popRect.height);
  const rawLeft = triggerRect.right - popRect.width;
  const left = Math.max(8, Math.min(rawLeft, Math.max(8, innerW - popRect.width - 8)));

  popover.style.top = `${Math.round(top)}px`;
  popover.style.left = `${Math.round(left)}px`;
}

export function installToolbarRovingFocus(bar, windowObj = typeof window !== "undefined" ? window : null) {
  if (!bar || typeof bar.querySelectorAll !== "function" || typeof bar.addEventListener !== "function") {
    return () => {};
  }
  const hasNativeFocusGroup =
    typeof windowObj?.HTMLElement === "function" &&
    "focusGroup" in windowObj.HTMLElement.prototype;
  if (hasNativeFocusGroup) {
    return () => {};
  }

  const getItems = () =>
    Array.from(bar.querySelectorAll("button")).filter((b) => !b.hidden);
  const initialItems = getItems();
  initialItems.forEach((b, idx) => {
    b.tabIndex = idx === 0 ? 0 : -1;
  });

  const onFocusIn = (event) => {
    const items = getItems();
    if (!items.includes(event.target)) return;
    items.forEach((b) => {
      b.tabIndex = b === event.target ? 0 : -1;
    });
  };

  const onKeyDown = (event) => {
    const items = getItems();
    if (items.length === 0) return;
    const key = event?.key;
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(key)) {
      return;
    }

    let rtl = false;
    try {
      const getStyle = windowObj?.getComputedStyle || globalThis.getComputedStyle;
      if (typeof getStyle === "function") {
        rtl = getStyle(bar)?.direction === "rtl";
      }
    } catch {
      rtl = false;
    }

    const activeEl = bar.ownerDocument?.activeElement;
    const curIndex = Math.max(0, items.indexOf(activeEl));
    let nextIndex = curIndex;

    if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = items.length - 1;
    } else if (key === "ArrowRight") {
      nextIndex = (curIndex + (rtl ? -1 : 1) + items.length) % items.length;
    } else if (key === "ArrowLeft") {
      nextIndex = (curIndex + (rtl ? 1 : -1) + items.length) % items.length;
    }

    event.preventDefault?.();
    items.forEach((b, idx) => {
      b.tabIndex = idx === nextIndex ? 0 : -1;
    });
    items[nextIndex]?.focus?.();
  };

  bar.addEventListener("focusin", onFocusIn);
  bar.addEventListener("keydown", onKeyDown);
  return () => {
    bar.removeEventListener?.("focusin", onFocusIn);
    bar.removeEventListener?.("keydown", onKeyDown);
  };
}

export function initQuickAudioControls(app, options = {}) {
  const doc = options.doc || (typeof document !== "undefined" ? document : null);
  const windowObj = options.windowObj || (typeof window !== "undefined" ? window : null);
  if (!doc) {
    return null;
  }

  const stageToolbar = doc.getElementById("stage-audio-toolbar");
  const headerToolbar = doc.getElementById("header-audio-quick");
  const stageMusicBtn = doc.getElementById("stage-music-toggle-btn");
  const stageTtsBtn = doc.getElementById("stage-tts-toggle-btn");
  const stageEarconsBtn = doc.getElementById("stage-earcons-toggle-btn");
  const stageSettingsBtn = doc.getElementById("stage-audio-settings-btn");

  const headerTtsBtn = doc.getElementById("header-tts-toggle-btn");
  const headerMusicBtn = doc.getElementById("header-music-toggle-btn");
  const headerAudioBtn = doc.getElementById("header-audio-btn");

  const popover = doc.getElementById("header-audio-popover");
  const popoverSummary = doc.getElementById("popover-audio-summary");
  const popoverMusicBtn = doc.getElementById("popover-music-toggle-btn");
  const popoverTtsBtn = doc.getElementById("popover-tts-toggle-btn");
  const popoverEarconsBtn = doc.getElementById("popover-earcons-toggle-btn");
  const popoverReadNowBtn = doc.getElementById("popover-read-now-btn");
  const popoverRecordVoiceBtn = doc.getElementById("popover-record-voice-btn");
  const popoverStopSpeechBtn = doc.getElementById("popover-stop-speech-btn");
  const popoverSettingsBtn = doc.getElementById("popover-audio-settings-btn");
  const voiceoverPackSelect = doc.getElementById("voiceover-pack-select");

  const musicButtons = [stageMusicBtn, headerMusicBtn, popoverMusicBtn].filter(Boolean);
  const ttsButtons = [stageTtsBtn, headerTtsBtn, popoverTtsBtn].filter(Boolean);
  const earconButtons = [stageEarconsBtn, popoverEarconsBtn].filter(Boolean);

  const initialSpeech = app?.getSpeechController?.();
  const initialTracker = app?.getTrackerController?.();

  const state = {
    musicPlaying: Boolean(initialTracker?.isPlaying?.()),
    ttsEnabled: Boolean(initialSpeech?.isTtsEnabled?.()),
    ttsAvailable:
      typeof initialSpeech?.isTtsAvailable === "function"
        ? Boolean(initialSpeech.isTtsAvailable())
        : true,
    earconsEnabled:
      typeof initialSpeech?.isEarconsEnabled === "function"
        ? Boolean(initialSpeech.isEarconsEnabled())
        : true,
    trackLabel: initialTracker?.getTrackLabel?.() || "80s Tracker",
    voiceoverPacks: [],
    activeVoiceoverPackId: app?.getVoiceoverPack?.()?.id || "builtin:heart-v3",
  };

  function syncVoiceoverPacks(packs = [], activePackId = state.activeVoiceoverPackId) {
    state.voiceoverPacks = Array.isArray(packs) ? packs : [];
    state.activeVoiceoverPackId = String(activePackId || "builtin:heart-v3");
    if (!voiceoverPackSelect) return;

    const builtinOpt = doc.createElement("option");
    builtinOpt.value = "builtin:heart-v3";
    builtinOpt.textContent = "Built-in Heart v3 (On-Device)";
    const optionEls = [builtinOpt];

    for (const pack of state.voiceoverPacks) {
      if (!pack || !pack.id) continue;
      const opt = doc.createElement("option");
      opt.value = String(pack.id);
      const author = pack.authorHandle || pack.author_handle || "community";
      const locale = pack.locale ? ` [${pack.locale}]` : "";
      opt.textContent = `${pack.title || pack.id} (@${author})${locale}`;
      optionEls.push(opt);
    }

    if (typeof voiceoverPackSelect.replaceChildren === "function") {
      voiceoverPackSelect.replaceChildren(...optionEls);
    } else {
      voiceoverPackSelect.textContent = "";
      for (const el of optionEls) {
        voiceoverPackSelect.appendChild?.(el);
      }
    }
    voiceoverPackSelect.value = optionEls.some((o) => o.value === state.activeVoiceoverPackId)
      ? state.activeVoiceoverPackId
      : "builtin:heart-v3";
  }

  function closeAudioPopover() {
    if (!popover) return;
    if (typeof popover.hidePopover === "function" && isElementOpenPopover(popover)) {
      try {
        popover.hidePopover();
      } catch {
        // Ignore if not currently in top layer
      }
    }
    popover.classList?.remove?.("is-open");
    headerAudioBtn?.setAttribute?.("aria-expanded", "false");
  }

  function syncDom() {
    for (const btn of musicButtons) {
      btn.setAttribute("aria-pressed", String(state.musicPlaying));
    }

    const effectiveTtsOn = Boolean(state.ttsEnabled && state.ttsAvailable);
    for (const btn of ttsButtons) {
      btn.setAttribute("aria-pressed", String(effectiveTtsOn));
      if (!state.ttsAvailable) {
        btn.setAttribute("aria-disabled", "true");
      } else {
        btn.removeAttribute("aria-disabled");
      }
    }

    if (popoverReadNowBtn) {
      if (!state.ttsAvailable) {
        popoverReadNowBtn.setAttribute("aria-disabled", "true");
      } else {
        popoverReadNowBtn.removeAttribute("aria-disabled");
      }
    }

    for (const btn of earconButtons) {
      btn.setAttribute("aria-pressed", String(state.earconsEnabled));
    }

    if (headerAudioBtn) {
      headerAudioBtn.dataset.audioActive = String(Boolean(state.musicPlaying || effectiveTtsOn));
    }

    if (popoverSummary) {
      if (state.musicPlaying && effectiveTtsOn) {
        popoverSummary.textContent = "Music + Read aloud";
      } else if (state.musicPlaying) {
        popoverSummary.textContent = "Music on";
      } else if (effectiveTtsOn) {
        popoverSummary.textContent = "Read aloud on";
      } else if (!state.earconsEnabled) {
        popoverSummary.textContent = "Muted";
      } else {
        popoverSummary.textContent = "Off";
      }
    }
  }

  function syncState(patch = {}) {
    if (typeof patch.musicPlaying === "boolean") {
      state.musicPlaying = patch.musicPlaying;
    }
    if (typeof patch.ttsEnabled === "boolean") {
      state.ttsEnabled = patch.ttsEnabled;
    }
    if (typeof patch.ttsAvailable === "boolean") {
      state.ttsAvailable = patch.ttsAvailable;
    }
    if (typeof patch.earconsEnabled === "boolean") {
      state.earconsEnabled = patch.earconsEnabled;
    }
    if (typeof patch.trackLabel === "string" && patch.trackLabel.trim()) {
      state.trackLabel = patch.trackLabel.trim();
    }
    syncDom();
  }

  function syncMode(mode) {
    if (!popoverReadNowBtn) return;
    if (mode === "browse") {
      popoverReadNowBtn.textContent = "Read Page";
    } else if (mode === "wizard") {
      popoverReadNowBtn.textContent = "Read Summary";
    } else {
      popoverReadNowBtn.textContent = "Describe Scene";
    }
  }

  for (const btn of musicButtons) {
    btn.addEventListener("click", () => {
      void app?.getTrackerController?.()?.toggle?.();
    });
  }

  for (const btn of ttsButtons) {
    btn.addEventListener("click", () => {
      if (btn.getAttribute("aria-disabled") === "true") {
        return;
      }
      app?.getSpeechController?.()?.toggleTts?.();
    });
  }

  for (const btn of earconButtons) {
    btn.addEventListener("click", () => {
      app?.getSpeechController?.()?.toggleEarcons?.();
    });
  }

  popoverReadNowBtn?.addEventListener("click", () => {
    if (popoverReadNowBtn.getAttribute("aria-disabled") === "true") {
      return;
    }
    app?.getSpeechController?.()?.readActiveContent?.();
  });

  popoverRecordVoiceBtn?.addEventListener("click", () => {
    closeAudioPopover();
    const scene = app?.getScene?.() || {};
    const text = scene?.room?.description || scene?.intro || scene?.title || "";
    const label = scene?.room?.name || scene?.title || "Scene Narration";
    app?.openVoiceoverRecorder?.({
      text,
      speaker: "narrator",
      label,
    });
  });

  popoverStopSpeechBtn?.addEventListener("click", () => {
    app?.getSpeechController?.()?.stopSpeaking?.();
  });

  for (const btn of [stageSettingsBtn, popoverSettingsBtn].filter(Boolean)) {
    btn.addEventListener("click", () => {
      closeAudioPopover();
      app?.openUtilityDialog?.({ focusSection: "audio" });
    });
  }

  if (voiceoverPackSelect) {
    voiceoverPackSelect.addEventListener("change", () => {
      const selectedId = String(voiceoverPackSelect.value || "builtin:heart-v3");
      state.activeVoiceoverPackId = selectedId;
      const packObj =
        selectedId === "builtin:heart-v3"
          ? null
          : state.voiceoverPacks.find((p) => String(p.id) === selectedId) || null;
      app?.setVoiceoverPack?.(packObj || { id: "builtin:heart-v3" });
    });
  }

  const onAudioStateEvent = (event) => {
    if (event?.detail && typeof event.detail === "object") {
      syncState(event.detail);
    }
  };
  windowObj?.addEventListener?.("lsl:audio-state", onAudioStateEvent);

  const onVoiceoverPacksEvent = (event) => {
    if (event?.detail && typeof event.detail === "object") {
      syncVoiceoverPacks(event.detail.packs, event.detail.activePackId);
    }
  };
  windowObj?.addEventListener?.("lsl:voiceover-packs", onVoiceoverPacksEvent);

  const hasAnchorPos = Boolean(windowObj?.CSS?.supports?.("position-area", "block-end"));
  const hasNativePopover = Boolean(
    typeof windowObj?.HTMLElement === "function" &&
      Object.hasOwn(windowObj.HTMLElement.prototype, "popover"),
  );

  let cleanupDocClick = null;
  let cleanupDocKey = null;

  if (popover && headerAudioBtn) {
    popover.addEventListener("toggle", (event) => {
      const opened = event?.newState === "open";
      headerAudioBtn.setAttribute("aria-expanded", String(opened));
      if (opened && !hasAnchorPos) {
        positionPopoverFallback(headerAudioBtn, popover, windowObj);
      }
    });

    if (!hasNativePopover) {
      headerAudioBtn.addEventListener("click", () => {
        const nextOpen = !popover.classList?.contains?.("is-open");
        popover.classList?.toggle?.("is-open", nextOpen);
        headerAudioBtn.setAttribute("aria-expanded", String(nextOpen));
        if (nextOpen) {
          positionPopoverFallback(headerAudioBtn, popover, windowObj);
        }
      });

      const onDocClick = (event) => {
        if (!popover.classList?.contains?.("is-open")) return;
        const t = event?.target;
        if (popover.contains?.(t) || headerAudioBtn.contains?.(t)) return;
        closeAudioPopover();
      };
      const onDocKeyDown = (event) => {
        if (event?.key === "Escape" && popover.classList?.contains?.("is-open")) {
          closeAudioPopover();
          headerAudioBtn.focus?.();
        }
      };
      doc.addEventListener?.("click", onDocClick);
      doc.addEventListener?.("keydown", onDocKeyDown);
      cleanupDocClick = () => doc.removeEventListener?.("click", onDocClick);
      cleanupDocKey = () => doc.removeEventListener?.("keydown", onDocKeyDown);
    }
  }

  const cleanupStageRoving = installToolbarRovingFocus(stageToolbar, windowObj);
  const cleanupHeaderRoving = installToolbarRovingFocus(headerToolbar, windowObj);

  syncDom();
  syncVoiceoverPacks(state.voiceoverPacks, state.activeVoiceoverPackId);
  syncMode(app?.getMode?.() || "adventure");

  return {
    syncState,
    syncMode,
    syncVoiceoverPacks,
    closeAudioPopover,
    getState: () => ({ ...state }),
    destroy: () => {
      windowObj?.removeEventListener?.("lsl:audio-state", onAudioStateEvent);
      windowObj?.removeEventListener?.("lsl:voiceover-packs", onVoiceoverPacksEvent);
      cleanupStageRoving();
      cleanupHeaderRoving();
      cleanupDocClick?.();
      cleanupDocKey?.();
    },
  };
}
