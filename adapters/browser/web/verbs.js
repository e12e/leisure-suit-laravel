/**
 * World-driven SCUMM verb builder and hotspot clustering.
 * Tailors Adventure mode controls to the active #lang lsl schema and rules.
 */

const BASE_VERBS = [
  { id: "look", label: "LOOK" },
  { id: "examine", label: "EXAMINE" },
  { id: "take", label: "TAKE" },
  { id: "use", label: "USE" },
  { id: "talk", label: "TALK" },
  { id: "go", label: "GO" },
];

export function computeWorldVerbs(scene, blueprint) {
  const verbs = [...BASE_VERBS];
  const seen = new Set(verbs.map((v) => v.id));
  const add = (id, label) => {
    if (!seen.has(id)) {
      seen.add(id);
      verbs.push({ id, label });
    }
  };

  const rules = Array.isArray(blueprint?.rules) ? blueprint.rules : [];
  const ruleVerbs = new Set(rules.map((r) => String(r?.verb || "").toLowerCase()).filter(Boolean));
  const allThings = Array.isArray(scene?.allThings) ? scene.allThings : [];
  const hasContent = allThings.some((t) => t?.isContent === true);
  const createKinds = Array.isArray(blueprint?.createKinds)
    ? blueprint.createKinds
    : Array.isArray(scene?.createKinds)
      ? scene.createKinds
      : [];

  if (hasContent) {
    add("read", "READ");
    add("edit", "EDIT");
  }
  if (ruleVerbs.has("order") || createKinds.some((ck) => ck?.primaryVerb === "order")) {
    add("order", "ORDER");
  }
  if (ruleVerbs.has("create") || hasContent) {
    add("create", "CREATE");
  }
  add("search", "SEARCH");
  if (ruleVerbs.has("update") && !hasContent) {
    add("edit", "EDIT");
  }
  if (ruleVerbs.has("delete")) {
    add("delete", "DELETE");
  }

  return verbs;
}

export function groupRoomHotspots(things, maxDirect = 6) {
  const list = Array.isArray(things) ? things : [];
  const isStdlibTerminal = (t) => t?.id === "terminal" && t?.isContent !== true;
  const contentItems = list.filter((t) => t?.isContent === true);
  const effectiveNonTerminalCount = list.filter((t) => !isStdlibTerminal(t)).length;
  if (effectiveNonTerminalCount <= maxDirect || contentItems.length === 0) {
    return { direct: list, shelf: null };
  }

  const fixtures = list.filter((t) => t?.isContent !== true);
  const nonTerminalFixtures = fixtures.filter((t) => !isStdlibTerminal(t));
  const contentSlots = Math.max(1, maxDirect - nonTerminalFixtures.length);
  const keptContent = contentItems.slice(0, contentSlots);
  const overflow = contentItems.slice(contentSlots);

  if (overflow.length === 0) {
    return { direct: list, shelf: null };
  }

  const keptSet = new Set([...fixtures, ...keptContent].map((t) => t.id));
  const direct = list.filter((t) => keptSet.has(t.id));
  return {
    direct,
    shelf: {
      type: "archive-shelf",
      label: `Archive Shelf (+${overflow.length})`,
      items: overflow,
    },
  };
}

export function buildMobileThingActions(thing, scene = null, blueprint = null, opts = {}) {
  if (!thing || typeof thing !== "object") {
    return [];
  }
  const actions = [];
  const seen = new Set();
  const add = (id, label, primary = false) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    actions.push({ id, label, primary });
  };

  const rules = Array.isArray(blueprint?.rules) ? blueprint.rules : [];
  const ruleVerbs = new Set(
    rules.map((r) => String(r?.verb || "").toLowerCase()).filter(Boolean),
  );
  const createKinds = Array.isArray(blueprint?.createKinds)
    ? blueprint.createKinds
    : Array.isArray(scene?.createKinds)
      ? scene.createKinds
      : [];

  const hasPortalLink = /lsl:\/\/world\//i.test(String(thing.description || ""));
  const hasPoster = Boolean(
    String(thing.properties?.poster || thing.props?.poster || "").trim(),
  );

  if (thing.isContent) {
    add("read", "Read", true);
    add("edit", "Edit");
    add("examine", "Examine");
  } else if (thing.isMap) {
    add("use", "Use", true);
    add("examine", "Examine");
  } else if (thing.isPerson || thing.kind === "person") {
    add("talk", "Talk", true);
    add("examine", "Examine");
    add("use", "Use");
  } else if (hasPoster) {
    add("examine", "Examine Poster", true);
    add("use", "Use");
    if (thing.portable && !opts.fromInventory) {
      add("take", "Take");
    }
  } else if (thing.kind === "drink") {
    add("use", hasPortalLink ? "Drink / Travel" : "Drink", true);
    if (thing.portable && !opts.fromInventory) {
      add("take", "Take");
    }
    add("examine", "Examine");
  } else if (hasPortalLink) {
    add("use", "Use / Travel", true);
    if (thing.portable && !opts.fromInventory) {
      add("take", "Take");
    }
    add("examine", "Examine");
  } else if (thing.portable && !opts.fromInventory) {
    add("take", "Take", true);
    add("use", "Use");
    add("examine", "Examine");
  } else if (thing.portable && opts.fromInventory) {
    add("use", "Use", true);
    add("examine", "Examine");
  } else {
    add("examine", "Examine", true);
    add("use", "Use");
  }

  const orderKind = createKinds.find((ck) => ck?.primaryVerb === "order");
  if (
    (ruleVerbs.has("order") || orderKind) &&
    (thing.kind === orderKind?.kind || thing.isPerson || thing.kind === "person")
  ) {
    add("order", "Order");
  }

  if (
    ruleVerbs.has("delete") &&
    (thing.isContent || createKinds.some((ck) => ck?.kind === thing.kind))
  ) {
    add("delete", "Delete");
  }

  return actions;
}
