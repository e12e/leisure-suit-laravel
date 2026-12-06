import assert from "node:assert/strict";

export { assert };

export const VALID_TIERS = new Set([1, 2, 3, 4]);
export const MIN_FEATURE = 1;
export const MAX_FEATURE = 25;

/**
 * Normalize `feature` or `features` field (`number | number[]`) into a deduplicated
 * sorted array of valid feature IDs (1..25).
 */
export function normalizeFeatureList(featureField) {
  const raw = Array.isArray(featureField) ? featureField : [featureField];
  if (raw.length === 0) {
    throw new Error("Feature list must not be empty");
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!Number.isInteger(item) || item < MIN_FEATURE || item > MAX_FEATURE) {
      throw new Error(`Invalid feature ID: ${String(item)} (expected integer ${MIN_FEATURE}..${MAX_FEATURE})`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/**
 * Create a suite registry passed as `suite` to `registerTests(suite)`.
 */
export function createSuiteRegistry(area) {
  if (typeof area !== "string" || area.trim() === "") {
    throw new Error("Suite area must be a non-empty string");
  }
  const tests = [];
  return {
    area,
    test(spec) {
      if (!spec || typeof spec !== "object") {
        throw new Error(`Suite '${area}': test spec must be an object`);
      }
      const { id, feature, features, tier, title, tags = [], fn } = spec;
      if (typeof id !== "string" || id.trim() === "") {
        throw new Error(`Suite '${area}': test id must be a non-empty string`);
      }
      if (!VALID_TIERS.has(tier)) {
        throw new Error(`Suite '${area}' (${id}): invalid tier ${String(tier)} (expected 1..4)`);
      }
      const featureList = normalizeFeatureList(features !== undefined ? features : feature);
      if (typeof title !== "string" || title.trim() === "") {
        throw new Error(`Suite '${area}' (${id}): test title must be a non-empty string`);
      }
      if (typeof fn !== "function") {
        throw new Error(`Suite '${area}' (${id}): test fn must be a function`);
      }
      if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) {
        throw new Error(`Suite '${area}' (${id}): tags must be a string[]`);
      }
      tests.push({
        id: id.trim(),
        area,
        tier,
        feature: featureList[0],
        features: featureList,
        title: title.trim(),
        tags: [...tags],
        fn,
      });
    },
    getTests() {
      return [...tests];
    },
  };
}

/**
 * Assert no RacketScript structs/pairs/proxies leak into exported JS objects.
 */
export function assertPlainJs(val, pathLabel = "root") {
  if (val === null || typeof val === "boolean" || typeof val === "number" || typeof val === "string") {
    return;
  }
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      assertPlainJs(val[i], `${pathLabel}[${i}]`);
    }
    return;
  }
  assert.equal(typeof val, "object", `Expected plain JS value at ${pathLabel}, got ${typeof val}`);
  const proto = Object.getPrototypeOf(val);
  assert.ok(
    proto === Object.prototype || proto === null,
    `Expected plain JS object at ${pathLabel}, got prototype ${proto?.constructor?.name}`,
  );
  for (const [k, v] of Object.entries(val)) {
    assert.equal(typeof k, "string", `Expected string key at ${pathLabel}.${k}`);
    assertPlainJs(v, `${pathLabel}.${k}`);
  }
}

export function assertCompileOk(res, contextMsg = "compileLsl") {
  assert.ok(res && typeof res === "object", `${contextMsg}: expected compile result object`);
  assertPlainJs(res, contextMsg);
  assert.equal(
    res.ok,
    true,
    `${contextMsg}: expected compilation to succeed, got errors: ${JSON.stringify(res.errors)}`,
  );
  assert.ok(Array.isArray(res.errors) && res.errors.length === 0, `${contextMsg}: expected empty errors`);
  assert.ok(res.blueprint && typeof res.blueprint === "object", `${contextMsg}: expected non-null blueprint`);
}

