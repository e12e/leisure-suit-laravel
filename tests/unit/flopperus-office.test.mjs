import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createVaultController } from "../../adapters/browser/web/auth/vault.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

function createMiniDom() {
  class MiniElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentElement = null;
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.className = "";
      this.id = "";
      this.type = "";
      this.value = "";
      this.placeholder = "";
      this.textContent = "";
      this.disabled = false;
      this.focused = false;
      this.scrolledIntoView = false;
      this.open = false;
    }

    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        n.parentElement = this;
        this.children.push(n);
      }
    }

    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }

    addEventListener(evt, fn) {
      if (!this.listeners.has(evt)) this.listeners.set(evt, []);
      this.listeners.get(evt).push(fn);
    }

    showModal() {
      this.open = true;
    }

    close() {
      this.open = false;
    }

    focus() {
      this.focused = true;
    }

    scrollIntoView() {
      this.scrolledIntoView = true;
    }

    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }

    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (sel === "[data-vault-provider]" && ch.dataset?.vaultProvider) {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }

    querySelector(sel) {
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (sel === "[data-vault-key-input]" && ch.dataset?.vaultKeyInput) {
            return ch;
          }
          const nested = walk(ch);
          if (nested) return nested;
        }
        return null;
      };
      return walk(this);
    }
  }

  return {
    createElement: (tag) => new MiniElement(tag),
  };
}

test("createVaultController.openDialog({ provider }) renders data-vault-provider and focuses key input", async () => {
  const doc = createMiniDom();
  const dialogEl = doc.createElement("dialog");
  const bodyEl = doc.createElement("div");
  const statusEl = doc.createElement("p");
  const closeBtnEl = doc.createElement("button");

  const controller = createVaultController({
    dialogEl,
    bodyEl,
    statusEl,
    closeBtnEl,
    doc,
    app: {
      getAuthController: () => ({
        getState: () => ({ edgeAvailable: true, authenticated: true }),
      }),
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, masterConfigured: true, keys: [] }),
    }),
  });

  await controller.openDialog({ provider: "cloudflare_pages" });

  assert.equal(dialogEl.open, true);
  const cards = bodyEl.querySelectorAll("[data-vault-provider]");
  assert.ok(cards.length >= 5);
  const cfCard = cards.find((c) => c.dataset.vaultProvider === "cloudflare_pages");
  assert.ok(cfCard, "Expected cloudflare_pages provider card");
  assert.equal(cfCard.scrolledIntoView, true);
  const cfInput = cfCard.querySelector("[data-vault-key-input]");
  assert.ok(cfInput, "Expected data-vault-key-input on Cloudflare Pages key input");
  assert.equal(cfInput.focused, true);
});

test("Flopperus Loft assets exist in dist/ or source web assets after build", () => {
  const webAssets = path.join(ROOT, "adapters", "browser", "web", "assets");
  const distAssets = path.join(ROOT, "dist", "assets");
  const requiredRel = [
    "flopperus-plate.webp",
    "flopperus-plate.png",
    "flopperus-noir-plate.webp",
    "flopperus.svg",
    path.join("posters", "flopperus-sign.webp"),
  ];
  for (const rel of requiredRel) {
    assert.ok(
      fs.existsSync(path.join(webAssets, rel)),
      `Missing source web asset: ${rel}`,
    );
    if (fs.existsSync(distAssets)) {
      assert.ok(
        fs.existsSync(path.join(distAssets, rel)),
        `Missing dist web asset: ${rel}`,
      );
    }
  }
});
