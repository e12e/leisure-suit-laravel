/**
 * Translator-only multimodal authoring patch assistant and structural ARIA
 * accessibility auditor (ADR 0036).
 *
 * Every proposed #lang lsl patch MUST pass compileLsl and formatLsl before it
 * can be applied. All UI nodes are built with createElement / textContent /
 * replaceChildren / setAttribute with zero raw HTML string injection.
 */

const UNSAFE_PROPOSAL_SPECS = Object.freeze([
  Object.freeze({
    pattern: new RegExp("<" + "script\\b", "i"),
    message: "Disallowed script tag in proposal.",
  }),
  Object.freeze({
    pattern: new RegExp("</" + "script\\b", "i"),
    message: "Disallowed closing script tag in proposal.",
  }),
  Object.freeze({
    pattern: /\bjavascript\s*:/i,
    message: "Disallowed javascript: URI in proposal.",
  }),
  Object.freeze({
    pattern: /\bon(?:error|load|click)\s*=/i,
    message: "Disallowed inline event handler in proposal.",
  }),
  Object.freeze({
    pattern: new RegExp("\\b" + "ev" + "al\\s*\\(", "i"),
    message: "Disallowed dynamic code execution call in proposal.",
  }),
  Object.freeze({
    pattern: new RegExp("\\bnew\\s+" + "Func" + "tion\\b", "i"),
    message: "Disallowed dynamic Function constructor in proposal.",
  }),
  Object.freeze({
    pattern: new RegExp(
      "\\b(?:" +
        ["inner" + "HTML", "outer" + "HTML", "insertAdjacent" + "HTML"].join("|") +
        ")\\b",
      "i"
    ),
    message: "Disallowed raw HTML DOM mutation in proposal.",
  }),
  Object.freeze({
    pattern: /\bDROP\s+TABLE\b/i,
    message: "Disallowed SQL DROP TABLE in proposal.",
  }),
  Object.freeze({
    pattern: /\bDELETE\s+FROM\b/i,
    message: "Disallowed SQL DELETE FROM in proposal.",
  }),
  Object.freeze({
    pattern: /\bINSERT\s+INTO\b/i,
    message: "Disallowed SQL INSERT INTO in proposal.",
  }),
  Object.freeze({
    pattern: /\bALTER\s+TABLE\b/i,
    message: "Disallowed SQL ALTER TABLE in proposal.",
  }),
  Object.freeze({
    pattern: /\bTRUNCATE\s+TABLE\b/i,
    message: "Disallowed SQL TRUNCATE TABLE in proposal.",
  }),
  Object.freeze({
    pattern: /\bSELECT\b[\s\S]{0,80}\bFROM\b/i,
    message: "Disallowed SQL SELECT ... FROM in proposal.",
  }),
  Object.freeze({
    pattern: /\bUPDATE\b[\s\S]{0,60}\bSET\b/i,
    message: "Disallowed SQL UPDATE ... SET in proposal.",
  }),
]);

