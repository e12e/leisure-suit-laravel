/**
 * Safe Zero-Dependency Zope Page Templates (TAL + METAL) Renderer.
 *
 * Allows real, standalone-viewable working HTML5 documents to act directly as
 * dynamic templates across Edge SSR, Static Bundle exports, and Browser preview.
 *
 * Supported METAL attributes (expanded first):
 *   metal:define-macro, metal:use-macro, metal:define-slot, metal:fill-slot
 *
 * Supported TAL attributes (executed in strict Zope precedence order):
 *   tal:define, tal:condition, tal:repeat, tal:replace, tal:content,
 *   tal:attributes, tal:omit-tag
 *
 * Security invariants:
 * - Zero eval(), Function(), or python: expressions.
 * - Prototype-pollution keys (__proto__, constructor, prototype) are blocked on path traversal.
 * - Default text substitution HTML-escapes values; structure substitution strips <script>,
 *   on* handlers, and unsafe URI schemes; href/src/action/formaction reject javascript:/vbscript:/data:text/html.
 */

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAW_TEXT_ELEMENTS = new Set(["script", "style", "textarea", "title"]);
const FORBIDDEN_PATH_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const URL_ATTRS = new Set(["href", "src", "action", "formaction"]);
const DEFAULT_SENTINEL = Symbol("tales:default");

