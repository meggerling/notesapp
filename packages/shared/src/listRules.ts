// A note's settings: how its lists keep their order, what their flags look like, and its width
// (docs/settings-plan.md §4, docs/ux-update-plan.md §2).
// Shared by the editor, the Flagged view (which ticks items in notes that aren't open) and the server.
//
// Each rule comes from the nearest layer that sets it: the list (its own Keep Sorted), the note, its
// folder, your defaults in Settings, then the built-in ones below. Flags merge slot by slot and field by
// field: a note can rename flag 1 and keep its folder's colour for it.

import { MAX_FLAGS, MIN_FLAGS, PRIORITIES, PRIORITY_NAMES, isPriority, type Priority } from "./priority";

/** How items are ordered within their group. "manual": where you put them. */
export type ListOrder = "manual" | "alpha" | "alpha-desc" | "edited" | "edited-old" | "newest" | "oldest";
export const LIST_ORDERS: readonly ListOrder[] = ["manual", "alpha", "alpha-desc", "edited", "edited-old", "newest", "oldest"];
export const LIST_ORDER_NAMES: Record<ListOrder, string> = {
  manual: "Manually",
  alpha: "A → Z",
  "alpha-desc": "Z → A",
  edited: "Recently Edited",
  "edited-old": "Least Recently Edited",
  newest: "Newest First",
  oldest: "Oldest First",
};
export const isListOrder = (v: unknown): v is ListOrder => (LIST_ORDERS as readonly unknown[]).includes(v);

export interface ListRules {
  /** Flagged items go to the top of their list: flag 1, then flag 2… */
  flagsFirst: boolean;
  /** Checked items go to the bottom of their checklist (and can fold into "N Completed"). */
  checkedLast: boolean;
  /** How the items are ordered within those groups. */
  order: ListOrder;
  /** How many flags the note offers (MIN_FLAGS–MAX_FLAGS), most urgent first. */
  flagCount: number;
  /** Your own colour and name for each flag (slot), where they differ from the built-in ones. */
  flags: FlagLooks;
  /** The note's text uses the whole width of its pane (wide tables, long lines), not a reading column. */
  fullWidth: boolean;
  /**
   * Visible to Claude & ChatGPT: assistants connected to the account can find, read and change the note.
   * Off: the connector acts as if the note isn't there (the server enforces it, see mcp.ts).
   */
  assistants: boolean;
  /**
   * New Notes Start From: the id of the template a new note here copies; null: a blank note. Set in
   * your defaults or on a folder (a note has no use for it).
   */
  template: string | null;
}

/**
 * How a flag looks: its colour ("#rrggbb") and name. Flags are slots, most urgent first, stored on items
 * by their built-in colour's name (data-priority="red" is flag 1), so recolouring a slot repaints every
 * flag in it. Missing: the built-in colour (the theme's) and name.
 */
export interface FlagLook {
  color?: string;
  name?: string;
}
export type FlagLooks = Partial<Record<Priority, FlagLook>>;

/** A note's (or folder's) own rules: only the ones it changed. The rest follow the next layer out. */
export type NoteListRules = Partial<ListRules>;

export const BUILT_IN_LIST_RULES: ListRules = { flagsFirst: false, checkedLast: true, order: "manual", flagCount: MIN_FLAGS, flags: {}, fullWidth: false, assistants: true, template: null };

export const MAX_FLAG_NAME = 40;
export const isFlagColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

/** Flag looks from untrusted input: known slots, valid colours, trimmed names; null if none. */
export function cleanFlagLooks(v: unknown): FlagLooks | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: FlagLooks = {};
  for (const [p, look] of Object.entries(v as Record<string, unknown>)) {
    if (!isPriority(p) || !look || typeof look !== "object") continue;
    const l = look as Record<string, unknown>;
    const clean: FlagLook = {};
    if (isFlagColor(l.color)) clean.color = l.color.toLowerCase();
    const name = typeof l.name === "string" ? l.name.replace(/\s+/g, " ").trim().slice(0, MAX_FLAG_NAME) : "";
    if (name) clean.name = name;
    if (clean.color || clean.name) out[p] = clean;
  }
  return Object.keys(out).length ? out : null;
}

/** `outer` with `inner` over it, slot by slot and field by field. */
export function mergeFlagLooks(outer: FlagLooks, inner: FlagLooks | null | undefined): FlagLooks {
  if (!inner) return outer;
  const out: FlagLooks = { ...outer };
  for (const p of PRIORITIES) if (inner[p]) out[p] = { ...outer[p], ...inner[p] };
  return out;
}

/** Named colours, for naming a flag you recoloured but didn't name. */
const COLOUR_NAMES: [string, number, number, number][] = [
  ["Red", 224, 68, 47],
  ["Orange", 240, 140, 46],
  ["Yellow", 229, 176, 0],
  ["Lime", 140, 200, 40],
  ["Green", 35, 147, 95],
  ["Teal", 12, 154, 154],
  ["Blue", 47, 111, 219],
  ["Indigo", 75, 70, 200],
  ["Purple", 138, 79, 196],
  ["Pink", 224, 86, 155],
  ["Brown", 138, 90, 43],
  ["Gray", 122, 119, 111],
  ["Black", 30, 30, 30],
  ["White", 240, 240, 236],
];

