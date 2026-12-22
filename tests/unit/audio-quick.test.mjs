import test from "node:test";
import assert from "node:assert/strict";

import { initQuickAudioControls, installToolbarRovingFocus } from "../../adapters/browser/web/audio-quick.js";
import { initSpeechControls } from "../../adapters/browser/web/speech.js";

function createHarness() {
  const byId = new Map();
  const docListeners = new Map();
  const winListeners = new Map();

  class MockEl {
    constructor(id = "", tagName = "BUTTON") {
      this.id = id;
      this.tagName = tagName;
      this.ownerDocument = doc;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.children = [];
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.textContent = "";
      this.popoverOpen = false;
      this.focusCount = 0;
      const classes = new Set();
      this.classList = {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => {
          const next = force === undefined ? !classes.has(n) : Boolean(force);
          if (next) classes.add(n);
          else classes.delete(n);
          return next;
        },
        contains: (n) => classes.has(n),
      };
      if (id) byId.set(id, this);
    }
    append(...nodes) {
      for (const node of nodes) {
        if (node && typeof node === "object") {
          node.parentElement = this;
          this.children.push(node);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    hasAttribute(k) {
      return this.attributes.has(k);
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter((f) => f !== fn));
    }
    dispatch(type, event = {}) {
      const ev = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...event };
      for (const fn of this.listeners.get(type) || []) {
        fn(ev);
      }
      return ev;
    }
    click() {
      this.dispatch("click");
    }
    focus() {
      this.focusCount += 1;
      doc.activeElement = this;
    }
    contains(other) {
      return other === this || this.children.some((c) => c === other || c.contains?.(other));
    }
    matches(sel) {
      if (sel === ":popover-open") return this.popoverOpen;
      return false;
    }
    hidePopover() {
      this.popoverOpen = false;
      this.dispatch("toggle", { newState: "closed" });
    }
    closest() {
      return null;
    }
    querySelectorAll(sel) {
      if (sel === "button") {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.tagName === "BUTTON") out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      }
      return [];
    }
    querySelector(sel) {
      if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
      return null;
    }
  }

  const doc = {
    activeElement: null,
    createElement(tag) {
      return new MockEl("", String(tag).toUpperCase());
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector(sel) {
      if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
      return null;
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      docListeners.set(type, list.filter((f) => f !== fn));
    },
  };

  const windowObj = {
    innerWidth: 390,
    innerHeight: 844,
    CustomEvent,
    isSecureContext: true,
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent(event) {
      for (const fn of winListeners.get(event.type) || []) {
        fn(event);
      }
      return true;
    },
  };

  const stageToolbar = new MockEl("stage-audio-toolbar", "DIV");
  const headerToolbar = new MockEl("header-audio-quick", "DIV");
  const popover = new MockEl("header-audio-popover", "DIV");

  const stageMusicBtn = new MockEl("stage-music-toggle-btn");
  const stageTtsBtn = new MockEl("stage-tts-toggle-btn");
  const stageEarconsBtn = new MockEl("stage-earcons-toggle-btn");
  const stageSettingsBtn = new MockEl("stage-audio-settings-btn");
  stageToolbar.append(stageMusicBtn, stageTtsBtn, stageEarconsBtn, stageSettingsBtn);

  const headerTtsBtn = new MockEl("header-tts-toggle-btn");
  const headerMusicBtn = new MockEl("header-music-toggle-btn");
  const headerAudioBtn = new MockEl("header-audio-btn");
  headerToolbar.append(headerTtsBtn, headerMusicBtn);

  const popoverSummary = new MockEl("popover-audio-summary", "SPAN");
  const popoverMusicBtn = new MockEl("popover-music-toggle-btn");
  const popoverTtsBtn = new MockEl("popover-tts-toggle-btn");
  const popoverEarconsBtn = new MockEl("popover-earcons-toggle-btn");
  const popoverReadNowBtn = new MockEl("popover-read-now-btn");
  const popoverStopSpeechBtn = new MockEl("popover-stop-speech-btn");
  const popoverSettingsBtn = new MockEl("popover-audio-settings-btn");
  popover.append(
    popoverSummary,
    popoverMusicBtn,
    popoverTtsBtn,
    popoverEarconsBtn,
    popoverReadNowBtn,
    popoverStopSpeechBtn,
    popoverSettingsBtn,
  );

  return { doc, windowObj, byId, MockEl };
}

test("initQuickAudioControls syncs state bidirectionally across stage, header, and popover", async () => {
  const { doc, windowObj, byId } = createHarness();
  let musicPlaying = false;
  let ttsEnabled = false;
  let earconsEnabled = true;
  const utilityCalls = [];
  let stopCalls = 0;

  const speechController = {
    isTtsEnabled: () => ttsEnabled,
    isTtsAvailable: () => true,
    isEarconsEnabled: () => earconsEnabled,
    toggleTts: () => {
      ttsEnabled = !ttsEnabled;
      windowObj.dispatchEvent(new CustomEvent("lsl:audio-state", { detail: { ttsEnabled, ttsAvailable: true } }));
    },
    toggleEarcons: () => {
      earconsEnabled = !earconsEnabled;
      windowObj.dispatchEvent(new CustomEvent("lsl:audio-state", { detail: { earconsEnabled } }));
    },
    readActiveContent: () => true,
    stopSpeaking: () => {
      stopCalls += 1;
    },
  };
  const trackerController = {
    isPlaying: () => musicPlaying,
    getTrackLabel: () => "Lefty's Lounge",
    toggle: async () => {
      musicPlaying = !musicPlaying;
      windowObj.dispatchEvent(new CustomEvent("lsl:audio-state", { detail: { musicPlaying } }));
      return musicPlaying;
    },
  };

  const quick = initQuickAudioControls(
    {
      getMode: () => "adventure",
      getSpeechController: () => speechController,
      getTrackerController: () => trackerController,
      openUtilityDialog: (opts) => utilityCalls.push(opts),
    },
    { doc, windowObj },
  );

  assert.equal(byId.get("popover-audio-summary").textContent, "Off");
  assert.equal(byId.get("popover-read-now-btn").textContent, "Describe Scene");

  byId.get("stage-music-toggle-btn").click();
  await Promise.resolve();
  assert.equal(byId.get("header-music-toggle-btn").getAttribute("aria-pressed"), "true");
  assert.equal(byId.get("popover-music-toggle-btn").getAttribute("aria-pressed"), "true");
  assert.equal(byId.get("header-audio-btn").dataset.audioActive, "true");
  assert.equal(byId.get("popover-audio-summary").textContent, "Music on");

  byId.get("header-tts-toggle-btn").click();
  assert.equal(byId.get("stage-tts-toggle-btn").getAttribute("aria-pressed"), "true");
  assert.equal(byId.get("popover-tts-toggle-btn").getAttribute("aria-pressed"), "true");
  assert.equal(byId.get("popover-audio-summary").textContent, "Music + Read aloud");

  byId.get("popover-earcons-toggle-btn").click();
  assert.equal(byId.get("stage-earcons-toggle-btn").getAttribute("aria-pressed"), "false");

  quick.syncMode("browse");
  assert.equal(byId.get("popover-read-now-btn").textContent, "Read Page");
  quick.syncMode("wizard");
  assert.equal(byId.get("popover-read-now-btn").textContent, "Read Summary");

  byId.get("popover-stop-speech-btn").click();
  assert.equal(stopCalls, 1);

  const popover = byId.get("header-audio-popover");
  popover.popoverOpen = true;
  byId.get("popover-audio-settings-btn").click();
  assert.equal(popover.popoverOpen, false);
  byId.get("stage-audio-settings-btn").click();
  assert.deepEqual(utilityCalls, [{ focusSection: "audio" }, { focusSection: "audio" }]);
});

test("Read Aloud buttons use aria-disabled=true when TTS is unavailable", () => {
  const { doc, windowObj, byId } = createHarness();
  let toggled = 0;

  initQuickAudioControls(
    {
      getMode: () => "browse",
      getSpeechController: () => ({
        isTtsEnabled: () => false,
        isTtsAvailable: () => false,
        isEarconsEnabled: () => true,
        toggleTts: () => {
          toggled += 1;
        },
        toggleEarcons: () => {},
        readActiveContent: () => {
          toggled += 1;
        },
      }),
      getTrackerController: () => ({
        isPlaying: () => false,
        toggle: async () => false,
      }),
    },
    { doc, windowObj },
  );

  for (const id of [
    "stage-tts-toggle-btn",
    "header-tts-toggle-btn",
    "popover-tts-toggle-btn",
    "popover-read-now-btn",
  ]) {
    const btn = byId.get(id);
    assert.equal(btn.getAttribute("aria-disabled"), "true");
    assert.equal(btn.disabled, false);
    btn.click();
  }
  assert.equal(toggled, 0);
});

test("initSpeechControls readActiveContent adapts to browse, wizard, and adventure modes", async () => {
  const { windowObj } = createHarness();
  const spoken = [];
  let mode = "browse";
  let lastResp = null;

  const readerTitle = { textContent: "Routing Guide" };
  const readerBody = { textContent: "Use `#slug` routes cleanly." };
  const readerNode = {
    closest: () => null,
    querySelector: (sel) => (sel === "#article-reader-title" ? readerTitle : sel === ".article-body" ? readerBody : null),
  };
  const browseViewNode = {
    querySelector: (sel) =>
      sel === "#browse-heading"
        ? { textContent: "Blog & Wiki" }
        : sel === ".browse-description"
          ? { textContent: "All articles and notes." }
          : null,
  };
  let activeReader = readerNode;

  const miniSlot = {
    replaceChildren() {},
  };
  const mockDoc = {
    createElement: (tag) => {
      const attrs = new Map();
      return {
        tagName: tag.toUpperCase(),
        className: "",
        children: [],
        attributes: attrs,
        append() {},
        replaceChildren() {},
        addEventListener() {},
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
      };
    },
    querySelector: (sel) => {
      if (sel === "#browse-article-reader") return activeReader;
      if (sel === "#browse-view") return browseViewNode;
      return null;
    },
  };

  let waitResolve = null;
  const waitNext = () =>
    new Promise((resolve) => {
      waitResolve = resolve;
    });

  const ctrl = initSpeechControls(
    {
      getMode: () => mode,
      getScene: () => ({ title: "Blog & Wiki", room: { name: "Archive", description: "Quiet shelves", exits: [] }, things: [], inventory: [] }),
      getLastResponse: () => lastResp,
    },
    {
      doc: mockDoc,
      windowObj,
      slotEl: miniSlot,
      RecognitionCtor: null,
      ttsAvailable: true,
      isWasmSimdSupported: () => true,
      readHumanVoiceover: async () => null,
      synthesizeSpeech: async (text) => {
        spoken.push(text);
        const done = waitResolve;
        waitResolve = null;
        done?.(text);
        return { samples: new Float32Array([0, 0.1, -0.1, 0]), sampleRate: 24000, voice: "v3" };
      },
      playAudio: async () => true,
    },
  );

  let p = waitNext();
  ctrl.readActiveContent();
  await p;
  assert.equal(spoken.at(-1), "Routing Guide. Use #slug routes cleanly.");

  activeReader = null;
  p = waitNext();
  ctrl.readActiveContent();
  await p;
  assert.equal(spoken.at(-1), "Blog & Wiki. All articles and notes.");

  mode = "wizard";
  p = waitNext();
  ctrl.readActiveContent();
  await p;
  assert.equal(spoken.at(-1), "Build mode: Blog & Wiki (/).");

  mode = "adventure";
  lastResp = { messages: ["Entered the Neon Alley."] };
  p = waitNext();
  ctrl.readActiveContent();
  await p;
  assert.equal(spoken.at(-1), "Entered the Neon Alley.");

  lastResp = null;
  p = waitNext();
  ctrl.readActiveContent();
  await p;
  assert.ok(spoken.at(-1).includes("Archive (route /)."));
});

test("installToolbarRovingFocus manages ArrowRight, ArrowLeft, Home, End, and RTL order", () => {
  const { windowObj, byId } = createHarness();
  const bar = byId.get("stage-audio-toolbar");
  const btns = bar.querySelectorAll("button");

  windowObj.getComputedStyle = () => ({ direction: "ltr" });
  installToolbarRovingFocus(bar, windowObj);

  assert.deepEqual(
    btns.map((b) => b.tabIndex),
    [0, -1, -1, -1],
  );

  btns[0].focus();
  const rightEv = bar.dispatch("keydown", { key: "ArrowRight" });
  assert.equal(rightEv.defaultPrevented, true);
  assert.equal(bar.ownerDocument.activeElement, btns[1]);
  assert.deepEqual(
    btns.map((b) => b.tabIndex),
    [-1, 0, -1, -1],
  );

  bar.dispatch("keydown", { key: "End" });
  assert.equal(bar.ownerDocument.activeElement, btns[3]);

  bar.dispatch("keydown", { key: "ArrowRight" });
  assert.equal(bar.ownerDocument.activeElement, btns[0]);

  bar.dispatch("keydown", { key: "Home" });
  assert.equal(bar.ownerDocument.activeElement, btns[0]);

  const tabEv = bar.dispatch("keydown", { key: "Tab" });
  assert.equal(tabEv.defaultPrevented, false);

  windowObj.getComputedStyle = () => ({ direction: "rtl" });
  bar.dispatch("keydown", { key: "ArrowLeft" });
  assert.equal(bar.ownerDocument.activeElement, btns[1]);
});