function findUnsafePatterns(text) {
  const errs = [];
  for (const spec of UNSAFE_PROPOSAL_SPECS) {
    if (spec.pattern.test(text)) errs.push(spec.message);
  }
  return errs;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripOuterQuotes(s) {
  const trimmed = String(s || "").trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripTrailingDot(s) {
  const trimmed = String(s || "").trim();
  if (trimmed.endsWith(".")) {
    return trimmed.slice(0, -1).trim();
  }
  return trimmed;
}

function escapeLslString(s) {
  return String(s || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

function normalizeRoute(rawRoute) {
  const clean = stripOuterQuotes(stripTrailingDot(rawRoute));
  if (!clean) return "/";
  return clean.startsWith("/") ? clean : "/" + clean;
}

function normalizeDesignPreset(rawPreset) {
  const clean = stripOuterQuotes(stripTrailingDot(rawPreset)).toLowerCase();
  if (clean === "zen garden" || clean === "zen-garden" || clean === "zengarden") {
    return "zengarden";
  }
  return clean;
}

function normalizeKindName(raw) {
  return stripTrailingDot(raw).replace(/^(?:a|an|the)\s+/i, "").trim();
}

function ensureTrailingNewline(s) {
  if (!s) return "";
  return s.endsWith("\n") ? s : s + "\n";
}

function splitLines(s) {
  if (!s) return [];
  return s.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

function joinLines(lines) {
  return lines.length === 0 ? "" : lines.join("\n") + "\n";
}

function containsCI(source, needle) {
  return source.toLowerCase().includes(needle.toLowerCase());
}

function appendStatement(source, stmt) {
  if (containsCI(source, stmt)) return source;
  const base = source.trimEnd();
  return base ? base + "\n" + stmt + "\n" : stmt + "\n";
}

function replaceOrInsertLine(source, matchRx, newLine, afterRxList) {
  const lines = splitLines(source);
  let replaced = false;
  const updated = lines.map((line) => {
    if (!replaced && matchRx.test(line)) {
      replaced = true;
      return newLine;
    }
    return line;
  });
  if (replaced) return joinLines(updated);
  if (lines.length === 0) return newLine + "\n";

  let insertIdx = -1;
  for (const rx of afterRxList) {
    let last = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (rx.test(lines[i])) last = i;
    }
    if (last !== -1) {
      insertIdx = last;
      break;
    }
  }
  if (insertIdx !== -1) {
    const out = lines.slice(0, insertIdx + 1).concat([newLine], lines.slice(insertIdx + 1));
    return joinLines(out);
  }
  return joinLines([newLine, ...lines]);
}

function insertTalkableStatement(source, kindName) {
  const stmt = `A ${kindName} is talkable.`;
  if (containsCI(source, stmt)) return source;
  const lines = splitLines(source);
  const kindRx = new RegExp(
    `^\\s*(?:A|An)\\s+${escapeRegExp(kindName)}\\s+is\\s+a\\s+kind\\b`,
    "i"
  );
  const anyKindRx = /^\s*(?:A|An)\s+\S+\s+is\s+a\s+kind\b/i;
  const includeRx = /^\s*Include\s+"/i;

  let insertIdx = -1;
  for (const rx of [kindRx, anyKindRx, includeRx]) {
    let last = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (rx.test(lines[i])) last = i;
    }
    if (last !== -1) {
      insertIdx = last;
      break;
    }
  }
  if (insertIdx !== -1) {
    const out = lines.slice(0, insertIdx + 1).concat([stmt], lines.slice(insertIdx + 1));
    return joinLines(out);
  }
  return appendStatement(source, stmt);
}

function normalizeErrors(rawErrors, fallbackMsg) {
  if (Array.isArray(rawErrors) && rawErrors.length > 0) {
    return rawErrors.map((err) => {
      if (typeof err === "string") return err;
      if (err && typeof err === "object") {
        if (err.line != null && err.column != null && err.message) {
          return `Line ${err.line}:${err.column} ${err.message}`;
        }
        if (err.message) return String(err.message);
      }
      return String(err);
    });
  }
  return fallbackMsg ? [String(fallbackMsg)] : [];
}

function extractTitleOrSubtitleValue(rawVal) {
  const trimmed = String(rawVal || "").trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('".')) {
    return stripOuterQuotes(trimmed.slice(0, -1));
  }
  return stripOuterQuotes(stripTrailingDot(trimmed));
}

export function buildAuthorPatchPrompt(currentSource, instruction) {
  const src = typeof currentSource === "string" ? currentSource : "";
  const inst = typeof instruction === "string" ? instruction.trim() : "";
  return [
    "You translate an authoring instruction into an updated #lang lsl world file.",
    "Rules:",
    "- Output ONLY the complete updated #lang lsl source.",
    "- Do NOT include markdown fences, commentary, prose, HTML, JavaScript, or SQL.",
    "- Preserve unrelated existing statements verbatim.",
    "- Every statement must end with a period '.' and obey #lang lsl grammar.",
    "",
    "Current #lang lsl source:",
    src,
    "",
    "Authoring instruction:",
    inst,
    "",
  ].join("\n");
}

export function deterministicAuthorPatch(currentSource, instruction) {
  const src = typeof currentSource === "string" ? ensureTrailingNewline(currentSource) : "";
  const inst = typeof instruction === "string" ? instruction.trim() : "";

  if (!inst) {
    return {
      ok: false,
      source: src,
      summary: "",
      errors: ["Instruction must not be empty."],
      usedLlm: false,
    };
  }

  // 1. Add talk page to <Kind> / make <Kind> talkable
  const talkMatch =
    inst.match(/^add\s+(?:a\s+)?talk\s+page\s+to\s+(.+?)\.?$/i) ||
    inst.match(/^make\s+(.+?)\s+talkable\.?$/i);
  if (talkMatch) {
    const kindName = normalizeKindName(talkMatch[1]);
    if (!kindName) {
      return {
        ok: false,
        source: src,
        summary: "",
        errors: ["Missing kind name for talk page."],
        usedLlm: false,
      };
    }
    return {
      ok: true,
      source: insertTalkableStatement(src, kindName),
      summary: `Added talk page trait to ${kindName}.`,
      errors: [],
      usedLlm: false,
    };
  }

  // 2a. Lock editing on <route> to <role>
  const lockRouteMatch = inst.match(
    /^lock\s+(?:editing\s+)?on\s+("?\/[^\s"]+"?|"[^"]+")\s+to\s+([A-Za-z][A-Za-z0-9_-]*)\.?$/i
  );
  if (lockRouteMatch) {
    const route = normalizeRoute(lockRouteMatch[1]);
    const role = lockRouteMatch[2].trim().toLowerCase();
    const stmt = `Allow ${role} to update on "${escapeLslString(route)}".`;
    return {
      ok: true,
      source: appendStatement(src, stmt),
      summary: `Locked editing on "${route}" to ${role}.`,
      errors: [],
      usedLlm: false,
    };
  }

  // 2b. Lock <Room> to <role> / lock editing in <Room> to <role>
  const lockRoomMatch = inst.match(
    /^lock\s+(?:editing\s+in\s+)?(.+?)\s+to\s+([A-Za-z][A-Za-z0-9_-]*)\.?$/i
  );
  if (lockRoomMatch) {
    const roomName = stripTrailingDot(lockRoomMatch[1]);
    const role = lockRoomMatch[2].trim().toLowerCase();
    const stmt = `Allow ${role} to update in ${roomName}.`;
    return {
      ok: true,
      source: appendStatement(src, stmt),
      summary: `Locked editing in ${roomName} to ${role}.`,
      errors: [],
      usedLlm: false,
    };
  }

  // 3a. Use zen garden theme / switch to zen garden
  if (/^(?:use|switch\s+(?:design\s+)?to)\s+(?:the\s+)?zen[\s-]?garden(?:\s+(?:theme|design))?\.?$/i.test(inst)) {
    const stmt = 'Design is "zengarden".';
    const next = replaceOrInsertLine(src, /^\s*Design\s+is\s+"/i, stmt, [
      /^\s*Subtitle\s+is\s+/i,
      /^\s*Title\s+is\s+/i,
      /^\s*Include\s+/i,
      /^\s*#lang\s+lsl\b/,
    ]);
    return {
      ok: true,
      source: next,
      summary: 'Switched design preset to "zengarden".',
      errors: [],
      usedLlm: false,
    };
  }

  // 3b. Switch design to <preset> / set design to <preset> / use <preset> theme
  const designMatch =
    inst.match(/^(?:switch|set|change)\s+design\s+to\s+(.+?)\.?$/i) ||
    inst.match(/^use\s+(?:the\s+)?(.+?)\s+(?:theme|design)\.?$/i);
  if (designMatch) {
    const preset = normalizeDesignPreset(designMatch[1]);
    if (!preset) {
      return {
        ok: false,
        source: src,
        summary: "",
        errors: ["Missing design preset name."],
        usedLlm: false,
      };
    }
    const stmt = `Design is "${escapeLslString(preset)}".`;
    const next = replaceOrInsertLine(src, /^\s*Design\s+is\s+"/i, stmt, [
      /^\s*Subtitle\s+is\s+/i,
      /^\s*Title\s+is\s+/i,
      /^\s*Include\s+/i,
      /^\s*#lang\s+lsl\b/,
    ]);
    return {
      ok: true,
      source: next,
      summary: `Switched design preset to "${preset}".`,
      errors: [],
      usedLlm: false,
    };
  }

  // 4. Add room <Name> at <route>
  const roomMatch = inst.match(
    /^add\s+(?:a\s+)?(?:new\s+)?room\s+(.+?)\s+at\s+("?[^\s"]+"?|"[^"]+")\.?$/i
  );
  if (roomMatch) {
    const roomName = stripTrailingDot(roomMatch[1]);
    const route = normalizeRoute(roomMatch[2]);
    const stmt = `${roomName} is a room at "${escapeLslString(route)}".`;
    return {
      ok: true,
      source: appendStatement(src, stmt),
      summary: `Added room ${roomName} at "${route}".`,
      errors: [],
      usedLlm: false,
    };
  }

  // 5a. Set subtitle to <Text>
  const subtitleMatch = inst.match(/^set\s+subtitle\s+to\s+(.+)$/i);
  if (subtitleMatch) {
    const escaped = escapeLslString(extractTitleOrSubtitleValue(subtitleMatch[1]));
    const stmt = `Subtitle is "${escaped}".`;
    const next = replaceOrInsertLine(src, /^\s*Subtitle\s+is\s+"/i, stmt, [
      /^\s*Title\s+is\s+/i,
      /^\s*Include\s+/i,
      /^\s*#lang\s+lsl\b/,
    ]);
    return {
      ok: true,
      source: next,
      summary: `Set subtitle to "${escaped}".`,
      errors: [],
      usedLlm: false,
    };
  }

  // 5b. Set title to <Text>
  const titleMatch = inst.match(/^set\s+title\s+to\s+(.+)$/i);
  if (titleMatch) {
    const escaped = escapeLslString(extractTitleOrSubtitleValue(titleMatch[1]));
    const stmt = `Title is "${escaped}".`;
    const next = replaceOrInsertLine(src, /^\s*Title\s+is\s+"/i, stmt, [
      /^\s*Include\s+/i,
      /^\s*#lang\s+lsl\b/,
    ]);
    return {
      ok: true,
      source: next,
      summary: `Set title to "${escaped}".`,
      errors: [],
      usedLlm: false,
    };
  }

  return {
    ok: false,
    source: src,
    summary: "",
    errors: ["No deterministic authoring patch rule matched this instruction."],
    usedLlm: false,
  };
}

