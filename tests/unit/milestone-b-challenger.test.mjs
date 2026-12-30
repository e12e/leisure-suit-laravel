import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  extractXanaduNodes,
  parseXanaduWikilink,
  renderMarkdown,
  renderMarkdownDom,
} from "../../adapters/browser/web/modes/markdown.js";
import { createComputerScreenController } from "../../adapters/browser/web/computer-ui.js";
import * as jsEntry from "../../dist/js-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const requireFromEdge = createRequire(
  new URL("../../adapters/edge/cloudflare/package.json", import.meta.url),
);
const { isoBase64URL, isoCBOR } = requireFromEdge("@simplewebauthn/server/helpers");
const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");

function normalizeD1Value(value) {
  if (value instanceof Uint8Array) return Array.from(value);
  return value;
}

function normalizeD1Row(row) {
  if (!row || typeof row !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeD1Value(v);
  }
  return out;
}

function validateBindParams(params) {
  for (let i = 0; i < params.length; i += 1) {
    if (params[i] === undefined) {
      throw new TypeError(
        `D1_TYPE_ERROR: Type 'undefined' not supported for bind parameter ${i + 1}`,
      );
    }
  }
}

function createD1Shim(schemaSql) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(schemaSql);

  function createBoundStatement(sql, boundParams = []) {
    const stmt = sqlite.prepare(sql);
    return {
      _sql: sql,
      _params: boundParams,
      bind(...args) {
        validateBindParams(args);
        return createBoundStatement(sql, args);
      },
      async first(columnName) {
        const row = stmt.get(...boundParams);
        if (row === undefined) return null;
        const normalized = normalizeD1Row(row);
        if (typeof columnName === "string") {
          return Object.hasOwn(normalized, columnName) ? normalized[columnName] : null;
        }
        return normalized;
      },
      async all() {
        const rows = stmt.all(...boundParams).map(normalizeD1Row);
        return { results: rows, success: true, meta: { duration: 0, changes: 0, last_row_id: 0 } };
      },
      async run() {
        const info = stmt.run(...boundParams);
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
      async raw(options = {}) {
        const rows = stmt.all(...boundParams).map(normalizeD1Row);
        const cols = stmt.columns().map((c) => c.name);
        const dataRows = rows.map((r) => cols.map((c) => r[c]));
        if (options?.columnNames) return [cols, ...dataRows];
        return dataRows;
      },
    };
  }

  return {
    _sqlite: sqlite,
    prepare(sql) {
      return createBoundStatement(sql, []);
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const results = [];
        for (const bound of statements) {
          const stmt = sqlite.prepare(bound._sql);
          const hasCols = stmt.columns().length > 0;
          if (hasCols) {
            const rows = stmt.all(...bound._params).map(normalizeD1Row);
            results.push({
              results: rows,
              success: true,
              meta: { duration: 0, changes: 0, last_row_id: 0 },
            });
          } else {
            const info = stmt.run(...bound._params);
            results.push({
              results: [],
              success: true,
              meta: {
                duration: 0,
                changes: Number(info.changes ?? 0),
                last_row_id: Number(info.lastInsertRowid ?? 0),
              },
            });
          }
        }
        sqlite.exec("COMMIT;");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  };
}

function concatBytes(...chunks) {
  const total = chunks.reduce((sum, item) => sum + item.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function uint32BE(v) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, false);
  return b;
}

function uint16BE(v) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, false);
  return b;
}

function sha256Bytes(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return new Uint8Array(crypto.createHash("sha256").update(bytes).digest());
}

function createVirtualAuthenticator(initialCounter = 0) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const cosePublicKey = isoCBOR.encode(
    new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, isoBase64URL.toBuffer(jwk.x)],
      [-3, isoBase64URL.toBuffer(jwk.y)],
    ]),
  );
  const credentialIdBytes = crypto.randomBytes(32);
  const credentialId = isoBase64URL.fromBuffer(credentialIdBytes);
  const aaguid = new Uint8Array(16);
  let counter = initialCounter;
  let storedUserHandle = null;

  return {
    credentialId,
    createRegistrationResponse(options, { origin, rpId, uv = true, up = true } = {}) {
      storedUserHandle = options.user.id;
      const rpIdHash = sha256Bytes(rpId || options.rp.id);
      const flags = (up ? 0x01 : 0x00) | (uv ? 0x04 : 0x00) | 0x08 | 0x10 | 0x40;
      const authData = concatBytes(
        rpIdHash,
        new Uint8Array([flags]),
        uint32BE(counter),
        aaguid,
        uint16BE(credentialIdBytes.length),
        credentialIdBytes,
        cosePublicKey,
      );
      const attestationObject = isoCBOR.encode(
        new Map([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData],
        ]),
      );
      const clientDataBytes = new TextEncoder().encode(
        JSON.stringify({
          type: "webauthn.create",
          challenge: options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          attestationObject: isoBase64URL.fromBuffer(attestationObject),
          transports: ["internal", "hybrid"],
        },
        clientExtensionResults: { credProps: { rk: true } },
      };
    },
    createAuthenticationResponse(options, { origin, rpId, uv = true, up = true } = {}) {
      counter += 1;
      const rpIdHash = sha256Bytes(rpId || options.rpId);
      const flags = (up ? 0x01 : 0x00) | (uv ? 0x04 : 0x00) | 0x08 | 0x10;
      const authData = concatBytes(rpIdHash, new Uint8Array([flags]), uint32BE(counter));
      const clientDataBytes = new TextEncoder().encode(
        JSON.stringify({
          type: "webauthn.get",
          challenge: options.challenge,
          origin,
          crossOrigin: false,
        }),
      );
      const sigBase = concatBytes(authData, sha256Bytes(clientDataBytes));
      const signature = new Uint8Array(crypto.sign("sha256", sigBase, privateKey));
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        authenticatorAttachment: "platform",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataBytes),
          authenticatorData: isoBase64URL.fromBuffer(authData),
          signature: isoBase64URL.fromBuffer(signature),
          userHandle: storedUserHandle || undefined,
        },
        clientExtensionResults: {},
      };
    },
  };
}

