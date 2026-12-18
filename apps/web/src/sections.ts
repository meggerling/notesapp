/**
 * Collapsible sections (docs/ux-plan.md §6.4): a chevron beside every Title, Heading and Subheading that
 * has something under it folds away everything up to the next heading of its level or higher. Which
 * sections are folded is remembered on this device only (it isn't part of the note, so it doesn't sync).
 *
 * The cursor never sits in a folded section: anything that puts it there (find, Return at the end of a
 * folded heading, undo) unfolds that section.
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { REMOTE } from "./listTools";

interface SectionsState {
  /** Positions of the folded headings. */
  folded: number[];
  decos: DecorationSet;
}

type Meta = { toggle: number } | { set: number[] };

export const sectionsKey = new PluginKey<SectionsState>("sections");

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    sections: {
      /** Folds or unfolds the section of the heading at `pos` (default: the section holding the cursor). */
      toggleSection: (pos?: number) => ReturnType;
      /** Folds (true) or unfolds every section. */
      foldAllSections: (fold: boolean) => ReturnType;
    };
  }
}

interface Heading {
  pos: number;
  index: number;
  level: number;
  node: PMNode;
  /** Index of the first top-level block after its section. */
  end: number;
}

/** Every top-level heading with the blocks under it. */
export function headings(doc: PMNode): Heading[] {
  const out: Heading[] = [];
  const open: Heading[] = [];
  let pos = 0;
  doc.forEach((node, offset, index) => {
    pos = offset;
    if (node.type.name !== "heading") return;
    const level = node.attrs.level as number;
    // A heading ends every open section of its level or deeper.
    while (open.length && open[open.length - 1].level >= level) open.pop()!.end = index;
    const h: Heading = { pos, index, level, node, end: doc.childCount };
    open.push(h);
    out.push(h);
  });
  return out;
}

/** The heading whose section holds `pos` (the innermost one), or the heading at `pos` itself. */
export function sectionAt(state: EditorState, pos = state.selection.from): Heading | null {
  const index = state.doc.resolve(Math.min(pos, state.doc.content.size)).index(0);
  let found: Heading | null = null;
  for (const h of headings(state.doc)) if (h.index <= index && index < h.end && h.end > h.index + 1) found = h;
  return found;
}

/** Folded headings, by position. */
export function foldedAt(state: EditorState): number[] {
  return sectionsKey.getState(state)?.folded ?? [];
}

/** How a heading is remembered between visits: its level, its text, and which of that name it is. */
function keysOf(doc: PMNode, positions: number[]): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const h of headings(doc)) {
    const base = `${h.level}:${h.node.textContent}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if (positions.includes(h.pos)) out.push(`${base}#${n}`);
  }
  return out;
}

function positionsOf(doc: PMNode, keys: string[]): number[] {
  if (!keys.length) return [];
  const seen = new Map<string, number>();
  const out: number[] = [];
  for (const h of headings(doc)) {
    const base = `${h.level}:${h.node.textContent}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if (keys.includes(`${base}#${n}`) && h.end > h.index + 1) out.push(h.pos);
  }
  return out;
}

const storageKey = (noteId: string) => `quill.folds.${noteId}`;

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

function chevron(view: EditorView, folded: boolean, getPos: () => number | undefined): HTMLElement {
  const el = document.createElement("span");
  el.className = "fold-chev" + (folded ? " folded" : "");
  el.contentEditable = "false";
  el.setAttribute("role", "button");
  el.setAttribute("aria-expanded", String(!folded));
  el.dataset.command = folded ? "section.expand" : "section.collapse";
  el.setAttribute("aria-label", folded ? "Expand section" : "Collapse section");
  el.title = folded ? "Expand section (⌥⌘→)" : "Collapse section (⌥⌘←)";
  el.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // Keep the cursor where it is: a click here only folds.
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const pos = getPos();
    if (pos !== undefined) view.dispatch(view.state.tr.setMeta(sectionsKey, { toggle: pos - 1 } satisfies Meta));
  });
  return el;
}

function decorate(doc: PMNode, folded: number[]): DecorationSet {
  const decos: Decoration[] = [];
  const starts: number[] = [];
  doc.forEach((_, offset) => starts.push(offset));
  for (const h of headings(doc)) {
    if (h.end <= h.index + 1) continue; // nothing under it
    const isFolded = folded.includes(h.pos);
    decos.push(
      Decoration.widget(h.pos + 1, (view, getPos) => chevron(view, isFolded, getPos), {
        side: -1,
        ignoreSelection: true,
        key: `fold-${isFolded ? 1 : 0}`,
      }),
    );
    if (!isFolded) continue;
    decos.push(Decoration.node(h.pos, h.pos + h.node.nodeSize, { class: "section-folded" }));
    for (let i = h.index + 1; i < h.end; i++) {
      decos.push(Decoration.node(starts[i], starts[i] + doc.child(i).nodeSize, { class: "fold-hidden" }));
    }
  }
  return DecorationSet.create(doc, decos);
}

