import test from "node:test";
import assert from "node:assert/strict";
import {
  MODE_ORDER,
  createModesController,
  readModeFromLocation,
  writeModeToLocation,
} from "../../adapters/browser/web/modes.js";
import { writeWorldIdToLocation } from "../../adapters/browser/web/transport.js";
import { buildMobileThingActions } from "../../adapters/browser/web/verbs.js";

function makeMiniEl(tag = "div") {
  const attrs = new Map();
  const listeners = new Map();
  return {
    tagName: tag.toUpperCase(),
    children: [],
    dataset: {},
    style: {},
    hidden: false,
    inert: false,
    tabIndex: 0,
    clientWidth: 390,
    scrollLeft: 0,
    scrollToCalls: [],
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "inert") this.inert = true;
      if (k === "tabindex") this.tabIndex = Number(v);
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === "inert") this.inert = false;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatch(type, ev = {}) {
      for (const fn of listeners.get(type) || []) {
        await fn({ type, target: this, preventDefault() {}, ...ev });
      }
    },
    scrollTo(opts) {
      this.scrollToCalls.push(opts);
      if (typeof opts?.left === "number") {
        this.scrollLeft = opts.left;
      }
    },
    focus() {},
    replaceChildren(...nodes) {
      this.children = nodes;
    },
  };
}

test("readModeFromLocation({ allowNull: true }) returns null when omitted and preserves history.state on URL writes", () => {
  const prevWindow = globalThis.window;
  const mockLocation = { pathname: "/app/", search: "?site=@ada/notes", hash: "#wiki/rulebook" };
  let lastState = { depth: 2, wikiSlug: "rulebook" };
  globalThis.window = {
    location: mockLocation,
    history: {
      state: lastState,
      replaceState(st, _t, url) {
        lastState = st;
        this.state = st;
        const idx = String(url).indexOf("#");
        mockLocation.hash = idx >= 0 ? String(url).slice(idx) : "";
      },
    },
  };
  try {
    assert.equal(readModeFromLocation({ allowNull: true }), null);
    assert.equal(readModeFromLocation(), "adventure");

    writeModeToLocation("browse");
    assert.equal(readModeFromLocation({ allowNull: true }), "browse");
    assert.deepEqual(lastState, { depth: 2, wikiSlug: "rulebook" }, "writeModeToLocation must preserve history.state");
    assert.equal(mockLocation.hash.includes("wiki/rulebook"), false, "Raw #wiki/... hash must not be mangled into URLSearchParams key");

    writeWorldIdToLocation("custom-notebook");
    assert.deepEqual(lastState, { depth: 2, wikiSlug: "rulebook" }, "writeWorldIdToLocation must preserve history.state");
    assert.ok(mockLocation.hash.includes("world=custom-notebook"));
    assert.ok(mockLocation.hash.includes("mode=browse"));
  } finally {
    globalThis.window = prevWindow;
  }
});

