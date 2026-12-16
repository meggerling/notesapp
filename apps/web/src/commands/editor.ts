/**
 * Editing commands, with Apple Notes' shortcuts (docs/ux-plan.md §7). They're bound in the editor's
 * own keymap, ahead of TipTap's defaults, and take over the ones Quill uses differently:
 *  - ⌥⌘1/2/3/0 flag list items; they no longer change heading level or make body text.
 *  - ⇧⌘B is Body text, so Block Quote moves to ⌘'.
 *  - ⇧⌘7 / ⇧⌘9 are bulleted / numbered lists (TipTap: numbered / checklist); ⇧⌘L is a checklist.
 *  - ⌘Return checks a checklist item (elsewhere it's still a line break, as is ⇧Return).
 *  - Items move with ⌃⌘↑/↓ or ⌥⌘↑/↓, so ⇧⌘↑/↓ select to the start/end again.
 * A browser tab keeps ⇧⌘T (reopen closed tab), so there Title shows ⌥⇧⌘T.
 */
import type { Editor } from "@tiptap/react";
import * as I from "../icons";
import { findItem, currentItemPriority, type MoveDir, type Priority } from "../listTools";
import { checklistItems, currentItemType, toggleChecked } from "../editorKeys";
import { isMac } from "../platform";
import { focusPane, isMobile } from "../panes";
import type { Command, CommandContext } from "./registry";

const ed = (ctx: CommandContext) => ctx.editor as Editor;
const chain = (ctx: CommandContext) => ed(ctx).chain().focus();
const hasEditor = (ctx: CommandContext) => !!ctx.editor;
const inItem = (ctx: CommandContext) => !!ctx.editor && !!findItem(ctx.editor.state.doc, ctx.editor.state.selection.from);
const itemType = (ctx: CommandContext) => (ctx.editor ? currentItemType(ctx.editor.state) : undefined);

function style(id: string, title: string, keys: string[], isActive: (e: Editor) => boolean, apply: (ctx: CommandContext) => void): Command {
  return { id, title, group: "Format", keys, editor: true, when: hasEditor, checked: (ctx) => !!ctx.editor && isActive(ctx.editor), run: apply };
}

function flag(p: Priority, title: string, key: string): Command {
  return {
    id: `list.flag.${p}`,
    title,
    group: "List",
    keys: [key],
    editor: true,
    keepKeys: true,
    icon: I.Flag,
    keywords: "priority flag",
    when: inItem,
    checked: (ctx) => !!ctx.editor && currentItemPriority(ctx.editor.state) === p,
    run: (ctx) => void chain(ctx).toggleItemPriority(p).run(),
  };
}

function move(dir: MoveDir, title: string, keys: string[]): Command {
  return {
    id: `list.move.${dir}`,
    title,
    group: "List",
    keys,
    editor: true,
    when: inItem,
    // Inside a list, the keys always belong to the list, even at the end of a group.
    run: (ctx) => void ed(ctx).commands.moveListItem(dir),
  };
}

