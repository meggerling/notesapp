/**
 * Find in note (docs/ux-plan.md §6.4): ⌘F opens a bar over the note, every match is highlighted, ⌘G and
 * ⇧⌘G (or Return and ⇧Return) step through them, and Replace is a toggle in the bar. Searching all notes
 * stays on ⌥⌘F.
 *
 * The bar's state lives here, in the editor, so the bar, the commands and the highlights agree.
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface Match {
  from: number;
  to: number;
}

export interface FindState {
  open: boolean;
  query: string;
  /** Replace is showing. */
  replacing: boolean;
  matches: Match[];
  /** Index of the current match, or -1. */
  current: number;
  /** Changes whenever the bar should take the focus (⌘F again while it's open). */
  focusAt: number;
  /**
   * Opened by searching all notes, to show where the search matched: the bar shows the matches but
   * leaves the focus where it was (the search field, the note list).
   */
  fromSearch: boolean;
  decos: DecorationSet;
}

type Meta =
  | { open: true; query?: string; replacing?: boolean; fromSearch?: boolean }
  | { close: true }
  | { query: string }
  | { step: 1 | -1 }
  | { replacing: boolean };

export const findKey = new PluginKey<FindState>("find");

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    find: {
      /**
       * Opens the find bar (or focuses it), optionally with a query and with Replace showing. With
       * `fromSearch`, it shows the matches of a search of all notes without taking the focus.
       */
      openFind: (opts?: { query?: string; replacing?: boolean; fromSearch?: boolean }) => ReturnType;
      closeFind: () => ReturnType;
      setFindQuery: (query: string) => ReturnType;
      /** Selects the next (1) or previous (-1) match. */
      findStep: (dir: 1 | -1) => ReturnType;
      setReplacing: (on: boolean) => ReturnType;
      replaceMatch: (text: string) => ReturnType;
      replaceAllMatches: (text: string) => ReturnType;
    };
  }
}

const CLOSED: Omit<FindState, "decos"> = { open: false, query: "", replacing: false, matches: [], current: -1, focusAt: 0, fromSearch: false };

/** Every place `query` occurs, ignoring case, within one paragraph or heading at a time. */
export function findMatches(doc: PMNode, query: string): Match[] {
  if (!query) return [];
  const needle = query.toLocaleLowerCase();
  const out: Match[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // One character per position, so an index in the text is an offset in the block.
    let text = "";
    node.forEach((child) => {
      text += child.isText ? child.text! : "￼".repeat(child.nodeSize);
    });
    const hay = text.toLocaleLowerCase();
    // (Lower-casing can change a string's length in rare scripts; then positions would drift, so skip.)
    if (hay.length !== text.length) return false;
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + Math.max(1, needle.length))) {
      out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length });
    }
    return false;
  });
  return out;
}

function decorate(doc: PMNode, matches: Match[], current: number): DecorationSet {
  if (!matches.length) return DecorationSet.empty;
  return DecorationSet.create(
    doc,
    matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === current ? "find-match current" : "find-match" })),
  );
}

/** The first match at or after the cursor. */
const nearest = (matches: Match[], from: number) => {
  if (!matches.length) return -1;
  const i = matches.findIndex((m) => m.from >= from);
  return i < 0 ? 0 : i;
};

export const getFind = (state: EditorState): FindState => findKey.getState(state) ?? { ...CLOSED, decos: DecorationSet.empty };

function selectMatch(tr: Transaction, m: Match | undefined) {
  if (m) tr.setSelection(TextSelection.create(tr.doc, m.from, m.to)).scrollIntoView();
}

