import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  fallbackMarkdownExcerpt,
  renderMarkdown,
  renderMarkdownDom,
} from "../../adapters/browser/web/modes/markdown.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function makeTableDom() {
  const doc = {
    createElement: (tag) => new El(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt ?? "") }),
  };
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.listeners = new Map();
      this._text = "";
      this.id = "";
      this.className = "";
      this.href = "";
      this.dataset = {};
      this.style = {};
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === "object") this.children.push(n);
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    querySelectorAll(sel) {
      const out = [];
      const tags = sel.split(",").map((s) => s.trim().toUpperCase());
      const walk = (n) => {
        for (const c of n.children || []) {
          if (tags.includes(c.tagName)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  return doc;
}

test("renderMarkdown and renderMarkdownDom render GFM pipe tables with alignment, \\| unescaping, padding/truncation, and zero-row tbody", () => {
  const md = [
    "| Name | Left | Center | Right |",
    "|---|:---|:---:|---:|",
    "| `A\\|B` | [[page-a|Page A]] | **bold** | 100 |",
    "| Short |",
    "| Over | 1 | 2 | 3 | extra |",
  ].join("\n");

  const pageIndex = [
    { id: "page-a", name: "Page A", properties: { title: "Page A", slug: "page-a" } },
  ];

  const html = renderMarkdown(md, pageIndex);
  assert.match(html, /^<div class="md-table-wrap"><table class="md-table"><thead><tr>/);
  assert.ok(html.includes("<th>Name</th>"));
  assert.ok(html.includes('<th style="text-align:left">Left</th>'));
  assert.ok(html.includes('<th style="text-align:center">Center</th>'));
  assert.ok(html.includes('<th style="text-align:right">Right</th>'));
  assert.ok(html.includes("<td><code>A|B</code></td>"));
  assert.ok(html.includes('<td style="text-align:left"><a href="#wiki/page-a" class="wikilink" data-wikilink="page-a">Page A</a></td>'));
  assert.ok(html.includes('<td style="text-align:center"><strong>bold</strong></td>'));
  assert.ok(html.includes('<td style="text-align:right">100</td>'));
  assert.ok(html.includes('<tr><td>Short</td><td style="text-align:left"></td><td style="text-align:center"></td><td style="text-align:right"></td></tr>'));
  assert.ok(html.includes('<tr><td>Over</td><td style="text-align:left">1</td><td style="text-align:center">2</td><td style="text-align:right">3</td></tr>'));
  assert.equal(html.includes("extra"), false);

  const doc = makeTableDom();
  const dom = renderMarkdownDom(doc, md, pageIndex);
  const wraps = dom.querySelectorAll("div");
  assert.equal(wraps.length, 1);
  assert.equal(wraps[0].className, "md-table-wrap");
  const tables = dom.querySelectorAll("table");
  assert.equal(tables.length, 1);
  assert.equal(tables[0].className, "md-table");
  const ths = dom.querySelectorAll("th");
  assert.equal(ths.length, 4);
  assert.equal(ths[0].style.textAlign, undefined);
  assert.equal(ths[1].style.textAlign, "left");
  assert.equal(ths[2].style.textAlign, "center");
  assert.equal(ths[3].style.textAlign, "right");
  const bodyRows = dom.querySelectorAll("tbody")[0].querySelectorAll("tr");
  assert.equal(bodyRows.length, 3);
  assert.equal(bodyRows[1].querySelectorAll("td").length, 4);
  assert.equal(bodyRows[2].querySelectorAll("td").length, 4);

  const headerOnly = "| Col |\n|---|\n";
  assert.equal(
    renderMarkdown(headerOnly, []),
    '<div class="md-table-wrap"><table class="md-table"><thead><tr><th>Col</th></tr></thead><tbody></tbody></table></div>',
  );
  const domEmpty = renderMarkdownDom(makeTableDom(), headerOnly, []);
  assert.equal(domEmpty.querySelectorAll("tbody").length, 1);
  assert.equal(domEmpty.querySelectorAll("tbody")[0].querySelectorAll("tr").length, 0);
});

test("renderMarkdown and renderMarkdownDom neutralize XSS payloads inside table cells", () => {
  const xssMd = [
    "| <script>alert(1)</script> | [Bad](javascript:alert(1)) |",
    "|---|---|",
    "| <img src=x onerror=alert(1)> | [[bad\" onmouseover=\"alert(1)]] |",
  ].join("\n");

  const html = renderMarkdown(xssMd, []);
  assert.equal(/<(script|img|svg|iframe)/i.test(html), false);
  assert.equal(/href\s*=\s*"\s*javascript:/i.test(html), false);
  assert.equal(/"\s+on\w+\s*=/i.test(html), false);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));

  const dom = renderMarkdownDom(makeTableDom(), xssMd, []);
  assert.equal(dom.querySelectorAll("script,img").length, 0);
  const tds = dom.querySelectorAll("td");
  assert.equal(tds[0].textContent, "<img src=x onerror=alert(1)>");
});

test("ordered lists, unordered lists, transitions, and <hr class=\"md-hr\"> render cleanly and ignore fenced code", () => {
  const md = [
    "1. Alpha",
    "2. Beta",
    "- Gamma",
    "+ Delta",
    "",
    "---",
    "***",
    "___",
    "",
    "```md",
    "| Not | A Table |",
    "|---|---|",
    "---",
    "```",
  ].join("\n");

  const html = renderMarkdown(md, []);
  assert.ok(html.includes("<ol><li>Alpha</li><li>Beta</li></ol>"));
  assert.ok(html.includes("<ul><li>Gamma</li><li>Delta</li></ul>"));
  assert.equal((html.match(/<hr class="md-hr">/g) || []).length, 3);
  assert.equal(html.includes("<table"), false);

  const dom = renderMarkdownDom(makeTableDom(), md, []);
  assert.equal(dom.querySelectorAll("ol").length, 1);
  assert.equal(dom.querySelectorAll("ol")[0].querySelectorAll("li").length, 2);
  assert.equal(dom.querySelectorAll("ul").length, 1);
  assert.equal(dom.querySelectorAll("ul")[0].querySelectorAll("li").length, 2);
  const hrs = dom.querySelectorAll("hr");
  assert.equal(hrs.length, 3);
  assert.ok(hrs.every((h) => h.className === "md-hr"));
  assert.equal(dom.querySelectorAll("table").length, 0);
});

test("fallbackMarkdownExcerpt strips <hr> lines and GFM table separators while preserving table text and \\|", () => {
  const md = [
    "## Telemetry",
    "",
    "---",
    "",
    "| Store | Static c=64 | Notes |",
    "|---|---:|:---:|",
    "| NSFW-LSL | 89,459 rps | `401\\|403` [[page-a|Alpha]] |",
    "",
    "***",
  ].join("\n");

  const ex = fallbackMarkdownExcerpt(md, 200);
  assert.equal(ex, "Telemetry Store Static c=64 Notes NSFW-LSL 89,459 rps 401|403 Alpha");
  assert.equal(ex.includes("|---"), false);
  assert.equal(ex.includes("---"), false);
});

test("examples/nsfw-catalog.lsl Benchmark Telemetry 7-column table renders cleanly with zero raw |---", () => {
  const nsfwSrc = fs.readFileSync(path.join(repoRoot, "examples/nsfw-catalog.lsl"), "utf8");
  const match = /Benchmark Telemetry is a WorkgroupNotice[\s\S]*?and body "((?:[^"\\]|\\.)*)"/.exec(nsfwSrc);
  assert.ok(match, "Expected Benchmark Telemetry body in examples/nsfw-catalog.lsl");
  const body = match[1].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\$/g, "$");

  const html = renderMarkdown(body, []);
  assert.ok(html.includes('<div class="md-table-wrap"><table class="md-table">'));
  assert.equal(html.includes("|---"), false);
  assert.ok(html.includes("<th>Store</th>"));
  assert.ok(html.includes('<th style="text-align:right">Peak RSS (Auth)</th>'));
  assert.ok(html.includes("<td>NSFW-LSL (<code>d457e73</code>, <code>br</code>)</td>"));
  assert.ok(html.includes('<td style="text-align:right">67.5 MB</td>'));
  assert.ok(html.includes('<td style="text-align:right">4,873 rps*</td>'));

  const dom = renderMarkdownDom(makeTableDom(), body, []);
  assert.equal(dom.querySelectorAll("th").length, 7);
  assert.equal(dom.querySelectorAll("tbody")[0].querySelectorAll("tr").length, 4);

  const excerpt = fallbackMarkdownExcerpt(body, 500);
  assert.equal(excerpt.includes("|---"), false);
  assert.ok(excerpt.includes("NSFW-LSL (d457e73, br) 67.5 MB 89,459 rps"));
});

test("modes.css includes responsive table wrapper, table theme tokens, list-style rules, and min-inline-size: 0 guards", () => {
  const css = fs.readFileSync(path.join(repoRoot, "adapters/browser/web/styles/modes.css"), "utf8");
  assert.match(css, /\.md-table-wrap\s*\{[^}]*overflow-x:\s*auto[^}]*max-inline-size:\s*100%/s);
  assert.match(css, /\.md-table\s*\{[^}]*border-collapse:\s*collapse[^}]*font-variant-numeric:\s*tabular-nums/s);
  assert.match(css, /\.markdown-prose\s+ol\s*\{[^}]*list-style:\s*decimal/s);
  assert.match(css, /\.markdown-prose\s+ul\s*\{[^}]*list-style:\s*disc/s);
  assert.match(css, /\.markdown-prose\s+hr,\s*\.md-hr\s*\{/s);
  assert.match(css, /\.browse-main[\s\S]*min-inline-size:\s*0/);
  assert.match(css, /\.article-reader[\s\S]*min-inline-size:\s*0/);
});

