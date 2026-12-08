/**
 * Syntax-highlighted #lang lsl code editor component and read-only source highlighter.
 * Backed by the compiled Racket lexer (`core/lsl-compiler.rkt` tokenize-lsl-source).
 * Uses strict DOM node creation (createElement + textContent only).
 */

const ALLOWED_TOKEN_TYPES = new Set([
  "directive",
  "comment",
  "control",
  "verb",
  "subject",
  "type",
  "slot",
  "direction",
  "string",
  "number",
  "boolean",
  "punctuation",
  "identifier",
  "whitespace",
  "error",
  "keyword",
]);

function normalizeTokenType(raw) {
  const t = typeof raw === "string" ? raw.trim().toLowerCase() : "identifier";
  return ALLOWED_TOKEN_TYPES.has(t) ? t : "identifier";
}

function defaultFallbackTokenize(source) {
  const src = String(source ?? "");
  return src ? [{ type: "identifier", text: src, line: 1, col: 1 }] : [];
}

function splitTokensByLine(source, tokenize) {
  const src = String(source ?? "");
  const fn = typeof tokenize === "function" ? tokenize : defaultFallbackTokenize;
  let tokens;
  try {
    tokens = fn(src);
  } catch {
    tokens = defaultFallbackTokenize(src);
  }
  if (!Array.isArray(tokens)) {
    tokens = defaultFallbackTokenize(src);
  }

  const lines = [[]];
  for (const tok of tokens) {
    const text = String(tok?.text ?? "");
    if (!text) continue;
    const type = normalizeTokenType(tok?.type);
    let cursor = 0;
    while (cursor < text.length) {
      const nl = text.indexOf("\n", cursor);
      if (nl === -1) {
        lines[lines.length - 1].push({ type, text: text.slice(cursor) });
        break;
      }
      if (nl > cursor) {
        lines[lines.length - 1].push({ type, text: text.slice(cursor, nl) });
      }
      lines.push([]);
      cursor = nl + 1;
    }
  }
  return lines;
}

function buildErrorLineSet(errors) {
  const set = new Set();
  if (!Array.isArray(errors)) return set;
  for (const err of errors) {
    const lineNum = Number(err?.line);
    if (Number.isInteger(lineNum) && lineNum >= 1) {
      set.add(lineNum);
    }
  }
  return set;
}

function renderLinesIntoPre(doc, preEl, source, tokenize, errorLines = null) {
  const lines = splitTokensByLine(source, tokenize);
  const lineNodes = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const lineSpan = doc.createElement("span");
    lineSpan.className = errorLines?.has(lineNum)
      ? "lsl-code-line lsl-code-line-error"
      : "lsl-code-line";
    const segs = lines[idx];
    if (segs.length === 0) {
      lineSpan.textContent = "\n";
    } else {
      for (const seg of segs) {
        const span = doc.createElement("span");
        span.className = `lsl-tok-${seg.type}`;
        span.textContent = seg.text;
        lineSpan.append(span);
      }
      if (idx < lines.length - 1 || source.endsWith("\n")) {
        const nl = doc.createElement("span");
        nl.className = "lsl-tok-whitespace";
        nl.textContent = "\n";
        lineSpan.append(nl);
      }
    }
    lineNodes.push(lineSpan);
  }
  preEl.replaceChildren(...lineNodes);
  return lines.length;
}

export function renderHighlightedLslPre(doc, source, tokenize, options = {}) {
  const pre = doc.createElement("pre");
  if (options.id) pre.id = options.id;
  pre.className = options.className || "lsl-source-preview lsl-highlighted-pre";
  const errorLines = buildErrorLineSet(options.errors);
  renderLinesIntoPre(doc, pre, String(source ?? ""), tokenize, errorLines);
  return pre;
}

function computeLineColAtOffset(text, offset) {
  const safeOffset = Math.max(0, Math.min(text.length, Number(offset) || 0));
  const slice = text.slice(0, safeOffset);
  const parts = slice.split("\n");
  return {
    line: parts.length,
    col: parts[parts.length - 1].length + 1,
  };
}

function offsetForLine(text, targetLine) {
  const lineNum = Math.max(1, Number(targetLine) || 1);
  if (lineNum === 1) return 0;
  let seen = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      seen += 1;
      if (seen === lineNum) return i + 1;
    }
  }
  return text.length;
}

