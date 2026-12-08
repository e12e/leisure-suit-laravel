(function initLslTheme(global) {
  "use strict";
  const STORAGE_KEY = "lsl:theme";
  const VALID_THEMES = new Set(["auto", "light", "dark"]);

  function normalizeTheme(value) {
    if (typeof value !== "string") return "auto";
    const trimmed = value.trim().toLowerCase();
    return VALID_THEMES.has(trimmed) ? trimmed : "auto";
  }

  function readStoredTheme() {
    try {
      const storage = global.localStorage;
      if (!storage || typeof storage.getItem !== "function") return "auto";
      return normalizeTheme(storage.getItem(STORAGE_KEY));
    } catch {
      return "auto";
    }
  }

  function persistTheme(theme) {
    const normalized = normalizeTheme(theme);
    try {
      const storage = global.localStorage;
      if (storage && typeof storage.setItem === "function") {
        storage.setItem(STORAGE_KEY, normalized);
      }
    } catch {
      // Ignore storage errors (private mode / SecurityError).
    }
    return normalized;
  }

  function resolveEffectiveScheme(theme) {
    const normalized = normalizeTheme(theme);
    if (normalized === "light" || normalized === "dark") return normalized;
    try {
      if (typeof global.matchMedia === "function" && global.matchMedia("(prefers-color-scheme: dark)").matches) {
        return "dark";
      }
    } catch {
      // Ignore matchMedia errors.
    }
    return "light";
  }

  function applyTheme(theme) {
    const normalized = normalizeTheme(theme);
    const doc = global.document;
    if (!doc) return normalized;
    const root = doc.documentElement;
    if (root) {
      root.dataset.theme = normalized;
    }
    const colorSchemeValue = normalized === "auto" ? "light dark" : normalized;
    const colorSchemeMeta = doc.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.setAttribute("content", colorSchemeValue);
    }
    const effective = resolveEffectiveScheme(normalized);
    const themeColorMeta = doc.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute("content", effective === "dark" ? "#0d111a" : "#f4f1ea");
    }
    return normalized;
  }

  const initialTheme = readStoredTheme();
  applyTheme(initialTheme);

  if (typeof global.addEventListener === "function") {
    global.addEventListener("storage", (event) => {
      if (!event || event.key === STORAGE_KEY || event.key === null) {
        applyTheme(readStoredTheme());
      }
    });
  }

  try {
    if (typeof global.matchMedia === "function") {
      const mql = global.matchMedia("(prefers-color-scheme: dark)");
      if (mql) {
        const onSchemeChange = () => {
          const current = normalizeTheme(
            global.document?.documentElement?.dataset?.theme || readStoredTheme(),
          );
          if (current === "auto") {
            applyTheme("auto");
          }
        };
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", onSchemeChange);
        } else if (typeof mql.addListener === "function") {
          mql.addListener(onSchemeChange);
        }
      }
    }
  } catch {
    // Ignore matchMedia listener errors.
  }

  global.__lslTheme = {
    STORAGE_KEY,
    normalizeTheme,
    readStoredTheme,
    persistTheme,
    resolveEffectiveScheme,
    applyTheme,
  };
})(typeof window !== "undefined" ? window : globalThis);
