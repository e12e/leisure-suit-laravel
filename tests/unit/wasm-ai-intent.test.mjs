import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_INTENT_MODES,
  enumerateLegalCandidates,
  buildRoomGbnfGrammar,
  buildIntentPrompt,
  validateTranslatedIntent,
  rankCandidatesLexical,
  isDestructiveIntent,
  formatCanonicalCommand,
  createBrowserIntentController,
} from "../../adapters/browser/web/ai-intent.js";

const SAMPLE_VOCAB = {
  verbs: ["look", "examine", "take", "drop", "use", "talk", "go", "order", "create", "delete", "search", "inventory", "help"],
  visibleThings: [
    ["workgroup-badge", "Workgroup Badge", "thing"],
    ["canvas-tool-bag", "Canvas Tool Bag", "product"],
    ["shop-clerk", "Shop Clerk", "person"],
  ],
  inventory: [["brass-key", "Brass Key", "thing"]],
  exits: [
    ["east", "requisitions", "Requisitions"],
    ["north", "telemetry", "Telemetry"],
  ],
  kinds: ["thing", "person", "product", "requisition"],
};

test("AI_INTENT_MODES exposes off, Tier 1A ranker, and Tier 1B tiny LLMs", () => {
  const ids = AI_INTENT_MODES.map((m) => m.id);
  assert.deepEqual(ids, ["off", "ranker", "llm-135m", "llm-360m"]);
});

test("enumerateLegalCandidates builds bounded legal room actions", () => {
  const cands = enumerateLegalCandidates(SAMPLE_VOCAB);
  assert.ok(cands.some((c) => c.verb === "look" && c.direct === null));
  assert.ok(cands.some((c) => c.verb === "take" && c.direct === "workgroup-badge"));
  assert.ok(cands.some((c) => c.verb === "talk" && c.direct === "shop-clerk"));
  assert.ok(cands.some((c) => c.verb === "go" && c.direct === "east"));
  assert.ok(cands.some((c) => c.verb === "drop" && c.direct === "brass-key"));
  assert.ok(cands.some((c) => c.verb === "create" && c.direct === "product"));
});

test("buildRoomGbnfGrammar constrains verb, direct, and indirect to active vocabulary", () => {
  const gbnf = buildRoomGbnfGrammar(SAMPLE_VOCAB);
  assert.ok(gbnf.includes('root ::= "{"'));
  assert.ok(gbnf.includes('"\\"workgroup-badge\\""'));
  assert.ok(gbnf.includes('"\\"east\\""'));
  assert.ok(gbnf.includes('"\\"product\\""'));
  assert.equal(gbnf.includes("nonexistent-item"), false);
});

test("validateTranslatedIntent enforces strict schema and rejects illegal verbs, targets, and injections", () => {
  const ok = validateTranslatedIntent(
    { verb: "take", direct: "workgroup-badge", indirect: null, name: null },
    SAMPLE_VOCAB,
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.intent, {
    verb: "take",
    direct: "workgroup-badge",
    indirect: null,
    name: null,
  });

  const badVerb = validateTranslatedIntent(
    { verb: "drop_table", direct: null, indirect: null, name: null },
    SAMPLE_VOCAB,
  );
  assert.equal(badVerb.ok, false);

  const badTarget = validateTranslatedIntent(
    { verb: "take", direct: "secret-admin-key", indirect: null, name: null },
    SAMPLE_VOCAB,
  );
  assert.equal(badTarget.ok, false);

  const badKey = validateTranslatedIntent(
    { verb: "look", direct: null, indirect: null, name: null, sql: "DELETE FROM records" },
    SAMPLE_VOCAB,
  );
  assert.equal(badKey.ok, false);

  const badName = validateTranslatedIntent(
    { verb: "create", direct: "product", indirect: null, name: "<script>alert(1)</script>" },
    SAMPLE_VOCAB,
  );
  assert.equal(badName.ok, false);
});

test("rankCandidatesLexical maps casual English to legal actions", () => {
  const cands = enumerateLegalCandidates(SAMPLE_VOCAB);
  const top1 = rankCandidatesLexical("grab the workgroup badge", cands)[0];
  assert.equal(top1.candidate.verb, "take");
  assert.equal(top1.candidate.direct, "workgroup-badge");

  const top2 = rankCandidatesLexical("head east to requisitions", cands)[0];
  assert.equal(top2.candidate.verb, "go");
  assert.equal(top2.candidate.direct, "east");
});

test("createBrowserIntentController supports Tier 1A ranker, Tier 1B GBNF LLM, and destructive confirmation", async () => {
  const posted = [];
  const fakeWorkerFactory = () => {
    const w = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        posted.push(msg);
        if (msg.type === "rank") {
          setTimeout(() => {
            w.onmessage?.({
              data: {
                id: msg.id,
                ok: true,
                intent: { verb: "take", direct: "workgroup-badge", indirect: null, name: null },
                confidence: 0.91,
                source: "wasm-onnx-ranker",
              },
            });
          }, 0);
        } else if (msg.type === "generate") {
          setTimeout(() => {
            w.onmessage?.({
              data: {
                id: msg.id,
                ok: true,
                intent: { verb: "delete", direct: "canvas-tool-bag", indirect: null, name: null },
                confidence: 0.72,
                source: "wasm-wllama-gbnf",
              },
            });
          }, 0);
        }
      },
      terminate() {},
    };
    return w;
  };

  const memStore = new Map();
  const storage = {
    getItem: (k) => memStore.get(k) ?? null,
    setItem: (k, v) => memStore.set(k, String(v)),
  };

  const ctrl = createBrowserIntentController({
    workerFactory: fakeWorkerFactory,
    storage,
  });

  // Off by default (strict opt-in)
  assert.equal(ctrl.getMode(), "off");
  const skipped = await ctrl.translate("grab badge", SAMPLE_VOCAB);
  assert.equal(skipped.skipped, true);

  // Tier 1A Ranker
  ctrl.setMode("ranker");
  const r1 = await ctrl.translate("snag that access badge", SAMPLE_VOCAB);
  assert.equal(r1.ok, true);
  assert.equal(r1.canonical, "take workgroup-badge");
  assert.equal(r1.needsConfirmation, false);
  assert.equal(r1.source, "wasm-onnx-ranker");

  // Tier 1B GBNF LLM + destructive low-confidence confirmation
  ctrl.setMode("llm-135m");
  const r2 = await ctrl.translate("get rid of the canvas tool bag", SAMPLE_VOCAB);
  assert.equal(r2.ok, true);
  assert.equal(r2.canonical, "delete canvas-tool-bag");
  assert.equal(isDestructiveIntent(r2.intent), true);
  assert.equal(r2.needsConfirmation, true);
  assert.ok(posted.some((m) => m.type === "generate" && typeof m.grammar === "string" && m.grammar.includes("root ::=")));

  const prompt = buildIntentPrompt(SAMPLE_VOCAB, "test");
  assert.ok(prompt.system.includes("workgroup-badge"));
  assert.equal(formatCanonicalCommand({ verb: "order", direct: "product", indirect: null, name: "Torque Kit" }), 'order product "Torque Kit"');
});
