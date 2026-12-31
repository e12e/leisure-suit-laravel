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

      // Zero-JS /shop/* SSR, splash cookie flow, PRG cart/checkout, and WAF inside workerd
      const shopHome = await mfOk.dispatchFetch("https://lsl.updraft.work/shop");
      assert.equal(shopHome.status, 200);
      const shopCsp = shopHome.headers.get("content-security-policy") || "";
      assert.match(shopCsp, /script-src 'none'/);
      assert.match(shopCsp, /worker-src 'none'/);
      const shopHtml = await shopHome.text();
      assert.doesNotMatch(shopHtml, /<script\b/i);
      assert.doesNotMatch(shopHtml, /<[^>]*\son[a-z]+\s*=/i);
      assert.match(shopHtml, /Canvas Zipper Tool Bag/);
      assert.match(shopHtml, /class="wfw-panel wfw-splash"/);

      const dismissRes = await mfOk.dispatchFetch("https://lsl.updraft.work/shop/splash/dismiss", {
        method: "POST",
        redirect: "manual",
        headers: {
          origin: "https://lsl.updraft.work",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "returnTo=%2Fshop",
      });
      assert.equal(dismissRes.status, 303);
      const splashCookie = dismissRes.headers.get("set-cookie").split(";")[0];
      assert.equal(splashCookie, "lsl_shop_splash_seen=1");

      const shopNoSplash = await mfOk.dispatchFetch("https://lsl.updraft.work/shop", {
        headers: { cookie: splashCookie },
      });
      const shopNoSplashHtml = await shopNoSplash.text();
      assert.equal(shopNoSplashHtml.includes('class="wfw-panel wfw-splash"'), false);
      assert.match(shopNoSplashHtml, /Reset Intro/);

      const addCartRes = await mfOk.dispatchFetch(
        "https://lsl.updraft.work/shop/cart/add/canvas-zipper-tool-bag",
        {
          method: "POST",
          redirect: "manual",
          headers: {
            origin: "https://lsl.updraft.work",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: "qty=2&returnTo=%2Fshop%2Forder",
        },
      );
      assert.equal(addCartRes.status, 303);
      assert.equal(addCartRes.headers.get("location"), "/shop/order");
      const cartCookie = addCartRes.headers
        .getSetCookie()
        .find((c) => c.startsWith("lsl_shop_cart="))
        .split(";")[0];

      const orderRes = await mfOk.dispatchFetch("https://lsl.updraft.work/shop/order", {
        headers: { cookie: cartCookie },
      });
      assert.equal(orderRes.status, 200);
      const orderHtml = await orderRes.text();
      assert.doesNotMatch(orderHtml, /<script\b/i);
      assert.match(orderHtml, /Canvas Zipper Tool Bag/);
      assert.match(orderHtml, /\$29\.98/);

      const checkoutRes = await mfOk.dispatchFetch("https://lsl.updraft.work/shop/checkout", {
        method: "POST",
        redirect: "manual",
        headers: {
          origin: "https://lsl.updraft.work",
          cookie: cartCookie,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "costCenter=WORKGROUP-TEST",
      });
      assert.equal(checkoutRes.status, 303);
      assert.equal(checkoutRes.headers.get("location"), "/shop/order-history");
      const ordersCookie = checkoutRes.headers
        .getSetCookie()
        .find((c) => c.startsWith("lsl_shop_orders="))
        .split(";")[0];

      const historyRes = await mfOk.dispatchFetch("https://lsl.updraft.work/shop/order-history", {
        headers: { cookie: ordersCookie },
      });
      assert.equal(historyRes.status, 200);
      const historyHtml = await historyRes.text();
      assert.doesNotMatch(historyHtml, /<script\b/i);
      assert.match(historyHtml, /PO-\d{14}-[A-F0-9]{6}/);
      assert.match(historyHtml, /WORKGROUP-TEST/);

      const tamperedRes = await mfOk.dispatchFetch("https://lsl.updraft.work/shop/order", {
        headers: { cookie: "lsl_shop_cart=v1.eyJpdGVtcyI6W3sicCI6MSwicSI6MX1dfQ.tamperedsig" },
      });
      assert.equal(tamperedRes.status, 200);
      assert.match(await tamperedRes.text(), /Your workgroup requisition cart is empty/);

      const envProbeRes = await mfOk.dispatchFetch("https://lsl.updraft.work/.env");
      assert.equal(envProbeRes.status, 403);
    } finally {
      await mfOk?.dispose?.();
      await mfRedirect?.dispose?.();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