function createR2Mock() {
  const objects = new Map();
  return {
    objects,
    bucket: {
      async put(key, value, opts = {}) {
        const bytes =
          value instanceof Uint8Array
            ? new Uint8Array(value)
            : new Uint8Array(await new Response(value).arrayBuffer());
        objects.set(key, { bytes, httpMetadata: opts.httpMetadata || {} });
        return { key, size: bytes.byteLength };
      },
      async get(key) {
        const entry = objects.get(key);
        if (!entry) return null;
        return {
          key,
          size: entry.bytes.byteLength,
          httpMetadata: entry.httpMetadata,
          body: new ReadableStream({
            start(c) {
              c.enqueue(entry.bytes);
              c.close();
            },
          }),
        };
      },
      async delete(key) {
        objects.delete(key);
      },
    },
  };
}

async function callJson(env, origin, pathname, { method = "GET", body, cookie, headers = {} } = {}) {
  const reqHeaders = new Headers(headers);
  if (cookie) reqHeaders.set("cookie", cookie);
  if (body !== undefined && !(body instanceof FormData)) {
    reqHeaders.set("content-type", "application/json");
  }
  const request = new Request(`${origin}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  const response = await worker.fetch(request, env);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { response, status: response.status, json, text };
}

function setupEdgeHarness() {
  const ORIGIN = "https://lsl-edge.example.workers.dev";
  const RP_ID = "lsl-edge.example.workers.dev";
  const schemaSql = fs.readFileSync(
    path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"),
    "utf8",
  );
  const r2 = createR2Mock();
  const db = createD1Shim(schemaSql);
  const env = {
    DB: db,
    SITE_ASSETS: r2.bucket,
    WEBAUTHN_ORIGIN: ORIGIN,
    WEBAUTHN_RP_ID: RP_ID,
    ADMIN_HANDLES: "challenger_admin",
    EMAIL_PROVIDER: "console",
    ALLOW_CONSOLE_EMAIL: "true",
    EMAIL_HASH_PEPPER: "lsl-challenger-pepper-00000001",
    BYOK_MASTER_KEY: "lsl-challenger-master-0000000001",
    EMAIL_VERIFICATION_REQUIRED: "false",
  };

  async function registerUser(handle, displayName, email = null) {
    const auth = createVirtualAuthenticator(0);
    let emailVerificationToken;
    if (email) {
      const s = await callJson(env, ORIGIN, "/api/auth/email/register/start", {
        method: "POST",
        body: { handle, email },
      });
      assert.equal(s.status, 200);
      const v = await callJson(env, ORIGIN, "/api/auth/email/register/verify", {
        method: "POST",
        body: { handle, email, code: s.json.devCode },
      });
      assert.equal(v.status, 200);
      emailVerificationToken = v.json.emailVerificationToken;
    }
    const opts = await callJson(env, ORIGIN, "/api/auth/register/options", {
      method: "POST",
      body: { handle, displayName, emailVerificationToken },
    });
    assert.equal(opts.status, 200);
    const att = auth.createRegistrationResponse(opts.json.options, { origin: ORIGIN });
    const ver = await callJson(env, ORIGIN, "/api/auth/register/verify", {
      method: "POST",
      body: { challengeId: opts.json.challengeId, response: att },
    });
    assert.equal(ver.status, 200);
    const cookie = ver.response.headers.get("set-cookie").split(";")[0];
    return { auth, cookie, user: ver.json.user };
  }

  async function getStepUp(u, scope = "account_security") {
    const opts = await callJson(env, ORIGIN, "/api/auth/step-up/options", {
      method: "POST",
      cookie: u.cookie,
      body: { scope },
    });
    assert.equal(opts.status, 200);
    const att = u.auth.createAuthenticationResponse(opts.json.options, { origin: ORIGIN });
    const ver = await callJson(env, ORIGIN, "/api/auth/step-up/verify", {
      method: "POST",
      cookie: u.cookie,
      body: { challengeId: opts.json.challengeId, response: att },
    });
    assert.equal(ver.status, 200);
    return ver.json.grantToken;
  }

  return { ORIGIN, env, db, r2, registerUser, getStepUp };
}

const SAFE_WORLD_LSL = [
  "#lang lsl",
  'Title is "Challenger Garden".',
  "Deploy as web.",
  "A Note is a kind of thing.",
  "A Note has a text called slug and a text called title and a text called body and a boolean called published.",
  'Lobby is a room at "/lobby".',
  'VaultRoom is a room at "/vault".',
  'ArchiveRoom is a room at "/archive".',
  "VaultRoom is north of Lobby.",
  "ArchiveRoom is north of VaultRoom.",
  "VaultDoor is a thing in VaultRoom.",
  'ArchiveNote is a Note in ArchiveRoom with slug "arch-note" and title "Archive Note" and body "Far room note." and published true.',
  'PublicNote is a Note in Lobby with slug "pub-note" and title "Public Note" and body "Hello **Xanadu**." and published true.',
  'LockedRoomDefaultNote is a Note in VaultRoom with slug "locked-default" and title "Locked Default" and body "SECRET_IN_LOCKED_ROOM".',
  'LockedRoomPubTrueNote is a Note in VaultRoom with slug "locked-pub-true" and title "Locked PubTrue" and body "EXPLICIT_PUB_IN_LOCKED_ROOM" and published true.',
  "LockedDoorGuard is a thing in Lobby.",
  "The player starts in Lobby.",
  "The player starts not authenticated.",
  'Check entering VaultRoom when the player is not authenticated: refuse 401 with "Vault locked.".',
  'Before examining LockedDoorGuard when the player is not authenticated: refuse 401 with "Auth needed.".',
  "LobbyDesk is a scenery in Lobby.",
  'Instead of using LobbyDesk: open screen "spec" and say "Opening spec.".',
].join("\n");

test("Edge 5-Part Gate: stale version/snapshot, XSS, unsafe markup, and privilege escalations return 422 without mutating D1", async () => {
  const { ORIGIN, env, db, registerUser } = setupEdgeHarness();
  const owner = await registerUser("ch_owner", "Owner", "ch-owner@example.test");
  const contrib = await registerUser("ch_contrib", "Contrib", "ch-contrib@example.test");

  const createRes = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: owner.cookie,
    body: {
      slug: "gate-target",
      title: "Gate Target",
      world_template: "custom",
      lsl_source: SAFE_WORLD_LSL,
      published: true,
      visibility: "public",
    },
  });
  assert.equal(createRes.status, 201);
  const siteId = createRes.json.site.id;

  // Bump site to v2
  const bumpPatch = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: owner.cookie,
    body: {
      patch_kind: "lsl_diff",
      title: "Bump v2",
      base_version: 1,
      lsl_patch_source:
        SAFE_WORLD_LSL +
        '\nSecondNote is a Note in Lobby with slug "second" and title "Second" and body "Two." and published true.',
    },
  });
  assert.equal(bumpPatch.status, 201);
  const bumpMerge = await callJson(
    env,
    ORIGIN,
    `/api/sites/${siteId}/patches/${bumpPatch.json.patch.id}/merge`,
    { method: "POST", cookie: owner.cookie, body: {} },
  );
  assert.equal(bumpMerge.status, 200);
  const currentVer = bumpMerge.json.snapshot.version;
  const currentSnapId = bumpMerge.json.snapshot.id;

  const snapCountBefore = db._sqlite
    .prepare("SELECT COUNT(*) AS c FROM site_snapshots WHERE site_id = ?")
    .get(siteId).c;
  const stateBefore = db._sqlite
    .prepare("SELECT state_json FROM sites WHERE id = ?")
    .get(siteId).state_json;

  // Stale base_version < current_version
  const staleVerPatch = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: contrib.cookie,
    body: {
      patch_kind: "record_upsert",
      title: "Stale version",
      base_version: 1,
      payload: {
        record: {
          id: "stale-rec",
          kind: "Note",
          properties: { slug: "stale-rec", title: "Stale", body: "Body", published: true },
        },
      },
    },
  });
  assert.equal(staleVerPatch.status, 201);
  const staleVerMerge = await callJson(
    env,
    ORIGIN,
    `/api/sites/${siteId}/patches/${staleVerPatch.json.patch.id}/merge`,
    { method: "POST", cookie: owner.cookie, body: {} },
  );
  assert.equal(staleVerMerge.status, 422);
  assert.equal(staleVerMerge.json.checks.compile_and_budget.ok, false);

  // Mismatched base_snapshot_id
  const mismatchSnapPatch = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: contrib.cookie,
    body: {
      patch_kind: "record_upsert",
      title: "Mismatch snapshot",
      base_version: currentVer,
      base_snapshot_id: "snap_mismatched_999",
      payload: {
        record: {
          id: "mis-rec",
          kind: "Note",
          properties: { slug: "mis-rec", title: "Mis", body: "Body", published: true },
        },
      },
    },
  });
  assert.equal(mismatchSnapPatch.status, 201);
  const mismatchSnapMerge = await callJson(
    env,
    ORIGIN,
    `/api/sites/${siteId}/patches/${mismatchSnapPatch.json.patch.id}/merge`,
    { method: "POST", cookie: owner.cookie, body: {} },
  );
  assert.equal(mismatchSnapMerge.status, 422);
  assert.equal(mismatchSnapMerge.json.checks.compile_and_budget.ok, false);

  // Security & escalation matrix across lsl_diff, record_upsert, template_patch
  const rejectedPayloads = [
    {
      name: "lsl_diff svg ontoggle",
      patch_kind: "lsl_diff",
      lsl_patch_source:
        SAFE_WORLD_LSL +
        '\nX1 is a Note in Lobby with slug "x1" and body "<svg ontoggle=alert(1)>" and published true.',
    },
    {
      name: "record_upsert svg ontoggle",
      patch_kind: "record_upsert",
      payload: { record: { id: "x2", kind: "Note", properties: { slug: "x2", body: "<svg ontoggle=alert(1)>" } } },
    },
    {
      name: "template_patch details open onbegin",
      patch_kind: "template_patch",
      payload: { customTemplateHtml: "<main><details open onbegin=alert(1)>x</details></main>" },
    },
    {
      name: "record_upsert javascript url",
      patch_kind: "record_upsert",
      payload: { record: { id: "x3", kind: "Note", properties: { slug: "x3", body: "[x](javascript:alert(1))" } } },
    },
    {
      name: "template_patch javascript url",
      patch_kind: "template_patch",
      payload: { customTemplateHtml: '<a href="javascript:alert(1)">click</a>' },
    },
    {
      name: "lsl_diff ffi/unsafe",
      patch_kind: "lsl_diff",
      lsl_patch_source:
        SAFE_WORLD_LSL + '\nX4 is a Note in Lobby with slug "x4" and body "(require ffi/unsafe)".',
    },
    {
      name: "lsl_diff Allow anyone to",
      patch_kind: "lsl_diff",
      lsl_patch_source: SAFE_WORLD_LSL + "\nAllow anyone to create a Note.",
    },
    {
      name: "lsl_diff Allow everyone synonym",
      patch_kind: "lsl_diff",
      lsl_patch_source: SAFE_WORLD_LSL + "\nAllow everyone to create a Note.",
    },
    {
      name: "lsl_diff Allow anyone mid-line",
      patch_kind: "lsl_diff",
      lsl_patch_source:
        SAFE_WORLD_LSL + "\nHelper is a thing in Lobby. Allow anyone to create a Note.",
    },
    {
      name: "lsl_diff deploySurface escalation",
      patch_kind: "lsl_diff",
      lsl_patch_source: SAFE_WORLD_LSL.replace("Deploy as web.", "Deploy as hybrid."),
    },
    {
      name: "template_patch deploySurface escalation",
      patch_kind: "template_patch",
      payload: { deploySurface: "hybrid", customTemplateHtml: "<main>ok</main>" },
    },
    {
      name: "template_patch allowAnonymousWrite escalation",
      patch_kind: "template_patch",
      payload: { allowAnonymousWrite: true, customTemplateHtml: "<main>ok</main>" },
    },
  ];

  for (const item of rejectedPayloads) {
    const sub = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
      method: "POST",
      cookie: contrib.cookie,
      body: {
        patch_kind: item.patch_kind,
        title: item.name,
        base_version: currentVer,
        base_snapshot_id: currentSnapId,
        lsl_patch_source: item.lsl_patch_source,
        payload: item.payload,
      },
    });
    assert.equal(sub.status, 201, `submit ${item.name}`);
    const m = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches/${sub.json.patch.id}/merge`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    });
    assert.equal(m.status, 422, `expected 422 for ${item.name}, got ${m.status}`);
    if (item.name.startsWith("lsl_diff Allow ")) {
      assert.equal(m.json.checks.static_policy_diff.ok, false, `${item.name} must fail static_policy_diff`);
    }
  }

  // Compiled blueprint exports allowPolicies for Allow anyone/everyone rules
  const compiledAllowBp = jsEntry.getBlueprint(
    jsEntry.initCustomWorld(SAFE_WORLD_LSL + "\nAllow everyone to create a Note."),
  );
  assert.ok(Array.isArray(compiledAllowBp.allowPolicies) && compiledAllowBp.allowPolicies.length >= 1);

  const snapCountAfter = db._sqlite
    .prepare("SELECT COUNT(*) AS c FROM site_snapshots WHERE site_id = ?")
    .get(siteId).c;
  const stateAfter = db._sqlite
    .prepare("SELECT state_json FROM sites WHERE id = ?")
    .get(siteId).state_json;
  assert.equal(snapCountAfter, snapCountBefore);
  assert.equal(stateAfter, stateBefore);

  // Concurrent patch merge race: one succeeds (200), loser returns 409 (not 500) with exactly +1 snapshot
  const concA = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: contrib.cookie,
    body: {
      patch_kind: "record_upsert",
      title: "Concurrent A",
      base_version: currentVer,
      base_snapshot_id: currentSnapId,
      payload: {
        record: {
          id: "conc-a",
          kind: "Note",
          properties: { slug: "conc-a", title: "Concurrent A", body: "Safe A", published: true },
        },
      },
    },
  });
  const concB = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: contrib.cookie,
    body: {
      patch_kind: "record_upsert",
      title: "Concurrent B",
      base_version: currentVer,
      base_snapshot_id: currentSnapId,
      payload: {
        record: {
          id: "conc-b",
          kind: "Note",
          properties: { slug: "conc-b", title: "Concurrent B", body: "Safe B", published: true },
        },
      },
    },
  });
  assert.equal(concA.status, 201);
  assert.equal(concB.status, 201);
  const [mergeA, mergeB] = await Promise.all([
    callJson(env, ORIGIN, `/api/sites/${siteId}/patches/${concA.json.patch.id}/merge`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    }),
    callJson(env, ORIGIN, `/api/sites/${siteId}/patches/${concB.json.patch.id}/merge`, {
      method: "POST",
      cookie: owner.cookie,
      body: {},
    }),
  ]);
  const sortedConc = [mergeA.status, mergeB.status].sort((a, b) => a - b);
  assert.equal(sortedConc[0], 200);
  assert.ok(
    sortedConc[1] === 409 || sortedConc[1] === 422,
    `expected 409 or 422 for concurrent merge loser, got ${sortedConc[1]}`,
  );
  assert.equal(
    db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_snapshots WHERE site_id = ?").get(siteId).c,
    snapCountBefore + 1,
  );
  assert.equal(
    db._sqlite.prepare("SELECT version FROM sites WHERE id = ?").get(siteId).version,
    currentVer + 1,
  );

  // Nonexistent source_site_id on POST /api/sites/:id/patches -> 404 (not 500 FK error)
  const missingSrc = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: contrib.cookie,
    body: {
      patch_kind: "record_upsert",
      title: "Bad source",
      base_version: currentVer + 1,
      source_site_id: "site_does_not_exist_999",
      payload: { record: { id: "ok1", kind: "Note", properties: { slug: "ok1" } } },
    },
  });
  assert.equal(missingSrc.status, 404);
});

