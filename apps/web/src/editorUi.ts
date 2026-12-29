/**
 * What the open note's popovers are showing: the Aa panel, the link editor, the slash menu, the note
 * link list ([[ and >>) and the due date picker. Commands (keys, the ⌘K bar, the Mac menu) open them
 * through here; Editor.tsx draws them.
 */
import { useSyncExternalStore } from "react";
import type { SlashItem } from "./slash";
import type { NoteLinkItem } from "./noteLinks";
import type { TagMenuItem } from "./tagMarks";

export interface SlashMenuState {
  items: SlashItem[];
  /** The query typed after "/". */
  query: string;
  index: number;
  rect: DOMRect | null;
  pick: (item: SlashItem) => void;
}

export interface NoteLinkMenuState {
  items: NoteLinkItem[];
  query: string;
  index: number;
  rect: DOMRect | null;
  pick: (item: NoteLinkItem) => void;
}

export interface TagMenuState {
  items: TagMenuItem[];
  query: string;
  index: number;
  rect: DOMRect | null;
  pick: (item: TagMenuItem) => void;
}

export interface DuePickerState {
  /** The checklist item it's for, or with `many`, the first of the selected ones (all get the date). */
  pos: number;
  many: boolean;
  rect: DOMRect;
}

export interface EditorUi {
  /** The Aa panel. */
  panel: boolean;
  /** Editing a link: the link editor is open with its field focused. */
  linkEditing: boolean;
  slash: SlashMenuState | null;
  noteLink: NoteLinkMenuState | null;
  due: DuePickerState | null;
  tagMenu: TagMenuState | null;
  /** A note's field picker (FieldsBar.tsx): for a field, or with fieldId null, + Field. */
  fieldPicker: { noteId: string; fieldId: string | null } | null;
}

let state: EditorUi = { panel: false, linkEditing: false, slash: null, noteLink: null, due: null, tagMenu: null, fieldPicker: null };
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
  return (
    s.panel ||
    s.linkEditing ||
    !!s.slash ||
    !!s.noteLink ||
    !!s.due ||
    !!s.tagMenu?.items.length ||
    !!s.fieldPicker ||
    !!document.querySelector(".item-menu, .find-bar:focus-within")
  );
};