export function assertCompileError(res, expectedSubstringOrLine = null) {
  assert.ok(res && typeof res === "object", "Expected compile error result object");
  assertPlainJs(res, "compileError");
  assert.equal(res.ok, false, "Expected compilation to fail (ok === false)");
  assert.equal(res.blueprint, null, "Expected blueprint === null on compile failure");
  assert.ok(Array.isArray(res.errors) && res.errors.length >= 1, "Expected >= 1 compile error");
  for (const err of res.errors) {
    assert.ok(Number.isInteger(err.line) && err.line >= 1, `Expected line >= 1, got ${err.line}`);
    assert.ok(Number.isInteger(err.column) && err.column >= 1, `Expected column >= 1, got ${err.column}`);
    assert.ok(typeof err.message === "string" && err.message.length > 0, "Expected non-empty error message");
  }
  if (typeof expectedSubstringOrLine === "number") {
    assert.ok(
      res.errors.some((e) => e.line === expectedSubstringOrLine),
      `Expected error on line ${expectedSubstringOrLine}, got ${JSON.stringify(res.errors)}`,
    );
  } else if (typeof expectedSubstringOrLine === "string") {
    const needle = expectedSubstringOrLine.toLowerCase();
    assert.ok(
      res.errors.some((e) => e.message.toLowerCase().includes(needle)),
      `Expected error message containing '${expectedSubstringOrLine}', got ${JSON.stringify(res.errors)}`,
    );
  } else if (expectedSubstringOrLine instanceof RegExp) {
    assert.ok(
      res.errors.some((e) => expectedSubstringOrLine.test(e.message)),
      `Expected error message matching ${expectedSubstringOrLine}, got ${JSON.stringify(res.errors)}`,
    );
  }
}

export function assertEnvelope(res, opts = {}) {
  assert.ok(res && typeof res === "object", "Expected action response envelope object");
  assert.equal(typeof res.ok, "boolean", "Envelope.ok must be boolean");
  assert.equal(typeof res.status, "number", "Envelope.status must be number");
  assert.ok(Array.isArray(res.messages), "Envelope.messages must be array");
  assert.ok(Array.isArray(res.diffs), "Envelope.diffs must be array");
  assert.ok(res.scene && typeof res.scene === "object", "Envelope.scene must be object");
  assert.ok(res.vocabulary && typeof res.vocabulary === "object", "Envelope.vocabulary must be object");
  assert.ok(res.state !== undefined, "Envelope.state must be present");

  assertPlainJs(res.messages, "envelope.messages");
  assertPlainJs(res.diffs, "envelope.diffs");
  if (res.scene !== null) {
    assertPlainJs(res.scene, "envelope.scene");
  }
  assertPlainJs(res.vocabulary, "envelope.vocabulary");
  if (res.results !== undefined) {
    assertPlainJs(res.results, "envelope.results");
  }
  if (res.unlockHint !== undefined && res.unlockHint !== null) {
    assertPlainJs(res.unlockHint, "envelope.unlockHint");
  }
  if (opts.plainState && res.state !== null) {
    assertPlainJs(res.state, "envelope.state");
  }

  if (opts.ok !== undefined) {
    assert.equal(res.ok, opts.ok, `Expected envelope.ok === ${opts.ok} (messages: ${JSON.stringify(res.messages)})`);
  }
  if (opts.status !== undefined) {
    assert.equal(
      res.status,
      opts.status,
      `Expected envelope.status === ${opts.status}, got ${res.status} (messages: ${JSON.stringify(res.messages)})`,
    );
  }
  if (opts.messageIncludes !== undefined) {
    const joined = res.messages.join("\n");
    if (opts.messageIncludes instanceof RegExp) {
      assert.match(joined, opts.messageIncludes);
    } else {
      assert.ok(
        joined.toLowerCase().includes(String(opts.messageIncludes).toLowerCase()),
        `Expected messages to include '${opts.messageIncludes}', got ${JSON.stringify(res.messages)}`,
      );
    }
  }
}

export function assertSearchResultShape(hit, idx = 0) {
  assert.ok(hit && typeof hit === "object", `Search hit[${idx}] must be an object`);
  assert.ok(typeof hit.id === "string" && hit.id.length > 0, `hit[${idx}].id must be non-empty string`);
  assert.ok(typeof hit.kind === "string" && hit.kind.length > 0, `hit[${idx}].kind must be non-empty string`);
  assert.ok(typeof hit.title === "string" && hit.title.length > 0, `hit[${idx}].title must be non-empty string`);
  assert.equal(typeof hit.slug, "string", `hit[${idx}].slug must be string`);
  assert.ok(
    hit.roomId === null || (typeof hit.roomId === "string" && hit.roomId.length > 0),
    `hit[${idx}].roomId must be string or null, got ${String(hit.roomId)}`,
  );
  assert.equal(typeof hit.snippet, "string", `hit[${idx}].snippet must be string`);
  assert.equal(typeof hit.isContent, "boolean", `hit[${idx}].isContent must be boolean`);
}