test("Edge rollback to empty-lsl_source base snapshot deletes stale site_specs rows", async () => {
  const { ORIGIN, env, db, registerUser } = setupEdgeHarness();
  const owner = await registerUser("rb_owner", "RB Owner", "rb-owner@example.test");

  const siteRes = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: owner.cookie,
    body: {
      slug: "rb-empty-base",
      title: "Rollback Empty Base",
      world_template: "client-homepage",
      published: true,
      visibility: "public",
    },
  });
  assert.equal(siteRes.status, 201);
  const siteId = siteRes.json.site.id;

  assert.equal(
    db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_specs WHERE site_id = ?").get(siteId).c,
    0,
  );

  const guards = Array.from(
    { length: 10 },
    (_, i) =>
      `G${i} is a thing in Home.\nBefore examining G${i} when the player is not authenticated: refuse 401 with "Auth".`,
  ).join("\n");

  const upgradeSub = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: owner.cookie,
    body: {
      patch_kind: "lsl_diff",
      title: "Add LSL spec",
      base_version: 1,
      lsl_patch_source: [
        "#lang lsl",
        'Title is "Upgraded".',
        'Home is a room at "/home".',
        "The player starts in Home.",
        "The player starts not authenticated.",
        guards,
      ].join("\n"),
    },
  });
  assert.equal(upgradeSub.status, 201);
  const upgradeMerge = await callJson(
    env,
    ORIGIN,
    `/api/sites/${siteId}/patches/${upgradeSub.json.patch.id}/merge`,
    { method: "POST", cookie: owner.cookie, body: {} },
  );
  assert.equal(upgradeMerge.status, 200);
  assert.equal(
    db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_specs WHERE site_id = ?").get(siteId).c,
    1,
  );

  const rbRes = await callJson(
    env,
    ORIGIN,
    `/api/sites/${siteId}/patches/${upgradeSub.json.patch.id}/rollback`,
    { method: "POST", cookie: owner.cookie, body: {} },
  );
  assert.equal(rbRes.status, 200);
  assert.equal(
    db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_specs WHERE site_id = ?").get(siteId).c,
    0,
  );

  // Empty-lsl_source base site must still reject Allow anyone/everyone rules via static_policy_diff
  const allowEmptySub = await callJson(env, ORIGIN, `/api/sites/${siteId}/patches`, {
    method: "POST",
    cookie: owner.cookie,
    body: {
      patch_kind: "lsl_diff",
      title: "Allow anyone on empty-lsl_source base",
      base_version: 3,
      lsl_patch_source: [
        "#lang lsl",
        'Title is "Upgraded".',
        "A Post is a kind of thing.",
        "A Post has a text called body.",
        'Home is a room at "/home".',
        "The player starts in Home.",
        "The player starts not authenticated.",
        guards,
        "Allow anyone to create a Post.",
      ].join("\n"),
    },
  });
  assert.equal(allowEmptySub.status, 201);
  const allowEmptyMerge = await callJson(
    env,
    ORIGIN,
    `/api/sites/${siteId}/patches/${allowEmptySub.json.patch.id}/merge`,
    { method: "POST", cookie: owner.cookie, body: {} },
  );
  assert.equal(allowEmptyMerge.status, 422);
  assert.equal(allowEmptyMerge.json.checks.static_policy_diff.ok, false);
});

