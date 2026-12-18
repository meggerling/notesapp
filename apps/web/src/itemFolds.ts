/**
 * Collapsible list items: an item with sub-items can fold them away. With a mouse, an arrow left of the
 * item's grip and selection circle shows while you hover the item; the grip's menu has Collapse/Expand
 * too, and ⌥⌘← / ⌥⌘→ fold the item holding the cursor. A folded item says how many items it hides
 * ("4 more"), which unfolds it when clicked.
 *
 * Like sections (sections.ts), which items are folded is remembered on this device only: it isn't part of
 * the note, so it doesn't sync and doesn't fold anything for someone else.
 *
 * The cursor never sits in folded items: anything that puts it there (find, undo, indenting an item
 * under a folded one) unfolds them. Return at the end of a folded item starts a new item after
 * everything it hides, rather than taking its sub-items along.
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ITEM_TYPES, LIST_TYPES, REMOTE } from "./listTools";

interface FoldsState {
  /** Positions of the folded items. */
  folded: number[];
  decos: DecorationSet;
}

type Meta = { toggle: number } | { set: number[] } | { unfold: number[] };

export const itemFoldsKey = new PluginKey<FoldsState>("itemFolds");

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    itemFolds: {
      /** Folds or unfolds the sub-items of the item at `pos` (default: the item holding the cursor). */
      toggleItemFold: (pos?: number) => ReturnType;
      /** Folds (true) or unfolds every item that has sub-items. */
      foldAllItems: (fold: boolean) => ReturnType;
    };
  }
}

export interface FoldableItem {
  pos: number;
  node: PMNode;
  /** How many items are nested under it, at any depth. */
  count: number;
  /** Where its sub-items start and end: what folding hides. */
  from: number;
  to: number;
}

/** How many items a node holds, at any depth. */
function countItems(node: PMNode): number {
  let n = 0;
  node.descendants((child) => {
    if (ITEM_TYPES.has(child.type.name)) n++;
  });
  return n;
}

/** The item at `pos`, if it has sub-items. */
export function foldableAt(doc: PMNode, pos: number): FoldableItem | null {
  const node = doc.nodeAt(pos);
  if (!node || !ITEM_TYPES.has(node.type.name) || node.childCount < 2) return null;
  let count = 0;
  for (let i = 1; i < node.childCount; i++) {
    const c = node.child(i);
    if (LIST_TYPES.has(c.type.name)) count += countItems(c);
  }
  if (!count) return null;
  const from = pos + 1 + node.firstChild!.nodeSize;
  return { pos, node, count, from, to: pos + node.nodeSize - 1 };
}

/** Every item with sub-items, in document order. */
export function foldableItems(doc: PMNode): FoldableItem[] {
  const out: FoldableItem[] = [];
  doc.descendants((node, pos) => {
    if (!ITEM_TYPES.has(node.type.name)) return true;
    const f = foldableAt(doc, pos);
    if (f) out.push(f);
    return true;
  });
  return out;
}

/** The innermost item with sub-items whose own line, or whose sub-items, hold `pos`. */
export function foldableAround(state: EditorState, pos = state.selection.from): FoldableItem | null {
  const $pos = state.doc.resolve(Math.min(pos, state.doc.content.size));
  for (let d = $pos.depth; d > 0; d--) {
    if (!ITEM_TYPES.has($pos.node(d).type.name)) continue;
    const f = foldableAt(state.doc, $pos.before(d));
    if (f) return f;
  }
  return null;
}

/** The items with sub-items nested (at any depth) under the item at `pos`. */
export function foldablesUnder(doc: PMNode, pos: number): number[] {
  const f = foldableAt(doc, pos);
  return f ? foldableItems(doc).filter((x) => x.pos > f.pos && x.pos < f.to).map((x) => x.pos) : [];
}

/** Folds (or unfolds) the items at `positions`; folding the cursor away moves it to the outermost one's line. */
export function foldItems(state: EditorState, positions: number[], fold: boolean): Transaction {
  const now = foldedItems(state);
  const set = fold ? [...now, ...positions] : now.filter((p) => !positions.includes(p));
  const tr = state.tr.setMeta(itemFoldsKey, { set } satisfies Meta);
  if (fold) {
    const { from, to } = state.selection;
    const outer = positions
      .map((p) => foldableAt(state.doc, p))
      .filter((f): f is FoldableItem => !!f && from <= f.to && to >= f.from)
      .sort((a, b) => a.pos - b.pos)[0];
    if (outer) tr.setSelection(TextSelection.create(tr.doc, outer.from - 1));
  }
  return tr;
}

