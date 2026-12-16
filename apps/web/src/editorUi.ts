/**
 * What the open note's popovers are showing: the Aa panel, the link editor, the slash menu. Commands
 * (keys, the ⌘K bar, the Mac menu) open them through here; Editor.tsx draws them.
 */
import { useSyncExternalStore } from "react";
import type { SlashItem } from "./slash";

export interface SlashMenuState {
  items: SlashItem[];
  /** The query typed after "/". */
  query: string;
  index: number;
  rect: DOMRect | null;
  pick: (item: SlashItem) => void;
}

export interface EditorUi {
  /** The Aa panel. */
  panel: boolean;
  /** Editing a link: the link editor is open with its field focused. */
  linkEditing: boolean;
  slash: SlashMenuState | null;
}

let state: EditorUi = { panel: false, linkEditing: false, slash: null };
const listeners = new Set<() => void>();

export const editorUi = {
  get: () => state,
  set(patch: Partial<EditorUi>) {
    state = { ...state, ...patch };
    for (const l of listeners) l();
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

export function useEditorUi(): EditorUi {
  return useSyncExternalStore(editorUi.subscribe, editorUi.get);
}

/** A popover over the note is open, so Escape closes it rather than leaving the note. */
export const popoverOpen = () => {
  const s = editorUi.get();
  return s.panel || s.linkEditing || !!s.slash || !!document.querySelector(".item-menu, .find-bar:focus-within");
};
