/**
 * The slash menu (docs/ux-plan.md §6.4): "/" at the start of a line or after a space lists what you can
 * turn the line into or insert. Typing filters it (aliases too: /todo, /task, /check), ↑↓ and Return
 * pick, Escape closes, and the last few picked come first.
 */
import { Extension, type Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion from "@tiptap/suggestion";
import type { ComponentType, SVGProps } from "react";
import { BLOCK_KIND_NAMES, cursorKind, turnBlockInto, todayText, type BlockKind } from "./blocks";
import { findItem } from "./listTools";
import { editorUi } from "./editorUi";
import { run } from "./commands";
import * as I from "./icons";

export type SlashGroup = "Recent" | "Text Styles" | "Lists" | "Insert" | "Actions";

export interface SlashItem {
  id: string;
  title: string;
  group: SlashGroup;
  /** Other words it's found by. */
  aliases: string;
  /** A short glyph standing in for an icon: "H", "T", "“". */
  glyph?: string;
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  /** The registry command it does, whose shortcut it shows. */
  command?: string;
  /** Whether it applies where the cursor is. */
  when?: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
}

export const slashKey = new PluginKey("slash");

const inList = (e: Editor) => !!findItem(e.state.doc, e.state.selection.from);
const notKind = (k: BlockKind) => (e: Editor) => cursorKind(e.state) !== k;
const textStyle = (kind: BlockKind, glyph: string, aliases: string, command?: string): SlashItem => ({
  id: kind,
  title: BLOCK_KIND_NAMES[kind],
  group: "Text Styles",
  aliases,
  glyph,
  command,
  // List items stay list items: in a list, the list's own kinds are offered instead.
  when: (e) => !inList(e) && notKind(kind)(e),
  run: (e) => void turnBlockInto(e, kind),
});
const listStyle = (kind: BlockKind, icon: SlashItem["icon"], aliases: string, command: string): SlashItem => ({
  id: kind,
  title: BLOCK_KIND_NAMES[kind],
  group: "Lists",
  aliases,
  icon,
  command,
  when: notKind(kind),
  run: () => void run(command),
});

export const SLASH_ITEMS: SlashItem[] = [
  textStyle("title", "T", "h1 big top", "format.title"),
  textStyle("heading", "H", "h2 header section", "format.heading"),
  textStyle("subheading", "H", "h3 subhead", "format.subheading"),
  textStyle("body", "¶", "text paragraph normal plain p", "format.body"),
  textStyle("mono", "</>", "code codeblock pre monospace monostyled fixed", "format.mono"),
  textStyle("quote", "“", "blockquote cite citation >", "format.quote"),
  listStyle("checklist", I.Checklist, "todo to-do task check checkbox tick [] box", "list.checklist"),
  listStyle("bullets", I.ListIcon, "bullet bulleted ul unordered dash - list", "list.bullets"),
  listStyle("numbered", I.NumberedList, "number numbered ol ordered 1. list", "list.numbered"),
  {
    id: "divider",
    title: "Divider",
    group: "Insert",
    aliases: "hr line rule separator horizontal --- break",
    glyph: "—",
    command: "insert.divider",
    when: (e) => !inList(e),
    run: () => void run("insert.divider"),
  },
  {
    id: "table",
    title: "Table",
    group: "Insert",
    aliases: "grid rows columns cells spreadsheet |",
    icon: I.Table,
    command: "table.insert",
    when: (e) => !inList(e) && !e.isActive("table"),
    run: () => void run("table.insert"),
  },
  {
    id: "date",
    title: "Today’s Date",
    group: "Insert",
    aliases: "date today now day",
    glyph: "31",
    command: "insert.date",
    run: (e) => void e.chain().focus().insertContent(todayText()).run(),
  },
  {
    id: "link",
    title: "Link…",
    group: "Insert",
    aliases: "url href web address a",
    icon: I.Link,
    command: "format.link",
    run: () => editorUi.set({ linkEditing: true }),
  },
  {
    id: "noteLink",
    title: "Link to Note…",
    group: "Insert",
    aliases: "note page wiki internal reference [[ >>",
    icon: I.Pages,
    command: "insert.noteLink",
    run: () => void run("insert.noteLink"),
  },
  {
    id: "due",
    title: "Due Date…",
    group: "Insert",
    aliases: "date deadline when schedule today tomorrow",
    icon: I.Calendar,
    command: "list.due",
    when: (e) => {
      const $f = e.state.selection.$from;
      for (let d = $f.depth; d > 0; d--) if ($f.node(d).type.name === "taskItem") return true;
      return false;
    },
    run: () => void run("list.due"),
  },
  {
    id: "duplicate",
    title: "Duplicate",
    group: "Actions",
    aliases: "copy clone repeat",
    glyph: "⧉",
    command: "block.duplicate",
    run: () => void run("block.duplicate"),
  },
  {
    id: "moveUp",
    title: "Move Up",
    group: "Actions",
    aliases: "raise up",
    icon: I.ArrowUp,
    command: "list.move.up",
    run: () => void run("list.move.up"),
  },
  {
    id: "moveDown",
    title: "Move Down",
    group: "Actions",
    aliases: "lower down",
    icon: I.ArrowDown,
    command: "list.move.down",
    run: () => void run("list.move.down"),
  },
  {
    id: "moveNote",
    title: "Move Note to…",
    group: "Actions",
    aliases: "folder file put",
    glyph: "↗",
    command: "note.moveTo",
    run: () => void run("note.moveTo"),
  },
  {
    id: "delete",
    title: "Delete",
    group: "Actions",
    aliases: "remove erase",
    icon: I.Trash,
    command: "block.delete",
    run: () => void (run("list.delete") || run("block.delete")),
  },
];

// ---- Recently used ----

const RECENT_KEY = "quill.slash.recent";
function recent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}
function remember(id: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 5)));
  } catch {
    /* not remembered */
  }
}

