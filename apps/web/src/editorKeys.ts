/**
 * The editor's keyboard shortcuts, in one place, following Apple Notes (docs/ux-plan.md §7).
 *
 * This runs before TipTap's own bindings, and takes over the defaults Quill uses differently:
 *  - ⌥⌘1/2/3/0 flag list items; they no longer change heading level or make body text.
 *  - ⇧⌘B is Body text, so Block Quote moves to ⌘'.
 *  - ⇧⌘7 / ⇧⌘9 are bulleted / numbered lists (TipTap: numbered / checklist); ⇧⌘L is a checklist.
 *  - ⌘Return checks a checklist item (elsewhere it's still a line break, as is ⇧Return).
 *  - Items move with ⌃⌘↑/↓ or ⌥⌘↑/↓, so ⇧⌘↑/↓ select to the start/end again.
 */
import { Extension, type Editor } from "@tiptap/react";
import type { EditorState } from "@tiptap/pm/state";
import { findItem, type MoveDir } from "./listTools";
import { inBrowserTab, isMac, keyLabel as key } from "./platform";

/** Shortcut labels for tooltips and menus, for this platform. */
export const KEYS = {
  // A browser tab keeps ⇧⌘T (reopen closed tab), so there Title adds ⌥.
  title: inBrowserTab ? key("⌥⇧⌘T", "Ctrl+Alt+Shift+T") : key("⇧⌘T", "Ctrl+Shift+T"),
  heading: key("⇧⌘H", "Ctrl+Shift+H"),
  subheading: key("⇧⌘J", "Ctrl+Shift+J"),
  body: key("⇧⌘B", "Ctrl+Shift+B"),
  bold: key("⌘B", "Ctrl+B"),
  italic: key("⌘I", "Ctrl+I"),
  strike: key("⇧⌘S", "Ctrl+Shift+S"),
  quote: key("⌘'", "Ctrl+'"),
  bullets: key("⇧⌘7", "Ctrl+Shift+7"),
  numbered: key("⇧⌘9", "Ctrl+Shift+9"),
  checklist: key("⇧⌘L", "Ctrl+Shift+L"),
  check: key("⇧⌘U", "Ctrl+Shift+U"),
  indent: key("⌘]", "Ctrl+]"),
  outdent: key("⌘[", "Ctrl+["),
  moveUp: key("⌃⌘↑", "Ctrl+Alt+↑"),
  moveDown: key("⌃⌘↓", "Ctrl+Alt+↓"),
  moveTop: key("⌥⇧⌘↑", "Ctrl+Alt+Shift+↑"),
  moveBottom: key("⌥⇧⌘↓", "Ctrl+Alt+Shift+↓"),
  red: key("⌥⌘1", "Ctrl+Alt+1"),
  yellow: key("⌥⌘2", "Ctrl+Alt+2"),
  green: key("⌥⌘3", "Ctrl+Alt+3"),
  clearFlag: key("⌥⌘0", "Ctrl+Alt+0"),
  deleteItem: key("⇧⌘K", "Ctrl+Shift+K"),
  undo: key("⌘Z", "Ctrl+Z"),
  redo: key("⇧⌘Z", "Ctrl+Shift+Z"),
};

/** "Bold (⌘B)", for a tooltip. */
export const withKeys = (label: string, keys?: string) => (keys ? `${label} (${keys})` : label);

/**
 * Checks the checklist items in the selection, or unchecks them if they're all checked already.
 * With no selection, toggles the item holding the cursor. False when there's no checklist item.
 */
export function toggleChecked(editor: Editor): boolean {
  const items = checklistItems(editor.state);
  if (!items.length) return false;
  const check = items.some((i) => !i.checked);
  return editor.commands.command(({ tr }) => {
    for (const i of items) tr.setNodeAttribute(i.pos, "checked", check);
    return true;
  });
}

function checklistItems(state: EditorState): { pos: number; checked: boolean }[] {
  const { from, to, empty, $from } = state.selection;
  if (empty) {
    for (let d = $from.depth; d > 0; d--) {
      const node = $from.node(d);
      if (node.type.name === "taskItem") return [{ pos: $from.before(d), checked: !!node.attrs.checked }];
    }
    return [];
  }
  // Items whose own first line is (partly) selected; not their parents.
  const out: { pos: number; checked: boolean }[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== "taskItem" || !node.firstChild) return true;
    const start = pos + 1;
    if (start + node.firstChild.nodeSize > from && start < to) out.push({ pos, checked: !!node.attrs.checked });
    return true;
  });
  return out;
}

/** The type of the list item holding the cursor ("listItem" or "taskItem"), if any. */
export function currentItemType(state: EditorState): string | undefined {
  return findItem(state.doc, state.selection.from)?.node.type.name;
}

export const EditorKeys = Extension.create({
  name: "editorKeys",
  // Before TipTap's own bindings (default 100), so the keys below replace theirs.
  priority: 1000,

  addKeyboardShortcuts() {
    const editor = this.editor;
    const c = () => editor.commands;
    const inItem = () => !!findItem(editor.state.doc, editor.state.selection.from);
    // Keys taken over from TipTap always count as handled, so its default never runs instead.
    const always = (fn: () => unknown) => () => {
      fn();
      return true;
    };
    // Inside a list, moves always belong to us, even at the end of a group.
    const move = (dir: MoveDir) => () => c().moveListItem(dir) || inItem();
    const indent = (sink: boolean) =>
      always(() => {
        const type = currentItemType(editor.state);
        if (type) editor.chain().focus()[sink ? "sinkListItem" : "liftListItem"](type).run();
      });

    return {
      // Text styles
      "Mod-Shift-t": always(() => c().toggleHeading({ level: 1 })),
      "Mod-Alt-Shift-t": always(() => c().toggleHeading({ level: 1 })),
      "Mod-Shift-h": always(() => c().toggleHeading({ level: 2 })),
      "Mod-Shift-j": always(() => c().toggleHeading({ level: 3 })),
      "Mod-Shift-b": always(() => c().setParagraph()),
      "Mod-'": always(() => c().toggleBlockquote()),

      // Lists
      "Mod-Shift-7": always(() => c().toggleBulletList()),
      "Mod-Shift-9": always(() => c().toggleOrderedList()),
      "Mod-Shift-l": always(() => c().toggleTaskList()),
      "Mod-Shift-u": () => toggleChecked(editor) || inItem(),
      "Mod-Enter": () => toggleChecked(editor), // otherwise TipTap's line break
      // Also stops the browser going back/forward (its ⌘[ / ⌘]).
      "Mod-]": indent(true),
      "Mod-[": indent(false),
      "Mod-Shift-k": () => c().deleteListItem() || inItem(),

      // Flags. Outside a list these keys do nothing (TipTap would change the heading level).
      "Mod-Alt-1": always(() => c().toggleItemPriority("red")),
      "Mod-Alt-2": always(() => c().toggleItemPriority("yellow")),
      "Mod-Alt-3": always(() => c().toggleItemPriority("green")),
      "Mod-Alt-0": always(() => c().setItemPriority(null)),

      // Moving items within their group
      ...(isMac ? { "Ctrl-Meta-ArrowUp": move("up"), "Ctrl-Meta-ArrowDown": move("down") } : {}),
      "Mod-Alt-ArrowUp": move("up"),
      "Mod-Alt-ArrowDown": move("down"),
      "Mod-Alt-Shift-ArrowUp": move("top"),
      "Mod-Alt-Shift-ArrowDown": move("bottom"),
    };
  },
});