export const FindInNote = Extension.create({
  name: "findInNote",

  addCommands() {
    return {
      openFind:
        (opts = {}) =>
        ({ state, tr, dispatch }) => {
          if (dispatch) {
            tr.setMeta(findKey, { open: true, ...opts } satisfies Meta);
            const query = opts.query ?? getFind(state).query;
            const matches = findMatches(state.doc, query);
            if (opts.query !== undefined) selectMatch(tr, matches[nearest(matches, state.selection.from)]);
          }
          return true;
        },
      closeFind:
        () =>
        ({ state, tr, dispatch }) => {
          if (!getFind(state).open) return false;
          if (dispatch) tr.setMeta(findKey, { close: true } satisfies Meta);
          return true;
        },
      setFindQuery:
        (query) =>
        ({ state, tr, dispatch }) => {
          if (dispatch) {
            tr.setMeta(findKey, { query } satisfies Meta);
            // Jump to the first match from where the cursor was (as you type, like a browser's find).
            const matches = findMatches(state.doc, query);
            const cur = getFind(state);
            const from = cur.matches[cur.current]?.from ?? state.selection.from;
            selectMatch(tr, matches[nearest(matches, from)]);
          }
          return true;
        },
      findStep:
        (dir) =>
        ({ state, tr, dispatch }) => {
          const f = getFind(state);
          if (!f.matches.length) return false;
          if (dispatch) {
            tr.setMeta(findKey, { step: dir } satisfies Meta);
            const n = f.matches.length;
            const next = f.current < 0 ? (dir > 0 ? nearest(f.matches, state.selection.from) : n - 1) : (f.current + dir + n) % n;
            selectMatch(tr, f.matches[next]);
          }
          return true;
        },
      setReplacing:
        (on) =>
        ({ tr, dispatch }) => {
          if (dispatch) tr.setMeta(findKey, { replacing: on } satisfies Meta);
          return true;
        },
      replaceMatch:
        (text) =>
        ({ state, tr, dispatch }) => {
          const f = getFind(state);
          const m = f.matches[f.current];
          if (!m) return false;
          if (dispatch) {
            if (text) tr.insertText(text, m.from, m.to);
            else tr.delete(m.from, m.to);
            // On to the next one, which now starts where this one ended.
            const after = tr.mapping.map(m.to);
            const matches = findMatches(tr.doc, f.query);
            selectMatch(tr, matches[nearest(matches, after)]);
          }
          return true;
        },
      replaceAllMatches:
        (text) =>
        ({ state, tr, dispatch }) => {
          const f = getFind(state);
          if (!f.matches.length) return false;
          if (dispatch) {
            for (const m of [...f.matches].reverse()) {
              if (text) tr.insertText(text, m.from, m.to);
              else tr.delete(m.from, m.to);
            }
          }
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => ({ ...CLOSED, decos: DecorationSet.empty }),
          apply: (tr, prev, _old, state) => {
            const meta = tr.getMeta(findKey) as Meta | undefined;
            if (!meta && !prev.open) return prev;
            if (!meta && !tr.docChanged && !tr.selectionSet) return prev;
            let next = { ...prev };
            if (meta && "close" in meta) return { ...CLOSED, query: prev.query, decos: DecorationSet.empty };
            if (meta && "open" in meta) {
              const quiet = !!meta.fromSearch;
              next = { ...next, open: true, fromSearch: quiet, focusAt: quiet ? next.focusAt : next.focusAt + 1 };
              if (meta.query !== undefined) next.query = meta.query;
              if (meta.replacing !== undefined) next.replacing = meta.replacing;
            }
            if (meta && "query" in meta && !("open" in meta)) next.query = meta.query;
            if (meta && "replacing" in meta && !("open" in meta)) next.replacing = meta.replacing;
            next.matches = findMatches(state.doc, next.query);
            // The current match is the one selected, if a match is.
            const { from, to } = state.selection;
            next.current = next.matches.findIndex((m) => m.from === from && m.to === to);
            if (next.current < 0 && meta && "step" in meta) next.current = nearest(next.matches, from);
            next.decos = decorate(state.doc, next.matches, next.current);
            return next;
          },
        },
        props: {
          decorations: (state) => findKey.getState(state)?.decos,
        },
      }),
    ];
  },
});
