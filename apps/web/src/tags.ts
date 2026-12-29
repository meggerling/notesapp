/**
 * Tags across notes (docs/ux-plan.md, Phase 7b). A "#word" in a note's text tags it (packages/shared
 * tags.ts); this lists them for the sidebar (tagEdits.ts renames, removes and adds them in notes' text).
 *
 * A tag's view is the scope "#key" (the tag lowercased), beside the views and folder ids.
 */
import { tagKey, tagWithin } from "@quill/shared";
import type { LocalNote } from "./db";
import { statsOf } from "./stats";

export interface TagInfo {
  /** As written (the first way it's written). */
  tag: string;
  key: string;
  /** How many notes have it, or a tag under it. */
  count: number;
  /** How deep it's nested: #work is 0, #work/clients 1. */
  depth: number;
  /** No note has it itself, only tags under it (#work when there's only #work/clients). */
  implied: boolean;
}

export const tagScope = (tag: string) => `#${tagKey(tag)}`;
/** The tag a scope shows, or null for a folder or view. */
export const scopeTag = (scope: string): string | null => (scope.startsWith("#") ? scope.slice(1) : null);

/** Whether a note has the tag, or one under it. `key` is lowercased. */
export const hasTag = (n: Pick<LocalNote, "id" | "body">, key: string) => statsOf(n).tags.some((t) => tagWithin(tagKey(t), key));

/** By each level in turn, so #work/clients comes right after #work (not after #work-trips). */
const bySegments = (a: string, b: string) => {
  const x = a.split("/");
  const y = b.split("/");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const c = x[i].localeCompare(y[i]);
    if (c) return c;
  }
  return x.length - y.length;
};

/** Every tag in these notes (not the Trash), nested ones under their parents, with counts. */
export function tagList(notes: LocalNote[]): TagInfo[] {
  const found = new Map<string, { tag: string; notes: Set<string>; implied: boolean }>();
  for (const n of notes) {
    if (n.trashedAt !== null) continue;
    for (const t of statsOf(n).tags) {
      const parts = t.split("/");
      // The tag and each one it's under (#work/clients counts for #work too).
      for (let i = parts.length; i >= 1; i--) {
        const tag = parts.slice(0, i).join("/");
        const key = tagKey(tag);
        const e = found.get(key) ?? { tag, notes: new Set(), implied: true };
        e.notes.add(n.id);
        if (i === parts.length) {
          if (e.implied) e.tag = tag; // the way it's written where it's a whole tag
          e.implied = false;
        }
        found.set(key, e);
      }
    }
  }
  return [...found.entries()]
    .map(([key, e]) => ({ tag: e.tag, key, count: e.notes.size, depth: key.split("/").length - 1, implied: e.implied }))
    .sort((a, b) => bySegments(a.key, b.key));
}