/** Folded items, by position. */
export function foldedItems(state: EditorState): number[] {
  return itemFoldsKey.getState(state)?.folded ?? [];
}

export const isItemFolded = (state: EditorState, pos: number) => foldedItems(state).includes(pos);

/** How an item is remembered between visits: its own line's text, and which of that text it is. */
function keysOf(doc: PMNode, positions: number[]): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const f of foldableItems(doc)) {
    const base = f.node.firstChild?.textContent ?? "";
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if (positions.includes(f.pos)) out.push(`${base}#${n}`);
  }
  return out;
}

function positionsOf(doc: PMNode, keys: string[]): number[] {
  if (!keys.length) return [];
  const seen = new Map<string, number>();
  const out: number[] = [];
  for (const f of foldableItems(doc)) {
    const base = f.node.firstChild?.textContent ?? "";
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if (keys.includes(`${base}#${n}`)) out.push(f.pos);
  }
  return out;
}

const storageKey = (noteId: string) => `quill.itemFolds.${noteId}`;

function load(noteId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(storageKey(noteId)) ?? "[]");
    return Array.isArray(v) ? v.filter((k) => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function save(noteId: string, keys: string[]) {
  try {
    if (keys.length) localStorage.setItem(storageKey(noteId), JSON.stringify(keys));
    else localStorage.removeItem(storageKey(noteId));
  } catch {
    /* private mode: folds just aren't remembered */
  }
}

/** "4 more" after a folded item's text: clicking it unfolds the item. */
function moreTag(count: number, itemPos: number): (view: import("@tiptap/pm/view").EditorView) => HTMLElement {
  return (view) => {
    const el = document.createElement("span");
    el.className = "li-more";
    el.contentEditable = "false";
    el.setAttribute("role", "button");
    el.setAttribute("aria-expanded", "false");
    el.dataset.command = "section.expand";
    el.setAttribute("aria-label", `Show ${count} hidden ${count === 1 ? "item" : "items"}`);
    el.title = "Expand (⌥⌘→)";
    el.textContent = `${count} more`;
    // Keep the cursor where it is: a click here only unfolds.
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch(view.state.tr.setMeta(itemFoldsKey, { unfold: [itemPos] } satisfies Meta));
    });
    return el;
  };
}

function decorate(doc: PMNode, folded: number[]): DecorationSet {
  const decos: Decoration[] = [];
  for (const pos of folded) {
    const f = foldableAt(doc, pos);
    if (!f) continue;
    decos.push(Decoration.node(f.pos, f.pos + f.node.nodeSize, { class: "li-collapsed" }));
    // At the end of the item's own line.
    decos.push(
      Decoration.widget(f.from - 1, moreTag(f.count, f.pos), {
        side: 1,
        ignoreSelection: true,
        key: `more-${f.pos}-${f.count}`,
      }),
    );
  }
  return DecorationSet.create(doc, decos);
}

/** Folded items left, keeping only real items that still have sub-items. */
function tidy(doc: PMNode, folded: number[]): number[] {
  return [...new Set(folded)].filter((p) => foldableAt(doc, p)).sort((a, b) => a - b);
}

/** The folded items whose hidden sub-items the selection touches. */
function hiding(state: EditorState, folded: number[]): number[] {
  const { from, to } = state.selection;
  return folded.filter((p) => {
    const f = foldableAt(state.doc, p);
    return !!f && from <= f.to && to >= f.from;
  });
}

