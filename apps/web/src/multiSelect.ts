/**
 * Picking several list items to act on together ("Select Multiple"): a checkbox beside
 * every item while picking is on. The picked items' start positions are kept here and
 * follow the items through edits, including the whole-list rewrites that sorting and
 * kind changes make (those record how positions move with `recordRemap`).
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const ITEM_TYPES = new Set(["listItem", "taskItem"]);

export interface PickState {
  active: boolean;
  /** Start positions of the picked items, in document order. */
  picks: number[];
}

export const pickKey = new PluginKey<PickState>("multiSelect");

const OFF: PickState = { active: false, picks: [] };
const REMAP = "itemRemaps";

/** Steps [from, to) of a transaction, and how they move positions (in the doc before step `from`). */
interface StepRemap {
  from: number;
  to: number;
  remap: (pos: number) => number;
}

/**
 * Says how the steps added to `tr` since step `from` move positions, for edits that
 * replace content which is really only moved (a list rewritten in a new order, an
 * item taken out and put back elsewhere). Plain mapping would call those items deleted.
 */
export function recordRemap(tr: Transaction, from: number, remap: (pos: number) => number) {
  if (tr.steps.length === from) return;
  const list = (tr.getMeta(REMAP) as StepRemap[] | undefined) ?? [];
  list.push({ from, to: tr.steps.length, remap });
  tr.setMeta(REMAP, list);
}

/** Maps the start of a node from before step `from` of `tr` to now; null if it was deleted. */
export function mapThrough(tr: Transaction, from: number, pos: number): number | null {
  const remaps = (tr.getMeta(REMAP) as StepRemap[] | undefined) ?? [];
  let i = from;
  while (i < tr.steps.length) {
    const r = remaps.find((x) => x.from === i);
    if (r) {
      pos = r.remap(pos);
      i = r.to;
      continue;
    }
    const m = tr.mapping.maps[i].mapResult(pos, 1);
    if (m.deletedAfter) return null;
    pos = m.pos;
    i++;
  }
  return pos;
}

const isItemAt = (doc: PMNode, pos: number) => pos >= 0 && pos < doc.content.size && ITEM_TYPES.has(doc.nodeAt(pos)?.type.name ?? "");

function clean(doc: PMNode, picks: number[]): number[] {
  return [...new Set(picks)].filter((p) => isItemAt(doc, p)).sort((a, b) => a - b);
}

export function pickState(state: EditorState): PickState {
  return pickKey.getState(state) ?? OFF;
}

/** Turns picking on or off and sets what's picked (a transaction to dispatch). */
export function setPicks(tr: Transaction, active: boolean, picks: number[] = []): Transaction {
  return tr.setMeta(pickKey, { active, picks: active ? picks : [] });
}

/** Picks or unpicks the item at `pos`, turning picking on. */
export function togglePick(state: EditorState, pos: number): Transaction {
  const { picks } = pickState(state);
  return setPicks(state.tr, true, picks.includes(pos) ? picks.filter((p) => p !== pos) : [...picks, pos]);
}

/** The items among `positions` that aren't inside another one of them (a sub-item moves with its parent). */
export function topItems(doc: PMNode, positions: number[]): number[] {
  const set = new Set(positions.filter((p) => isItemAt(doc, p)));
  return [...set]
    .filter((p) => {
      const $p = doc.resolve(p);
      for (let d = $p.depth; d > 0; d--) if (set.has($p.before(d))) return false;
      return true;
    })
    .sort((a, b) => a - b);
}

export const MultiSelectPlugin = () =>
  new Plugin<PickState>({
    key: pickKey,
    state: {
      init: () => OFF,
      apply: (tr, prev) => {
        const meta = tr.getMeta(pickKey) as PickState | undefined;
        if (meta) return meta.active ? { active: true, picks: clean(tr.doc, meta.picks) } : OFF;
        if (!prev.active || !tr.docChanged || prev.picks.length === 0) return prev;
        const picks: number[] = [];
        for (const p of prev.picks) {
          const mapped = mapThrough(tr, 0, p);
          if (mapped !== null) picks.push(mapped);
        }
        return { active: true, picks: clean(tr.doc, picks) };
      },
    },
    props: {
      attributes: (state): Record<string, string> => (pickState(state).active ? { class: "multi-select" } : {}),
      decorations(state) {
        const { active, picks } = pickState(state);
        if (!active || picks.length === 0) return null;
        return DecorationSet.create(
          state.doc,
          picks.map((p) => Decoration.node(p, p + state.doc.nodeAt(p)!.nodeSize, { class: "ms-picked" })),
        );
      },
    },
  });
