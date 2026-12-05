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
  const worldId = blueprint?.worldId || "";

  if (hasContent) {
    add("read", "READ");
    add("edit", "EDIT");
  }
  if (ruleVerbs.has("order") || worldId === "leftys-bar") {
    add("order", "ORDER");
  }
  if (ruleVerbs.has("create") || hasContent) {
    add("create", "CREATE");
  }
  if (ruleVerbs.has("search") || worldId === "where-is-larry" || worldId === "tiny-linkedin") {
    add("search", "SEARCH");
  }
  if (ruleVerbs.has("update") && !hasContent) {
    add("edit", "EDIT");
  }
  if (ruleVerbs.has("delete") || worldId === "leftys-bar") {
    add("delete", "DELETE");
  }

  return verbs;
}

export function groupRoomHotspots(things, maxDirect = 6) {
  const list = Array.isArray(things) ? things : [];
  const contentItems = list.filter((t) => t?.isContent === true);
  if (list.length <= maxDirect || contentItems.length === 0) {
    return { direct: list, shelf: null };
  }

  const fixtures = list.filter((t) => t?.isContent !== true);
  const contentSlots = Math.max(1, maxDirect - fixtures.length);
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