function validateAndFormatCandidate(candidate, summary, usedLlm, compileLsl, formatLsl) {
  if (typeof candidate !== "string" || !candidate.trim()) {
    return {
      ok: false,
      source: "",
      summary: summary || "",
      errors: ["Proposed #lang lsl source is empty."],
      usedLlm,
    };
  }

  const unsafe = findUnsafePatterns(candidate);
  if (unsafe.length > 0) {
    return {
      ok: false,
      source: candidate,
      summary: summary || "Proposal rejected by safety filter.",
      errors: unsafe,
      usedLlm,
    };
  }

  const compiled = compileLsl(candidate);
  if (!compiled || compiled.ok !== true) {
    return {
      ok: false,
      source: candidate,
      summary: summary || "Proposal failed compilation.",
      errors: normalizeErrors(compiled?.errors, compiled?.error || "Compilation failed."),
      usedLlm,
    };
  }

  const formatted = formatLsl(candidate);
  if (!formatted || formatted.ok !== true || typeof formatted.text !== "string") {
    return {
      ok: false,
      source: candidate,
      summary: summary || "Proposal failed formatting.",
      errors: normalizeErrors(formatted?.errors, formatted?.error || "Formatting failed."),
      usedLlm,
    };
  }

  const fmtUnsafe = findUnsafePatterns(formatted.text);
  if (fmtUnsafe.length > 0) {
    return {
      ok: false,
      source: formatted.text,
      summary: "Formatted proposal rejected by safety filter.",
      errors: fmtUnsafe,
      usedLlm,
    };
  }

  return {
    ok: true,
    source: formatted.text,
    summary: summary || "Validated #lang lsl patch proposal.",
    errors: [],
    usedLlm,
  };
}

