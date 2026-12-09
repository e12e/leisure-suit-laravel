import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateTales, renderTalMetalTemplate } from "../../adapters/browser/web/tal-metal.js";
import { BUILTIN_TEMPLATES, renderSiteWithTalMetal, resolveTemplateKey } from "../../adapters/browser/web/templates/builtins.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const TEMPLATES_DIR = path.join(ROOT, "adapters", "browser", "web", "templates");

test("METAL define-macro/use-macro/define-slot/fill-slot composes shared shell layouts", () => {
  const baseHtml = `<!doctype html>
<html metal:define-macro="frame">
<head><title tal:content="page/title">Preview Title</title></head>
<body>
  <header tal:content="site/name">Site</header>
  <main metal:define-slot="main"><p>Default body</p></main>
</body>
</html>`;

  const pageHtml = `<html metal:use-macro="shell.html/macros/frame">
<body>
  <main metal:fill-slot="main"><h1 tal:content="page/heading">Heading</h1></main>
</body>
</html>`;

  const out = renderTalMetalTemplate(
    pageHtml,
    {
      site: { name: "Northwind" },
      page: { title: "Docs", heading: "Architecture" },
    },
    { templates: { "shell.html": baseHtml } },
  );

  assert.match(out, /<title>Docs<\/title>/);
  assert.match(out, /<header>Northwind<\/header>/);
  assert.match(out, /<main><h1>Architecture<\/h1><\/main>/);
  assert.doesNotMatch(out, /Default body/);
  assert.doesNotMatch(out, /tal:|metal:/);
});

test("TAL strict precedence executes define -> condition -> repeat -> replace/content -> attributes -> omit-tag", () => {
  const tmpl = `<div>
  <p tal:condition="not:showEmpty">Hidden branch</p>
  <ul tal:define="items page/links" tal:condition="items">
    <li tal:repeat="item items" tal:attributes="data-idx repeat/item/number">
      <a tal:attributes="href item/href; aria-current item/current" tal:content="item/label">Link</a>
    </li>
  </ul>
  <span tal:omit-tag="" tal:content="string:Version \${page/version}">v0</span>
  <em tal:replace="string:Replaced">Old</em>
</div>`;

  const out = renderTalMetalTemplate(tmpl, {
    showEmpty: true,
    page: {
      version: 3,
      links: [
        { label: "Home", href: "/home", current: "page" },
        { label: "Guide", href: "/guide", current: false },
      ],
    },
  });

  assert.doesNotMatch(out, /Hidden branch/);
  assert.match(out, /<li data-idx="1">\s*<a href="\/home" aria-current="page">Home<\/a>\s*<\/li>/);
  assert.match(out, /<li data-idx="2">\s*<a href="\/guide">Guide<\/a>\s*<\/li>/);
  assert.match(out, /Version 3/);
  assert.doesNotMatch(out, /<span>/);
  assert.match(out, /Replaced/);
  assert.doesNotMatch(out, /<em>/);
});

test("TALES supports exists:, not:, path:, string:, pipe alternatives, and default mockup preservation", () => {
  const scope = {
    a: "",
    b: "Fallback Title",
    xfa: { edit: "/edit" },
  };
  assert.equal(evaluateTales("a | b", scope), "Fallback Title");
  assert.equal(evaluateTales("exists:xfa/edit", scope), true);
  assert.equal(evaluateTales("not:xfa/missing", scope), true);
  assert.equal(evaluateTales("string:Prefix - ${b}", scope), "Prefix - Fallback Title");

  const defaultOut = renderTalMetalTemplate(`<h1 tal:content="missing | default">Static Mockup Title</h1>`, {});
  assert.match(defaultOut, /<h1>Static Mockup Title<\/h1>/);
});

test("TAL/METAL enforces strict XSS sanitization, prototype-pollution guard, and URL scheme filtering", () => {
  const hostileTmpl = `<div tal:attributes="href evilUrl; onclick evilHandler">
  <script>alert(1)</script>
  <a tal:attributes="href jsUrl">Bad link</a>
  <div tal:content="structure dirtyHtml"></div>
  <span tal:content="protoProbe">safe</span>
</div>`;

  const out = renderTalMetalTemplate(hostileTmpl, {
    evilUrl: "javascript:alert(1)",
    evilHandler: "alert(2)",
    jsUrl: "data:text/html,<script>alert(3)</script>",
    dirtyHtml: `<p onclick="alert(4)">Hello</p><script>evil()</script><a href="javascript:void(0)">click</a>`,
    protoProbe: "{{__proto__}}",
  });

  assert.doesNotMatch(out, /<script/i);
  assert.doesNotMatch(out, /onclick/i);
  assert.doesNotMatch(out, /javascript:/i);
  assert.doesNotMatch(out, /data:text\/html/i);
  assert.match(out, /href="#blocked"/);
  assert.match(out, /<p>Hello<\/p>/);

  assert.equal(evaluateTales("__proto__/polluted", {}), undefined);
  assert.equal(evaluateTales("constructor/prototype", { constructor: {} }), undefined);
});

test("Built-in standalone HTML5 templates match builtins.js byte-for-byte and render cleanly", () => {
  for (const name of ["corporate-shell.html", "corporate-page.html", "wiki-handbook.html"]) {
    const diskHtml = fs.readFileSync(path.join(TEMPLATES_DIR, name), "utf8");
    assert.equal(
      BUILTIN_TEMPLATES[name],
      diskHtml,
      `${name} out of sync with builtins.js (run scripts/sync_builtin_templates.py)`,
    );
    assert.match(diskHtml, /^<!doctype html>/i);
    assert.doesNotMatch(diskHtml, /<script/i);
  }

  assert.equal(resolveTemplateKey("", "corporate-wiki", "sidebar-toc"), "wiki-handbook.html");
  assert.equal(resolveTemplateKey("corporate-page", "", "landing"), "corporate-page.html");

  const rendered = renderSiteWithTalMetal({
    templateName: "wiki-handbook",
    context: {
      site: { title: "Northwind", subtitle: "Handbook", footerNote: "Public docs", homeHref: "/index.html" },
      nav: {
        primary: [{ label: "Home", href: "/index.html", ariaCurrent: "page" }],
        sections: [{ label: "Architecture", items: [{ title: "Topology", href: "/p/topology", ariaCurrent: null }] }],
      },
      page: {
        docTitle: "Topology — Northwind",
        title: "Topology",
        sectionName: "Architecture",
        bodyHtml: "<p>Verified HTML body</p>",
        versionLabel: "v2",
        updatedLabel: "Updated 2026-12-09",
        showSearch: true,
        hasCards: false,
        cards: [],
        hasBacklinks: false,
        backlinks: [],
        hasToc: true,
        toc: [{ level: 2, anchor: "overview", text: "Overview" }],
        hasRevisions: true,
        revisionCount: 1,
        revisions: [{ versionLabel: "v2", summary: "Added topology", timestamp: "2026-12-09" }],
      },
      xfa: { signIn: "/?mode=wizard", edit: "", sponsor: "", sponsorLabel: "" },
    },
  });

  assert.match(rendered, /<h1>Topology<\/h1>/);
  assert.match(rendered, /<span class="version-pill">v2<\/span>/);
  assert.match(rendered, /<details class="footer-audio-disclosure">/);
  assert.match(rendered, /Author Sign In/);
  assert.doesNotMatch(rendered, /tal:|metal:/);
});
