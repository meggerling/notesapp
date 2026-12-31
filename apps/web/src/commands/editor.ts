/**
 * Editing commands, with Apple Notes' shortcuts (docs/ux-plan.md §7). They're bound in the editor's
 * own keymap, ahead of TipTap's defaults, and take over the ones ProperNotes uses differently:
 *  - ⌥⌘1–6 and ⌥⌘0 flag list items (as many colours as the note offers); they no longer change heading level or make body text.
 *  - ⇧⌘B is Body text, so Block Quote moves to ⌘'.
 *  - ⇧⌘7 / ⇧⌘9 are bulleted / numbered lists (TipTap: numbered / checklist); ⇧⌘L is a checklist.
 *  - ⌘Return checks a checklist item (elsewhere it's still a line break, as is ⇧Return).
 *  - Items move with ⌃⌘↑/↓ or ⌥⌘↑/↓, so ⇧⌘↑/↓ select to the start/end again.
 * A browser tab keeps ⇧⌘T (reopen closed tab), so there Title shows ⌥⇧⌘T.
 */
import type { Editor } from "@tiptap/react";
import * as I from "../icons";
import {
  LIST_KINDS,
  LIST_KIND_NAMES,
  checklistAt,
  checklistCounts,
  completedFold,
  currentItemPriority,
  editorRules,
  findItem,
  flagChoices,
  listKindOf,
  selectedItems,
  type ListKind,
  type MoveDir,
  type Priority,
} from "../listTools";
import { pickUpItem } from "../listHandle";
import { openDuePicker } from "../dueDates";
import { PRIORITIES, PRIORITY_NAMES, flagName, noteTitle } from "@quill/shared";
import {
  BLOCK_KINDS,
  BLOCK_KIND_NAMES,
  cursorBlock,
  cursorKind,
  deleteBlockAt,
  duplicateAt,
  kindOf,
  moveBlockAt,
  todayText,
  turnBlockInto,
  type BlockKind,
} from "../blocks";
import { foldedAt, headings, sectionAt } from "../sections";
import { foldableAround, foldableItems, foldedItems, isItemFolded } from "../itemFolds";
import { getFind } from "../findInNote";
import { editorUi, popoverOpen } from "../editorUi";
import { noteHref, openLink } from "../links";
import { checklistItems, currentItemType, toggleChecked } from "../editorKeys";
import { haptic } from "../haptics";
import { isMac } from "../platform";
import { focusPane, isMobile } from "../panes";
import { hasHeaderColumn, hasHeaderRow, tableAt } from "../tables";
import type { Command, CommandContext } from "./registry";

const ed = (ctx: CommandContext) => ctx.editor as Editor;
const chain = (ctx: CommandContext) => ed(ctx).chain().focus();
const hasEditor = (ctx: CommandContext) => !!ctx.editor;
const table = (ctx: CommandContext) => (ctx.editor ? tableAt(ctx.editor.state) : null);
const inTable = (ctx: CommandContext) => !!table(ctx);
/** A table command: acts on the cell holding the cursor; `can` says whether it would do anything there. */
function tableCommand(id: string, title: string, keywords: string, act: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>, extra: Partial<Command> = {}): Command {
  return {
    id,
    title,
    group: "Table",
    editor: true,
    keywords,
    when: (ctx) => inTable(ctx) && act(ed(ctx).can().chain()).run(),
    run: (ctx) => void act(chain(ctx)).run(),
    ...extra,
  };
}
const inItem = (ctx: CommandContext) => !!ctx.editor && !!findItem(ctx.editor.state.doc, ctx.editor.state.selection.from);
const itemType = (ctx: CommandContext) => (ctx.editor ? currentItemType(ctx.editor.state) : undefined);
/** The kind of the innermost list holding the cursor. */
const listKind = (ctx: CommandContext): ListKind | undefined => {
  const item = ctx.editor && findItem(ctx.editor.state.doc, ctx.editor.state.selection.from);
  return item ? listKindOf(item.list) : undefined;
};
/** How many items the checklist holding the cursor has, and how many are checked. */
const counts = (ctx: CommandContext) => {
  const list = ctx.editor && checklistAt(ctx.editor.state);
  return list ? checklistCounts(list.node) : null;
};