/** Folded headings left once `pos` is unfolded or folded, keeping only real, foldable headings. */
function tidy(doc: PMNode, folded: number[]): number[] {
  const ok = new Set(headings(doc).filter((h) => h.end > h.index + 1).map((h) => h.pos));
  return [...new Set(folded)].filter((p) => ok.has(p)).sort((a, b) => a - b);
}

export const Sections = Extension.create<{ noteId: string }>({
  name: "sections",
  addOptions: () => ({ noteId: "" }),

  addCommands() {
    return {
      toggleSection:
        (pos) =>
        ({ state, tr, dispatch }) => {
          const h = pos === undefined ? sectionAt(state) : headings(state.doc).find((x) => x.pos === pos);
          if (!h || h.end <= h.index + 1) return false;
          if (dispatch) {
            tr.setMeta(sectionsKey, { toggle: h.pos } satisfies Meta);
            // Folding away the cursor: it goes to the end of the heading.
            const index = state.doc.resolve(state.selection.from).index(0);
            if (!foldedAt(state).includes(h.pos) && index > h.index && index < h.end) {
              tr.setSelection(TextSelection.create(tr.doc, h.pos + 1 + h.node.content.size));
            }
          }
          return true;
        },
      foldAllSections:
        (fold) =>
        ({ state, tr, dispatch }) => {
          const all = headings(state.doc).filter((h) => h.end > h.index + 1);
          if (!all.length) return false;
          if (dispatch) {
            const set = fold ? all.map((h) => h.pos) : [];
            tr.setMeta(sectionsKey, { set } satisfies Meta);
            // The cursor goes to the heading it would otherwise be hidden under.
            if (fold) {
              const index = state.doc.resolve(state.selection.from).index(0);
              const outer = all.find((h) => index > h.index && index < h.end);
              if (outer) tr.setSelection(TextSelection.create(tr.doc, outer.pos + 1 + outer.node.content.size));
            }
          }
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    const noteId = this.options.noteId;
    return [
      new Plugin<SectionsState>({
        key: sectionsKey,
        state: {
          init: (_, state) => {
            const folded = tidy(state.doc, positionsOf(state.doc, load(noteId)));
            return { folded, decos: decorate(state.doc, folded) };
          },
          apply: (tr, prev, old, state) => {
            const meta = tr.getMeta(sectionsKey) as Meta | undefined;
            const remote = !!tr.getMeta(REMOTE);
            // A new version from elsewhere replaces the whole note: find the folded headings again by name.
            let folded = remote ? positionsOf(state.doc, keysOf(old.doc, prev.folded)) : tr.docChanged ? prev.folded.map((p) => tr.mapping.map(p, 1)) : prev.folded;
            if (meta && "toggle" in meta) folded = folded.includes(meta.toggle) ? folded.filter((p) => p !== meta.toggle) : [...folded, meta.toggle];
            else if (meta && "set" in meta) folded = meta.set;
            if (tr.docChanged || meta) folded = tidy(state.doc, folded);
            // The cursor can't be in a folded section: unfold the ones it's in.
            if (folded.length && !remote && (tr.selectionSet || tr.docChanged)) {
              const index = state.doc.resolve(state.selection.from).index(0);
              const toIndex = state.doc.resolve(state.selection.to).index(0);
              const around = headings(state.doc).filter((h) => folded.includes(h.pos) && h.index < toIndex && index < h.end);
              if (around.length) folded = folded.filter((p) => !around.some((h) => h.pos === p));
            }
            const same = folded.length === prev.folded.length && folded.every((p, i) => p === prev.folded[i]);
            if (same && !tr.docChanged) return prev;
            return { folded, decos: decorate(state.doc, folded) };
          },
        },
        props: {
          decorations: (state) => sectionsKey.getState(state)?.decos,
        },
        view: () => ({
          update: (view, prevState) => {
            const now = sectionsKey.getState(view.state);
            const before = sectionsKey.getState(prevState);
            if (!noteId || !now || now === before) return;
            // Headings renamed or folds changed: remember them as they are now.
            if (now.folded.length || before?.folded.length) save(noteId, keysOf(view.state.doc, now.folded));
          },
        }),
      }),
    ];
  },
});
