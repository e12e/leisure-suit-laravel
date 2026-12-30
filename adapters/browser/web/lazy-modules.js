/**
 * Memoized dynamic import() loaders for heavy secondary UI modules so
 * initial ES module startup stays lean without altering module behavior.
 */

const cache = new Map();

function loadOnce(specifier) {
  if (!cache.has(specifier)) {
    cache.set(
      specifier,
      import(specifier).catch((err) => {
        cache.delete(specifier);
        throw err;
      }),
    );
  }
  return cache.get(specifier);
}

export function loadVaultModule() {
  return loadOnce("./auth/vault.js");
}

export function loadVoteBoardModule() {
  return loadOnce("./vote-board.js");
}

export function loadAiIntentModule() {
  return loadOnce("./ai-intent.js");
}

export function looksLikeVoteCommand(rawCommand) {
  const clean = String(rawCommand || "").trim();
  if (!clean) {
    return false;
  }
  if (/^(?:open\s+|show\s+|view\s+)?(?:the\s+)?(?:vote\s*board|votes?|suggestions?)$/i.test(clean)) {
    return true;
  }
  const stripped = clean
    .replace(/^(?:well\s*,?\s*|so\s*,?\s*)+/i, "")
    .replace(/^(?:i\s+(?:want\s+to|would\s+like\s+to|'d\s+like\s+to)\s+|i\s+|please\s+)+/i, "")
    .trim();
  return /^(?:suggest|propose|feedback)(?:\s+(?:change|feature|that))?\s*:?\s+(.+)$/i.test(stripped);
}