export function proposeAuthorPatch({
  currentSource = "",
  instruction = "",
  compileLsl,
  formatLsl,
  llmTranslate,
} = {}) {
  const src = typeof currentSource === "string" ? currentSource : "";
  const inst = typeof instruction === "string" ? instruction.trim() : "";

  if (typeof compileLsl !== "function" || typeof formatLsl !== "function") {
    return {
      ok: false,
      source: src,
      summary: "",
      errors: ["compileLsl and formatLsl functions are required to validate patches."],
      usedLlm: false,
    };
  }

  if (!inst) {
    return {
      ok: false,
      source: src,
      summary: "",
      errors: ["Instruction must not be empty."],
      usedLlm: false,
    };
  }

  const det = deterministicAuthorPatch(src, inst);
  if (det.ok) {
    return validateAndFormatCandidate(det.source, det.summary, false, compileLsl, formatLsl);
  }

  if (typeof llmTranslate !== "function") {
    return {
      ok: false,
      source: src,
      summary: "",
      errors: det.errors,
      usedLlm: false,
    };
  }

  const prompt = buildAuthorPatchPrompt(src, inst);
  const handleRaw = (raw) => {
    const candidate =
      typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && typeof raw.source === "string"
          ? raw.source
          : "";
    if (!candidate) {
      return {
        ok: false,
        source: src,
        summary: "",
        errors: ["LLM translator returned no patch."],
        usedLlm: true,
      };
    }
    return validateAndFormatCandidate(
      candidate,
      "Proposed patch translated by LLM.",
      true,
      compileLsl,
      formatLsl
    );
  };

  let rawResult;
  try {
    rawResult = llmTranslate(prompt, { currentSource: src, instruction: inst });
  } catch (err) {
    return {
      ok: false,
      source: src,
      summary: "",
      errors: [err?.message || "LLM translator failed."],
      usedLlm: true,
    };
  }

  if (rawResult && typeof rawResult.then === "function") {
    return rawResult.then(handleRaw, (err) => ({
      ok: false,
      source: src,
      summary: "",
      errors: [err?.message || "LLM translator failed."],
      usedLlm: true,
    }));
  }

  return handleRaw(rawResult);
}