test("createModesController uses inert (never hidden), [Wiki, Adventure, Build] order, aria-selected, tabindex, and scrollsnapchange sync", async () => {
  assert.deepEqual(MODE_ORDER, ["browse", "adventure", "wizard"]);

  const browseView = makeMiniEl("div");
  browseView.dataset.mode = "browse";
  const adventureView = makeMiniEl("div");
  adventureView.dataset.mode = "adventure";
  const wizardView = makeMiniEl("div");
  wizardView.dataset.mode = "wizard";
  const pagerEl = makeMiniEl("div");

  const browseBtn = makeMiniEl("button");
  browseBtn.dataset.mode = "browse";
  const advBtn = makeMiniEl("button");
  advBtn.dataset.mode = "adventure";
  const wizardBtn = makeMiniEl("button");
  wizardBtn.dataset.mode = "wizard";

  const ctrl = createModesController({
    adventureView,
    browseView,
    wizardView,
    pagerEl,
    modeButtons: [browseBtn, advBtn, wizardBtn],
    initialMode: "adventure",
  });

  assert.equal(ctrl.getMode(), "adventure");
  assert.equal(adventureView.hidden, false);
  assert.equal(browseView.hidden, false);
  assert.equal(wizardView.hidden, false);
  assert.equal(adventureView.inert, false);
  assert.equal(browseView.inert, true);
  assert.equal(wizardView.inert, true);
  assert.equal(advBtn.getAttribute("aria-selected"), "true");
  assert.equal(advBtn.tabIndex, 0);
  assert.equal(browseBtn.getAttribute("aria-selected"), "false");
  assert.equal(browseBtn.tabIndex, -1);

  // Simulate swipe snap commit to Wiki pane (index 0)
  await pagerEl.dispatch("scrollsnapchange", { snapTargetInline: browseView });
  assert.equal(ctrl.getMode(), "browse");
  assert.equal(browseView.inert, false);
  assert.equal(adventureView.inert, true);
  assert.equal(browseBtn.getAttribute("aria-selected"), "true");
  assert.equal(browseBtn.tabIndex, 0);

  // Programmatic jump to wizard calls scrollTo to index 2 * clientWidth
  await ctrl.setMode("wizard", { instant: true });
  assert.equal(pagerEl.scrollToCalls.at(-1)?.left, 780);
  assert.equal(pagerEl.scrollToCalls.at(-1)?.behavior, "instant");
  assert.equal(wizardView.inert, false);
  assert.equal(browseView.inert, true);
});

test("buildMobileThingActions weights actions generically by thing capabilities", () => {
  const scene = { kinds: { memo: { name: "memo" } } };
  const bp = { rules: [{ verb: "order", targetSpec: ["kind", "beverage"] }] };

  const contentActions = buildMobileThingActions(
    { id: "note-1", kind: "memo", name: "Note One", isContent: true, portable: false },
    scene,
    bp,
  ).map((a) => a.id);
  assert.deepEqual(contentActions.slice(0, 3), ["read", "edit", "examine"]);

  const portableRoomActions = buildMobileThingActions(
    { id: "brass-key", kind: "thing", name: "Brass Key", portable: true },
    scene,
    bp,
  ).map((a) => a.id);
  assert.ok(portableRoomActions.includes("take"));
  assert.ok(portableRoomActions.includes("use"));

  const portableInvActions = buildMobileThingActions(
    { id: "brass-key", kind: "thing", name: "Brass Key", portable: true },
    scene,
    bp,
    { fromInventory: true },
  ).map((a) => a.id);
  assert.equal(portableInvActions.includes("take"), false);
  assert.equal(portableInvActions[0], "use");

  const mapActions = buildMobileThingActions(
    { id: "site-map", kind: "map", name: "Site Map", isMap: true, portable: true },
    scene,
    bp,
  ).map((a) => a.id);
  assert.equal(mapActions[0], "use");

  const npcActions = buildMobileThingActions(
    { id: "guide", kind: "person", name: "Guide", isPerson: true, portable: false },
    scene,
    bp,
  ).map((a) => a.id);
  assert.equal(npcActions[0], "talk");
});