export function createLslCodeEditor({
  doc,
  id = "lsl-spec-editor",
  initialValue = "",
  tokenize = null,
  errors = [],
  onInput = null,
  onCompile = null,
  onFormat = null,
  readOnly = false,
}) {
  let currentErrors = buildErrorLineSet(errors);
  let currentTokenize = tokenize;
  let currentOnInput = onInput;
  let currentOnCompile = onCompile;
  let currentOnFormat = onFormat;
  let totalLines = 1;

  const wrapper = doc.createElement("div");
  wrapper.className = "lsl-code-shell";

  const mainRow = doc.createElement("div");
  mainRow.className = "lsl-code-main";

  const gutter = doc.createElement("div");
  gutter.className = "lsl-code-gutter";
  gutter.setAttribute("aria-hidden", "true");

  const stage = doc.createElement("div");
  stage.className = "lsl-code-stage";

  const highlightPre = doc.createElement("pre");
  highlightPre.className = "lsl-code-highlight";
  highlightPre.setAttribute("aria-hidden", "true");

  const textarea = doc.createElement("textarea");
  textarea.id = id;
  textarea.className = "lsl-spec-editor lsl-code-input";
  textarea.rows = 14;
  textarea.spellcheck = false;
  textarea.wrap = "off";
  textarea.autocomplete = "off";
  textarea.readOnly = Boolean(readOnly);
  textarea.value = String(initialValue ?? "");

  const statusBar = doc.createElement("div");
  statusBar.className = "lsl-code-statusbar";
  const cursorMeta = doc.createElement("span");
  cursorMeta.className = "lsl-code-cursor";
  const hintMeta = doc.createElement("span");
  hintMeta.className = "lsl-code-hint";
  hintMeta.textContent =
    "Tab: indent 2 spaces | Ctrl/Cmd+Enter: compile | Ctrl/Cmd+Shift+F: format";
  statusBar.append(cursorMeta, hintMeta);

  function renderGutter(lineCount) {
    const rows = [];
    for (let n = 1; n <= lineCount; n += 1) {
      const row = doc.createElement("span");
      row.className = currentErrors.has(n)
        ? "lsl-gutter-line lsl-gutter-line-error"
        : "lsl-gutter-line";
      row.textContent = String(n);
      rows.push(row);
    }
    gutter.replaceChildren(...rows);
  }

  function updateCursorStatus() {
    const pos = computeLineColAtOffset(textarea.value, textarea.selectionStart);
    cursorMeta.textContent = `Line ${pos.line}, Col ${pos.col} | ${totalLines} lines | #lang lsl`;
  }

  function syncScroll() {
    highlightPre.scrollTop = textarea.scrollTop;
    highlightPre.scrollLeft = textarea.scrollLeft;
    gutter.scrollTop = textarea.scrollTop;
  }

  function refresh() {
    totalLines = renderLinesIntoPre(doc, highlightPre, textarea.value, currentTokenize, currentErrors);
    renderGutter(totalLines);
    updateCursorStatus();
    syncScroll();
  }

  textarea.addEventListener("input", () => {
    refresh();
    if (typeof currentOnInput === "function") {
      currentOnInput(textarea.value);
    }
  });
  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("click", updateCursorStatus);
  textarea.addEventListener("keyup", updateCursorStatus);

  textarea.addEventListener("keydown", (ev) => {
    if (ev.key === "Tab" && !textarea.readOnly) {
      ev.preventDefault();
      const start = textarea.selectionStart ?? 0;
      const end = textarea.selectionEnd ?? start;
      const val = textarea.value;
      textarea.value = `${val.slice(0, start)}  ${val.slice(end)}`;
      textarea.selectionStart = textarea.selectionEnd = start + 2;
      refresh();
      if (typeof currentOnInput === "function") {
        currentOnInput(textarea.value);
      }
      return;
    }
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey) && typeof currentOnCompile === "function") {
      ev.preventDefault();
      currentOnCompile();
      return;
    }
    if (
      (ev.key === "F" || ev.key === "f") &&
      ev.shiftKey &&
      (ev.ctrlKey || ev.metaKey) &&
      typeof currentOnFormat === "function"
    ) {
      ev.preventDefault();
      currentOnFormat();
    }
  });

  stage.append(highlightPre, textarea);
  mainRow.append(gutter, stage);
  wrapper.append(mainRow, statusBar);
  refresh();

  return {
    el: wrapper,
    textarea,
    setValue(nextText) {
      textarea.value = String(nextText ?? "");
      refresh();
    },
    getValue() {
      return textarea.value;
    },
    setErrors(nextErrors) {
      currentErrors = buildErrorLineSet(nextErrors);
      refresh();
    },
    update(opts = {}) {
      if (opts.tokenize !== undefined) currentTokenize = opts.tokenize;
      if (opts.onInput !== undefined) currentOnInput = opts.onInput;
      if (opts.onCompile !== undefined) currentOnCompile = opts.onCompile;
      if (opts.onFormat !== undefined) currentOnFormat = opts.onFormat;
      if (opts.readOnly !== undefined) textarea.readOnly = Boolean(opts.readOnly);
      if (opts.errors !== undefined) currentErrors = buildErrorLineSet(opts.errors);
      if (opts.value !== undefined) {
        const nextVal = String(opts.value ?? "");
        if (textarea.value !== nextVal) {
          textarea.value = nextVal;
        }
      }
      refresh();
    },
    focusLine(lineNumber) {
      const idx = offsetForLine(textarea.value, lineNumber);
      textarea.focus();
      textarea.selectionStart = textarea.selectionEnd = idx;
      updateCursorStatus();
    },
  };
}
