import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  enqueuePendingVoteSubmission,
  flushPendingVoteSubmissions,
  listPendingVoteSubmissions,
  parseVoteCommand,
} from "../../adapters/browser/web/vote-board.js";
import { deleteUserMedia, listUserMedia } from "../../adapters/browser/web/storage.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function createVoteTestD1(initialSql = "") {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (initialSql) sqlite.exec(initialSql);
  function makeBound(sql, params = []) {
    const stmt = sqlite.prepare(sql);
    return {
      _sql: sql,
      _params: params,
      bind(...args) {
        return makeBound(sql, args);
      },
      async first() {
        const row = stmt.get(...params);
        return row === undefined ? null : { ...row };
      },
      async all() {
        return { results: stmt.all(...params).map((r) => ({ ...r })), success: true };
      },
      async run() {
        const info = stmt.run(...params);
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  return {
    _sqlite: sqlite,
    prepare(sql) {
      return makeBound(sql, []);
    },
    async batch(stmts) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const out = [];
        for (const b of stmts) {
          const stmt = sqlite.prepare(b._sql);
          if (stmt.columns().length > 0) {
            out.push({ results: stmt.all(...b._params).map((r) => ({ ...r })), success: true });
          } else {
            const info = stmt.run(...b._params);
            out.push({ results: [], success: true, meta: { changes: Number(info.changes ?? 0) } });
          }
        }
        sqlite.exec("COMMIT;");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 1 };
    },
  };
}

async function seedSession(db, { userId, handle, credId, sessionId, sessionToken }) {
  const tokenHash = crypto.createHash("sha256").update(sessionToken).digest("hex");
  await db
    .prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)")
    .bind(userId, handle, handle, `pk-${userId}`)
    .run();
  await db
    .prepare(
      "INSERT INTO passkey_credentials (id, user_id, passkey_user_id, credential_public_key, credential_device_type) VALUES (?, ?, ?, ?, 'singleDevice')",
    )
    .bind(credId, userId, `pk-${userId}`, new Uint8Array([1, 2, 3]))
    .run();
  await db
    .prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .bind(sessionId, userId, tokenHash, Date.now() + 3600_000)
    .run();
  return `lsl_session=${sessionToken}`;
}

test("parseVoteCommand recognizes suggestion and vote board commands without hijacking gameplay verbs", () => {
  assert.deepEqual(parseVoteCommand("vote board"), { matched: true, action: "open", title: "" });
  assert.deepEqual(parseVoteCommand("show suggestions"), { matched: true, action: "open", title: "" });
  assert.deepEqual(parseVoteCommand("suggest Add hint bell in Floppies\"R\"us"), {
    matched: true,
    action: "suggest",
    title: "Add hint bell in Floppies\"R\"us",
  });
  assert.deepEqual(parseVoteCommand("Well I want to suggest brighter alley lanterns"), {
    matched: true,
    action: "suggest",
    title: "brighter alley lanterns",
  });
  assert.equal(parseVoteCommand("examine PowerBuilder Sign").matched, false);
  assert.equal(parseVoteCommand("use Self Host Desk").matched, false);
  assert.equal(parseVoteCommand("change poster to retro neon").matched, false);
});

