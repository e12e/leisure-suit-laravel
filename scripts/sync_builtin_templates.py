#!/usr/bin/env python3
"""Generate adapters/browser/web/templates/builtins.js from standalone HTML5 TAL/METAL templates."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATES_DIR = ROOT / "adapters" / "browser" / "web" / "templates"
OUT_PATH = TEMPLATES_DIR / "builtins.js"

TEMPLATE_FILES = [
    "corporate-shell.html",
    "corporate-page.html",
    "wiki-handbook.html",
]


def main() -> int:
    entries: list[str] = []
    for name in TEMPLATE_FILES:
        src = (TEMPLATES_DIR / name).read_text(encoding="utf-8")
        entries.append(f"  {json.dumps(name)}: {json.dumps(src)},")

    content = (
        "/**\n"
        " * Pure-JS Zope TAL/METAL Built-in Templates Registry.\n"
        " * Generated from standalone HTML5 files under adapters/browser/web/templates/.\n"
        " * Zero Node dependencies (runs in Browser, Cloudflare Workers, and Node).\n"
        " */\n\n"
        'import { renderTalMetalTemplate } from "../tal-metal.js";\n\n'
        "export const BUILTIN_TEMPLATES = Object.freeze({\n"
        + "\n".join(entries)
        + "\n});\n\n"
        "export function resolveTemplateKey(templateName = \"\", designKey = \"\", layoutName = \"\") {\n"
        "  const norm = String(templateName || \"\").trim().toLowerCase();\n"
        "  if (norm === \"wiki-handbook\" || norm === \"wiki-handbook.html\" || norm === \"handbook\" || norm === \"docs-handbook\") {\n"
        "    return \"wiki-handbook.html\";\n"
        "  }\n"
        "  if (norm === \"corporate-page\" || norm === \"corporate-page.html\" || norm === \"corporate\") {\n"
        "    return \"corporate-page.html\";\n"
        "  }\n"
        "  if (norm === \"corporate-shell\" || norm === \"corporate-shell.html\") {\n"
        "    return \"corporate-shell.html\";\n"
        "  }\n"
        "  const design = String(designKey || \"\").trim().toLowerCase();\n"
        "  const layout = String(layoutName || \"\").trim().toLowerCase();\n"
        "  if (design === \"corporate-wiki\" || design === \"docs-handbook\" || layout === \"sidebar-toc\" || layout === \"sidebar\") {\n"
        "    return \"wiki-handbook.html\";\n"
        "  }\n"
        "  return \"corporate-page.html\";\n"
        "}\n\n"
        "export function renderSiteWithTalMetal({\n"
        "  templateName = \"\",\n"
        "  customTemplateHtml = \"\",\n"
        "  designKey = \"\",\n"
        "  layoutName = \"\",\n"
        "  context = {},\n"
        "  extraTemplates = {},\n"
        "} = {}) {\n"
        "  const key = resolveTemplateKey(templateName, designKey, layoutName);\n"
        "  const custom = typeof customTemplateHtml === \"string\" ? customTemplateHtml.trim() : \"\";\n"
        "  const source = custom || BUILTIN_TEMPLATES[key] || BUILTIN_TEMPLATES[\"corporate-page.html\"];\n"
        "  const mergedTemplates = {\n"
        "    ...BUILTIN_TEMPLATES,\n"
        "    ...(extraTemplates && typeof extraTemplates === \"object\" ? extraTemplates : {}),\n"
        "  };\n"
        "  return renderTalMetalTemplate(source, context, {\n"
        "    templates: mergedTemplates,\n"
        "    allowScripts: false,\n"
        "  });\n"
        "}\n"
    )
    OUT_PATH.write_text(content, encoding="utf-8")
    print(f"Wrote {OUT_PATH.relative_to(ROOT)} ({len(TEMPLATE_FILES)} templates)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
