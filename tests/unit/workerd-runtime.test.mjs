import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "../../adapters/edge/cloudflare/node_modules/esbuild/lib/main.js";
import {
  Miniflare,
  convertV4MiniflareOptions,
} from "../../adapters/edge/cloudflare/node_modules/miniflare/dist/src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const EDGE_DIR = path.join(REPO_ROOT, "adapters/edge/cloudflare");
const EDGE_CONFIG_TS = fs.readFileSync(path.join(EDGE_DIR, "cloudflare.config.ts"), "utf8");
const SCHEMA_SQL = fs.readFileSync(path.join(EDGE_DIR, "schema.sql"), "utf8");

function parseEdgeConfigCompatibility(configText) {
  const dateMatch = configText.match(/\bcompatibilityDate\s*:\s*["']([^"']+)["']/);
  const flagsMatch = configText.match(/\bcompatibilityFlags\s*:\s*\[([^\]]*)\]/);
  const compatibilityDate = dateMatch ? dateMatch[1] : "2025-04-01";
  const compatibilityFlags = flagsMatch
    ? Array.from(flagsMatch[1].matchAll(/["']([^"']+)["']/g), (m) => m[1])
    : ["nodejs_compat"];
  return { compatibilityDate, compatibilityFlags };
}

async function bundleWorkerForWorkerd() {
  const result = await esbuild.build({
    entryPoints: [path.join(EDGE_DIR, "src/worker.js")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["browser", "module", "main"],
    external: ["node:*", "cloudflare:*"],
  });
  return result.outputFiles[0].text;
}

async function applySchemaToD1(db, sqlText) {
  const cleaned = sqlText
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  for (const rawStmt of cleaned.split(";")) {
    const stmt = rawStmt.trim();
    if (stmt) {
      await db.prepare(stmt).run();
    }
  }
}

test(
  "workerd (Miniflare) executes outbound email fetch and registration flow without redirect errors",
  { timeout: 30_000 },
  async () => {
    const capturedEmails = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        if (req.url === "/mail-ok") {
          capturedEmails.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.url === "/mail-redirect") {
          res.writeHead(302, { location: "https://evil.example/steal" });
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    server.unref();
    let mfOk = null;
    let mfRedirect = null;

    try {
      const { port } = server.address();
      const script = await bundleWorkerForWorkerd();
      const scriptPath = path.join(EDGE_DIR, "src/worker.js");
      const { compatibilityDate, compatibilityFlags } = parseEdgeConfigCompatibility(EDGE_CONFIG_TS);

      mfOk = new Miniflare(
        convertV4MiniflareOptions({
          modules: true,
          script,
          scriptPath,
          compatibilityDate,
          compatibilityFlags,
          d1Databases: ["DB"],
          r2Buckets: ["SITE_ASSETS"],
          bindings: {
            WEBAUTHN_RP_ID: "lsl.updraft.work",
            WEBAUTHN_ORIGIN: "https://lsl.updraft.work",
            BYOK_MASTER_KEY: "workerd-runtime-test-master-key-000001",
            EMAIL_VERIFICATION_REQUIRED: "true",
            EMAIL_PROVIDER: "webhook",
            EMAIL_WEBHOOK_URL: `http://127.0.0.1:${port}/mail-ok`,
            STATELESS_CHALLENGES: "true",
          },
        }),
      );

      mfRedirect = new Miniflare(
        convertV4MiniflareOptions({
          modules: true,
          script,
          scriptPath,
          compatibilityDate,
          compatibilityFlags,
          d1Databases: ["DB"],
          r2Buckets: ["SITE_ASSETS"],
          bindings: {
            WEBAUTHN_RP_ID: "lsl.updraft.work",
            WEBAUTHN_ORIGIN: "https://lsl.updraft.work",
            BYOK_MASTER_KEY: "workerd-runtime-test-master-key-000001",
            EMAIL_VERIFICATION_REQUIRED: "true",
            EMAIL_PROVIDER: "webhook",
            EMAIL_WEBHOOK_URL: `http://127.0.0.1:${port}/mail-redirect`,
            STATELESS_CHALLENGES: "true",
          },
        }),
      );

      const dbOk = await mfOk.getD1Database("DB");
      await applySchemaToD1(dbOk, SCHEMA_SQL);
      const dbRedir = await mfRedirect.getD1Database("DB");
      await applySchemaToD1(dbRedir, SCHEMA_SQL);

      const meRes = await mfOk.dispatchFetch("https://lsl.updraft.work/api/auth/me", {
        method: "GET",
      });
      assert.equal(meRes.status, 200);
      const meJson = await meRes.json();
      assert.equal(meJson.emailVerificationRequired, true);
      assert.equal(meJson.emailProviderConfigured, true);

      const startRes = await mfOk.dispatchFetch(
        "https://lsl.updraft.work/api/auth/email/register/start",
        {
          method: "POST",
          headers: {
            origin: "https://lsl.updraft.work",
            "content-type": "application/json",
          },
          body: JSON.stringify({ handle: "e12e", email: "test@example.org" }),
        },
      );
      const startJson = await startRes.json();
      assert.equal(startRes.status, 200, JSON.stringify(startJson));
      assert.equal(startJson.sent, true);
      assert.equal(capturedEmails.length, 1);
      assert.match(String(capturedEmails[0].code), /^\d{6}$/);
      assert.match(String(capturedEmails[0].magicUrl), /^https:\/\/lsl\.updraft\.work\/\?emailVerifyToken=/);

      const verifyRes = await mfOk.dispatchFetch(
        "https://lsl.updraft.work/api/auth/email/register/verify",
        {
          method: "POST",
          headers: {
            origin: "https://lsl.updraft.work",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            handle: "e12e",
            email: "test@example.org",
            code: capturedEmails[0].code,
          }),
        },
      );
      assert.equal(verifyRes.status, 200);
      const verifyJson = await verifyRes.json();
      assert.equal(verifyJson.verified, true);
      assert.ok(String(verifyJson.emailVerificationToken || "").startsWith("ev1."));

      const redirRes = await mfRedirect.dispatchFetch(
        "https://lsl.updraft.work/api/auth/email/register/start",
        {
          method: "POST",
          headers: {
            origin: "https://lsl.updraft.work",
            "content-type": "application/json",
          },
          body: JSON.stringify({ handle: "e12e", email: "test@example.org" }),
        },
      );
      assert.equal(redirRes.status, 502);
      const redirJson = await redirRes.json();
      assert.equal(redirJson.code, "EMAIL_DELIVERY_FAILED");
      assert.match(redirJson.error, /unexpected redirect \(302\)/i);

      // Phase 3A: /shop is AOT static ASSETS (not Worker SSR); Worker serves thin D1/R2/WAF inside workerd
      assert.equal(EDGE_CONFIG_TS.includes('"/shop"'), false, "runWorkerFirst must omit /shop");
      assert.equal(EDGE_CONFIG_TS.includes('"/shop/*"'), false, "runWorkerFirst must omit /shop/*");
      assert.equal(
        fs.existsSync(path.join(EDGE_DIR, "src/edge/shop-ssr.js")),
        false,
        "shop-ssr.js must be deleted",
      );

      const distShopIndex = path.join(REPO_ROOT, "dist/shop/index.html");
      if (fs.existsSync(distShopIndex)) {
        const shopHtml = fs.readFileSync(distShopIndex, "utf8");
        assert.doesNotMatch(shopHtml, /<script\b/i);
        assert.doesNotMatch(shopHtml, /<[^>]*\son[a-z]+\s*=/i);
        assert.match(shopHtml, /Canvas Zipper Tool Bag/);
      }

      const envProbeRes = await mfOk.dispatchFetch("https://lsl.updraft.work/.env");
      assert.equal(envProbeRes.status, 403);

      // Seed D1 user + sites + R2 static files inside workerd and verify thin Worker serving, private Passkey gate, and RSS
      const r2 = await mfOk.getR2Bucket("SITE_ASSETS");
      await dbOk
        .prepare("INSERT INTO users (id, handle, display_name, passkey_user_id) VALUES (?, ?, ?, ?)")
        .bind("u1", "ada", "Ada Lovelace", "puid-workerd-1")
        .run();
      await dbOk
        .prepare(
          "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, visibility) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          "s-pub",
          "u1",
          "workshop",
          "Ada Workshop",
          "custom",
          JSON.stringify({
            currentRoom: "desk",
            things: [
              {
                id: "note-1",
                kind: "post",
                name: "Note 1",
                properties: { title: "Hello Static", slug: "hello-static", body: "Built ahead of time.", published: true },
              },
            ],
          }),
          1,
          "public",
        )
        .run();
      await dbOk
        .prepare(
          "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, visibility) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("s-priv", "u1", "vault-notes", "Private Vault", "custom", JSON.stringify({ currentRoom: "vault", things: [] }), 1, "private")
        .run();
      await dbOk
        .prepare(
          "INSERT INTO sites (id, owner_user_id, slug, title, world_template, state_json, published, visibility) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("s-unbuilt", "u1", "draft-site", "Unbuilt Site", "custom", JSON.stringify({ currentRoom: "desk", things: [] }), 1, "public")
        .run();

      await r2.put("sites/u1/workshop/static/index.html", "<!doctype html><html><body><h1>Ada Static Home</h1></body></html>", {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: { csp: "none" },
      });
      await r2.put("sites/u1/workshop/static/p/hello-static.html", "<!doctype html><html><body><article>Hello Static</article></body></html>", {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: { csp: "none" },
      });
      await r2.put("sites/u1/vault-notes/static/index.html", "<!doctype html><html><body>Secret</body></html>", {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: { csp: "none" },
      });

      const pubHome = await mfOk.dispatchFetch("https://lsl.updraft.work/u/ada/workshop");
      assert.equal(pubHome.status, 200);
      assert.match(pubHome.headers.get("content-security-policy") || "", /script-src 'none'/);
      assert.equal(pubHome.headers.get("x-content-type-options"), "nosniff");
      assert.equal(pubHome.headers.get("cache-control"), "public, max-age=60");
      assert.match(await pubHome.text(), /Ada Static Home/);

      const pubArticle = await mfOk.dispatchFetch("https://lsl.updraft.work/u/ada/workshop/p/hello-static");
      assert.equal(pubArticle.status, 200);
      assert.match(await pubArticle.text(), /Hello Static/);

      const pubFeed = await mfOk.dispatchFetch("https://lsl.updraft.work/u/ada/workshop/feed.xml");
      assert.equal(pubFeed.status, 200);
      assert.match(pubFeed.headers.get("content-type") || "", /application\/rss\+xml/i);
      assert.match(await pubFeed.text(), /<title>Hello Static<\/title>/);

      const privGate = await mfOk.dispatchFetch("https://lsl.updraft.work/u/ada/vault-notes");
      assert.equal(privGate.status, 401);
      assert.equal(privGate.headers.get("cache-control"), "private, no-store");

      const unbuiltRes = await mfOk.dispatchFetch("https://lsl.updraft.work/u/ada/draft-site");
      assert.equal(unbuiltRes.status, 404);
      const unbuiltJson = await unbuiltRes.json();
      assert.equal(unbuiltJson.code, "STATIC_NOT_BUILT");
    } finally {
      await mfOk?.dispose?.();
      await mfRedirect?.dispose?.();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