// ---------------------------------------------------------------------------
// Portable Structural DOM Accessibility Auditor (mirrors core/aria-audit.rkt)
// ---------------------------------------------------------------------------

function safeGetAttr(el, name) {
  if (!el || typeof el.getAttribute !== "function") return null;
  const val = el.getAttribute(name);
  return val == null ? null : String(val);
}

function safeTagName(el) {
  return String(el?.tagName || "").toLowerCase();
}

function safeText(el) {
  return String(el?.textContent || "").trim();
}

function safeQsa(rootEl, selector) {
  if (!rootEl || typeof rootEl.querySelectorAll !== "function") return [];
  try {
    const res = rootEl.querySelectorAll(selector);
    return res ? Array.from(res) : [];
  } catch {
    return [];
  }
}

function hasWalkableChildren(rootEl) {
  return Boolean(rootEl && Array.isArray(rootEl.children) && rootEl.children.length > 0);
}

function walkTree(rootEl) {
  const nodes = [];
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== "object" || node.nodeType === 3 || seen.has(node)) return;
    seen.add(node);
    nodes.push(node);
    const list = node.children || node.childNodes || [];
    for (const child of list) {
      visit(child);
    }
  };
  visit(rootEl);
  return nodes;
}

function getElementsByTag(rootEl, allNodes, tag) {
  if (allNodes) {
    return allNodes.filter((n) => safeTagName(n) === tag);
  }
  return safeQsa(rootEl, tag);
}

function hasAncestorTag(el, tagName) {
  let cur = el?.parentNode || null;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (safeTagName(cur) === tagName) return true;
    cur = cur.parentNode || null;
  }
  return false;
}

function hasLightboxAncestor(el) {
  let cur = el?.parentNode || null;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const cls = (safeGetAttr(cur, "class") || String(cur.className || "")).toLowerCase();
    const id = (safeGetAttr(cur, "id") || String(cur.id || "")).toLowerCase();
    if (cls.includes("lightbox") || id.includes("lightbox")) return true;
    cur = cur.parentNode || null;
  }
  return false;
}

function getAccessibleName(el, allNodes) {
  const ariaLabel = safeGetAttr(el, "aria-label");
  if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

  const ariaLabelledBy = safeGetAttr(el, "aria-labelledby");
  if (ariaLabelledBy && ariaLabelledBy.trim()) return ariaLabelledBy.trim();

  const text = safeText(el);
  if (text) return text;

  const imgs = allNodes
    ? (Array.isArray(el.children) ? el.children.filter((c) => safeTagName(c) === "img") : [])
    : safeQsa(el, "img");
  for (const img of imgs) {
    const alt = safeGetAttr(img, "alt");
    if (alt && alt.trim()) return alt.trim();
  }
  return "";
}

function isLightboxCloseLink(el) {
  if (safeTagName(el) !== "a") return false;
  const cls = (safeGetAttr(el, "class") || String(el.className || "")).toLowerCase();
  if (cls.includes("lightbox-close") || safeGetAttr(el, "data-lightbox-close") !== null) {
    return true;
  }
  const href = (safeGetAttr(el, "href") || String(el.href || "")).trim().toLowerCase();
  if ((href === "#" || href === "#top" || href === "#gallery") && hasLightboxAncestor(el)) {
    return true;
  }
  return false;
}