test("Voiceover Pack creation is atomic on invalid (422) or oversized (413) later clips", async () => {
  const { ORIGIN, env, db, r2, registerUser } = setupEdgeHarness();
  const owner = await registerUser("vo_owner", "VO Owner", "vo-owner@example.test");

  const siteRes = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: owner.cookie,
    body: {
      slug: "vo-atomic-site",
      title: "VO Atomic",
      world_template: "custom",
      lsl_source: SAFE_WORLD_LSL,
      published: true,
      visibility: "public",
    },
  });
  assert.equal(siteRes.status, 201);
  const siteId = siteRes.json.site.id;

  const validOggB64 = Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00", "latin1").toString(
    "base64",
  );
  const badBytesB64 = Buffer.from("NOT_AUDIO_MZ", "utf8").toString("base64");

  const invalidRes = await callJson(env, ORIGIN, `/api/sites/${siteId}/voiceover-packs`, {
    method: "POST",
    cookie: owner.cookie,
    body: {
      title: "Bad Later Clip",
      locale: "en-GB",
      clips: [
        { targetLabel: "Clip 0", dataB64: validOggB64 },
        { targetLabel: "Clip 1", dataB64: badBytesB64 },
      ],
    },
  });
  assert.equal(invalidRes.status, 422);
  assert.equal(r2.objects.size, 0);
  assert.equal(db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_media").get().c, 0);
  assert.equal(db._sqlite.prepare("SELECT COUNT(*) AS c FROM voiceover_packs").get().c, 0);
  assert.equal(db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_voiceovers").get().c, 0);

  const bigClip = Buffer.alloc(6 * 1024 * 1024);
  bigClip.write("OggS", 0, "latin1");
  const oversizeRes = await callJson(env, ORIGIN, `/api/sites/${siteId}/voiceover-packs`, {
    method: "POST",
    cookie: owner.cookie,
    body: {
      title: "Oversize Later Clip",
      locale: "en-GB",
      clips: [
        { targetLabel: "Clip 0", dataB64: validOggB64 },
        { targetLabel: "Clip 1", dataB64: bigClip.toString("base64") },
      ],
    },
  });
  assert.equal(oversizeRes.status, 413);
  assert.equal(r2.objects.size, 0);
  assert.equal(db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_media").get().c, 0);
  assert.equal(db._sqlite.prepare("SELECT COUNT(*) AS c FROM voiceover_packs").get().c, 0);
  assert.equal(db._sqlite.prepare("SELECT COUNT(*) AS c FROM site_voiceovers").get().c, 0);
});

test("Public transclusion blocks default locked-room records, enforces sha256 409, and returns 451 when quarantined", async () => {
  const { ORIGIN, env, registerUser, getStepUp } = setupEdgeHarness();
  const owner = await registerUser("tr_owner", "TR Owner", "tr-owner@example.test");
  const admin = await registerUser("challenger_admin", "Admin", "tr-admin@example.test");

  const siteRes = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: owner.cookie,
    body: {
      slug: "tr-world",
      title: "TR World",
      world_template: "custom",
      lsl_source: SAFE_WORLD_LSL,
      published: true,
      visibility: "public",
    },
  });
  assert.equal(siteRes.status, 201);
  const siteId = siteRes.json.site.id;

  const okRes = await callJson(
    env,
    ORIGIN,
    "/api/sites/public/tr_owner/tr-world/transclude/pub-note",
  );
  assert.equal(okRes.status, 200);
  assert.match(okRes.json.sha256, /^[0-9a-f]{64}$/);

  // Record in locked VaultRoom must not leak (neither default nor explicit published:true)
  const lockedDefaultRes = await callJson(
    env,
    ORIGIN,
    "/api/sites/public/tr_owner/tr-world/transclude/locked-default",
  );
  assert.equal(lockedDefaultRes.status, 404);

  const lockedPubTrueRes = await callJson(
    env,
    ORIGIN,
    "/api/sites/public/tr_owner/tr-world/transclude/locked-pub-true",
  );
  assert.equal(lockedPubTrueRes.status, 404);

  // sha256 mismatch -> 409
  const hashMismatchRes = await callJson(
    env,
    ORIGIN,
    `/api/sites/public/tr_owner/tr-world/transclude/pub-note?sha256=${"0".repeat(64)}`,
  );
  assert.equal(hashMismatchRes.status, 409);

  // Quarantined -> 451
  const qRes = await callJson(env, ORIGIN, "/api/admin/quarantine", {
    method: "POST",
    cookie: admin.cookie,
    headers: { "x-lsl-stepup": await getStepUp(admin, "account_security") },
    body: { target_type: "site", target_id: siteId, quarantined: true, reason: "Quarantine test" },
  });
  assert.equal(qRes.status, 200);

  const quarantinedTr = await callJson(
    env,
    ORIGIN,
    "/api/sites/public/tr_owner/tr-world/transclude/pub-note",
  );
  assert.equal(quarantinedTr.status, 451);
});

