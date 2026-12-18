/**
 * The three focus regions on wide screens: sidebar, note list and editor (docs/ux-plan.md §5.2).
 * ←/→ move between them when you aren't typing, Escape leaves the editor for the list, Return in the
 * list goes into the note. Each region has one tab stop (its current row), so Tab moves region to region.
 */
export type Pane = "sidebar" | "list" | "editor";

const SELECTOR: Record<Pane, string> = { sidebar: ".sidebar", list: ".list-pane", editor: ".editor-pane" };

export const isMobile = () => window.matchMedia("(max-width: 767px)").matches;

export function paneOf(el: EventTarget | Element | null): Pane | null {
  if (!(el instanceof Element)) return null;
  for (const p of Object.keys(SELECTOR) as Pane[]) if (el.closest(SELECTOR[p])) return p;
  return null;
}

/** The region focus was last in, so it can come back there when its row disappears (trashed, moved). */
let lastPane: Pane | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    lastPane = paneOf(e.target) ?? lastPane;
  });
}
export const lastFocusedPane = () => lastPane;

let focusEditor: () => boolean = () => false;
/** Asked to focus a note's editor that hadn't been made yet (Return on a note that wasn't open). */
let editorWanted = false;
/** The open note's editor registers how to take focus (with its cursor where it was). */
export function setEditorFocus(fn: (() => boolean) | null) {
  focusEditor = fn ?? (() => false);
  if (fn && editorWanted) {
    editorWanted = false;
    fn();
  }
}
/** Focuses the editor of the note being opened (not the one still showing), as soon as it's made. */
export function focusEditorSoon() {
  editorWanted = true;
  setTimeout(() => (editorWanted = false), 1000);
}

/** Moves focus to a region's current row: the open folder, the open note, or the note's text. */
export function focusPane(p: Pane): boolean {
  if (p === "editor") return focusEditor();
  const root = document.querySelector(SELECTOR[p]);
  const row =
    root?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"], [role="option"][tabindex="0"]') ??
    root?.querySelector<HTMLElement>('[role="treeitem"], [role="option"]');
  if (!row) return false;
  row.focus();
  // A hidden region (the sidebar, after ⌃⌘S) can't take focus.
  if (document.activeElement !== row) return false;
  row.scrollIntoView({ block: "nearest" });
  return true;
}

/** Focus fell to the page because its row went away (trashed, moved): put it back on the list's row. */
export function refocusIfLost() {
  if (document.activeElement !== document.body || isMobile()) return;
  if (lastPane === "list" || lastPane === "sidebar") focusPane(lastPane);
}

/**
 * The next row with focus in a composite (list or tree) for an arrow, Home or End key, or null if the
 * key doesn't move. Rows are found in document order, so the pinned cards come before the list.
 */
export function nextRow(rows: HTMLElement[], current: Element | null, key: string): HTMLElement | null {
  const i = rows.indexOf(current as HTMLElement);
  const last = rows.length - 1;
  const to =
    key === "ArrowDown" || key === "j"
      ? Math.min(i + 1, last)
      : key === "ArrowUp" || key === "k"
        ? Math.max(i - 1, 0)
        : key === "Home"
          ? 0
          : key === "End"
            ? last
            : null;
  if (to === null || to < 0) return null;
  return rows[to] ?? null;
}