test("Edge /api/votes & /api/admin/votes workflow: submit, upvote ranking, duplicate consolidation, triage, and cron digest", async () => {
  const schemaSql = fs.readFileSync(path.join(REPO_ROOT, "adapters/edge/cloudflare/schema.sql"), "utf8");
  const db = createVoteTestD1(schemaSql);
  const env = {
    DB: db,
    ADMIN_HANDLES: "e12e",
    SUPER_ADMIN_HANDLES: "e12e",
  };
  const { default: worker } = await import("../../adapters/edge/cloudflare/src/worker.js");
  const { clusterSimilarSuggestions } = await import("../../adapters/edge/cloudflare/src/edge/votes.js");

  const guestCookie = await seedSession(db, {
    userId: "u-player",
    handle: "traveler",
    credId: "cred-player",
    sessionId: "sess-player",
    sessionToken: "tok-player",
  });
  const adminCookie = await seedSession(db, {
    userId: "u-admin",
    handle: "e12e",
    credId: "cred-admin",
    sessionId: "sess-admin",
    sessionToken: "tok-admin",
  });

  // 1. Submit three suggestions while walking through worlds
  const c1 = await worker.fetch(
    new Request("https://example.test/api/votes", {
      method: "POST",
      headers: { cookie: guestCookie, origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({
        title: "Add keyboard shortcut for room hints",
        details: "H key should open hints quickly.",
        worldId: "leftys-bar",
        roomId: "alley",
        roomName: "The Back Alley",
      }),
    }),
    env,
  );
  assert.equal(c1.status, 201);
  const s1 = (await c1.json()).suggestion;
  assert.equal(s1.votesCount, 1);

  const c2 = await worker.fetch(
    new Request("https://example.test/api/votes", {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({
        title: "Export offline tutorial as PDF booklet",
        worldId: "webapp-tutorial",
        roomId: "lesson-1",
        roomName: "Lesson 1",
        voterId: "anon-v2",
      }),
    }),
    env,
  );
  assert.equal(c2.status, 201);
  const s2 = (await c2.json()).suggestion;

  const c3 = await worker.fetch(
    new Request("https://example.test/api/votes", {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({
        title: "Keyboard shortcut for room hints please",
        worldId: "leftys-bar",
        roomId: "leftys-bar",
        roomName: "Leftys Bar",
        voterId: "anon-v3",
      }),
    }),
    env,
  );
  assert.equal(c3.status, 201);
  const s3 = (await c3.json()).suggestion;

  // 2. Two additional upvotes on s2 push it above s1
  for (const vid of ["anon-v4", "anon-v5"]) {
    const up = await worker.fetch(
      new Request(`https://example.test/api/votes/${s2.id}/upvote`, {
        method: "POST",
        headers: { origin: "https://example.test", "content-type": "application/json" },
        body: JSON.stringify({ voterId: vid }),
      }),
      env,
    );
    assert.equal(up.status, 200);
    assert.equal((await up.json()).voted, true);
  }

  // Toggle by same voter decrements back cleanly
  const toggleDown = await worker.fetch(
    new Request(`https://example.test/api/votes/${s2.id}/upvote`, {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ voterId: "anon-v5" }),
    }),
    env,
  );
  assert.equal((await toggleDown.json()).voted, false);

  const listTop = await (await worker.fetch(new Request("https://example.test/api/votes"), env)).json();
  assert.equal(listTop.ok, true);
  assert.equal(listTop.suggestions[0].id, s2.id, "Most-voted suggestion must rank first");
  assert.equal(listTop.suggestions[0].votesCount, 2);

  // 3. Non-admin triage & consolidation rejected with 403
  const playerTriage = await worker.fetch(
    new Request(`https://example.test/api/admin/votes/${s1.id}`, {
      method: "PATCH",
      headers: { cookie: guestCookie, origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ status: "prioritized", priority: 20 }),
    }),
    env,
  );
  assert.equal(playerTriage.status, 403);

  const playerCons = await worker.fetch(
    new Request("https://example.test/api/admin/votes/consolidate", {
      method: "POST",
      headers: { cookie: guestCookie, origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    env,
  );
  assert.equal(playerCons.status, 403);

  // 4. Scheduled hourly worker run builds a digest with duplicate clusters
  await worker.scheduled({}, env);
  const digestsRes = await worker.fetch(
    new Request("https://example.test/api/admin/votes/digests", {
      headers: { cookie: adminCookie },
    }),
    env,
  );
  assert.equal(digestsRes.status, 200);
  const digestsJson = await digestsRes.json();
  assert.equal(digestsJson.digests.length, 1);
  assert.equal(digestsJson.digests[0].cadence, "hourly");
  assert.ok(digestsJson.digests[0].duplicateClusterCount >= 1);

  const clusters = clusterSimilarSuggestions(listTop.suggestions);
  assert.ok(clusters.some((cl) => cl.members.some((m) => m.id === s1.id) && cl.members.some((m) => m.id === s3.id)));

  // 5. Admin merges duplicate s3 -> s1, combining unique votes
  const mergeRes = await worker.fetch(
    new Request(`https://example.test/api/admin/votes/${s3.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ mergedIntoId: s1.id }),
    }),
    env,
  );
  assert.equal(mergeRes.status, 200);
  const mergeJson = await mergeRes.json();
  assert.equal(mergeJson.suggestion.status, "merged");
  assert.equal(mergeJson.mergedInto.votesCount, 2);

  // 6. Admin prioritizes s1 and marks s2 implemented
  const prioRes = await worker.fetch(
    new Request(`https://example.test/api/admin/votes/${s1.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ status: "prioritized", priority: 50, adminNote: "Scheduled for v4.2" }),
    }),
    env,
  );
  assert.equal((await prioRes.json()).suggestion.priority, 50);

  const implRes = await worker.fetch(
    new Request(`https://example.test/api/admin/votes/${s2.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ status: "implemented" }),
    }),
    env,
  );
  assert.equal((await implRes.json()).suggestion.status, "implemented");

  db._sqlite.close();
});

test("offline vote submissions queue locally and flush automatically when online", async () => {
  await enqueuePendingVoteSubmission({
    title: "Add offline PDF cheat sheet",
    details: "Helpful during flights",
    worldId: "oregon-trail",
    roomId: "independence",
    roomName: "Independence Square",
  });
  const pendingBefore = await listPendingVoteSubmissions();
  assert.equal(pendingBefore.length, 1);

  const posted = [];
  const res = await flushPendingVoteSubmissions({
    isOnline: () => true,
    fetchImpl: async (url, init) => {
      posted.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, status: 201 }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(res.syncedVotesCount, 1);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.title, "Add offline PDF cheat sheet");
  assert.equal((await listPendingVoteSubmissions()).length, 0);

  // Clean up any leftover local fallback items
  for (const row of await listUserMedia("vote-submission")) {
    await deleteUserMedia(row.id);
  }
});