export function escapeHtmlText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function unescapeAttrValue(raw) {
  return String(raw ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function isSafeTemplateUrl(rawUrl) {
  const clean = String(rawUrl ?? "").trim();
  if (!clean) return true;
  if (/[\u0000-\u001f\u007f]/.test(clean)) return false;
  if (clean.startsWith("#") || clean.startsWith("?") || clean.startsWith("/") || clean.startsWith("./") || clean.startsWith("../")) {
    return !clean.startsWith("//");
  }
  const lower = clean.toLowerCase();
  if (lower.startsWith("mailto:")) {
    return /^mailto:[^\s@]+@[^\s@]+\.[^\s@]{2,}/i.test(clean);
  }
  if (lower.startsWith("data:")) {
    return /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(clean);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) {
    return lower.startsWith("https://") || lower.startsWith("http://");
  }
  return !lower.includes("javascript:") && !lower.includes("vbscript:");
}

export function sanitizeStructureHtml(rawHtml, { allowScripts = false } = {}) {
  let out = String(rawHtml ?? "");
  if (!allowScripts) {
    out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    out = out.replace(/<script\b[^>]*\/?>/gi, "");
  }
  return out.replace(/<\/?([a-z][a-z0-9:-]*)(\s[^>]*)?>/gi, (full, tagName, attrsPart) => {
    const lowerTag = String(tagName).toLowerCase();
    if (!allowScripts && lowerTag === "script") {
      return "";
    }
    if (!attrsPart || full.startsWith("</")) {
      return full;
    }
    const cleaned = attrsPart
      .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\s+on[a-z0-9_-]+\b(?=\s|$|\/)/gi, "")
      .replace(
        /(\s+(?:href|src|action|formaction)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
        (m, prefix, dq, sq, bare) => {
          const val = dq ?? sq ?? bare ?? "";
          if (!isSafeTemplateUrl(unescapeAttrValue(val))) {
            return `${prefix}"#blocked"`;
          }
          return m;
        },
      );
    const selfClosing = full.endsWith("/>") ? "/>" : ">";
    return `<${tagName}${cleaned}${selfClosing}`;
  });
}

// ---------------------------------------------------------------------------
// Minimal HTML Element Parser / Serializer (Pure JS, Zero DOM Dependencies)
// ---------------------------------------------------------------------------

function parseAttributesFromSlice(rawAttrs) {
  const attrs = [];
  const len = rawAttrs.length;
  let i = 0;
  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    if (i >= len) break;
    if (rawAttrs[i] === "/") {
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < len && !/[\s=\/>]/.test(rawAttrs[i])) i += 1;
    const rawName = rawAttrs.slice(nameStart, i);
    if (!rawName) break;
    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    let value = "";
    let hasValue = false;
    if (i < len && rawAttrs[i] === "=") {
      i += 1;
      hasValue = true;
      while (i < len && /\s/.test(rawAttrs[i])) i += 1;
      if (i < len && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i];
        i += 1;
        const valStart = i;
        while (i < len && rawAttrs[i] !== quote) i += 1;
        value = unescapeAttrValue(rawAttrs.slice(valStart, i));
        if (i < len && rawAttrs[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(rawAttrs[i])) i += 1;
        value = unescapeAttrValue(rawAttrs.slice(valStart, i));
      }
    }
    if (!/^on[a-z0-9_-]*$/i.test(rawName)) {
      attrs.push({ name: rawName, lower: rawName.toLowerCase(), value, hasValue });
    }
  }
  return attrs;
}

export function parseHtmlNodes(html, { allowScripts = false } = {}) {
  const src = String(html ?? "");
  const root = { type: "root", children: [] };
  const stack = [root];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const lt = src.indexOf("<", i);
    if (lt === -1) {
      if (i < len) {
        stack[stack.length - 1].children.push({ type: "text", value: src.slice(i) });
      }
      break;
    }
    if (lt > i) {
      stack[stack.length - 1].children.push({ type: "text", value: src.slice(i, lt) });
    }

    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      const stop = end === -1 ? len : end + 3;
      stack[stack.length - 1].children.push({ type: "raw", value: src.slice(lt, stop) });
      i = stop;
      continue;
    }

    if (/^<!doctype\b/i.test(src.slice(lt, lt + 12))) {
      const gt = src.indexOf(">", lt);
      const stop = gt === -1 ? len : gt + 1;
      stack[stack.length - 1].children.push({ type: "raw", value: src.slice(lt, stop) });
      i = stop;
      continue;
    }

    if (src[lt + 1] === "/") {
      const gt = src.indexOf(">", lt + 2);
      const stop = gt === -1 ? len : gt + 1;
      const closeTag = src.slice(lt + 2, gt === -1 ? len : gt).trim().toLowerCase();
      for (let s = stack.length - 1; s >= 1; s -= 1) {
        if (stack[s].tagLower === closeTag) {
          stack.length = s;
          break;
        }
      }
      i = stop;
      continue;
    }

    const nameMatch = src.slice(lt + 1).match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (!nameMatch) {
      stack[stack.length - 1].children.push({ type: "text", value: "<" });
      i = lt + 1;
      continue;
    }

    const tagName = nameMatch[1];
    const tagLower = tagName.toLowerCase();
    let j = lt + 1 + tagName.length;
    let quote = "";
    while (j < len) {
      const ch = src[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j += 1;
    }

    if (j >= len) {
      stack[stack.length - 1].children.push({ type: "text", value: src.slice(lt) });
      break;
    }

    const rawAttrSlice = src.slice(lt + 1 + tagName.length, j);
    const selfClosing = rawAttrSlice.trimEnd().endsWith("/") || VOID_ELEMENTS.has(tagLower);
    const attrs = parseAttributesFromSlice(rawAttrSlice);
    i = j + 1;

    if (!allowScripts && tagLower === "script") {
      if (!selfClosing) {
        const closeRe = new RegExp(`</script\\s*>`, "i");
        const m = closeRe.exec(src.slice(i));
        i = m ? i + m.index + m[0].length : len;
      }
      continue;
    }

    const node = {
      type: "element",
      tag: tagName,
      tagLower,
      attrs,
      voidTag: VOID_ELEMENTS.has(tagLower),
      selfClosing: rawAttrSlice.trimEnd().endsWith("/"),
      children: [],
    };
    stack[stack.length - 1].children.push(node);

    if (!selfClosing && RAW_TEXT_ELEMENTS.has(tagLower)) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
      const tail = src.slice(i);
      const m = closeRe.exec(tail);
      if (m) {
        const rawText = tail.slice(0, m.index);
        if (rawText) {
          node.children.push({ type: "raw", value: rawText });
        }
        i += m.index + m[0].length;
      } else {
        if (tail) node.children.push({ type: "raw", value: tail });
        i = len;
      }
    } else if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children;
}

function cloneNode(node) {
  if (!node || typeof node !== "object") return node;
  if (node.type !== "element") return { ...node };
  return {
    type: "element",
    tag: node.tag,
    tagLower: node.tagLower,
    attrs: node.attrs.map((a) => ({ ...a })),
    voidTag: node.voidTag,
    selfClosing: node.selfClosing,
    children: node.children.map(cloneNode),
  };
}

function getAttr(node, lowerName) {
  const hit = node.attrs.find((a) => a.lower === lowerName);
  return hit ? hit.value : null;
}

