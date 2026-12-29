// How the lists in a note keep their order (docs/settings-plan.md §4). Shared by the editor, the
// Flagged view (which ticks items in notes that aren't open) and, later, the server.
//
// Each rule comes from the nearest layer that sets it: the list (its own Keep Sorted), the note,
// your defaults in Settings, then the built-in ones below.

import { MAX_FLAGS, MIN_FLAGS, PRIORITIES, type Priority } from "./priority";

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
  /** Flagged items go to the top of their list: red, then yellow, then green. */
  flagsFirst: boolean;
  /** Checked items go to the bottom of their checklist (and can fold into "N Completed"). */
  checkedLast: boolean;
  /** How the items are ordered within those groups. */
  order: ListOrder;
  /** How many flag colours the note offers (MIN_FLAGS–MAX_FLAGS): red, yellow, green, then blue, purple, gray. */
  flagCount: number;
}

/** A note's own rules: only the ones it changed. The rest follow your defaults. */
export type NoteListRules = Partial<ListRules>;

export const BUILT_IN_LIST_RULES: ListRules = { flagsFirst: false, checkedLast: true, order: "manual", flagCount: MIN_FLAGS };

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

/** The rules a note's lists follow: its own, then `defaults` for the rest. */
export function noteListRules(defaults: ListRules, own: NoteListRules | null | undefined): ListRules {
  return { ...defaults, ...(own ?? {}) };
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
