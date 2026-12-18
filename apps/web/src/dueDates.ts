/**
 * Due dates on checklist items (docs/ux-plan.md, Phase 7). The date is the item's `due` attribute
 * (listTools.ts); this shows it as a chip after the item's text: "Today", "Tomorrow", "Fri", "Dec 20",
 * red once it's passed and quiet once the item is checked. Clicking the chip, ⇧⌘D, the item's menu or
 * /due opens the picker (DuePicker in EditorPopovers.tsx), where a date can be typed in plain words.
 */
import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { dueLabel, dueLongLabel, isoDay } from "@quill/shared";
import { editorUi } from "./editorUi";
import { selectedItems } from "./listTools";

interface DueState {
  /** The day the chips were worded for; at midnight they're worded again. */
  day: string;
  decos: DecorationSet;
}

export const dueKey = new PluginKey<DueState>("dueDates");

/** Where an item's own text ends (its first paragraph), for the chip and for anchoring the picker. */
const textEnd = (node: PMNode, pos: number) => pos + 1 + (node.firstChild?.nodeSize ?? 2) - 1;

/** The checklist item a position inside it belongs to. */
function itemAt(view: EditorView, pos: number): number | null {
  const $p = view.state.doc.resolve(pos);
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === "taskItem") return $p.before(d);
  return null;
}

/** A rectangle at a document position, to anchor a popover to. */
function rectAt(view: EditorView, pos: number): DOMRect {
  const c = view.coordsAtPos(pos);
  return new DOMRect(c.left, c.top, 0, c.bottom - c.top);
}

/** Opens the due date picker for the checklist item at `pos`, or for the selected ones. */
export function openDuePicker(editor: Editor, pos?: number, anchor?: DOMRect) {
  const items = selectedItems(editor.state, pos).filter((i) => i.node.type.name === "taskItem");
  if (!items.length) return false;
  const first = items[0];
  editorUi.set({ due: { pos: first.pos, many: pos === undefined && items.length > 1, rect: anchor ?? rectAt(editor.view, textEnd(first.node, first.pos)) } });
  return true;
}

function chip(due: string, checked: boolean, now: Date) {
  return (view: EditorView, getPos: () => number | undefined) => {
    const { text, state } = dueLabel(due, now);
    const el = document.createElement("button");
    el.type = "button";
    el.className = "due-chip";
    el.dataset.state = checked ? "done" : state;
    el.contentEditable = "false";
    el.tabIndex = -1;
    el.textContent = text;
    el.title = `Due ${dueLongLabel(due, now)}`;
    el.setAttribute("aria-label", `Due ${dueLongLabel(due, now)}. Change the date`);
    // Keep the cursor where it was: the chip isn't text.
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const at = getPos();
      const item = at === undefined ? null : itemAt(view, at);
      if (item === null || !view.editable) return;
      editorUi.set({ due: { pos: item, many: false, rect: el.getBoundingClientRect() } });
    });
    return el;
  };
}

function decorate(state: EditorState, now: Date): DecorationSet {
  const decos: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "taskItem" && node.attrs.due) {
      const due = node.attrs.due as string;
      const checked = !!node.attrs.checked;
      decos.push(
        Decoration.widget(textEnd(node, pos), chip(due, checked, now), {
          side: 1,
          key: `due-${due}-${checked}-${isoDay(now)}`,
          ignoreSelection: true,
          stopEvent: () => true,
        }),
      );
    }
    return true; // items inside items
  });
  return DecorationSet.create(state.doc, decos);
}

export const DueDates = Extension.create({
  name: "dueDates",

  addProseMirrorPlugins() {
    return [
      new Plugin<DueState>({
        key: dueKey,
        state: {
          init: (_, state) => ({ day: isoDay(new Date()), decos: decorate(state, new Date()) }),
          apply: (tr, prev, _old, state) => {
            const tick = tr.getMeta(dueKey) === "tick";
            if (!tr.docChanged && !tick) return prev;
            const now = new Date();
            return { day: isoDay(now), decos: decorate(state, now) };
          },
        },
        props: {
          decorations: (state) => dueKey.getState(state)?.decos,
        },
        // Past midnight, "Tomorrow" becomes "Today".
        view: (view) => {
          const timer = setInterval(() => {
            const s = dueKey.getState(view.state);
            if (s && s.day !== isoDay(new Date()) && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(dueKey, "tick"));
          }, 60_000);
          return { destroy: () => clearInterval(timer) };
        },
      }),
    ];
  },
});