export const editorCommands: Command[] = [
  // Text styles
  style("format.title", "Title", ["Mod-Shift-t", "Mod-Alt-Shift-t"], (e) => e.isActive("heading", { level: 1 }), (ctx) => void chain(ctx).toggleHeading({ level: 1 }).run()),
  style("format.heading", "Heading", ["Mod-Shift-h"], (e) => e.isActive("heading", { level: 2 }), (ctx) => void chain(ctx).toggleHeading({ level: 2 }).run()),
  style("format.subheading", "Subheading", ["Mod-Shift-j"], (e) => e.isActive("heading", { level: 3 }), (ctx) => void chain(ctx).toggleHeading({ level: 3 }).run()),
  style("format.body", "Body", ["Mod-Shift-b"], (e) => e.isActive("paragraph") && !e.isActive("blockquote"), (ctx) => void chain(ctx).setParagraph().run()),
  style("format.bold", "Bold", ["Mod-b"], (e) => e.isActive("bold"), (ctx) => void chain(ctx).toggleBold().run()),
  style("format.italic", "Italic", ["Mod-i"], (e) => e.isActive("italic"), (ctx) => void chain(ctx).toggleItalic().run()),
  style("format.strike", "Strikethrough", ["Mod-Shift-s"], (e) => e.isActive("strike"), (ctx) => void chain(ctx).toggleStrike().run()),
  style("format.quote", "Block Quote", ["Mod-'"], (e) => e.isActive("blockquote"), (ctx) => void chain(ctx).toggleBlockquote().run()),

  // Lists
  {
    id: "list.bullets",
    title: "Bulleted List",
    group: "List",
    keys: ["Mod-Shift-7"],
    editor: true,
    icon: I.ListIcon,
    when: hasEditor,
    checked: (ctx) => !!ctx.editor?.isActive("bulletList"),
    run: (ctx) => void chain(ctx).toggleBulletList().run(),
  },
  {
    id: "list.numbered",
    title: "Numbered List",
    group: "List",
    keys: ["Mod-Shift-9"],
    editor: true,
    icon: I.NumberedList,
    when: hasEditor,
    checked: (ctx) => !!ctx.editor?.isActive("orderedList"),
    run: (ctx) => void chain(ctx).toggleOrderedList().run(),
  },
  {
    id: "list.checklist",
    title: "Checklist",
    group: "List",
    keys: ["Mod-Shift-l"],
    editor: true,
    icon: I.Checklist,
    keywords: "todo task",
    when: hasEditor,
    checked: (ctx) => !!ctx.editor?.isActive("taskList"),
    run: (ctx) => void chain(ctx).toggleTaskList().run(),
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
    id: "list.indent",
    title: "Indent",
    group: "List",
    keys: ["Mod-]"],
    editor: true,
    keepKeys: true,
    icon: I.Indent,
    when: (ctx) => {
      const type = itemType(ctx);
      return !!type && ed(ctx).can().sinkListItem(type);
    },
    run: (ctx) => void chain(ctx).sinkListItem(itemType(ctx)!).run(),
  },
  {
    id: "list.outdent",
    title: "Outdent",
    group: "List",
    keys: ["Mod-["],
    editor: true,
    keepKeys: true,
    icon: I.Outdent,
    when: (ctx) => !!itemType(ctx),
    run: (ctx) => void chain(ctx).liftListItem(itemType(ctx)!).run(),
  },
  move("up", "Move Item Up", [...(isMac ? ["Ctrl-Meta-ArrowUp"] : []), "Mod-Alt-ArrowUp"]),
  move("down", "Move Item Down", [...(isMac ? ["Ctrl-Meta-ArrowDown"] : []), "Mod-Alt-ArrowDown"]),
  move("top", "Move Item to Top", ["Mod-Alt-Shift-ArrowUp"]),
  move("bottom", "Move Item to Bottom", ["Mod-Alt-Shift-ArrowDown"]),
  flag("red", "Red Flag", "Mod-Alt-1"),
  flag("yellow", "Yellow Flag", "Mod-Alt-2"),
  flag("green", "Green Flag", "Mod-Alt-3"),
  {
    id: "list.flag.clear",
    title: "Clear Flag",
    group: "List",
    keys: ["Mod-Alt-0"],
    editor: true,
    keepKeys: true,
    when: (ctx) => !!ctx.editor && !!currentItemPriority(ctx.editor.state),
    run: (ctx) => void chain(ctx).setItemPriority(null).run(),
  },
  {
    id: "list.delete",
    title: "Delete Item",
    group: "List",
    keys: ["Mod-Shift-k"],
    editor: true,
    when: inItem,
    run: (ctx) => void chain(ctx).deleteListItem().run(),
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
    when: () => !isMobile() && !document.querySelector(".item-menu"),
    run: () => {
      if (!focusPane("list")) return false;
    },
  },
];

