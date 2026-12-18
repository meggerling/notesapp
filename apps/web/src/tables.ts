/**
 * Tables in notes (docs/ux-plan.md, Phase 7c): TipTap's table, with a header row and columns whose width
 * can be dragged. Tab and Shift-Tab go from cell to cell (Tab in the last cell adds a row), Return starts
 * a new line in the cell. Rows and columns are added and removed from the table's menu (its grip, or the
 * format bar's Table button while the cursor is in one) or ⌘K. In Markdown a table is a pipe table
 * (packages/shared/src/markdown.ts), so assistants read and write them.
 */
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Selection, type EditorState, type Transaction } from "@tiptap/pm/state";

export const TableNodes = [
  Table.configure({ resizable: true, cellMinWidth: 64, lastColumnResizable: false, allowTableNodeSelection: false }),
  TableRow,
  TableHeader,
  TableCell,
];

export interface TableRef {
  pos: number;
  node: PMNode;
}

/** The table holding the cursor, or the one at `pos`. */
export function tableAt(state: EditorState, pos?: number): TableRef | null {
  if (pos !== undefined) {
    const node = state.doc.nodeAt(pos);
    return node?.type.name === "table" ? { pos, node } : null;
  }
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "table") return { pos: $from.before(d), node: $from.node(d) };
  return null;
}

export const inTable = (state: EditorState) => !!tableAt(state);

/** Every cell of the first row is a header cell. */
export const hasHeaderRow = (table: PMNode) => {
  const row = table.firstChild;
  return !!row && row.childCount > 0 && Array.from({ length: row.childCount }, (_, i) => row.child(i)).every((c) => c.type.name === "tableHeader");
};

/** Every row starts with a header cell. */
export const hasHeaderColumn = (table: PMNode) => {
  let all = table.childCount > 0;
  table.forEach((row) => {
    if (row.firstChild?.type.name !== "tableHeader") all = false;
  });
  return all;
};

/**
 * Puts the cursor in the table at `pos` if it isn't in it already (at the end of its last cell), so
 * the table commands, which act on the cell holding the cursor, have one to act on. From the table's grip,
 * Add Row then adds one at the bottom.
 */
export function cursorInTable(tr: Transaction, pos: number): boolean {
  const table = tr.doc.nodeAt(pos);
  if (!table || table.type.name !== "table") return false;
  const { from } = tr.selection;
  if (from > pos && from < pos + table.nodeSize) return true;
  tr.setSelection(Selection.near(tr.doc.resolve(pos + table.nodeSize - 1), -1));
  return true;
}

/** The commands the table's menu offers, in its order (the registry has their titles and runs them). */
export const TABLE_ROWS = ["table.rowAbove", "table.rowBelow", "table.columnLeft", "table.columnRight"] as const;
export const TABLE_HEADERS = ["table.headerRow", "table.headerColumn"] as const;
export const TABLE_DELETES = ["table.deleteRow", "table.deleteColumn", "table.delete"] as const;