export function assertUnlockHint(res, expected = {}) {
  assert.ok(res && typeof res === "object", "Expected response object for unlockHint check");
  assert.equal(res.status, 401, `Expected status 401 for unlockHint, got ${res.status}`);
  assert.ok(
    res.unlockHint && typeof res.unlockHint === "object",
    `Expected 401 response to include unlockHint object, got ${JSON.stringify(res.unlockHint)}`,
  );
  const hint = res.unlockHint;
  assert.ok(typeof hint.thingId === "string" && hint.thingId.length > 0, "unlockHint.thingId must be non-empty string");
  assert.ok(typeof hint.name === "string" && hint.name.length > 0, "unlockHint.name must be non-empty string");
  assert.ok(typeof hint.verb === "string" && hint.verb.length > 0, "unlockHint.verb must be non-empty string");

  if (expected.thingId !== undefined) {
    assert.equal(hint.thingId, expected.thingId);
  }
  if (expected.name !== undefined) {
    assert.equal(hint.name, expected.name);
  }
  if (expected.verb !== undefined) {
    assert.equal(hint.verb, expected.verb);
  }
}

export function assertLedgerSummary(summary, expectedEntries = null) {
  assert.ok(
    Array.isArray(summary) && summary.length >= 1,
    `Expected non-empty ledgerSummary array, got ${JSON.stringify(summary)}`,
  );
  for (let i = 0; i < summary.length; i += 1) {
    const item = summary[i];
    assert.ok(item && typeof item === "object", `ledgerSummary[${i}] must be object`);
    assert.ok(typeof item.kind === "string" && item.kind.length > 0, `ledgerSummary[${i}].kind must be non-empty string`);
    assert.ok(typeof item.label === "string" && item.label.length > 0, `ledgerSummary[${i}].label must be non-empty string`);
    assert.ok(
      Number.isInteger(item.count) && item.count >= 0,
      `ledgerSummary[${i}].count must be non-negative integer, got ${item.count}`,
    );
  }
  if (Array.isArray(expectedEntries)) {
    assert.equal(
      summary.length,
      expectedEntries.length,
      `Expected ${expectedEntries.length} ledgerSummary entries, got ${summary.length}: ${JSON.stringify(summary)}`,
    );
    for (let i = 0; i < expectedEntries.length; i += 1) {
      const exp = expectedEntries[i];
      const act = summary[i];
      if (exp.kind !== undefined) {
        assert.equal(act.kind, exp.kind);
      }
      if (exp.label !== undefined) {
        assert.equal(act.label, exp.label);
      }
      if (exp.count !== undefined) {
        assert.equal(act.count, exp.count);
      }
    }
  }
}

export function assertHotspotRect(rect, label = "hotspot") {
  assert.ok(rect && typeof rect === "object", `${label}: expected rect object`);
  for (const key of ["x", "y", "w", "h"]) {
    assert.ok(typeof rect[key] === "number" && Number.isFinite(rect[key]), `${label}.${key} must be finite number`);
  }
  assert.ok(rect.x >= 0 && rect.x <= 100, `${label}.x (${rect.x}) out of bounds 0..100`);
  assert.ok(rect.y >= 0 && rect.y <= 100, `${label}.y (${rect.y}) out of bounds 0..100`);
  assert.ok(rect.w > 0 && rect.w <= 100, `${label}.w (${rect.w}) out of bounds (0..100]`);
  assert.ok(rect.h > 0 && rect.h <= 100, `${label}.h (${rect.h}) out of bounds (0..100]`);
  assert.ok(rect.x + rect.w <= 100.0001, `${label}.x + w (${rect.x + rect.w}) out of bounds 0..100`);
  assert.ok(rect.y + rect.h <= 100.0001, `${label}.y + h (${rect.y + rect.h}) out of bounds 0..100`);
}

export function normalizeTocEntry(entry, idx = 0) {
  if (Array.isArray(entry) && entry.length >= 3) {
    return { level: entry[0], text: entry[1], id: entry[2] };
  }
  if (entry && typeof entry === "object") {
    return {
      level: entry.level,
      text: entry.text,
      id: entry.id !== undefined ? entry.id : entry.anchor,
    };
  }
  throw new assert.AssertionError({
    message: `TOC entry[${idx}] must be { level, text, id } or [level, text, id], got ${JSON.stringify(entry)}`,
  });
}

export function assertTocEntries(toc, expected = null) {
  assert.ok(Array.isArray(toc), `Expected TOC array, got ${typeof toc}`);
  const normalized = toc.map((entry, idx) => {
    const item = normalizeTocEntry(entry, idx);
    assert.ok(
      Number.isInteger(item.level) && item.level >= 1 && item.level <= 6,
      `TOC[${idx}].level must be 1..6, got ${item.level}`,
    );
    assert.ok(typeof item.text === "string" && item.text.length > 0, `TOC[${idx}].text must be non-empty string`);
    assert.ok(typeof item.id === "string" && item.id.length > 0, `TOC[${idx}].id must be non-empty string`);
    return item;
  });
  if (Array.isArray(expected)) {
    assert.deepEqual(normalized, expected);
  }
  return normalized;
}