/**
 * A list style button or key: makes a list, turns the list it's in into this kind (all of it, or just
 * the selected items), or in a list of this kind already, turns the selected items back into text.
 */
function listStyle(id: string, kind: Exclude<ListKind, "plain">, title: string, key: string, icon: Command["icon"], toggle: (e: Editor) => boolean, keywords?: string): Command {
  return {
    id,
    title,
    group: "List",
    keys: [key],
    editor: true,
    icon,
    keywords,
    when: hasEditor,
    checked: (ctx) => listKind(ctx) === kind,
    run: (ctx) => {
      const current = listKind(ctx);
      if (current && current !== kind) chain(ctx).turnListInto(kind).run();
      else toggle(ed(ctx));
    },
  };
}

function style(id: string, title: string, keys: string[], isActive: (e: Editor) => boolean, apply: (ctx: CommandContext) => void): Command {
  return { id, title, group: "Format", keys, editor: true, when: hasEditor, checked: (ctx) => !!ctx.editor && isActive(ctx.editor), run: apply };
}

/** A flag colour's command: ⌥⌘1 for red, ⌥⌘2 yellow… Only the colours the note offers (and one the item already has). */
function flag(p: Priority, key: string): Command {
  return {
    id: `list.flag.${p}`,
    // Its name in the open note (yours, if you named it), else the built-in one.
    title: (ctx) => `${ctx.editor ? flagName(editorRules(ctx.editor), p) : PRIORITY_NAMES[p]} Flag`,
    name: `${PRIORITY_NAMES[p]} Flag`,
    group: "List",
    keys: [key],
    editor: true,
    keepKeys: true,
    icon: I.Flag,
    keywords: "priority flag",
    when: (ctx) => inItem(ctx) && flagChoices(editorRules(ctx.editor!), [currentItemPriority(ctx.editor!.state)]).includes(p),
    checked: (ctx) => !!ctx.editor && currentItemPriority(ctx.editor.state) === p,
    // Every item the selection touches.
    run: (ctx) => void chain(ctx).toggleItemPriority(p).run(),
  };
}

function move(dir: MoveDir, title: string, keys: string[]): Command {
  const plain = title.replace(" Item", "");
  /** The paragraph, heading… holding the cursor, when it can move that way (outside a list). */
  const block = (ctx: CommandContext) => {
    const b = ctx.editor && !inItem(ctx) ? cursorBlock(ctx.editor.state) : null;
    return b && moveBlockAt(null, ctx.editor!.state, b.pos, dir) ? b : null;
  };
  return {
    id: `list.move.${dir}`,
    title: (ctx) => (inItem(ctx) || !ctx.editor ? title : plain),
    name: title,
    group: "List",
    keys,
    editor: true,
    keywords: "reorder paragraph block line",
    // Inside a list, the keys always belong to the list, even at the end of a group.
    when: (ctx) => inItem(ctx) || !!block(ctx),
    run: (ctx) => {
      if (inItem(ctx)) return void ed(ctx).commands.moveListItem(dir);
      const b = block(ctx)!;
      chain(ctx)
        .command(({ tr, state }) => moveBlockAt(tr, state, b.pos, dir))
        .scrollIntoView()
        .run();
    },
  };
}

/** What a block command calls the thing it acts on: "Item", "Paragraph", "Heading"… */
function unitName(ctx: CommandContext): string {
  if (inItem(ctx)) return "Item";
  const b = ctx.editor && cursorBlock(ctx.editor.state);
  if (!b) return "Paragraph";
  if (b.node.type.name === "horizontalRule") return "Divider";
  const kind = kindOf(b.node);
  return kind === "title" || kind === "heading" || kind === "subheading"
    ? "Heading"
    : kind === "mono"
      ? "Code Block"
      : kind === "quote"
        ? "Quote"
        : kind === "bullets" || kind === "numbered" || kind === "checklist"
          ? "List"
          : "Paragraph";
}