export const ItemFolds = Extension.create<{ noteId: string }>({
  name: "itemFolds",
  // Its Return runs before the lists' own.
  priority: 1000,
  addOptions: () => ({ noteId: "" }),

  addCommands() {
    return {
      toggleItemFold:
        (pos) =>
        ({ state, tr, dispatch }) => {
          const f = pos === undefined ? foldableAround(state) : foldableAt(state.doc, pos);
          if (!f) return false;
          if (dispatch) {
            tr.setMeta(itemFoldsKey, { toggle: f.pos } satisfies Meta);
            // Folding away the cursor: it goes to the end of the item's own line.
            const { from, to } = state.selection;
            if (!isItemFolded(state, f.pos) && from <= f.to && to >= f.from) {
              tr.setSelection(TextSelection.create(tr.doc, f.from - 1));
            }
          }
          return true;
        },
      foldAllItems:
        (fold) =>
        ({ state, tr, dispatch }) => {
          const all = foldableItems(state.doc);
          if (!all.length) return false;
          if (dispatch) {
            tr.setMeta(itemFoldsKey, { set: fold ? all.map((f) => f.pos) : [] } satisfies Meta);
            // The cursor goes to the outermost item it would otherwise be hidden under.
            if (fold) {
              const { from } = state.selection;
              const outer = all.find((f) => from >= f.from && from <= f.to);
              if (outer) tr.setSelection(TextSelection.create(tr.doc, outer.from - 1));
            }
          }
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      // At the end of a folded item's line: a new item after everything it hides, not one that takes
      // its sub-items (which would show them under an empty line).
      Enter: ({ editor }) => {
        const { state, view } = editor;
        const sel = state.selection;
        if (!sel.empty) return false;
        const $from = sel.$from;
        if ($from.parentOffset !== $from.parent.content.size || $from.depth < 2) return false;
        const itemPos = $from.before($from.depth - 1);
        const item = state.doc.nodeAt(itemPos);
        if (!item || item.firstChild !== $from.parent || !isItemFolded(state, itemPos)) return false;
        const fresh = item.type.createAndFill();
        if (!fresh) return false;
        const at = itemPos + item.nodeSize;
        const tr = state.tr.insert(at, fresh);
        tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView();
        view.dispatch(tr);
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const noteId = this.options.noteId;
    return [
      new Plugin<FoldsState>({
        key: itemFoldsKey,
        state: {
          init: (_, state) => {
            const folded = tidy(state.doc, positionsOf(state.doc, load(noteId)));
            return { folded, decos: decorate(state.doc, folded) };
          },
          apply: (tr, prev, old, state) => {
            const meta = tr.getMeta(itemFoldsKey) as Meta | undefined;
            const remote = !!tr.getMeta(REMOTE);
            let folded: number[];
            if (remote) {
              // A new version from elsewhere replaces the whole note: find the folded items again by text.
              folded = positionsOf(state.doc, keysOf(old.doc, prev.folded));
            } else if (tr.docChanged) {
              // An item that was moved or deleted comes back unfolded.
              folded = [];
              for (const p of prev.folded) {
                const r = tr.mapping.mapResult(p, 1);
                if (!r.deleted) folded.push(r.pos);
              }
            } else {
              folded = prev.folded;
            }
            if (meta && "toggle" in meta) folded = folded.includes(meta.toggle) ? folded.filter((p) => p !== meta.toggle) : [...folded, meta.toggle];
            else if (meta && "set" in meta) folded = meta.set;
            else if (meta && "unfold" in meta) folded = folded.filter((p) => !meta.unfold.includes(p));
            if (tr.docChanged || meta) folded = tidy(state.doc, folded);
            // The cursor can't be in folded items: unfold the ones hiding it.
            if (folded.length && !remote && (tr.selectionSet || tr.docChanged)) {
              const around = hiding(state, folded);
              if (around.length) folded = folded.filter((p) => !around.includes(p));
            }
            const same = folded.length === prev.folded.length && folded.every((p, i) => p === prev.folded[i]);
            if (same && !tr.docChanged) return prev;
            return { folded, decos: decorate(state.doc, folded) };
          },
        },
        props: {
          decorations: (state) => itemFoldsKey.getState(state)?.decos,
        },
        view: () => ({
          update: (view, prevState) => {
            const now = itemFoldsKey.getState(view.state);
            const before = itemFoldsKey.getState(prevState);
            if (!noteId || !now || now === before) return;
            if (now.folded.length || before?.folded.length) save(noteId, keysOf(view.state.doc, now.folded));
          },
        }),
      }),
    ];
  },
});
