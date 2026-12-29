/** How each view's note list is sorted and grouped (the View options in the list's ••• menu). Kept per device. */
export type SortBy = "edited" | "created" | "title";
export interface ViewPrefs {
  sort: SortBy;
  /** Headings like Today, Yesterday, This week (date sorts only). */
  groupByDate: boolean;
  /** One line per note: its title and when (no preview, folder or progress). */
  compact: boolean;
  /** The Pinned shelf is folded away to its heading. */
  pinnedCollapsed: boolean;
  /** Notes as cards showing their first lines (Apple Notes' gallery), rather than rows. */
  gallery: boolean;
}

export const DEFAULT_VIEW: ViewPrefs = { sort: "edited", groupByDate: true, compact: false, pinnedCollapsed: false, gallery: false };
export const SORT_NAMES: Record<SortBy, string> = { edited: "Date Edited", created: "Date Created", title: "Title" };

/** Views that start out another way: templates are looked up by name. */
const SCOPE_DEFAULTS: Record<string, Partial<ViewPrefs>> = { templates: { sort: "title" } };

const KEY = "quill.views";
const listeners = new Set<() => void>();
let all: Record<string, ViewPrefs> = read();

function read(): Record<string, ViewPrefs> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

export const viewPrefs = {
  /** The prefs for a view (a folder id, "all", "notes", "trash"…). */
  of: (scope: string): ViewPrefs => ({ ...DEFAULT_VIEW, ...SCOPE_DEFAULTS[scope], ...all[scope] }),
  set(scope: string, patch: Partial<ViewPrefs>) {
    all = { ...all, [scope]: { ...viewPrefs.of(scope), ...patch } };
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
    } catch {
      /* storage unavailable: keep in memory */
    }
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  get: () => all,
};