export function auditDomAccessibility(rootEl) {
  const findings = [];
  if (!rootEl) {
    return {
      ok: false,
      errorCount: 1,
      warningCount: 0,
      findings: [
        {
          severity: "error",
          code: "missing-root",
          message: "No root element provided for accessibility audit.",
        },
      ],
      summary: "Accessibility audit failed with 1 error and 0 warnings. No root element provided.",
    };
  }

  const allNodes = hasWalkableChildren(rootEl) ? walkTree(rootEl) : null;
  const roleNodes = allNodes
    ? allNodes.filter((n) => safeGetAttr(n, "role"))
    : safeQsa(rootEl, "[role]");
  const hasRole = (roleName) =>
    roleNodes.some((n) => (safeGetAttr(n, "role") || "").trim().toLowerCase() === roleName);

  // 1. Landmarks
  const hasMain =
    getElementsByTag(rootEl, allNodes, "main").length > 0 || hasRole("main");
  const hasNav =
    getElementsByTag(rootEl, allNodes, "nav").length > 0 || hasRole("navigation");
  const hasFooter =
    getElementsByTag(rootEl, allNodes, "footer").length > 0 || hasRole("contentinfo");

  if (!hasMain) {
    findings.push({
      severity: "error",
      code: "missing-main-landmark",
      message: "Missing main landmark (<main> or role=\"main\").",
    });
  }
  if (!hasNav) {
    findings.push({
      severity: "warning",
      code: "missing-nav-landmark",
      message: "Missing navigation landmark (<nav> or role=\"navigation\").",
    });
  }
  if (!hasFooter) {
    findings.push({
      severity: "warning",
      code: "missing-contentinfo-landmark",
      message: "Missing contentinfo landmark (<footer> or role=\"contentinfo\").",
    });
  }

  // 2. Heading order
  const headingTags = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
  let headings;
  if (allNodes) {
    headings = allNodes.filter((n) => headingTags.has(safeTagName(n)));
  } else {
    headings = safeQsa(rootEl, "h1, h2, h3, h4, h5, h6");
    if (headings.length === 0) {
      for (const tag of headingTags) {
        headings.push(...safeQsa(rootEl, tag));
      }
    }
  }
  let prevLevel = 0;
  for (const h of headings) {
    const level = Number(safeTagName(h).slice(1));
    if (prevLevel > 0 && level > prevLevel + 1) {
      findings.push({
        severity: "error",
        code: "heading-skip",
        message: `Heading level skipped from h${prevLevel} to h${level}.`,
      });
    }
    prevLevel = level;
  }

  // 3. Images alt text
  const imgs = getElementsByTag(rootEl, allNodes, "img");
  for (const img of imgs) {
    const alt = safeGetAttr(img, "alt");
    if (alt === null) {
      findings.push({
        severity: "error",
        code: "img-missing-alt",
        message: "Image element is missing an alt attribute.",
      });
    } else if (alt.trim() === "") {
      const role = (safeGetAttr(img, "role") || "").trim().toLowerCase();
      const ariaHidden = (safeGetAttr(img, "aria-hidden") || "").trim().toLowerCase();
      if (role !== "presentation" && role !== "none" && ariaHidden !== "true") {
        findings.push({
          severity: "error",
          code: "img-empty-alt",
          message:
            'Decorative image with empty alt="" should declare role="presentation" or aria-hidden="true".',
        });
      }
    }
  }

  // 4. Form control labels
  const labels = getElementsByTag(rootEl, allNodes, "label");
  const labelForIds = new Set();
  for (const lbl of labels) {
    const forId = safeGetAttr(lbl, "for") || lbl.htmlFor || "";
    if (String(forId).trim()) labelForIds.add(String(forId).trim());
  }
  const controls = [
    ...getElementsByTag(rootEl, allNodes, "input"),
    ...getElementsByTag(rootEl, allNodes, "select"),
    ...getElementsByTag(rootEl, allNodes, "textarea"),
  ];
  const unlabeledSkipTypes = new Set(["hidden", "submit", "button", "reset", "image"]);
  for (const ctrl of controls) {
    if (safeTagName(ctrl) === "input") {
      const type = (safeGetAttr(ctrl, "type") || ctrl.type || "text").trim().toLowerCase();
      if (unlabeledSkipTypes.has(type)) continue;
    }
    const ariaLabel = safeGetAttr(ctrl, "aria-label");
    const ariaLabelledBy = safeGetAttr(ctrl, "aria-labelledby");
    const id = (safeGetAttr(ctrl, "id") || ctrl.id || "").trim();
    const hasLabel =
      Boolean(ariaLabel && ariaLabel.trim()) ||
      Boolean(ariaLabelledBy && ariaLabelledBy.trim()) ||
      Boolean(id && labelForIds.has(id)) ||
      hasAncestorTag(ctrl, "label");
    if (!hasLabel) {
      findings.push({
        severity: "error",
        code: "control-missing-label",
        message: `Form control <${safeTagName(ctrl)}> is missing an accessible label.`,
      });
    }
  }

  // 5. Empty buttons
  const buttons = getElementsByTag(rootEl, allNodes, "button");
  for (const btn of buttons) {
    if (!getAccessibleName(btn, allNodes)) {
      findings.push({
        severity: "error",
        code: "button-missing-name",
        message: "Button element is missing an accessible name.",
      });
    }
  }

  // 6. Links & :target lightbox close links
  const links = getElementsByTag(rootEl, allNodes, "a");
  for (const link of links) {
    const name = getAccessibleName(link, allNodes);
    const ariaLabel = (safeGetAttr(link, "aria-label") || "").trim();
    if (isLightboxCloseLink(link)) {
      if (!name) {
        findings.push({
          severity: "error",
          code: "lightbox-close-missing-label",
          message: "Lightbox close link is missing an accessible label.",
        });
      } else if (!ariaLabel && (name === "×" || name.toLowerCase() === "x")) {
        findings.push({
          severity: "warning",
          code: "lightbox-close-unclear-label",
          message: 'Lightbox close link uses "×" without an explicit aria-label.',
        });
      }
      continue;
    }
    if (!name) {
      findings.push({
        severity: "error",
        code: "link-missing-name",
        message: "Link element is missing an accessible name.",
      });
    }
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;
  const ok = errorCount === 0;
  const errWord = errorCount === 1 ? "error" : "errors";
  const warnWord = warningCount === 1 ? "warning" : "warnings";
  const head = ok
    ? `Accessibility audit passed with ${errorCount} ${errWord} and ${warningCount} ${warnWord}.`
    : `Accessibility audit found ${errorCount} ${errWord} and ${warningCount} ${warnWord}.`;
  const detail = findings
    .slice(0, 3)
    .map((f) => f.message)
    .join(" ");
  const summary = detail ? `${head} ${detail}` : head;

  return { ok, errorCount, warningCount, findings, summary };
}

// ---------------------------------------------------------------------------
// Zero-raw-HTML Browser Authoring Assistant + ARIA Audit Panel
// ---------------------------------------------------------------------------

export function renderAuthorAssistantPanel(
  container,
  {
    doc = container?.ownerDocument || globalThis.document,
    getSource = () => "",
    onApplySource = () => {},
    compileLsl,
    formatLsl,
    getAuditRoot,
    speakText,
    llmTranslate,
  } = {}
) {
  if (!container || !doc) {
    throw new Error("renderAuthorAssistantPanel requires a container and document.");
  }

  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.setAttribute("class", className);
    if (typeof text === "string") node.textContent = text;
    return node;
  };

  let pendingPatch = null;
  let lastAudit = null;

  const root = el("section", "author-assistant-panel");
  root.setAttribute("aria-label", "Authoring Assistant");

  const heading = el("h2", "author-assistant-heading", "Authoring Assistant");
  const statusEl = el("p", "author-assistant-status", "");
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");

  const setStatus = (msg) => {
    statusEl.textContent = String(msg || "");
  };

  // Instruction composer
  const composer = el("div", "author-assistant-composer");
  const instLabel = el("label", "author-assistant-label", "Instruction (text or voice transcript)");
  const instId = "author-assistant-instruction";
  instLabel.setAttribute("for", instId);

  const instInput = el("textarea", "author-assistant-input");
  instInput.setAttribute("id", instId);
  instInput.setAttribute("rows", "3");
  instInput.setAttribute("placeholder", "e.g. Add talk page to WikiPage");

  const proposeBtn = el("button", "author-assistant-propose-btn", "Propose Patch");
  proposeBtn.setAttribute("type", "button");

  composer.append(instLabel, instInput, proposeBtn);

  // Proposal preview & validation output
  const previewWrap = el("div", "author-assistant-preview-wrap");
  const previewLabel = el("label", "author-assistant-label", "Validated #lang lsl Proposal");
  const previewId = "author-assistant-preview";
  previewLabel.setAttribute("for", previewId);

  const previewArea = el("textarea", "author-assistant-preview");
  previewArea.setAttribute("id", previewId);
  previewArea.setAttribute("rows", "8");
  previewArea.setAttribute("readonly", "readonly");
  previewArea.setAttribute("aria-readonly", "true");

  const diffSummaryEl = el("p", "author-assistant-diff-summary", "");
  const errorsList = el("ul", "author-assistant-errors");
  errorsList.setAttribute("aria-label", "Patch validation errors");

  const applyBtn = el("button", "author-assistant-apply-btn", "Apply Validated Patch");
  applyBtn.setAttribute("type", "button");
  applyBtn.disabled = true;
  applyBtn.setAttribute("disabled", "disabled");

  previewWrap.append(previewLabel, previewArea, diffSummaryEl, errorsList, applyBtn);

  // ARIA Audit section
  const auditSection = el("div", "author-assistant-audit-section");
  const auditHeading = el("h3", "author-assistant-audit-heading", "Accessibility Audit (ARIA)");
  const auditActions = el("div", "author-assistant-audit-actions");

  const auditBtn = el("button", "author-assistant-audit-btn", "Audit Accessibility (ARIA)");
  auditBtn.setAttribute("type", "button");

  const speakBtn = el("button", "author-assistant-speak-btn", "Speak Summary");
  speakBtn.setAttribute("type", "button");
  speakBtn.disabled = true;
  speakBtn.setAttribute("disabled", "disabled");

  auditActions.append(auditBtn, speakBtn);

  const auditSummaryEl = el("p", "author-assistant-audit-summary", "");
  const findingsList = el("ul", "author-assistant-findings");
  findingsList.setAttribute("aria-label", "Accessibility audit findings");

  auditSection.append(auditHeading, auditActions, auditSummaryEl, findingsList);

  const setApplyEnabled = (enabled) => {
    applyBtn.disabled = !enabled;
    if (enabled) {
      if (typeof applyBtn.removeAttribute === "function") {
        applyBtn.removeAttribute("disabled");
      }
    } else {
      applyBtn.setAttribute("disabled", "disabled");
    }
  };

  const setSpeakEnabled = (enabled) => {
    speakBtn.disabled = !enabled;
    if (enabled) {
      if (typeof speakBtn.removeAttribute === "function") {
        speakBtn.removeAttribute("disabled");
      }
    } else {
      speakBtn.setAttribute("disabled", "disabled");
    }
  };

  const renderPatchResult = (res) => {
    errorsList.replaceChildren();
    if (res && res.ok === true) {
      pendingPatch = res;
      previewArea.value = res.source || "";
      previewArea.textContent = res.source || "";
      diffSummaryEl.textContent = res.summary || "Validated patch ready to apply.";
      setApplyEnabled(true);
      setStatus(res.summary || "Validated patch ready to apply.");
    } else {
      pendingPatch = null;
      previewArea.value = "";
      previewArea.textContent = "";
      const errs = normalizeErrors(res?.errors, "Patch validation failed.");
      diffSummaryEl.textContent = res?.summary || "Proposal rejected.";
      for (const message of errs) {
        errorsList.append(el("li", "author-assistant-error-item", message));
      }
      setApplyEnabled(false);
      setStatus(`Patch rejected: ${errs[0] || "validation failed."}`);
    }
    return res;
  };

  const propose = () => {
    const currentSource = typeof getSource === "function" ? getSource() : "";
    const instruction = String(instInput.value || "");
    const out = proposeAuthorPatch({
      currentSource,
      instruction,
      compileLsl,
      formatLsl,
      llmTranslate,
    });
    if (out && typeof out.then === "function") {
      setStatus("Validating proposal...");
      return out.then(renderPatchResult);
    }
    return renderPatchResult(out);
  };

  const apply = () => {
    if (!pendingPatch || pendingPatch.ok !== true) {
      setStatus("No validated patch to apply.");
      return false;
    }
    const sourceToApply = pendingPatch.source;
    const appliedPatch = pendingPatch;
    pendingPatch = null;
    setApplyEnabled(false);
    if (typeof onApplySource === "function") {
      onApplySource(sourceToApply, appliedPatch);
    }
    setStatus("Applied validated patch.");
    return true;
  };

  const audit = () => {
    const target =
      typeof getAuditRoot === "function" ? getAuditRoot() : doc.body || container;
    const report = auditDomAccessibility(target);
    lastAudit = report;
    auditSummaryEl.textContent = report.summary;
    findingsList.replaceChildren();
    if (report.findings.length === 0) {
      findingsList.append(
        el("li", "author-assistant-finding-pass", "No accessibility issues found.")
      );
    } else {
      for (const f of report.findings) {
        findingsList.append(
          el(
            "li",
            `author-assistant-finding author-assistant-finding-${f.severity}`,
            `[${f.severity}] ${f.message}`
          )
        );
      }
    }
    setSpeakEnabled(typeof speakText === "function");
    setStatus(report.summary);
    return report;
  };

  const speakSummary = () => {
    if (!lastAudit || typeof speakText !== "function") return false;
    speakText(lastAudit.summary);
    setStatus("Speaking accessibility summary.");
    return true;
  };

  proposeBtn.addEventListener("click", () => {
    propose();
  });
  applyBtn.addEventListener("click", () => {
    apply();
  });
  auditBtn.addEventListener("click", () => {
    audit();
  });
  speakBtn.addEventListener("click", () => {
    speakSummary();
  });

  root.append(heading, statusEl, composer, previewWrap, auditSection);
  container.replaceChildren(root);

  return {
    root,
    propose,
    apply,
    audit,
    speakSummary,
    getLastProposal: () => pendingPatch,
    getLastAudit: () => lastAudit,
  };
}