function setOrUpdateAttr(node, name, value) {
  const lower = name.toLowerCase();
  const nextVal = String(value ?? "");
  const existing = node.attrs.find((a) => a.lower === lower);
  if (existing) {
    existing.name = name;
    existing.value = nextVal;
    existing.hasValue = true;
  } else {
    node.attrs.push({ name, lower, value: nextVal, hasValue: true });
  }
}

function setBooleanAttr(node, name) {
  const lower = name.toLowerCase();
  const existing = node.attrs.find((a) => a.lower === lower);
  if (existing) {
    existing.name = name;
    existing.value = "";
    existing.hasValue = false;
  } else {
    node.attrs.push({ name, lower, value: "", hasValue: false });
  }
}

function removeAttr(node, lowerName) {
  node.attrs = node.attrs.filter((a) => a.lower !== lowerName);
}

function stripTemplateAttrs(node) {
  node.attrs = node.attrs.filter(
    (a) => !a.lower.startsWith("tal:") && !a.lower.startsWith("metal:"),
  );
}

function serializeNodes(nodes) {
  let out = "";
  for (const node of nodes) {
    if (!node) continue;
    if (node.type === "text") {
      out += node.value;
    } else if (node.type === "raw") {
      out += node.value;
    } else if (node.type === "element") {
      const attrsStr = node.attrs
        .map((a) =>
          a.hasValue ? ` ${a.name}="${escapeHtmlText(a.value)}"` : ` ${a.name}`,
        )
        .join("");
      if (node.voidTag) {
        out += `<${node.tag}${attrsStr}${node.selfClosing ? " /" : ""}>`;
      } else {
        out += `<${node.tag}${attrsStr}>${serializeNodes(node.children)}</${node.tag}>`;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// METAL Macro Extraction & Expansion
// ---------------------------------------------------------------------------

export function extractMetalMacros(html, { allowScripts = false } = {}) {
  const macros = new Map();
  const nodes = parseHtmlNodes(html, { allowScripts });
  const visit = (list) => {
    for (const node of list) {
      if (node.type !== "element") continue;
      const macroName = getAttr(node, "metal:define-macro");
      if (macroName && macroName.trim()) {
        const cloned = cloneNode(node);
        removeAttr(cloned, "metal:define-macro");
        macros.set(macroName.trim(), cloned);
      }
      if (node.children?.length) {
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return macros;
}

function collectFillSlots(callerNode) {
  const slots = new Map();
  const visit = (list) => {
    for (const node of list) {
      if (node.type !== "element") continue;
      const slotName = getAttr(node, "metal:fill-slot");
      if (slotName && slotName.trim()) {
        const cloned = cloneNode(node);
        removeAttr(cloned, "metal:fill-slot");
        slots.set(slotName.trim(), cloned);
      } else if (node.children?.length) {
        visit(node.children);
      }
    }
  };
  visit(callerNode.children || []);
  return slots;
}

function resolveMacroRef(refExpr, localMacros, templatesByName) {
  const clean = String(refExpr || "").trim();
  if (!clean) return null;
  const parts = clean.split("/");
  if (parts.length >= 3 && parts[parts.length - 2] === "macros") {
    const macroName = parts[parts.length - 1];
    const tmplKey = parts.slice(0, parts.length - 2).join("/");
    if (templatesByName.has(tmplKey)) {
      return templatesByName.get(tmplKey).get(macroName) || null;
    }
    const baseName = tmplKey.split("/").pop();
    if (baseName && templatesByName.has(baseName)) {
      return templatesByName.get(baseName).get(macroName) || null;
    }
  }
  const shortName = parts[parts.length - 1];
  if (localMacros.has(shortName)) {
    return localMacros.get(shortName);
  }
  for (const map of templatesByName.values()) {
    if (map.has(shortName)) return map.get(shortName);
  }
  return null;
}

function expandMetalNodes(nodes, localMacros, templatesByName, activeSlots = new Map(), depth = 0) {
  if (depth > 16) {
    return nodes.map(cloneNode);
  }
  const out = [];
  for (const node of nodes) {
    if (node.type !== "element") {
      out.push(cloneNode(node));
      continue;
    }
    const slotDef = getAttr(node, "metal:define-slot");
    if (slotDef && activeSlots.has(slotDef.trim())) {
      const filled = cloneNode(activeSlots.get(slotDef.trim()));
      const nextSlots = new Map(activeSlots);
      nextSlots.delete(slotDef.trim());
      out.push(...expandMetalNodes([filled], localMacros, templatesByName, nextSlots, depth + 1));
      continue;
    }

    const useMacro = getAttr(node, "metal:use-macro");
    if (useMacro) {
      const targetMacro = resolveMacroRef(useMacro, localMacros, templatesByName);
      if (targetMacro) {
        const callerSlots = collectFillSlots(node);
        const mergedSlots = new Map(activeSlots);
        for (const [k, v] of callerSlots.entries()) {
          mergedSlots.set(k, v);
        }
        const clonedMacro = cloneNode(targetMacro);
        out.push(
          ...expandMetalNodes([clonedMacro], localMacros, templatesByName, mergedSlots, depth + 1),
        );
        continue;
      }
    }

    const cloned = cloneNode(node);
    removeAttr(cloned, "metal:define-macro");
    removeAttr(cloned, "metal:use-macro");
    removeAttr(cloned, "metal:define-slot");
    removeAttr(cloned, "metal:fill-slot");
    if (cloned.children?.length) {
      cloned.children = expandMetalNodes(
        cloned.children,
        localMacros,
        templatesByName,
        activeSlots,
        depth,
      );
    }
    out.push(cloned);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Safe TALES Expression Evaluator (No eval / No Function / Prototype-Safe)
// ---------------------------------------------------------------------------

function resolvePathSegments(pathStr, scope) {
  const parts = String(pathStr || "").trim().split("/").filter(Boolean);
  if (parts.length === 0) return { exists: false, value: undefined };
  let cur = scope;
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (FORBIDDEN_PATH_KEYS.has(seg) || cur === null || cur === undefined) {
      return { exists: false, value: undefined };
    }
    if (Array.isArray(cur)) {
      if (seg === "length") {
        cur = cur.length;
        continue;
      }
      if (/^\d+$/.test(seg)) {
        const idx = Number(seg);
        if (idx >= 0 && idx < cur.length) {
          cur = cur[idx];
          continue;
        }
      }
      return { exists: false, value: undefined };
    }
    if (typeof cur === "object") {
      if (!Object.hasOwn(cur, seg)) {
        return { exists: false, value: undefined };
      }
      cur = cur[seg];
      continue;
    }
    return { exists: false, value: undefined };
  }
  return { exists: true, value: cur };
}

function interpolateTalesString(tmpl, scope) {
  return String(tmpl ?? "").replace(/\$(?:\$|(\{[^}]+\}|[a-zA-Z0-9_./-]+))/g, (match, expr) => {
    if (match === "$$") return "$";
    const path = expr.startsWith("{") && expr.endsWith("}") ? expr.slice(1, -1).trim() : expr;
    const res = resolvePathSegments(path, scope);
    return res.exists && res.value !== null && res.value !== undefined ? String(res.value) : "";
  });
}

function isTruthyTales(val) {
  if (val === DEFAULT_SENTINEL) return true;
  if (val === null || val === undefined || val === false || val === 0 || val === "") {
    return false;
  }
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

function splitTalesAlternatives(rawExpr) {
  const parts = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < rawExpr.length; i += 1) {
    const ch = rawExpr[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === "|") {
      parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur.trim());
  return parts.filter(Boolean);
}

function evaluateSingleTalesExpr(rawExpr, scope) {
  const expr = String(rawExpr || "").trim();
  if (!expr) return { exists: false, value: undefined };
  if (expr === "nothing") return { exists: true, value: null };
  if (expr === "default") return { exists: true, value: DEFAULT_SENTINEL };
  if (expr === "true") return { exists: true, value: true };
  if (expr === "false") return { exists: true, value: false };
  if (/^-?\d+(?:\.\d+)?$/.test(expr)) return { exists: true, value: Number(expr) };

  if ((expr.startsWith("'") && expr.endsWith("'") && expr.length >= 2) ||
      (expr.startsWith('"') && expr.endsWith('"') && expr.length >= 2)) {
    return { exists: true, value: expr.slice(1, -1) };
  }
  if (expr.startsWith("string:")) {
    return { exists: true, value: interpolateTalesString(expr.slice(7), scope) };
  }
  if (expr.startsWith("not:")) {
    const inner = evaluateTalesWithPresence(expr.slice(4), scope);
    return { exists: true, value: !isTruthyTales(inner.value) };
  }
  if (expr.startsWith("exists:")) {
    const path = expr.slice(7).trim();
    const res = resolvePathSegments(path, scope);
    return { exists: true, value: res.exists && res.value !== undefined };
  }
  if (expr.startsWith("path:")) {
    return resolvePathSegments(expr.slice(5).trim(), scope);
  }
  if (/^(?:python|nocall|js):/i.test(expr)) {
    throw new Error(`Unsupported or unsafe TALES prefix in expression: ${expr}`);
  }
  return resolvePathSegments(expr, scope);
}

function evaluateTalesWithPresence(rawExpr, scope) {
  const alts = splitTalesAlternatives(String(rawExpr || "").trim());
  if (alts.length === 0) return { exists: false, value: undefined };
  let last = { exists: false, value: undefined };
  for (const alt of alts) {
    last = evaluateSingleTalesExpr(alt, scope);
    if (last.exists && last.value !== undefined && last.value !== null && last.value !== false && last.value !== "") {
      return last;
    }
    if (alts.length === 1) {
      return last;
    }
  }
  return last;
}

export function evaluateTales(rawExpr, scope = {}) {
  return evaluateTalesWithPresence(rawExpr, scope).value;
}

function splitSemicolonStatements(raw) {
  const parts = [];
  let cur = "";
  const str = String(raw || "");
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === ";" && str[i + 1] === ";") {
      cur += ";";
      i += 1;
    } else if (str[i] === ";") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else {
      cur += str[i];
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseModifierAndExpr(raw) {
  const trimmed = String(raw || "").trim();
  if (/^structure\s+/i.test(trimmed)) {
    return { mode: "structure", expr: trimmed.replace(/^structure\s+/i, "") };
  }
  if (/^text\s+/i.test(trimmed)) {
    return { mode: "text", expr: trimmed.replace(/^text\s+/i, "") };
  }
  return { mode: "text", expr: trimmed };
}

// ---------------------------------------------------------------------------
// TAL Evaluation Pass
// ---------------------------------------------------------------------------

function evaluateTalElement(node, scope, opts) {
  let localScope = { ...scope };

  // 1. tal:define
  const defAttr = getAttr(node, "tal:define");
  if (defAttr) {
    for (const stmt of splitSemicolonStatements(defAttr)) {
      const m = stmt.match(/^(?:local\s+|global\s+)?([a-zA-Z_][a-zA-Z0-9_-]*)\s+([\s\S]+)$/);
      if (!m) continue;
      const varName = m[1];
      if (FORBIDDEN_PATH_KEYS.has(varName)) continue;
      const val = evaluateTales(m[2], localScope);
      if (val !== DEFAULT_SENTINEL) {
        localScope[varName] = val;
      }
    }
  }

  // 2. tal:condition
  const condAttr = getAttr(node, "tal:condition");
  if (condAttr !== null) {
    const condVal = evaluateTales(condAttr, localScope);
    if (!isTruthyTales(condVal)) {
      return [];
    }
  }

  // 3. tal:repeat
  const repeatAttr = getAttr(node, "tal:repeat");
  if (repeatAttr) {
    const rm = repeatAttr.trim().match(/^([a-zA-Z_][a-zA-Z0-9_-]*)\s+([\s\S]+)$/);
    if (!rm) return [];
    const loopVar = rm[1];
    if (FORBIDDEN_PATH_KEYS.has(loopVar)) return [];
    const rawSeq = evaluateTales(rm[2], localScope);
    const items = Array.isArray(rawSeq) ? rawSeq : [];
    if (items.length === 0) return [];
    const out = [];
    for (let idx = 0; idx < items.length; idx += 1) {
      const iterScope = {
        ...localScope,
        [loopVar]: items[idx],
        repeat: {
          ...(localScope.repeat && typeof localScope.repeat === "object" ? localScope.repeat : {}),
          [loopVar]: {
            index: idx,
            number: idx + 1,
            even: idx % 2 === 0,
            odd: idx % 2 === 1,
            start: idx === 0,
            end: idx === items.length - 1,
            length: items.length,
          },
        },
      };
      const cloned = cloneNode(node);
      removeAttr(cloned, "tal:define");
      removeAttr(cloned, "tal:condition");
      removeAttr(cloned, "tal:repeat");
      out.push(...evaluateTalElementAfterRepeat(cloned, iterScope, opts));
    }
    return out;
  }

  const cloned = cloneNode(node);
  return evaluateTalElementAfterRepeat(cloned, localScope, opts);
}

function evaluateTalElementAfterRepeat(node, localScope, opts) {
  // 4. tal:replace
  const replaceAttr = getAttr(node, "tal:replace");
  if (replaceAttr !== null) {
    const { mode, expr } = parseModifierAndExpr(replaceAttr);
    const val = evaluateTales(expr, localScope);
    if (val === DEFAULT_SENTINEL) {
      // Preserve mockup node
    } else if (val === null || val === undefined) {
      return [];
    } else if (mode === "structure") {
      return [{ type: "raw", value: sanitizeStructureHtml(String(val), opts) }];
    } else {
      return [{ type: "text", value: escapeHtmlText(String(val)) }];
    }
  }

  // 5. tal:attributes
  const attrsAttr = getAttr(node, "tal:attributes");
  if (attrsAttr) {
    for (const stmt of splitSemicolonStatements(attrsAttr)) {
      const m = stmt.match(/^([a-zA-Z_:@-][a-zA-Z0-9_.:@-]*)\s+([\s\S]+)$/);
      if (!m) continue;
      const attrName = m[1];
      const lowerAttr = attrName.toLowerCase();
      if (/^on[a-z0-9_-]*$/i.test(lowerAttr) || FORBIDDEN_PATH_KEYS.has(lowerAttr)) continue;
      const val = evaluateTales(m[2], localScope);
      if (val === DEFAULT_SENTINEL) continue;
      if (val === null || val === undefined || val === false) {
        removeAttr(node, lowerAttr);
      } else if (val === true) {
        setBooleanAttr(node, attrName);
      } else {
        const strVal = String(val);
        if (URL_ATTRS.has(lowerAttr) && !isSafeTemplateUrl(strVal)) {
          setOrUpdateAttr(node, attrName, "#blocked");
        } else {
          setOrUpdateAttr(node, attrName, strVal);
        }
      }
    }
  }

  // 6. tal:content
  const contentAttr = getAttr(node, "tal:content");
  if (contentAttr !== null) {
    const { mode, expr } = parseModifierAndExpr(contentAttr);
    const val = evaluateTales(expr, localScope);
    if (val === DEFAULT_SENTINEL) {
      node.children = evaluateTalNodes(node.children || [], localScope, opts);
    } else if (val === null || val === undefined) {
      node.children = [];
    } else if (mode === "structure") {
      node.children = [{ type: "raw", value: sanitizeStructureHtml(String(val), opts) }];
    } else {
      node.children = [{ type: "text", value: escapeHtmlText(String(val)) }];
    }
  } else if (node.children?.length) {
    node.children = evaluateTalNodes(node.children, localScope, opts);
  }

  // 7. tal:omit-tag
  const omitAttr = getAttr(node, "tal:omit-tag");
  stripTemplateAttrs(node);
  if (omitAttr !== null) {
    const trimmed = omitAttr.trim();
    const shouldOmit = trimmed === "" ? true : isTruthyTales(evaluateTales(trimmed, localScope));
    if (shouldOmit) {
      return node.children || [];
    }
  }

  return [node];
}

function evaluateTalNodes(nodes, scope, opts) {
  const out = [];
  for (const node of nodes) {
    if (node.type !== "element") {
      out.push(cloneNode(node));
    } else {
      out.push(...evaluateTalElement(node, scope, opts));
    }
  }
  return out;
}

export function renderTalMetalTemplate(
  html,
  context = {},
  { templates = {}, allowScripts = false } = {},
) {
  const opts = { allowScripts: Boolean(allowScripts) };
  const templatesByName = new Map();
  if (templates && typeof templates === "object") {
    for (const [name, src] of Object.entries(templates)) {
      if (typeof src === "string" && src) {
        templatesByName.set(name, extractMetalMacros(src, opts));
      }
    }
  }
  const localMacros = extractMetalMacros(html, opts);
  const rawNodes = parseHtmlNodes(html, opts);
  const expanded = expandMetalNodes(rawNodes, localMacros, templatesByName);
  const rootScope =
    context && typeof context === "object"
      ? { ...context, nothing: null, default: DEFAULT_SENTINEL }
      : { nothing: null, default: DEFAULT_SENTINEL };
  const evaluated = evaluateTalNodes(expanded, rootScope, opts);
  return serializeNodes(evaluated);
}