/** The nearest everyday name for a "#rrggbb" colour ("Orange"). */
export function colourName(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  let best = COLOUR_NAMES[0];
  let bestD = Infinity;
  for (const c of COLOUR_NAMES) {
    // Weighted for how the eye sees: green differences count most.
    const d = 2 * (r - c[1]) ** 2 + 4 * (g - c[2]) ** 2 + 3 * (b - c[3]) ** 2;
    if (d < bestD) [best, bestD] = [c, d];
  }
  return best[0];
}

/** A flag's name: yours, else its colour's (the nearest name, if you recoloured it), else the built-in one. */
export function flagName(rules: Pick<ListRules, "flags">, p: Priority): string {
  const look = rules.flags[p];
  return look?.name ?? (look?.color ? colourName(look.color) : PRIORITY_NAMES[p]);
}

/** A flag's colour if you chose one ("#rrggbb"); null: the theme's built-in colour for it. */
export const flagColor = (rules: Pick<ListRules, "flags">, p: Priority): string | null => rules.flags[p]?.color ?? null;

export const isFlagCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= MIN_FLAGS && (v as number) <= MAX_FLAGS;

/** A note's own rules from untrusted input (a sync push, storage): known keys with valid values, or null if none. */
export function cleanListRules(v: unknown): NoteListRules | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const out: NoteListRules = {};
  if (typeof r.flagsFirst === "boolean") out.flagsFirst = r.flagsFirst;
  if (typeof r.checkedLast === "boolean") out.checkedLast = r.checkedLast;
  if (isListOrder(r.order)) out.order = r.order;
  if (isFlagCount(r.flagCount)) out.flagCount = r.flagCount;
  const flags = cleanFlagLooks(r.flags);
  if (flags) out.flags = flags;
  if (typeof r.fullWidth === "boolean") out.fullWidth = r.fullWidth;
  if (typeof r.assistants === "boolean") out.assistants = r.assistants;
  // null is a choice too: a folder that starts blank notes though your default is a template.
  if (r.template === null || (typeof r.template === "string" && r.template && r.template.length <= 64)) out.template = r.template as string | null;
  return Object.keys(out).length ? out : null;
}

/** A note's own rules as stored (JSON text), or null. */
export function parseListRules(json: string | null | undefined): NoteListRules | null {
  if (!json) return null;
  try {
    return cleanListRules(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * The rules a note's lists follow: `defaults`, with each layer over it in turn (its folder's, then its
 * own). A layer's flags go over the ones before slot by slot, field by field.
 */
export function noteListRules(defaults: ListRules, ...layers: (NoteListRules | null | undefined)[]): ListRules {
  let out = defaults;
  for (const own of layers) if (own) out = { ...out, ...own, flags: mergeFlagLooks(out.flags, own.flags) };
  return out;
}

/** A list's own Keep Sorted (item menu ▸ Sort List): an order, or "priority" (flagged items on top, in this list). */
export type ListSort = ListOrder | "priority";
export const isListSort = (v: unknown): v is ListSort => v === "priority" || isListOrder(v);

/** The rules one list follows: the note's, unless the list keeps an order of its own. */
export function rulesForList(note: ListRules, own: ListSort | null): ListRules {
  if (own === "priority") return { ...note, flagsFirst: true, order: "manual" };
  return own ? { ...note, order: own } : note;
}

export const PRIORITY_RANK = Object.fromEntries(PRIORITIES.map((p, i) => [p, i])) as Record<Priority, number>;

/** Which group an item sorts into, lowest first: flagged by colour (if on), then the rest, then checked (if on). */
export function itemGroup(item: { priority?: string | null; checked?: boolean }, rules: ListRules): number {
  const plain = PRIORITIES.length;
  const flag = rules.flagsFirst ? (PRIORITY_RANK[item.priority as Priority] ?? plain) : plain;
  return (rules.checkedLast && item.checked ? plain + 1 : 0) + flag;
}

/** What `compareItems` needs of an item: its own text (not its sub-items') and when it was made and last edited (ms, 0 if unknown). */
export interface SortableItem {
  text: string;
  created: number;
  updated: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** How two items in the same group compare under `order` (0: no preference, so they keep their places). */
export function compareItems(order: ListOrder): (a: SortableItem, b: SortableItem) => number {
  const alpha = (dir: 1 | -1) => (a: SortableItem, b: SortableItem) => {
    if (!a.text !== !b.text) return a.text ? -1 : 1; // empty items last either way
    return dir * collator.compare(a.text, b.text);
  };
  const edited = (i: SortableItem) => i.updated || i.created;
  switch (order) {
    case "alpha":
      return alpha(1);
    case "alpha-desc":
      return alpha(-1);
    case "edited":
      return (a, b) => edited(b) - edited(a);
    case "edited-old":
      return (a, b) => edited(a) - edited(b);
    case "newest":
      return (a, b) => b.created - a.created;
    case "oldest":
      return (a, b) => a.created - b.created;
    default:
      return () => 0;
  }
}

/** The order the items should be in, as their current indices: by group, then `rules.order`, else as they are. */
export function sortedIndices(items: (SortableItem & { priority?: string | null; checked?: boolean })[], rules: ListRules): number[] {
  const groups = items.map((i) => itemGroup(i, rules));
  const cmp = compareItems(rules.order);
  return items.map((_, i) => i).sort((a, b) => groups[a] - groups[b] || cmp(items[a], items[b]) || a - b);
}
