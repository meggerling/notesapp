/**
 * Changing tags in notes' text (docs/ux-plan.md, Phase 7b): renaming one everywhere, taking it out,
 * and tagging notes. Each returns how to undo it.
 */
import { noteTags, replaceTag, tagKey, tagWithin } from "@quill/shared";
import { db } from "./db";
import { saveNoteBody, saveOpenNote, type Undo } from "./actions";

const SKIP = new Set(["A", "CODE", "PRE"]);

/** `fn` on each text node of the HTML outside links and code, then the new HTML (null if nothing changed). */
function editText(html: string, fn: (text: string) => string): string | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      for (let el = node.parentElement; el && el !== doc.body; el = el.parentElement) if (SKIP.has(el.tagName)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let changed = false;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const next = fn(node.data);
    if (next !== node.data) {
      node.data = next;
      changed = true;
    }
  }
  return changed ? doc.body.innerHTML : null;
}

/** Saves new bodies, and returns how to put back the ones nobody has changed since. */
async function saveAll(changes: { id: string; before: string; after: string }[]): Promise<Undo> {
  for (const c of changes) await saveNoteBody(c.id, c.after);
  return async () => {
    let any = false;
    for (const c of changes) {
      const cur = await db.notes.get(c.id);
      if (!cur || cur.deleted || cur.body !== c.after) continue;
      await saveNoteBody(c.id, c.before);
      any = true;
    }
    return any;
  };
}

/**
 * Renames a tag (and the ones under it) in every note that has it, or with `to` null takes it out of
 * their text. Returns how many notes changed, and how to undo it.
 */
export async function renameTag(from: string, to: string | null): Promise<{ changed: number; undo: Undo }> {
  await saveOpenNote();
  const key = tagKey(from);
  const notes = await db.notes.filter((n) => !n.deleted && noteTags(n.body).some((t) => tagWithin(tagKey(t), key))).toArray();
  const changes = notes.flatMap((n) => {
    const after = editText(n.body, (text) => replaceTag(text, from, to));
    return after === null ? [] : [{ id: n.id, before: n.body, after }];
  });
  return { changed: changes.length, undo: await saveAll(changes) };
}

/**
 * Tags these notes: "#tag" at the end, on the last line if that's only tags already, otherwise on a
 * line of its own. Notes that have it already are left alone. Returns how many changed, and the undo.
 */
export async function addTag(ids: string[], tag: string): Promise<{ changed: number; undo: Undo }> {
  await saveOpenNote();
  const key = tagKey(tag);
  const changes: { id: string; before: string; after: string }[] = [];
  for (const id of ids) {
    const n = await db.notes.get(id);
    if (!n || n.deleted || noteTags(n.body).some((t) => tagKey(t) === key)) continue;
    const doc = new DOMParser().parseFromString(n.body, "text/html");
    const last = doc.body.lastElementChild;
    if (last?.tagName === "P" && /^\s*(#\S+\s*)+$/.test(last.textContent ?? "")) last.append(` #${tag}`);
    else {
      const p = doc.createElement("p");
      p.textContent = `#${tag}`;
      doc.body.append(p);
    }
    changes.push({ id, before: n.body, after: doc.body.innerHTML });
  }
  return { changed: changes.length, undo: await saveAll(changes) };
}
