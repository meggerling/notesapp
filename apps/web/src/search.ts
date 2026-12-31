/**
 * Searching notes (docs/ux-plan.md §6.7). A search is words, all of which a note must contain, and
 * operators that narrow it down:
 *
 *   in:Recipes  in:"Road trips"  in:unfiled    the folder
 *   is:pinned                                  pinned notes
 *   has:checklist  has:link  has:reminder      what's in it
 *   todo:open  todo:done                       unchecked items left, or all checked
 *   flag:red  flag:yellow … flag:gray  flag:any  an open flagged item
 *   due:today  due:overdue  due:week  due:any      an unchecked item due then (today includes overdue)
 *   #work  tag:work                            the tag, or one under it (#work/clients)
 *   owner:alice  status:"to do"                a field's value (by option name), or any / none
 *
 * Each note's text is kept lowercased, so a keystroke doesn't turn every note's HTML into text again.
 */
import {
  PRIORITIES,
  PRIORITY_NAMES,
  daysUntil,
  fieldKey,
  findOption,
  htmlToText,
  tagKey,
  tagWithin,
  type FieldDef,
  type Folder,
  type Priority,
} from "@quill/shared";
import type { LocalNote } from "./db";
import { openFlags, statsOf } from "./stats";

export const OPERATORS = ["in", "is", "has", "todo", "flag", "due", "tag"] as const;
type Op = (typeof OPERATORS)[number];

/** Each operator's values (in: is the folders, tag: the tags). */
const VALUES: Record<Exclude<Op, "in" | "tag">, string[]> = {
  is: ["pinned"],
  has: ["checklist", "link", "reminder"],
  todo: ["open", "done"],
  flag: [...PRIORITIES, "any"],
  due: ["today", "overdue", "week", "any"],
};

export type Token =
  | { kind: "word"; text: string; start: number; end: number }
  /** `valid` is false for an unknown operator value (a folder that doesn't exist, flag:pink). */
  | { kind: "op"; op: Op; value: string; text: string; start: number; end: number; valid: boolean }
  /** A field's value, e.g. owner:alice. `option` is null for any / none (see `value`). */
  | { kind: "field"; field: FieldDef; value: string; text: string; start: number; end: number; valid: boolean };

export interface Search {
  tokens: Token[];
  /** The words, lowercased: what's highlighted in results and in the open note. */
  terms: string[];
  /** Whether a note matches (Trash and views are decided elsewhere). */
  test: (n: LocalNote) => boolean;
  /** It has operators, so the field shows them as tokens. */
  hasOps: boolean;
}

const textCache = new Map<string, { body: string; text: string }>();

/** A note's text, lowercased, remembered until its body changes. */
export function textOf(n: Pick<LocalNote, "id" | "body">): string {
  const hit = textCache.get(n.id);
  if (hit && hit.body === n.body) return hit.text;
  const text = htmlToText(n.body).toLowerCase();
  textCache.set(n.id, { body: n.body, text });
  return text;
}

/** "#work" typed in the field: the tag operator, written as a tag. */
const HASH_TAG = /^#(\p{L}[\p{L}\p{N}_\-/]*)$/u;

/**
 * Splits a search into its parts, keeping where each is (for highlighting the field). Quotes group
 * words. `folders` are the places notes can be (for in:), `tags` the tags in use, lowercased.
 */
