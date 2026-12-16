/**
 * The editor's keymap and the checklist helpers its commands use. The commands themselves, with
 * their keys, are in commands/editor.ts.
 */
import { Extension, type Editor } from "@tiptap/react";
import type { EditorState } from "@tiptap/pm/state";
import { findItem } from "./listTools";
import { editorKeymap } from "./commands/registry";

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

export function checklistItems(state: EditorState): { pos: number; checked: boolean }[] {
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

/** Binds every editor command's keys, before TipTap's own bindings so Quill's replace theirs. */
export const EditorKeys = Extension.create({
  name: "editorKeys",
  priority: 1000,
  addKeyboardShortcuts: () => editorKeymap(),
});