/** The items for a query: everything, with the recently used first, or the best matches. */
export function slashItems(editor: Editor, query: string): SlashItem[] {
  const usable = SLASH_ITEMS.filter((i) => !i.when || i.when(editor));
  const rec = recent();
  const q = query.trim().toLowerCase();
  if (!q) {
    const recents = rec
      .map((id) => usable.find((i) => i.id === id))
      .filter((i): i is SlashItem => !!i)
      .slice(0, 3);
    return [...recents.map((i) => ({ ...i, group: "Recent" as const })), ...usable.filter((i) => !recents.includes(i))];
  }
  const score = (i: SlashItem) => {
    const title = i.title.toLowerCase();
    const words = [...title.split(/\s+/), ...i.aliases.toLowerCase().split(/\s+/)];
    if (title.startsWith(q)) return 0;
    if (words.some((w) => w === q)) return 1;
    if (words.some((w) => w.startsWith(q))) return 2;
    if (title.includes(q) || i.aliases.toLowerCase().includes(q)) return 3;
    return -1;
  };
  const rank = (id: string) => {
    const r = rec.indexOf(id);
    return r < 0 ? 99 : r;
  };
  return usable
    .map((i, n) => ({ i, s: score(i), n }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || rank(a.i.id) - rank(b.i.id) || a.n - b.n)
    .map((x) => x.i);
}

export const SlashMenu = Extension.create({
  name: "slashMenu",
  // Ahead of the list keys, so Return picks from the menu rather than starting a new item.
  priority: 1100,

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      Suggestion<SlashItem, SlashItem>({
        editor,
        pluginKey: slashKey,
        char: "/",
        allowedPrefixes: [" ", " "],
        allow: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          return editor.isEditable && !$from.parent.type.spec.code && !$from.marks().some((m) => m.type.spec.code);
        },
        items: ({ query }) => slashItems(editor, query),
        command: ({ editor: e, range, props: item }) => {
          e.chain().focus().deleteRange(range).run();
          remember(item.id);
          item.run(e);
        },
        render: () => {
          let pick: (item: SlashItem) => void = () => {};
          const show = (p: { items: SlashItem[]; query: string; clientRect?: (() => DOMRect | null) | null; command: (item: SlashItem) => void }, reset: boolean) => {
            pick = p.command;
            const prev = editorUi.get().slash;
            const index = reset || !prev ? 0 : Math.min(prev.index, Math.max(0, p.items.length - 1));
            editorUi.set({ slash: { items: p.items, query: p.query, index: prev && prev.query !== p.query ? 0 : index, rect: p.clientRect?.() ?? null, pick: (i) => pick(i) } });
          };
          return {
            onStart: (p) => show(p, true),
            onUpdate: (p) => show(p, false),
            onExit: () => editorUi.set({ slash: null }),
            onKeyDown: ({ event }) => {
              const s = editorUi.get().slash;
              if (!s || !s.items.length) return false;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                const n = s.items.length;
                editorUi.set({ slash: { ...s, index: (s.index + (event.key === "ArrowDown" ? 1 : -1) + n) % n } });
                return true;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                s.pick(s.items[s.index]);
                return true;
              }
              return false;
            },
          };
        },
      }),
    ];
  },
});