test("Cross-tenant 403 isolation and CoW site_media R2 preservation in both deletion orders", async () => {
  const { ORIGIN, env, r2, registerUser } = setupEdgeHarness();
  const owner = await registerUser("iso_owner", "Owner", "iso-owner@example.test");
  const forker = await registerUser("iso_forker", "Forker", "iso-forker@example.test");
  const outsider = await registerUser("iso_outsider", "Outsider", "iso-outsider@example.test");
  const tier1 = await registerUser("iso_tier1", "Tier1");

  const pubSite = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: owner.cookie,
    body: {
      slug: "iso-pub",
      title: "Iso Pub",
      world_template: "custom",
      lsl_source: SAFE_WORLD_LSL,
      published: true,
      visibility: "public",
    },
  });
  assert.equal(pubSite.status, 201);
  const pubId = pubSite.json.site.id;

  const privSite = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: owner.cookie,
    body: {
      slug: "iso-priv",
      title: "Iso Priv",
      world_template: "custom",
      lsl_source: SAFE_WORLD_LSL,
      published: false,
      visibility: "private",
    },
  });
  assert.equal(privSite.status, 201);
  const privId = privSite.json.site.id;

  const validOggB64 = Buffer.from("OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00", "latin1").toString(
    "base64",
  );
  const samplePatch = await callJson(env, ORIGIN, `/api/sites/${pubId}/patches`, {
    method: "POST",
    cookie: forker.cookie,
    body: {
      patch_kind: "record_upsert",
      title: "Sample",
      base_version: 1,
      payload: { record: { id: "s1", kind: "Note", properties: { slug: "s1", body: "hi" } } },
    },
  });
  assert.equal(samplePatch.status, 201);

  assert.equal(
    (
      await callJson(env, ORIGIN, `/api/sites/${privId}/fork`, {
        method: "POST",
        cookie: outsider.cookie,
        body: { slug: "stolen" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await callJson(env, ORIGIN, `/api/sites/${privId}/patches`, {
        method: "POST",
        cookie: outsider.cookie,
        body: {
          patch_kind: "record_upsert",
          title: "x",
          payload: { record: { id: "z", kind: "Note", properties: {} } },
        },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await callJson(env, ORIGIN, `/api/sites/${pubId}/patches/${samplePatch.json.patch.id}/merge`, {
        method: "POST",
        cookie: outsider.cookie,
        body: {},
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await callJson(
        env,
        ORIGIN,
        `/api/sites/${pubId}/patches/${samplePatch.json.patch.id}/rollback`,
        { method: "POST", cookie: outsider.cookie, body: {} },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await callJson(env, ORIGIN, `/api/sites/${privId}/voiceover-packs`, {
        method: "POST",
        cookie: outsider.cookie,
        body: {
          title: "Priv VO",
          locale: "en-GB",
          clips: [{ targetLabel: "c0", dataB64: validOggB64 }],
        },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await callJson(env, ORIGIN, "/api/admin/quarantine", {
        method: "POST",
        cookie: outsider.cookie,
        body: { target_type: "site", target_id: pubId, quarantined: true, reason: "x" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await callJson(env, ORIGIN, `/api/admin/users/${tier1.user.id}/trust-tier`, {
        method: "POST",
        cookie: outsider.cookie,
        body: { trust_tier: 3 },
      })
    ).status,
    403,
  );

  // CoW R2 media preservation across both delete orders (parent-first and fork-first)
  const samplePng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const uploadForm = (name) => {
    const fd = new FormData();
    fd.append("file", new Blob([samplePng], { type: "image/png" }), name);
    fd.append("assetKind", "plate");
    return fd;
  };

  // Order 1: parent deleted first -> fork retains R2 blob until fork deleted
  const up1 = await callJson(env, ORIGIN, "/api/sites/iso-pub/assets", {
    method: "POST",
    cookie: owner.cookie,
    headers: { origin: ORIGIN },
    body: uploadForm("pic1.png"),
  });
  assert.equal(up1.status, 201);
  const key1 = Array.from(r2.objects.keys()).find((k) => k.includes("/iso-pub/"));
  assert.ok(key1 && r2.objects.has(key1));

  const fork1 = await callJson(env, ORIGIN, `/api/sites/${pubId}/fork`, {
    method: "POST",
    cookie: forker.cookie,
    body: { slug: "cow-fork-a" },
  });
  assert.equal(fork1.status, 201);

  assert.equal(
    (await callJson(env, ORIGIN, "/api/sites/iso-pub", { method: "DELETE", cookie: owner.cookie }))
      .status,
    200,
  );
  assert.equal(r2.objects.has(key1), true);

  assert.equal(
    (await callJson(env, ORIGIN, "/api/sites/cow-fork-a", { method: "DELETE", cookie: forker.cookie }))
      .status,
    200,
  );
  assert.equal(r2.objects.has(key1), false);

  // Order 2: fork deleted first -> parent retains R2 blob
  const src2 = await callJson(env, ORIGIN, "/api/sites", {
    method: "POST",
    cookie: owner.cookie,
    body: {
      slug: "iso-pub-2",
      title: "Iso Pub 2",
      world_template: "custom",
      lsl_source: SAFE_WORLD_LSL,
      published: true,
      visibility: "public",
    },
  });
  assert.equal(src2.status, 201);
  const up2 = await callJson(env, ORIGIN, "/api/sites/iso-pub-2/assets", {
    method: "POST",
    cookie: owner.cookie,
    headers: { origin: ORIGIN },
    body: uploadForm("pic2.png"),
  });
  assert.equal(up2.status, 201);
  const key2 = Array.from(r2.objects.keys()).find((k) => k.includes("/iso-pub-2/"));
  assert.ok(key2 && r2.objects.has(key2));

  const fork2 = await callJson(env, ORIGIN, `/api/sites/${src2.json.site.id}/fork`, {
    method: "POST",
    cookie: forker.cookie,
    body: { slug: "cow-fork-b" },
  });
  assert.equal(fork2.status, 201);

  assert.equal(
    (await callJson(env, ORIGIN, "/api/sites/cow-fork-b", { method: "DELETE", cookie: forker.cookie }))
      .status,
    200,
  );
  assert.equal(r2.objects.has(key2), true);
});

test("Differential Xanadu parity: markdown.js vs compiled core/format.rkt on valid syntax and XSS rejection", () => {
  const validHash = "a".repeat(64);
  const trMd = `[[transclude:@handle/slug/p/record-slug@v1#sha256=${validHash}]]`;
  const stMd = "[[world:@handle/slug/room|Label]]";
  const stNoLabelMd = "[[world:@handle/slug/room]]";

  assert.equal(renderMarkdown(trMd, []), jsEntry.markdownToHtml(trMd));
  assert.equal(renderMarkdown(stMd, []), jsEntry.markdownToHtml(stMd));
  assert.equal(renderMarkdown(stNoLabelMd, []), jsEntry.markdownToHtml(stNoLabelMd));

  const xssInputs = [
    "[[transclude:@a/b/p/<script>@v1]]",
    "[[world:@a/b/r|<img src=x onerror=alert(1)>]]",
    "[[world:@a/b/r|javascript:alert(1)]]",
    "[[transclude:@UPPER/Slug/p/Rec@v1]]",
    "[[transclude:@a/b/p/rec@v0]]",
    `[[transclude:@a/b/p/rec#sha256=${validHash}]]`,
    `[[transclude:@a/b/p/rec@v1#sha256=${"A".repeat(64)}]]`,
  ];

  for (const input of xssInputs) {
    assert.equal(parseXanaduWikilink(input.slice(2, -2)), null);
    assert.equal(extractXanaduNodes(input).length, 0);
    const htmlJs = renderMarkdown(input, []);
    const htmlRkt = jsEntry.markdownToHtml(input);
    assert.equal(htmlJs.includes("<script"), false);
    assert.equal(htmlRkt.includes("<script"), false);
    assert.equal(htmlJs.includes("<img"), false);
    assert.equal(htmlRkt.includes("<img"), false);
    assert.equal(/\s+onerror=/i.test(htmlJs.replace(/&lt;[^&]*&gt;/g, "")), false);
    assert.equal(/\s+onerror=/i.test(htmlRkt.replace(/&lt;[^&]*&gt;/g, "")), false);
    assert.equal(htmlJs.includes("stage-portal-link"), false);
    assert.equal(htmlRkt.includes("stage-portal-link"), false);
    assert.equal(htmlJs.includes("xanadu-transclusion"), false);
    assert.equal(htmlRkt.includes("xanadu-transclusion"), false);
  }

  const domDoc = {
    createElement(tag) {
      const node = {
        tagName: tag.toUpperCase(),
        children: [],
        attributes: new Map(),
        listeners: new Map(),
        dataset: {},
        className: "",
        href: "",
        src: "",
        alt: "",
        type: "",
        textContent: "",
        append(...kids) {
          for (const k of kids) {
            if (k && typeof k === "object") node.children.push(k);
            else if (k !== undefined && k !== null) node.children.push({ tagName: "#TEXT", textContent: String(k), children: [] });
          }
        },
        setAttribute(k, v) {
          node.attributes.set(k, String(v));
        },
        addEventListener() {},
      };
      return node;
    },
    createTextNode(t) {
      return { tagName: "#TEXT", textContent: String(t ?? ""), children: [] };
    },
  };
  const domOut = renderMarkdownDom(domDoc, `${trMd}\n\n${stMd}`, [
    { xanaduSource: "@handle/slug/p/record-slug@v1", properties: { body: "<svg ontoggle=alert(1)>" } },
  ]);
  const elements = [];
  const walkDom = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.tagName && node.tagName !== "#TEXT") elements.push(node);
    for (const c of node.children || []) walkDom(c);
  };
  walkDom(domOut);
  assert.equal(elements.some((el) => el.tagName === "SVG" || el.tagName === "SCRIPT"), false);
  assert.equal(
    elements.some((el) => Array.from(el.attributes?.keys?.() || []).some((k) => /^on/i.test(k))),
    false,
  );
});

test("Browser CLI Shell & Modal: non-adjacent cd /route, locked room refusal, new, open, and Esc/Step Back restoration", async () => {
  class MiniEl {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this._text = "";
      this.id = "";
      this.name = "";
      this.className = "";
      this.type = "";
      this.value = "";
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.returnValue = "";
      this.colSpan = 1;
      this.rows = 2;
      this.required = false;
      this.placeholder = "";
      this.htmlFor = "";
    }
    get textContent() {
      return this.children.length === 0
        ? this._text
        : this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    get options() {
      return this.children.filter((c) => c.tagName === "OPTION");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") {
          n.parentElement = this;
          this.children.push(n);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this._text = "";
      this.append(...nodes);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    async dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        await fn({ type, target: this, preventDefault() {}, stopPropagation() {}, ...ev });
      }
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    showModal() {
      this.open = true;
    }
    close(val = "") {
      this.open = false;
      this.returnValue = val;
      for (const fn of this.listeners.get("close") || []) {
        fn({ type: "close", target: this });
      }
    }
    findAll(pred) {
      const out = [];
      const walk = (n) => {
        if (pred(n)) out.push(n);
        for (const c of n.children || []) walk(c);
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      const attrMatch = sel.match(/^\[([^=\]]+)="([^"]*)"\]$/);
      if (attrMatch) {
        const attrKey = attrMatch[1];
        const dataCamel = attrKey.startsWith("data-")
          ? attrKey.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
          : null;
        return (
          this.findAll(
            (n) =>
              n.getAttribute(attrKey) === attrMatch[2] ||
              (dataCamel && n.dataset?.[dataCamel] === attrMatch[2]),
          )[0] || null
        );
      }
      if (sel.startsWith("#")) return this.findAll((n) => n.id === sel.slice(1))[0] || null;
      if (sel.startsWith(".")) {
        const cls = sel.slice(1);
        return this.findAll((n) => (n.className || "").split(/\s+/).includes(cls))[0] || null;
      }
      return this.findAll((n) => n.tagName === sel.toUpperCase())[0] || null;
    }
    querySelectorAll(sel) {
      const attrMatch = sel.match(/^\[([^=\]]+)="([^"]*)"\]$/);
      if (attrMatch) {
        return this.findAll((n) => n.getAttribute(attrMatch[1]) === attrMatch[2]);
      }
      if (sel.startsWith(".")) {
        const cls = sel.slice(1);
        return this.findAll((n) => (n.className || "").split(/\s+/).includes(cls));
      }
      return this.findAll((n) => n.tagName === sel.toUpperCase());
    }
  }

  const doc = {
    activeElement: null,
    createElement: (tag) => new MiniEl(tag, doc),
    createTextNode: (t) => ({ tagName: "#TEXT", textContent: String(t ?? ""), children: [] }),
  };

  let world = jsEntry.initCustomWorld(SAFE_WORLD_LSL);
  let scene = { ...jsEntry.getScene(world), sitemap: jsEntry.getSitemap(world) };
  const closedEvents = [];

  const dialogEl = doc.createElement("dialog");
  const triggerBtn = doc.createElement("button");
  triggerBtn.focus();

  const controller = createComputerScreenController({
    dialogEl,
    doc,
    specSource: SAFE_WORLD_LSL,
    getSitemap: () => jsEntry.getSitemap(world),
    onTravelRoom: async (roomId) => {
      const res = jsEntry.runAction(world, "travel", roomId, "", { "http-route?": true });
      if (res.state) world = res.state;
      if (res.scene) scene = { ...res.scene, sitemap: jsEntry.getSitemap(world) };
      return { ...res, scene };
    },
    onExecuteAction: async ({ verb, direct, indirect, payload }) => {
      const res = jsEntry.runAction(world, verb, direct || "", indirect || "", payload || {});
      if (res.state) world = res.state;
      if (res.scene) scene = { ...res.scene, sitemap: jsEntry.getSitemap(world) };
      return { ...res, scene };
    },
    onClose: (reason, snap) => closedEvents.push({ reason, activeRoomId: snap?.activeRoomId }),
  });

  // 3-arg open() signature used by app.js preserves target tab
  controller.open(scene, jsEntry.getBlueprint(world), {
    tab: "spec",
    mode: "browse",
    kind: "",
    sitemap: jsEntry.getSitemap(world),
  });
  assert.equal(controller.getState().tab, "spec");
  controller.close();

  // Open Vintage -> CLI Shell and test `open <record>`, `cd /route`, locked `cd /vault`, and `new <kind>`
  controller.open(scene, { previousFocusElement: triggerBtn, tab: "vintage" });
  await dialogEl.findAll((n) => n.dataset?.vintageMode === "cli-shell")[0].dispatch("click");

  async function runCli(cmd) {
    const inp = dialogEl.findAll((n) => n.dataset?.computerRole === "cli-input")[0];
    const form = dialogEl.findAll((n) => n.className === "computer-cli-form")[0];
    assert.ok(inp && form);
    inp.value = cmd;
    await form.dispatch("submit");
    await new Promise((r) => setTimeout(r, 0));
  }

  await runCli("open Public Note");
  assert.equal(controller.getState().tab, "form");
  assert.equal(controller.getState().recordId, "publicnote");
  assert.equal(controller.getState().isNewRecord, false);

  controller.switchTab("vintage");
  await dialogEl.findAll((n) => n.dataset?.vintageMode === "cli-shell")[0].dispatch("click");
  await runCli("cd /archive");
  assert.equal(scene.room.id, "archiveroom");

  await runCli("cd /vault");
  assert.equal(scene.room.id, "archiveroom");

  await runCli("new Note");
  assert.equal(controller.getState().tab, "form");
  assert.equal(controller.getState().isNewRecord, true);

  // Opening a record by slug after `new <kind>` resets isNewRecord to false
  controller.switchTab("vintage");
  await dialogEl.findAll((n) => n.dataset?.vintageMode === "cli-shell")[0].dispatch("click");
  await runCli("open pub-note");
  assert.equal(controller.getState().tab, "form");
  assert.equal(controller.getState().recordId, "publicnote");
  assert.equal(controller.getState().isNewRecord, false);

  // Esc restores focus and records activeRoomId
  await dialogEl.dispatch("keydown", { key: "Escape" });
  assert.equal(controller.getState().open, false);
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(closedEvents[closedEvents.length - 1].reason, "escape");

  // Step Back restores focus and records updated activeRoomId
  controller.open(scene, { previousFocusElement: triggerBtn, tab: "form" });
  const stepBackBtn = dialogEl.querySelector('[data-computer-action="step-back"]');
  assert.ok(stepBackBtn);
  await stepBackBtn.dispatch("click");
  assert.equal(controller.getState().open, false);
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(closedEvents[closedEvents.length - 1].reason, "step-back");
  assert.equal(closedEvents[closedEvents.length - 1].activeRoomId, "archiveroom");
});