/** The position of the list item holding the cursor, or else of its top-level block. */
const unitPos = (ctx: CommandContext): number | null => {
  if (!ctx.editor) return null;
  const item = findItem(ctx.editor.state.doc, ctx.editor.state.selection.from);
  return item ? item.pos : (cursorBlock(ctx.editor.state)?.pos ?? null);
};

/** Text selected within one paragraph or item: what a link can go on. (Across blocks, ⌘K is the command bar.) */
const textSelected = (ctx: CommandContext) => {
  const sel = ctx.editor?.state.selection;
  return !!sel && !sel.empty && sel.$from.sameParent(sel.$to) && sel.$from.parent.isTextblock && !sel.$from.parent.type.spec.code;
};
const inLink = (ctx: CommandContext) => !!ctx.editor?.isActive("link");
const linkHref = (ctx: CommandContext) => (ctx.editor?.getAttributes("link").href as string | undefined) ?? "";

export const editorCommands: Command[] = [
  // Text styles
  style("format.title", "Title", ["Mod-Shift-t", "Mod-Alt-Shift-t"], (e) => e.isActive("heading", { level: 1 }), (ctx) => void chain(ctx).toggleHeading({ level: 1 }).run()),
  style("format.heading", "Heading", ["Mod-Shift-h"], (e) => e.isActive("heading", { level: 2 }), (ctx) => void chain(ctx).toggleHeading({ level: 2 }).run()),
  style("format.subheading", "Subheading", ["Mod-Shift-j"], (e) => e.isActive("heading", { level: 3 }), (ctx) => void chain(ctx).toggleHeading({ level: 3 }).run()),
  style("format.body", "Body", ["Mod-Shift-b"], (e) => e.isActive("paragraph") && !e.isActive("blockquote"), (ctx) => void chain(ctx).setParagraph().run()),
  style("format.bold", "Bold", ["Mod-b"], (e) => e.isActive("bold"), (ctx) => void chain(ctx).toggleBold().run()),
  style("format.italic", "Italic", ["Mod-i"], (e) => e.isActive("italic"), (ctx) => void chain(ctx).toggleItalic().run()),
  style("format.strike", "Strikethrough", ["Mod-Shift-s"], (e) => e.isActive("strike"), (ctx) => void chain(ctx).toggleStrike().run()),
  style("format.underline", "Underline", ["Mod-u"], (e) => e.isActive("underline"), (ctx) => void chain(ctx).toggleUnderline().run()),
  style("format.highlight", "Highlight", ["Mod-Shift-e"], (e) => e.isActive("highlight"), (ctx) => void chain(ctx).toggleHighlight().run()),
  style("format.code", "Inline Code", ["Mod-e"], (e) => e.isActive("code"), (ctx) => void chain(ctx).toggleCode().run()),
  style("format.mono", "Monostyled", ["Mod-Shift-m"], (e) => e.isActive("codeBlock"), (ctx) => void chain(ctx).toggleCodeBlock().run()),
  style("format.quote", "Block Quote", ["Mod-'"], (e) => e.isActive("blockquote"), (ctx) => void chain(ctx).toggleBlockquote().run()),
  {
    id: "format.panel",
    title: "Text Styles…",
    group: "Format",
    editor: true,
    keywords: "aa format font style panel heading bold",
    when: hasEditor,
    checked: () => editorUi.get().panel,
    run: () => editorUi.set({ panel: !editorUi.get().panel }),
  },
  {
    id: "block.turnInto",
    title: "Turn Into…",
    group: "Format",
    editor: true,
    keywords: "convert change title heading body monostyled code quote list",
    when: (ctx) => !!ctx.editor && !inItem(ctx) && !!cursorKind(ctx.editor.state),
    variants: (ctx) => {
      const now = ctx.editor ? cursorKind(ctx.editor.state) : null;
      return BLOCK_KINDS.filter((k) => k !== now).map((k) => ({ arg: k, title: `Turn into ${BLOCK_KIND_NAMES[k]}` }));
    },
    run: (ctx, arg) => (arg ? void turnBlockInto(ed(ctx), arg as BlockKind) : ctx.app.commandBar({ command: "block.turnInto" })),
  },

  // Links
  {
    id: "format.link",
    title: (ctx) => (inLink(ctx) ? "Edit Link…" : "Add Link…"),
    name: "Add Link…",
    group: "Format",
    // ⌘K with text selected (or in a link); otherwise ⌘K is still the command bar.
    keys: ["Mod-k"],
    editor: true,
    keywords: "url href hyperlink web address",
    when: (ctx) => textSelected(ctx) || inLink(ctx),
    run: () => editorUi.set({ linkEditing: true, panel: false }),
  },
  {
    id: "link.open",
    title: "Open Link",
    group: "Format",
    editor: true,
    keywords: "url follow visit browser",
    when: inLink,
    run: (ctx) => openLink(linkHref(ctx)),
  },
  {
    id: "link.remove",
    title: "Remove Link",
    group: "Format",
    editor: true,
    keywords: "url unlink",
    when: inLink,
    run: (ctx) => void chain(ctx).extendMarkRange("link").unsetLink().run(),
  },
  {
    id: "insert.noteLink",
    title: "Link to Note…",
    group: "Format",
    editor: true,
    keywords: "insert note link reference page wiki",
    when: hasEditor,
    variants: (ctx) =>
      ctx.notes
        .filter((n) => n.trashedAt === null && n.id !== ctx.note?.id)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((n) => ({ arg: n.id, title: noteTitle(n.body) || "Untitled", keywords: "link" })),
    run: (ctx, arg) => {
      if (typeof arg !== "string") return ctx.app.commandBar({ command: "insert.noteLink" });
      const n = ctx.notes.find((x) => x.id === arg);
      const href = noteHref(arg);
      // Over selected text, links it; otherwise puts in the note's title, linked.
      if (textSelected(ctx)) return void chain(ctx).setLink({ href }).run();
      const text = (n && noteTitle(n.body)) || "Untitled";
      chain(ctx)
        .insertContent([
          { type: "text", text, marks: [{ type: "link", attrs: { href } }] },
          { type: "text", text: " " },
        ])
        .run();
    },
  },

  // Insert
  {
    id: "insert.divider",
    title: "Insert Divider",
    group: "Format",
    // ⌘L where the app gets it; a browser tab keeps ⌘L, so there type --- on a line of its own.
    keys: ["Mod-l"],
    editor: true,
    keywords: "hr horizontal rule line separator ---",
    when: (ctx) => !!ctx.editor && !inItem(ctx) && !ctx.editor.isActive("codeBlock"),
    run: (ctx) => void chain(ctx).setHorizontalRule().run(),
  },
  {
    id: "insert.date",
    title: "Insert Today’s Date",
    group: "Format",
    editor: true,
    keywords: "date today now day",
    when: hasEditor,
    run: (ctx) => void chain(ctx).insertContent(todayText()).run(),
  },

  // Tables (tables.ts)
  {
    id: "table.insert",
    title: "Insert Table",
    group: "Table",
    keys: ["Mod-Alt-t"],
    editor: true,
    icon: I.Table,
    keywords: "grid rows columns cells spreadsheet",
    // Three columns and a header row, where the line is (an empty line becomes the table).
    when: (ctx) => !!ctx.editor && !inTable(ctx) && !inItem(ctx) && !ctx.editor.isActive("codeBlock"),
    run: (ctx) => void chain(ctx).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  tableCommand("table.rowAbove", "Add Row Above", "insert row before", (c) => c.addRowBefore()),
  tableCommand("table.rowBelow", "Add Row Below", "insert row after", (c) => c.addRowAfter()),
  tableCommand("table.columnLeft", "Add Column Left", "insert column before", (c) => c.addColumnBefore()),
  tableCommand("table.columnRight", "Add Column Right", "insert column after", (c) => c.addColumnAfter()),
  tableCommand("table.headerRow", "Header Row", "heading top row bold", (c) => c.toggleHeaderRow(), {
    checked: (ctx) => !!table(ctx) && hasHeaderRow(table(ctx)!.node),
  }),
  tableCommand("table.headerColumn", "Header Column", "heading first column bold", (c) => c.toggleHeaderColumn(), {
    checked: (ctx) => !!table(ctx) && hasHeaderColumn(table(ctx)!.node),
  }),
  tableCommand("table.deleteRow", "Delete Row", "remove row", (c) => c.deleteRow()),
  tableCommand("table.deleteColumn", "Delete Column", "remove column", (c) => c.deleteColumn()),
  tableCommand("table.delete", "Delete Table", "remove table", (c) => c.deleteTable()),
  // Blocks: the paragraph, heading, quote… or list item holding the cursor
  {
    id: "block.duplicate",
    title: (ctx) => `Duplicate ${unitName(ctx)}`,
    name: "Duplicate Paragraph or Item",
    group: "Edit",
    editor: true,
    keywords: "copy clone repeat paragraph block item line",
    when: (ctx) => unitPos(ctx) !== null,
    run: (ctx) => {
      const pos = unitPos(ctx)!;
      chain(ctx)
        .command(({ tr }) => duplicateAt(tr, pos))
        .scrollIntoView()
        .run();
    },
  },
  {
    id: "block.delete",
    title: (ctx) => `Delete ${unitName(ctx)}`,
    name: "Delete Paragraph",
    group: "Edit",
    // ⇧⌘K deletes a list item in a list (list.delete), and the paragraph or heading elsewhere.
    keys: ["Mod-Shift-k"],
    editor: true,
    keywords: "remove paragraph block line heading",
    when: (ctx) => !!ctx.editor && !inItem(ctx) && !!cursorBlock(ctx.editor.state),
    run: (ctx) => {
      const b = cursorBlock(ctx.editor!.state)!;
      if (chain(ctx).command(({ tr }) => deleteBlockAt(tr, b.pos)).run()) haptic.warning();
    },
  },

  // Sections, and list items with sub-items: in a list item that has some, ⌥⌘←/→ fold that item.
  {
    id: "section.collapse",
    title: (ctx) => (ctx.editor && foldableAround(ctx.editor.state) ? "Collapse Item" : "Collapse Section"),
    name: "Collapse",
    group: "Format",
    keys: ["Mod-Alt-ArrowLeft"],
    editor: true,
    keywords: "fold hide heading section item sub-items bullets outline",
    when: (ctx) => {
      if (!ctx.editor) return false;
      const f = foldableAround(ctx.editor.state);
      if (f) return !isItemFolded(ctx.editor.state, f.pos);
      const h = sectionAt(ctx.editor.state);
      return !!h && !foldedAt(ctx.editor.state).includes(h.pos);
    },
    run: (ctx) => void (foldableAround(ctx.editor!.state) ? chain(ctx).toggleItemFold().run() : chain(ctx).toggleSection().run()),
  },
  {
    id: "section.expand",
    title: (ctx) => (ctx.editor && foldableAround(ctx.editor.state) ? "Expand Item" : "Expand Section"),
    name: "Expand",
    group: "Format",
    keys: ["Mod-Alt-ArrowRight"],
    editor: true,
    keywords: "unfold show heading section item sub-items bullets outline",
    when: (ctx) => {
      if (!ctx.editor) return false;
      const f = foldableAround(ctx.editor.state);
      if (f) return isItemFolded(ctx.editor.state, f.pos);
      const h = sectionAt(ctx.editor.state);
      return !!h && foldedAt(ctx.editor.state).includes(h.pos);
    },
    run: (ctx) => void (foldableAround(ctx.editor!.state) ? chain(ctx).toggleItemFold().run() : chain(ctx).toggleSection().run()),
  },
  {
    id: "list.collapseAll",
    title: "Collapse All Items",
    group: "List",
    editor: true,
    keywords: "fold hide sub-items bullets outline nested",
    when: (ctx) => !!ctx.editor && foldableItems(ctx.editor.state.doc).some((f) => !isItemFolded(ctx.editor!.state, f.pos)),
    run: (ctx) => void chain(ctx).foldAllItems(true).run(),
  },
  {
    id: "list.expandAll",
    title: "Expand All Items",
    group: "List",
    editor: true,
    keywords: "unfold show sub-items bullets outline nested",
    when: (ctx) => !!ctx.editor && foldedItems(ctx.editor.state).length > 0,
    run: (ctx) => void chain(ctx).foldAllItems(false).run(),
  },
  {
    id: "section.collapseAll",
    title: "Collapse All Sections",
    group: "Format",
    editor: true,
    keywords: "fold hide headings outline",
    when: (ctx) => !!ctx.editor && headings(ctx.editor.state.doc).some((h) => h.end > h.index + 1 && !foldedAt(ctx.editor!.state).includes(h.pos)),
    run: (ctx) => void chain(ctx).foldAllSections(true).run(),
  },
  {
    id: "section.expandAll",
    title: "Expand All Sections",
    group: "Format",
    editor: true,
    keywords: "unfold show headings outline",
    when: (ctx) => !!ctx.editor && foldedAt(ctx.editor.state).length > 0,
    run: (ctx) => void chain(ctx).foldAllSections(false).run(),
  },

  // Find in the note (app keys: they work with the focus in the find bar too)
  {
    id: "find.show",
    title: "Find in Note…",
    group: "Edit",
    keys: ["Mod-f"],
    whileTyping: true,
    keywords: "search find text in this note",
    when: hasEditor,
    run: (ctx) => {
      const e = ed(ctx);
      const { from, to, empty } = e.state.selection;
      const text = empty ? "" : e.state.doc.textBetween(from, to, "\n");
      // Selected text (a word or a phrase) is what to look for.
      e.commands.openFind(text && text.length <= 120 && !text.includes("\n") ? { query: text } : {});
    },
  },
  {
    id: "find.replace",
    title: "Find and Replace…",
    group: "Edit",
    whileTyping: true,
    keywords: "search replace change text in this note",
    when: hasEditor,
    run: (ctx) => void ed(ctx).commands.openFind({ replacing: true }),
  },
  {
    id: "find.next",
    title: "Find Next",
    group: "Edit",
    keys: ["Mod-g"],
    whileTyping: true,
    when: (ctx) => !!ctx.editor && getFind(ctx.editor.state).matches.length > 0,
    run: (ctx) => void ed(ctx).commands.findStep(1),
  },
  {
    id: "find.previous",
    title: "Find Previous",
    group: "Edit",
    keys: ["Mod-Shift-g"],
    whileTyping: true,
    when: (ctx) => !!ctx.editor && getFind(ctx.editor.state).matches.length > 0,
    run: (ctx) => void ed(ctx).commands.findStep(-1),
  },

  // Lists
  listStyle("list.bullets", "bullets", "Bulleted List", "Mod-Shift-7", I.ListIcon, (e) => e.chain().focus().toggleBulletList().run()),
  listStyle("list.numbered", "numbered", "Numbered List", "Mod-Shift-9", I.NumberedList, (e) => e.chain().focus().toggleOrderedList().run()),
  listStyle("list.checklist", "checklist", "Checklist", "Mod-Shift-l", I.Checklist, (e) => e.chain().focus().toggleTaskList().run(), "todo task"),
  {
    id: "list.turnInto",
    title: "Turn List Into…",
    group: "List",
    editor: true,
    keywords: "convert change bullets numbers checklist plain text paragraphs",
    when: inItem,
    variants: (ctx) =>
      LIST_KINDS.filter((k) => k !== listKind(ctx)).map((k) => ({ arg: k, title: `Turn into ${LIST_KIND_NAMES[k]}` })),
    run: (ctx, arg) => (arg ? void chain(ctx).turnListInto(arg as ListKind).run() : ctx.app.commandBar({ command: "list.turnInto" })),
  },
  {
    id: "list.check",
    title: "Check Item",
    group: "List",
    // ⌘Return elsewhere stays a line break: this only applies in a checklist.
    keys: ["Mod-Shift-u", "Mod-Enter"],
    editor: true,
    keywords: "tick done complete",
    when: (ctx) => !!ctx.editor && checklistItems(ctx.editor.state).length > 0,
    run: (ctx) => toggleChecked(ed(ctx)),
  },
  {
    id: "list.checkAll",
    title: "Check All",
    group: "List",
    editor: true,
    keywords: "checklist tick complete done every item",
    when: (ctx) => {
      const c = counts(ctx);
      return !!c && c.done < c.total;
    },
    run: (ctx) => void chain(ctx).setChecklistChecked(true).run(),
  },
  {
    id: "list.uncheckAll",
    title: "Uncheck All",
    group: "List",
    editor: true,
    keywords: "checklist untick reset clear every item",
    when: (ctx) => !!counts(ctx)?.done,
    run: (ctx) => void chain(ctx).setChecklistChecked(false).run(),
  },
  {
    id: "list.deleteChecked",
    title: "Delete Checked Items",
    group: "List",
    editor: true,
    keywords: "checklist remove clear completed done clean up",
    when: (ctx) => !!counts(ctx)?.done,
    run: (ctx) => {
      if (chain(ctx).deleteCheckedItems().run()) haptic.warning();
    },
  },
  {
    id: "list.foldCompleted",
    title: (ctx) => (ctx.editor && completedFold(ctx.editor.state)?.folded ? "Show Completed Items" : "Hide Completed Items"),
    name: "Hide or Show Completed Items",
    group: "List",
    editor: true,
    keywords: "checklist collapse fold expand checked done",
    when: (ctx) => !!ctx.editor && !!completedFold(ctx.editor.state),
    checked: (ctx) => !!ctx.editor && !!completedFold(ctx.editor.state)?.folded,
    run: (ctx) => void chain(ctx).toggleCompletedFold().run(),
  },
  {
    // Under the item above; a first item goes under the last item of the list right above it. Tab does
    // the same (listTools.ts).
    id: "list.indent",
    title: "Indent",
    group: "List",
    keys: ["Mod-]"],
    editor: true,
    keepKeys: true,
    icon: I.Indent,
    keywords: "nest sub-item tab",
    when: (ctx) => !!itemType(ctx) && ed(ctx).can().indentItem(),
    run: (ctx) => void chain(ctx).indentItem().run(),
  },
  {
    // Out a level, taking the kind of the items it lands beside. Shift-Tab does the same.
    id: "list.outdent",
    title: "Outdent",
    group: "List",
    keys: ["Mod-["],
    editor: true,
    keepKeys: true,
    icon: I.Outdent,
    keywords: "unnest out level shift tab",
    when: (ctx) => !!itemType(ctx),
    run: (ctx) => void chain(ctx).outdentListItem().run(),
  },
  {
    // One item, not the whole list: a bullet among checkboxes, or a checkbox among bullets. Typing "- " or
    // "[ ] " at the start of an item does it too.
    id: "list.itemKind",
    title: (ctx) => (itemType(ctx) === "taskItem" ? "Turn Item into Bullet" : "Turn Item into Checkbox"),
    group: "List",
    editor: true,
    keywords: "bullet checkbox convert sub-item",
    when: (ctx) => !!itemType(ctx),
    run: (ctx) => void chain(ctx).setItemKind(itemType(ctx) === "taskItem" ? "bullet" : "task").run(),
  },
  move("up", "Move Item Up", [...(isMac ? ["Ctrl-Meta-ArrowUp"] : []), "Mod-Alt-ArrowUp"]),
  move("down", "Move Item Down", [...(isMac ? ["Ctrl-Meta-ArrowDown"] : []), "Mod-Alt-ArrowDown"]),
  move("top", "Move Item to Top", ["Mod-Alt-Shift-ArrowUp"]),
  move("bottom", "Move Item to Bottom", ["Mod-Alt-Shift-ArrowDown"]),
  {
    id: "list.pickUp",
    title: "Move Item with Arrow Keys",
    group: "List",
    editor: true,
    keywords: "pick up drag reorder keyboard paragraph block",
    when: (ctx) => inItem(ctx) || (!!ctx.editor && !!cursorBlock(ctx.editor.state)),
    run: (ctx) => pickUpItem(ed(ctx).view),
  },
  ...PRIORITIES.map((p, i) => flag(p, `Mod-Alt-${i + 1}`)),
  {
    id: "list.due",
    title: (ctx) => (ctx.editor && selectedItems(ctx.editor.state).some((i) => i.node.attrs.due) ? "Change Due Date…" : "Due Date…"),
    group: "List",
    keys: ["Mod-Shift-d"],
    editor: true,
    keywords: "date deadline when schedule day today tomorrow",
    icon: I.Calendar,
    when: (ctx) => !!ctx.editor && selectedItems(ctx.editor.state).some((i) => i.node.type.name === "taskItem"),
    run: (ctx) => void openDuePicker(ed(ctx)),
  },
  {
    id: "list.flag.clear",
    title: "Clear Flag",
    group: "List",
    keys: ["Mod-Alt-0"],
    editor: true,
    keepKeys: true,
    when: (ctx) => !!ctx.editor && selectedItems(ctx.editor.state).some((i) => i.node.attrs.priority),
    run: (ctx) => void chain(ctx).setItemPriority(null).run(),
  },
  {
    id: "list.delete",
    title: "Delete Item",
    group: "List",
    keys: ["Mod-Shift-k"],
    editor: true,
    keywords: "remove selected items",
    when: inItem,
    run: (ctx) => {
      if (chain(ctx).deleteListItem().run()) haptic.warning();
    },
  },

  // History. TipTap binds ⌘Z / ⇧⌘Z itself; these are for buttons and labels.
  {
    id: "text.undo",
    title: "Undo",
    group: "Edit",
    keys: ["Mod-z"],
    editor: true,
    icon: I.Undo,
    palette: false,
    when: (ctx) => !!ctx.editor?.can().undo(),
    run: (ctx) => void chain(ctx).undo().run(),
  },
  {
    id: "text.redo",
    title: "Redo",
    group: "Edit",
    keys: ["Mod-Shift-z", "Mod-y"],
    editor: true,
    icon: I.Redo,
    palette: false,
    when: (ctx) => !!ctx.editor?.can().redo(),
    run: (ctx) => void chain(ctx).redo().run(),
  },
  {
    id: "editor.leave",
    title: "Back to the Note List",
    group: "Go",
    keys: ["Escape"],
    editor: true,
    palette: false,
    // Wide screens only (on a phone the list isn't beside the note), and not while a list item's menu
    // is open: Escape closes that first.
    when: () => !isMobile() && !popoverOpen(),
    run: (ctx) => {
      // In the gallery, back to the cards.
      if (ctx.app.leaveGalleryNote()) return;
      if (!focusPane("list")) return false;
    },
  },
];