test("fallbackMarkdownExcerpt matches core/format.rkt on inclusive max-cut space boundary and empty list markers", () => {
  // Index 157 is a space when limit=160: keep "bbbbbb" right before index 157
  const mdSpace157 = `${"a".repeat(150)} bbbbbb ccc dddd`;
  const ex157 = fallbackMarkdownExcerpt(mdSpace157, 160);
  assert.equal(ex157.length, 160);
  assert.equal(ex157, `${"a".repeat(150)} bbbbbb...`);

  // Space at exact Math.floor(limit / 2) = 80 is honored
  const mdSpace80 = `${"a".repeat(80)} ${"b".repeat(90)}`;
  assert.equal(fallbackMarkdownExcerpt(mdSpace80, 160), `${"a".repeat(80)}...`);

  // Empty list markers with trailing whitespace strip cleanly
  assert.equal(fallbackMarkdownExcerpt("1. \n- \n2. real", 160), "real");
  assert.equal(fallbackMarkdownExcerpt("Hello world", 2), "He");

  // Real nsfw-catalog.lsl Catalog Overview & Digital Vernier Caliper space-at-157 check
  const nsfwSrc = fs.readFileSync(path.join(repoRoot, "examples/nsfw-catalog.lsl"), "utf8");
  const overviewMatch = /Catalog Overview is a WorkgroupNotice[\s\S]*?and body "((?:[^"\\]|\\.)*)"/.exec(nsfwSrc);
  assert.ok(overviewMatch);
  const overviewBody = overviewMatch[1].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\$/g, "$");
  const overviewEx = fallbackMarkdownExcerpt(overviewBody, 160);
  assert.equal(overviewEx.endsWith("via..."), true);
});