test("createModesController IntersectionObserver fallback handles subpixel rounding (>= 0.9) when onscrollsnapchange is absent", async () => {
  const prevHTMLElement = globalThis.HTMLElement;
  const prevIO = globalThis.IntersectionObserver;

  function FakeHTMLElement() {}
  FakeHTMLElement.prototype = {};

  let observerCallback = null;
  let observerOptions = null;
  const observedTargets = [];
  class FakeIntersectionObserver {
    constructor(cb, opts) {
      observerCallback = cb;
      observerOptions = opts;
    }
    observe(el) {
      observedTargets.push(el);
    }
  }

  globalThis.HTMLElement = FakeHTMLElement;
  globalThis.IntersectionObserver = FakeIntersectionObserver;

  try {
    const browseView = makeMiniEl("div");
    browseView.dataset.mode = "browse";
    const adventureView = makeMiniEl("div");
    adventureView.dataset.mode = "adventure";
    const wizardView = makeMiniEl("div");
    wizardView.dataset.mode = "wizard";
    const pagerEl = makeMiniEl("div");

    const browseBtn = makeMiniEl("button");
    browseBtn.dataset.mode = "browse";
    const advBtn = makeMiniEl("button");
    advBtn.dataset.mode = "adventure";
    const wizardBtn = makeMiniEl("button");
    wizardBtn.dataset.mode = "wizard";

    const ctrl = createModesController({
      adventureView,
      browseView,
      wizardView,
      pagerEl,
      modeButtons: [browseBtn, advBtn, wizardBtn],
      initialMode: "adventure",
    });

    assert.equal(typeof observerCallback, "function", "Expected IntersectionObserver fallback to be installed");
    assert.equal(observedTargets.length, 3);
    const thresholds = Array.isArray(observerOptions?.threshold)
      ? observerOptions.threshold
      : [observerOptions?.threshold];
    assert.ok(
      thresholds.some((t) => typeof t === "number" && t >= 0.85 && t < 1),
      `Expected subpixel-tolerant threshold in [0.85, 1), got ${JSON.stringify(observerOptions?.threshold)}`,
    );

    observerCallback([
      { target: adventureView, intersectionRatio: 0.08, isIntersecting: true },
      { target: browseView, intersectionRatio: 0.92, isIntersecting: true },
    ]);

    assert.equal(ctrl.getMode(), "browse");
    assert.equal(browseView.inert, false);
    assert.equal(adventureView.inert, true);
    assert.equal(browseBtn.getAttribute("aria-selected"), "true");
  } finally {
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.IntersectionObserver = prevIO;
  }
});

test("createModesController rapid setMode(wizard) -> setMode(adventure) cancels in-flight smooth scroll and rejects stale snap", async () => {
  const browseView = makeMiniEl("div");
  browseView.dataset.mode = "browse";
  const adventureView = makeMiniEl("div");
  adventureView.dataset.mode = "adventure";
  const wizardView = makeMiniEl("div");
  wizardView.dataset.mode = "wizard";

  const pagerEl = makeMiniEl("div");
  pagerEl.scrollLeft = 390;
  pagerEl.scrollTo = (opts) => {
    pagerEl.scrollToCalls.push(opts);
    // Simulate real CSS smooth scroll: behavior !== "instant" does not teleport scrollLeft synchronously
    if (opts?.behavior === "instant" && typeof opts.left === "number") {
      pagerEl.scrollLeft = opts.left;
    }
  };

  const ctrl = createModesController({
    adventureView,
    browseView,
    wizardView,
    pagerEl,
    initialMode: "adventure",
  });

  await ctrl.setMode("wizard");
  assert.equal(pagerEl.scrollToCalls.at(-1)?.left, 780);
  const callsAfterWizard = pagerEl.scrollToCalls.length;

  // Immediate reversal while scrollLeft is still 390
  await ctrl.setMode("adventure");
  const cancelCalls = pagerEl.scrollToCalls.slice(callsAfterWizard);
  assert.ok(
    cancelCalls.length >= 2 &&
      cancelCalls.some((c) => typeof c.left === "number" && c.left !== 390) &&
      cancelCalls.at(-1)?.left === 390,
    `Expected nudge + 390 cancellation scrollTo calls, got ${JSON.stringify(cancelCalls)}`,
  );

  // Stale scrollsnapchange for wizardView must be rejected
  await pagerEl.dispatch("scrollsnapchange", { snapTargetInline: wizardView });
  assert.equal(ctrl.getMode(), "adventure");
  assert.equal(adventureView.inert, false);
  assert.equal(wizardView.inert, true);
});
