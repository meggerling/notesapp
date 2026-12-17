/**
 * Links between notes as you type (docs/ux-plan.md §6.4, Phase 7): "[[" or ">>" lists notes by title,
 * filtered by what follows; ↑↓ and Return or Tab pick one, and its title goes in, linked. With no note
 * by that name, the last row makes one (in this note's folder) and links to it. Typing a whole
 * "[[Title]]" links it too. The other note shows this one under "Linked from" (Editor.tsx).
 *
 * Links are ordinary links to the note's address (links.ts), so they open in ProperNotes and assistants can
 * follow them; assistants write "[[Title]]" (the server resolves it).
 */
import { Extension, InputRule, type Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import { escapeHtml, noteTitle } from "@quill/shared";
import { createNote } from "./actions";
import { currentContext } from "./commands";
import { editorUi } from "./editorUi";
import { noteHref } from "./links";

export interface NoteLinkItem {
  /** The note, or null for "New Note" (one that doesn't exist yet). */
  id: string | null;
  title: string;
  /** Its folder's name, to tell apart notes with similar titles. */
  folder: string | null;
}

const MAX = 7;

/** Notes whose titles match what's been typed: starting with it first, then a word starting with it, then anywhere. */
export function noteLinkItems(query: string): NoteLinkItem[] {
  const ctx = currentContext();
  const q = query.trim().toLowerCase();
  const folders = new Map(ctx.folders.map((f) => [f.id, f.name]));
  const candidates = ctx.notes
    .filter((n) => n.trashedAt === null && n.id !== ctx.note?.id)
    .map((n) => ({ n, title: noteTitle(n.body) }));
  const score = (title: string) => {
    const t = title.toLowerCase();
    if (!q) return 0;
    if (t.startsWith(q)) return 0;
    if (t.split(/[\s\-–—/(]+/).some((w) => w.startsWith(q))) return 1;
    return t.includes(q) ? 2 : -1;
  };
  const items: NoteLinkItem[] = candidates
    .map((c) => ({ ...c, s: score(c.title) }))
    .filter((c) => c.s >= 0)
    .sort((a, b) => a.s - b.s || b.n.updatedAt - a.n.updatedAt)
    .slice(0, MAX)
    .map(({ n, title }) => ({ id: n.id, title, folder: n.folderId ? (folders.get(n.folderId) ?? null) : null }));
  const typed = query.trim();
  if (typed && !candidates.some((c) => c.title.toLowerCase() === q)) items.push({ id: null, title: typed, folder: null });
  return items;
}

/** Puts the note's title in at the cursor, linked to it, and a space after it. */
function insertLink(editor: Editor, id: string, text: string) {
  editor
    .chain()
    .focus()
    .insertContent([
      { type: "text", text, marks: [{ type: "link", attrs: { href: noteHref(id) } }] },
      { type: "text", text: " " },
    ])
    .run();
}

/** Makes the note a link points to (in this note's folder), with that title. */
async function newNoteFor(title: string): Promise<string> {
  const folderId = currentContext().note?.folderId ?? null;
  return createNote(folderId, `<h1>${escapeHtml(title)}</h1><p></p>`);
}

function suggestion(editor: Editor, char: string, key: PluginKey) {
  return Suggestion<NoteLinkItem, NoteLinkItem>({
    editor,
    pluginKey: key,
    char,
    allowSpaces: true,
    allowedPrefixes: null,
    allow: ({ state, range }) => {
      const $from = state.doc.resolve(range.from);
      if (!editor.isEditable || $from.parent.type.spec.code || $from.marks().some((m) => m.type.spec.code || m.type.name === "link")) return false;
      // Typing "]]" ends it (the input rule below links a whole "[[Title]]").
      return !state.doc.textBetween(range.from, range.to).includes("]]");
    },
    items: ({ query }) => noteLinkItems(query),
    command: ({ editor: e, range, props: item }) => {
      e.chain().focus().deleteRange(range).run();
      if (item.id) return insertLink(e, item.id, item.title);
      void newNoteFor(item.title).then((id) => !e.isDestroyed && insertLink(e, id, item.title));
    },
    render: () => {
      let pick: (item: NoteLinkItem) => void = () => {};
      const show = (p: { items: NoteLinkItem[]; query: string; clientRect?: (() => DOMRect | null) | null; command: (item: NoteLinkItem) => void }) => {
        pick = p.command;
        const prev = editorUi.get().noteLink;
        const index = prev && prev.query === p.query ? Math.min(prev.index, Math.max(0, p.items.length - 1)) : 0;
        editorUi.set({ noteLink: { items: p.items, query: p.query, index, rect: p.clientRect?.() ?? null, pick: (i) => pick(i) } });
      };
      return {
        onStart: show,
        onUpdate: show,
        onExit: () => editorUi.set({ noteLink: null }),
        onKeyDown: ({ event }) => {
          const s = editorUi.get().noteLink;
          if (!s || !s.items.length) return false;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const n = s.items.length;
            editorUi.set({ noteLink: { ...s, index: (s.index + (event.key === "ArrowDown" ? 1 : -1) + n) % n } });
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            s.pick(s.items[s.index]);
            return true;
          }
          if (event.key === "Escape") {
            editorUi.set({ noteLink: null });
            return true;
          }
          return false;
        },
      };
    },
  });
}

export const noteLinkKey = new PluginKey("noteLink");
export const noteLinkArrowKey = new PluginKey("noteLinkArrows");

export const NoteLinks = Extension.create({
  name: "noteLinks",
  // Ahead of the list keys, like the slash menu, so Return picks a note rather than starting an item.
  priority: 1100,

  addInputRules() {
    return [
      // A whole "[[Title]]" typed out: linked, when there's a note with that title.
      new InputRule({
        find: /\[\[([^[\]\n]+)\]\]$/,
        handler: ({ state, range, match }) => {
          const title = match[1].trim();
          const n = currentContext().notes.find((x) => x.trashedAt === null && noteTitle(x.body).toLowerCase() === title.toLowerCase());
          if (!n) return null;
          const link = state.schema.marks.link?.create({ href: noteHref(n.id) });
          if (!link) return null;
          state.tr.replaceWith(range.from, range.to, state.schema.text(title, [link])).removeStoredMark(link);
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    return [suggestion(this.editor, "[[", noteLinkKey), suggestion(this.editor, ">>", noteLinkArrowKey)];
  },
});