export function tokenize(q: string, folders: Pick<Folder, "id" | "name">[] = [], tags: string[] = [], fields: FieldDef[] = []): Token[] {
  const knownTag = (v: string) => tags.some((t) => tagWithin(t, tagKey(v)));
  const tokens: Token[] = [];
  const re = /([\p{L}\p{N}_]+):("[^"]*"?|\S*)|"([^"]*)"?|\S+/gu;
  for (let m; (m = re.exec(q)); ) {
    const text = m[0];
    const start = m.index;
    const end = start + text.length;
    const op = m[1]?.toLowerCase();
    const hash = HASH_TAG.exec(text);
    // A field's name wins over a word, but not over a built-in operator (a field called "Tag").
    const field = op && !(OPERATORS as readonly string[]).includes(op) ? fields.find((f) => !f.deleted && fieldKey(f.name) === op) : undefined;
    if (field) {
      const value = m[2].replace(/^"|"$/g, "");
      const valid = !!findOption(field, value) || ["any", "none"].includes(value.toLowerCase());
      tokens.push({ kind: "field", field, value, text, start, end, valid });
    } else if (hash) {
      tokens.push({ kind: "op", op: "tag", value: hash[1], text, start, end, valid: knownTag(hash[1]) });
    } else if (op && (OPERATORS as readonly string[]).includes(op)) {
      const value = m[2].replace(/^"|"$/g, "").replace(/^#/, "");
      const valid =
        op === "in"
          ? value.toLowerCase() === "unfiled" || folders.some((f) => f.name.toLowerCase() === value.toLowerCase())
          : op === "tag"
            ? knownTag(value)
            : VALUES[op as Exclude<Op, "in" | "tag">].includes(value.toLowerCase());
      tokens.push({ kind: "op", op: op as Op, value, text, start, end, valid });
    } else {
      const word = m[3] ?? text;
      if (word.trim()) tokens.push({ kind: "word", text: word, start, end });
    }
  }
  return tokens;
}

/** Compiles a search typed in the field (or a Smart Folder's). */
export function compileSearch(q: string, folders: Pick<Folder, "id" | "name">[], tags: string[] = [], fields: FieldDef[] = []): Search {
  const tokens = tokenize(q, folders, tags, fields);
  const terms = tokens.flatMap((t) => (t.kind === "word" ? [t.text.toLowerCase()] : []));
  const checks: ((n: LocalNote) => boolean)[] = [];
  for (const t of tokens) {
    if (t.kind === "field" && t.valid) {
      const { field } = t;
      const option = findOption(field, t.value);
      const has = (n: LocalNote) => (n.fields?.[field.id] ?? []).filter((id) => field.options.some((o) => o.id === id));
      if (option) checks.push((n) => has(n).includes(option.id));
      else if (t.value.toLowerCase() === "any") checks.push((n) => has(n).length > 0);
      else checks.push((n) => has(n).length === 0);
    }
    if (t.kind !== "op" || !t.valid) continue;
    const v = t.value.toLowerCase();
    if (t.op === "in") {
      const folder = v === "unfiled" ? null : folders.find((f) => f.name.toLowerCase() === v);
      const id = folder ? folder.id : null;
      checks.push((n) => n.folderId === id);
    } else if (t.op === "is") checks.push((n) => n.pinned);
    else if (t.op === "has") {
      if (v === "checklist") checks.push((n) => statsOf(n).tasks > 0);
      if (v === "link") checks.push((n) => /<a\s[^>]*href=/i.test(n.body));
      if (v === "reminder") checks.push((n) => n.remindAt != null);
    } else if (t.op === "todo") {
      checks.push(v === "open" ? (n) => statsOf(n).tasks > statsOf(n).done : (n) => statsOf(n).tasks > 0 && statsOf(n).tasks === statsOf(n).done);
    } else if (t.op === "flag") {
      checks.push(v === "any" ? (n) => openFlags(statsOf(n)) > 0 : (n) => statsOf(n).flags[v as Priority] > 0);
    } else if (t.op === "tag") {
      checks.push((n) => statsOf(n).tags.some((tag) => tagWithin(tagKey(tag), v)));
    } else if (t.op === "due") {
      // The earliest open date is enough: they're sorted.
      const within = { today: 0, overdue: -1, week: 6, any: Infinity }[v as "today"];
      checks.push((n) => {
        const first = statsOf(n).due[0];
        return !!first && daysUntil(first) <= within;
      });
    }
  }
  return {
    tokens,
    terms,
    hasOps: tokens.some((t) => t.kind !== "word"),
    test: (n) => checks.every((c) => c(n)) && (!terms.length || terms.every((t) => textOf(n).includes(t))),
  };
}

export interface Suggestion {
  /** What the token becomes, e.g. `in:"Road trips"`. */
  text: string;
  /** How it's shown. */
  label: string;
  hint: string;
}

const HINTS: Record<string, string> = {
  "is:pinned": "Pinned notes",
  "has:checklist": "Notes with a checklist",
  "has:link": "Notes with a link",
  "has:reminder": "Notes with a reminder",
  "todo:open": "Unchecked items left",
  "todo:done": "Every item checked",
  ...Object.fromEntries(PRIORITIES.map((p, i) => [`flag:${p}`, `Flag ${i + 1} (built-in: ${PRIORITY_NAMES[p].toLowerCase()})`])),
  "flag:any": "Any flag",
  "due:today": "Due today or overdue",
  "due:overdue": "Past their due date",
  "due:week": "Due in the next 7 days",
  "due:any": "With a due date",
  "in:unfiled": "Notes outside folders",
};

const quote = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

/** Operators that complete the word being typed (at least two letters, or anything after a colon). */
export function suggest(
  q: string,
  caret: number,
  folders: Pick<Folder, "name">[],
  tags: { tag: string; count: number }[] = [],
  fields: FieldDef[] = [],
): { from: number; to: number; items: Suggestion[] } | null {
  // The token the caret is at the end of.
  const before = q.slice(0, caret);
  const m = /([\p{L}\p{N}_]+:"[^"]*|\S+)$/u.exec(before);
  if (!m || (caret < q.length && /\S/.test(q[caret]))) return null;
  const typed = m[0].toLowerCase();
  if (typed.length < 2 && !typed.includes(":")) return null;
  const tagHint = (n: number) => `Tag · ${n} ${n === 1 ? "note" : "notes"}`;
  const all: Suggestion[] = [
    ...folders.map((f) => ({ text: `in:${quote(f.name)}`, label: `in:${f.name}`, hint: "Folder" })),
    ...tags.map((t) => ({ text: `#${t.tag}`, label: `#${t.tag}`, hint: tagHint(t.count) })),
    ...tags.map((t) => ({ text: `tag:${t.tag}`, label: `tag:${t.tag}`, hint: tagHint(t.count) })),
    ...Object.entries(HINTS).map(([text, hint]) => ({ text, label: text, hint })),
    ...fields
      .filter((f) => !f.deleted)
      .flatMap((f) => {
        const key = fieldKey(f.name);
        return [
          ...f.options.map((o) => ({ text: `${key}:${quote(o.name)}`, label: `${key}:${o.name}`, hint: f.name })),
          { text: `${key}:any`, label: `${key}:any`, hint: `Any ${f.name}` },
          { text: `${key}:none`, label: `${key}:none`, hint: `No ${f.name}` },
        ];
      }),
  ];
  const items = all.filter((s) => {
    const label = s.label.toLowerCase();
    return label.startsWith(typed.replace(/"/g, "")) && label !== typed;
  });
  return items.length ? { from: caret - m[0].length, to: caret, items: items.slice(0, 8) } : null;
}

/** Puts a suggestion in place of the token it completes, with a space after it. */
export function applySuggestion(q: string, at: { from: number; to: number }, s: Suggestion): { text: string; caret: number } {
  const text = q.slice(0, at.from) + s.text + " " + q.slice(at.to).replace(/^\s+/, "");
  return { text, caret: at.from + s.text.length + 1 };
}

/** Where `terms` occur in `text` (ignoring case), merged where they overlap. */
export function matchRanges(text: string, terms: string[]): [number, number][] {
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const t of terms) {
    if (!t) continue;
    for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + t.length)) ranges.push([i, i + t.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** A preview starting a little before the first match, so the match shows in a one-line snippet. */
export function snippetAround(text: string, terms: string[], lead = 12): string {
  const first = matchRanges(text, terms)[0];
  if (!first || first[0] <= lead) return text;
  const from = text.lastIndexOf(" ", first[0] - lead);
  return "…" + text.slice(from < 0 ? first[0] - lead : from + 1);
}

// ---------- Recent searches (kept on this device) ----------

const RECENT_KEY = "quill.recentSearches";
const RECENT_MAX = 6;

export function recentSearches(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s) => typeof s === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Remembers a search that was used (a result opened from it), most recent first. */
export function rememberSearch(q: string) {
  const s = q.trim();
  if (s.length < 2) return;
  const list = [s, ...recentSearches().filter((r) => r.toLowerCase() !== s.toLowerCase())].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable */
  }
}

export function clearRecentSearches() {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    /* storage unavailable */
  }
}
