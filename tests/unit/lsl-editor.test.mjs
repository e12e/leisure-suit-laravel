import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { tokenizeLsl } from "../../dist/js-entry.js";
import { fallbackTokenizeLsl } from "../../adapters/browser/web/transport.js";
import {
  createLslCodeEditor,
  renderHighlightedLslPre,
} from "../../adapters/browser/web/modes/lsl-editor.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function createMockDoc() {
  const makeNode = (tag) => {
    const el = {
      tagName: String(tag).toUpperCase(),
      id: "",
      className: "",
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      scrollTop: 0,
      scrollLeft: 0,
      selectionStart: 0,
      selectionEnd: 0,
      _value: "",
      _text: "",
      get value() {
        return this._value;
      },
      set value(v) {
        this._value = String(v ?? "");
      },
      get textContent() {
        if (this.children.length > 0) {
          return this.children.map((c) => c.textContent ?? c._text ?? "").join("");
        }
        return this._text;
      },
      set textContent(v) {
        this.children = [];
        this._text = String(v ?? "");
      },
      setAttribute(k, v) {
        this.attributes.set(k, String(v));
      },
      append(...nodes) {
        for (const n of nodes) {
          if (n && n._isFragment) {
            this.children.push(...n.children);
          } else {
            this.children.push(n);
          }
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
      },
      addEventListener(type, fn) {
        this.listeners.set(type, fn);
      },
      focus() {},
    };
    return el;
  };
  return {
    createElement: (tag) => makeNode(tag),
    createTextNode: (t) => ({ _text: String(t), textContent: String(t) }),
    createDocumentFragment: () => ({
      _isFragment: true,
      children: [],
      append(...nodes) {
        this.children.push(...nodes);
      },
    }),
  };
}

test("dist/js-entry.js tokenizeLsl reconstructs #lang lsl source and highlights token classes", () => {
  const sample = [
    "#lang lsl",
    "# comment line",
    'Title is "Night Owl".',
    "A Drink has a number called price.",
    'Lobby is a room at "/".',
    'East from Lobby is Patio at "/patio".',
    "",
  ].join("\n");

  const rktTokens = tokenizeLsl(sample);
  assert.equal(Array.isArray(rktTokens), true);
  assert.equal(rktTokens.map((t) => t.text).join(""), sample);
  assert.equal(rktTokens[0].type, "directive");
  assert.equal(rktTokens.some((t) => t.type === "comment"), true);
  assert.equal(rktTokens.some((t) => t.type === "string"), true);
  assert.equal(rktTokens.some((t) => t.type === "direction"), true);
  assert.equal(rktTokens.some((t) => t.type === "type"), true);

  const fallbackTokens = fallbackTokenizeLsl(sample);
  assert.equal(fallbackTokens.map((t) => t.text).join(""), sample);
});

test("createLslCodeEditor and renderHighlightedLslPre use pure DOM spans with #lsl-spec-editor contract", () => {
  const doc = createMockDoc();
  const sample = '#lang lsl\nTitle is "Paper Wiki".\nLobby is a room at "/".';
  const editor = createLslCodeEditor({
    doc,
    id: "lsl-spec-editor",
    initialValue: sample,
    tokenize: tokenizeLsl,
    errors: [{ line: 2, column: 1, message: "Sample warning" }],
  });

  assert.equal(editor.textarea.id, "lsl-spec-editor");
  assert.equal(editor.getValue(), sample);
  const pre = renderHighlightedLslPre(doc, sample, tokenizeLsl);
  assert.equal(pre.textContent, sample);

  const editorCode = fs.readFileSync(
    path.join(REPO_ROOT, "adapters/browser/web/modes/lsl-editor.js"),
    "utf8",
  );
  assert.equal(/innerHTML|outerHTML/.test(editorCode), false);
});
