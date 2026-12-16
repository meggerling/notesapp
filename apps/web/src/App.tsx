import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useLiveQuery } from "dexie-react-hooks";
import { folderInk, isoDay, noteTitle, sortFolders } from "@quill/shared";
import { db, type LocalFolder, type LocalNote } from "./db";
import { bodyFromSearch, createNote, discardEmptyNotes, discardIfEmpty, renameFolder, type FlaggedItem } from "./actions";
import { syncNow, syncStatus } from "./sync";
import { settings } from "./settings";
import { isUnread, markSeen, seenStore } from "./seen";
import { Editor, type Reveal } from "./Editor";
import { SettingsSheet } from "./SettingsSheet";
import { AuthScreen } from "./AuthScreen";
import { Sidebar, type Counts, type Scope } from "./Sidebar";
import { NoteList, openFlags, statsOf, type PickMode } from "./NoteList";
import { FlaggedView } from "./FlaggedView";
import { CommandBar } from "./CommandBar";
import { ShortcutsSheet } from "./ShortcutsSheet";
import { SelectionSummary } from "./SelectionSummary";
import { FolderMenuItems, NoteMenuItems, ViewMenuItems } from "./menus";
import { bindAppKeys, currentContext, keysOf, run, setAppContext, type AppActions, type BarMode } from "./commands";
import { syncDesktopMenu } from "./desktopMenu";
import { focusEditorSoon, focusPane, isMobile, refocusIfLost } from "./panes";
import { viewPrefs } from "./viewPrefs";
import { Menu, MenuSeparator, Overlays, Tip, toast, useKeyboardInset } from "./ui";
import { MoveSheet } from "./MoveSheet";
import { PaneResizer, usePaneWidths } from "./PaneResizer";
import { SearchField } from "./SearchField";
import { compileSearch, rememberSearch } from "./search";
import { back as slideBack, edgeSwipe, screenChanged } from "./stack";
import { byTouch, viewTransition } from "./motion";
import { usePullToSync } from "./pullToSync";
import { setStatusBarDark } from "./statusBar";
import type { SwipeAction } from "./rowSwipe";
import * as I from "./icons";

/** "all" (Everything) | "today" | "todo" (Open To-dos) | "notes" (Unfiled) | "flagged" | "assistants" | "trash" | a folder id */
const SMART = new Set(["all", "today", "todo", "notes", "flagged", "assistants", "trash"]);
const SCOPE_NAMES: Record<string, string> = {
  all: "Everything",
  today: "Today",
  todo: "Open To-dos",
  notes: "Unfiled",
  flagged: "Flagged",
  assistants: "From assistants",
  trash: "Trash",
};
const DAY = 86_400_000;
const startOfToday = () => new Date(new Date().toDateString()).getTime();
/** Today: edited today, with a reminder today, or with an unchecked item due today (or before). */
const isToday = (n: LocalNote, start: number) =>
  n.updatedAt >= start || (n.remindAt != null && n.remindAt >= start && n.remindAt < start + DAY) || dueBy(n, isoDay(new Date(start)));
/** An unchecked item is due on or before this day (YYYY-MM-DD sorts as dates do). */
const dueBy = (n: LocalNote, day: string) => {
  const first = statsOf(n).due[0];
  return !!first && first <= day;
};
/** Open To-dos: with an unchecked item. */
const hasTodos = (n: LocalNote) => {
  const s = statsOf(n);
  return s.tasks > s.done;
};
const isFolder = (s: Scope) => !SMART.has(s);
type View = "folders" | "list" | "note";

const SIDEBAR_KEY = "quill.sidebarHidden";
const darkMode = window.matchMedia("(prefers-color-scheme: dark)");
const onDarkModeChange = (fn: () => void) => {
  darkMode.addEventListener("change", fn);
  return () => darkMode.removeEventListener("change", fn);
};
const byTitle = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function App() {
  const [scope, setScope] = useState<Scope>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Notes selected together (⌘-click, ⇧-click, ⌘A). Two or more replace the editor with a summary. */
  const [picked, setPicked] = useState<string[]>([]);
  /** Where a ⇧-click or ⇧↓ range starts. */
  const anchor = useRef<string | null>(null);
  const [query, setQuery] = useState("");
  /** Searching in a folder or view: All Notes instead (the scope toggle under the field). */
  const [searchAll, setSearchAll] = useState(false);
  const [view, setView] = useState<View>("list");
  const [showSettings, setShowSettings] = useState(false);
  const [showAuth, setShowAuth] = useState(false);
  const [bar, setBar] = useState<BarMode | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "1");
  /** Notes opened, for Back and Forward (⌥⌘[ ⌥⌘]) and the ⌘P list. */
  const [hist, setHist] = useState<{ ids: string[]; pos: number }>({ ids: [], pos: -1 });
  const viaHistory = useRef(false);
  const [listMenu, setListMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [namingFolder, setNamingFolder] = useState(false);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  /** On a phone, the note a long-press menu is open for: its commands act on it without opening it. */
  const [menuNote, setMenuNote] = useState<string | null>(null);
  /** Notes being moved with the Move to Folder sheet. */
  const [moving, setMoving] = useState<string[] | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const largeTitleRef = useRef<HTMLDivElement>(null);
  const pullRef = useRef<HTMLDivElement>(null);
  const dark = useSyncExternalStore(onDarkModeChange, () => darkMode.matches);
  const account = useSyncExternalStore(settings.subscribe, settings.get);
  const syncState = useSyncExternalStore(syncStatus.subscribe, syncStatus.get);
  const seen = useSyncExternalStore(seenStore.subscribe, seenStore.get);
  const views = useSyncExternalStore(viewPrefs.subscribe, viewPrefs.get);
  const prefs = useMemo(() => viewPrefs.of(scope), [views, scope]);
  useKeyboardInset();
  // First launch, or the session ended: ask to sign in (or continue without an account).
  const mustChoose = !account.token && !account.localOnly;

  const allNotes = useLiveQuery(() => db.notes.filter((n) => !n.deleted).toArray(), [], [] as LocalNote[]);
  const folders = useLiveQuery(
    async () => sortFolders(await db.folders.filter((f) => !f.deleted).toArray()),
    [],
    [] as LocalFolder[],
  );
  const folder = isFolder(scope) ? folders.find((f) => f.id === scope) : undefined;

  // Links from Claude/ChatGPT look like  https://server/#/note/<id>
  useEffect(() => {
    const open = () => {
      const m = location.hash.match(/^#\/note\/([\w-]+)/);
      if (!m) return;
      setScope("all");
      setSelectedId(m[1]);
      setView("note");
      history.replaceState(null, "", location.pathname);
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);

  const inScope = (n: LocalNote) => {
    if (scope === "trash") return n.trashedAt !== null;
    if (n.trashedAt !== null) return false;
    if (scope === "all") return true;
    if (scope === "today") return isToday(n, startOfToday());
    if (scope === "todo") return hasTodos(n);
    if (scope === "notes") return n.folderId === null;
    if (scope === "flagged") return openFlags(statsOf(n)) > 0;
    if (scope === "assistants") return !!n.editedBy;
    return n.folderId === scope;
  };

  const q = query.trim();
  const search = useMemo(() => compileSearch(q, folders), [q, folders]);
  const terms = search.terms;
  // The scope toggle shows while searching a folder or a view (not Everything, the Trash or Flagged).
  const canSearchAll = !!q && scope !== "all" && scope !== "trash" && scope !== "flagged";
  const everywhere = canSearchAll && searchAll;
  const visible = useMemo(() => {
    return allNotes
      .filter((n) => (everywhere ? n.trashedAt === null : inScope(n)))
      .filter((n) => !q || search.test(n))
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          (prefs.sort === "title"
            ? byTitle.compare(noteTitle(a.body), noteTitle(b.body))
            : prefs.sort === "created"
              ? b.createdAt - a.createdAt
              : b.updatedAt - a.updatedAt),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allNotes, scope, search, everywhere, prefs]);

  // A new folder or view starts by searching just there.
  useEffect(() => setSearchAll(false), [scope]);

  const selected = allNotes.find((n) => n.id === selectedId) ?? null;
  // Notes with a link to the open one, for "Linked from" under it (links end …/#/note/<id>").
  const linkedFrom = useMemo(() => {
    if (!selectedId) return [];
    const mark = `/#/note/${selectedId}"`;
    return allNotes
      .filter((n) => n.trashedAt === null && n.id !== selectedId && n.body.includes(mark))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((n) => ({ id: n.id, title: noteTitle(n.body) || "Untitled" }));
  }, [allNotes, selectedId]);
  // The selection, minus notes that have left the list. One note isn't a selection: it's just open.
  const pickedSet = useMemo(() => {
    const shown = new Set(visible.map((n) => n.id));
    const still = picked.filter((id) => shown.has(id));
    return new Set(still.length >= 2 ? still : []);
  }, [picked, visible]);
  const multi = pickedSet.size >= 2;
  const menuTarget = menuNote ? allNotes.find((n) => n.id === menuNote) : undefined;
  const targets = menuTarget ? [menuTarget] : multi ? visible.filter((n) => pickedSet.has(n.id)) : selected ? [selected] : [];

  // On wide screens keep a note open.
  useEffect(() => {
    if (isMobile()) return;
    // A just-created note may not be in the live query yet; don't jump away from it.
    if (selectedId && !selected) return;
    if (!selected || !inScope(selected)) setSelectedId(visible[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, selected]);

  // An open note's assistant changes count as read.
  useEffect(() => {
    if (selected && (view === "note" || !isMobile())) markSeen(selected);
  }, [selected, view]);

  // Clear away blank notes left from earlier sessions, at launch and when the app comes back to the
  // front (an iPhone app is resumed far more often than it's launched).
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  useEffect(() => {
    const sweep = () => {
      if (document.visibilityState === "visible") void discardEmptyNotes(selectedRef.current);
    };
    sweep();
    document.addEventListener("visibilitychange", sweep);
    return () => document.removeEventListener("visibilitychange", sweep);
  }, []);

  const select = useCallback(
    (id: string | null) => {
      if (selectedId && selectedId !== id) void discardIfEmpty(selectedId);
      setSelectedId(id);
      setPicked([]);
      if (id) setView("note");
    },
    [selectedId],
  );

  // ---- Phone screens (stack.ts): a deeper screen slides in over the last, going back slides it away. ----
  const shownView = useRef(view);
  useLayoutEffect(() => {
    const from = shownView.current;
    shownView.current = view;
    if (appRef.current && from !== view) screenChanged(appRef.current, from, view);
  }, [view]);

  /** Goes back to `to`. On a phone the screen slides away first, then `commit` changes it. */
  const popTo = (to: View, commit: () => void, speed = 0) => {
    if (appRef.current && isMobile() && view !== to) slideBack(appRef.current, view, to, commit, speed);
    else commit();
  };
  /** Leaves the open note for the list. */
  const leaveNote = () => {
    if (selectedId) void discardIfEmpty(selectedId);
    setView("list");
    if (isMobile()) setSelectedId(null);
  };
  const goBack = (from: View, speed = 0) => {
    if (from === "note") popTo("list", leaveNote, speed);
    else if (from === "list") popTo("folders", () => setView("folders"), speed);
  };
  // Swipe from the left edge to go back, on a phone.
  const viewRef = useRef(view);
  viewRef.current = view;
  const goBackRef = useRef(goBack);
  goBackRef.current = goBack;
  useEffect(() => {
    const app = appRef.current;
    return app ? edgeSwipe(app, () => viewRef.current, (from, speed) => goBackRef.current(from, speed)) : undefined;
  }, []);

  // The status bar's text stays readable over the screen under it (the dark cover of the folders).
  useEffect(() => setStatusBarDark(dark || (isMobile() && view === "folders")), [dark, view]);

  // Every note opened goes on the Back/Forward trail, except when Back or Forward opened it.
  useEffect(() => {
    if (!selectedId) return;
    if (viaHistory.current) {
      viaHistory.current = false;
      return;
    }
    setHist((h) => {
      if (h.ids[h.pos] === selectedId) return h;
      const ids = [...h.ids.slice(0, h.pos + 1), selectedId].slice(-50);
      return { ids, pos: ids.length - 1 };
    });
  }, [selectedId]);

  // A row that was focused went away (trashed, moved): keep the keyboard in the list.
  useEffect(() => {
    const t = requestAnimationFrame(refocusIfLost);
    return () => cancelAnimationFrame(t);
  }, [visible, multi]);

  const goTo = (s: Scope) => {
    setScope(s);
    setQuery("");
    setRenaming(false);
    setPicked([]);
    setView("list");
  };

  /** Opens a note, switching to a view that shows it if this one doesn't. */
  const open = (id: string) => {
    const n = allNotes.find((x) => x.id === id);
    if (n && !inScope(n)) goTo(n.trashedAt !== null ? "trash" : "all");
    select(id);
  };

  /** Back (-1) or Forward (+1) along the notes opened, skipping any deleted since. */
  const step = (dir: -1 | 1) => {
    for (let pos = hist.pos + dir; pos >= 0 && pos < hist.ids.length; pos += dir) {
      const id = hist.ids[pos];
      if (!allNotes.some((n) => n.id === id)) continue;
      viaHistory.current = id !== selectedId;
      setHist({ ...hist, pos });
      open(id);
      return;
    }
  };

  /** Ends a selection of several notes, leaving open the one the list's keyboard focus is on. */
  const clearPicked = () => {
    const row = document.querySelector<HTMLElement>('.note-list [role="option"][tabindex="0"]');
    const id = row?.dataset.noteId;
    if (id && pickedSet.has(id)) select(id);
    else setPicked([]);
  };

  /** A click or arrow key on a note in the list (see PickMode). */
  const pick = (id: string, mode: PickMode) => {
    // A search that led somewhere is worth offering again.
    if (q && mode === "only") rememberSearch(q);
    // On a phone the list and the note take turns, so there's no selecting several.
    if (mode === "cursor" && isMobile()) return;
    if (mode === "only" || mode === "cursor" || isMobile()) {
      anchor.current = id;
      select(id);
      return;
    }
    if (mode === "toggle") {
      const base = pickedSet.size ? [...pickedSet] : selectedId ? [selectedId] : [];
      const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
      anchor.current = id;
      if (next.length >= 2) setPicked(next);
      else if (next.length === 1) select(next[0]);
      return;
    }
    const order = visible.map((n) => n.id);
    const from = order.indexOf(anchor.current ?? selectedId ?? id);
    const to = order.indexOf(id);
    if (from < 0 || to < 0) return select(id);
    const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    if (range.length >= 2) setPicked(range);
    else select(id);
  };

  const counts = useMemo(() => {
    const c: Counts = { all: 0, today: 0, todo: 0, notes: 0, trash: 0, flagged: 0, assistants: 0, unread: 0, folders: {} };
    const today = startOfToday();
    for (const n of allNotes) {
      if (n.trashedAt !== null) {
        c.trash++;
        continue;
      }
      c.all++;
      if (isToday(n, today)) c.today++;
      if (hasTodos(n)) c.todo++;
      if (n.folderId) c.folders[n.folderId] = (c.folders[n.folderId] ?? 0) + 1;
      else c.notes++;
      c.flagged += openFlags(statsOf(n));
      if (n.editedBy) {
        c.assistants++;
        if (isUnread(n, seen)) c.unread++;
      }
    }
    return c;
  }, [allNotes, seen]);

  /** Where new notes go: the open folder, or Unfiled. Views a new note wouldn't show in switch to Everything. */
  const newNoteTarget = () => {
    const folderId = folder ? folder.id : null;
    if (!folder && scope !== "all" && scope !== "notes" && scope !== "today") setScope("all");
    return folderId;
  };
  const folderLabel = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? "Unfiled") : "Unfiled");

  const newNote = async () => {
    const folderId = newNoteTarget();
    setQuery("");
    select(await createNote(folderId));
  };

  // Find or start: Return opens the first note whose title matches, otherwise starts a note with that title.
  // With operators (in:Recipes), Return opens the first result rather than starting a note.
  const titleMatch = !q
    ? undefined
    : search.hasOps
      ? visible[0]
      : visible.find((n) => noteTitle(n.body).toLowerCase().includes(q.toLowerCase()));
  const canStart = !!q && scope !== "trash" && !titleMatch && !search.hasOps;
  const startFromSearch = async (open: boolean) => {
    const folderId = newNoteTarget();
    const body = bodyFromSearch(q);
    setQuery(""); // straight away, so nothing typed while the note is saved lands in the search field
    const id = await createNote(folderId, body);
    if (open) select(id);
    else toast(`Added “${noteTitle(body)}” to ${folderLabel(folderId)}`);
  };

  const openFlagged = (item: FlaggedItem) => {
    setReveal({ noteId: item.noteId, index: item.index, text: item.text, at: Date.now() });
    select(item.noteId);
  };

  const scopeName = SCOPE_NAMES[scope] ?? folder?.name ?? "Unfiled";
  const countLabel =
    scope === "flagged"
      ? `${counts.flagged} flagged ${counts.flagged === 1 ? "item" : "items"}`
      : scope === "assistants" && counts.unread
        ? `${counts.unread} unread of ${visible.length}`
        : `${visible.length} ${visible.length === 1 ? "note" : "notes"}`;

  const showAssistants = !!account.token || counts.assistants > 0;

  // ---- Commands: they act on what's open now. Keys are bound once, from the registry. ----
  const actions: AppActions = {
    newNote,
    open,
    goTo,
    openSettings: () => setShowSettings(true),
    openSignIn: () => setShowAuth(true),
    commandBar: (mode = "all") => setBar((cur) => (cur && JSON.stringify(cur) === JSON.stringify(mode) ? null : mode)),
    showShortcuts: () => setShowShortcuts(true),
    focusSearch: () => {
      setView("list");
      // After the list pane is showing (on a phone it replaces the note).
      requestAnimationFrame(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      });
    },
    toggleSidebar: () => {
      const toggle = () =>
        setSidebarHidden((h) => {
          localStorage.setItem(SIDEBAR_KEY, h ? "0" : "1");
          return !h;
        });
      // The panes slide to their new places (a view transition; see styles.css).
      if (isMobile()) toggle();
      else viewTransition(() => flushSync(toggle));
    },
    back: () => step(-1),
    forward: () => step(1),
    renameFolder: (id) => {
      if (id && id !== scope) goTo(id);
      setRenaming(true);
    },
    newFolder: () => {
      setNamingFolder(true);
      setSidebarHidden(false);
      setView("folders");
    },
    closeNote: (ids) => {
      const gone = new Set(ids ?? targets.map((n) => n.id));
      // Only when the open note (or one of the selection) is among the ones that left: a note swiped
      // away in the list, or deleted from its long-press menu, leaves the open one open.
      const open = multi ? [...pickedSet] : selectedId ? [selectedId] : [];
      if (!open.some((id) => gone.has(id))) return;
      // Show the note after the ones that went (or before, at the end of the list), as Apple Notes does.
      const order = visible.map((n) => n.id);
      const at = order.findIndex((id) => gone.has(id));
      const next = order.slice(Math.max(at, 0)).find((id) => !gone.has(id)) ?? order.slice(0, Math.max(at, 0)).reverse().find((id) => !gone.has(id));
      setPicked([]);
      if (isMobile())
        popTo("list", () => {
          setSelectedId(null);
          setView("list");
        });
      else setSelectedId(next ?? null);
    },
    chooseFolder: (ids) => {
      // By touch, a sheet of folders; with a keyboard or mouse, the ⌘K bar lists them.
      if (isMobile() || byTouch()) setMoving(ids);
      else setBar({ command: "note.moveTo" });
    },
    setView: (patch) => viewPrefs.set(scope, patch),
  };
  // Set while rendering (not in an effect), so the open note's editor, rendered below, sees it too.
  const context = {
    note: selected,
    notes: allNotes,
    targets,
    folder: folder ?? null,
    folders,
    scope,
    showAssistants,
    signedIn: !!account.token,
    offline: !!account.offline,
    view: prefs,
    sidebarHidden,
    canGoBack: hist.pos > 0,
    canGoForward: hist.pos < hist.ids.length - 1,
    app: actions,
  };
  setAppContext(context);
  useEffect(() => bindAppKeys(), []);
  // The Mac app's menu bar shows the same commands, enabled as they are right now.
  useEffect(() => syncDesktopMenu());
  const newNoteKeys = keysOf("note.new");
  const showListMenu = !!folder || scope !== "flagged";

  // Pull the list down to sync (when there's an account to sync with).
  usePullToSync(listScrollRef, pullRef, !!account.token && !account.offline, syncNow);

  // On a phone the list's big title scrolls up under the bar, and a small one shows there instead.
  useEffect(() => {
    const root = listScrollRef.current;
    const title = largeTitleRef.current;
    const pane = root?.closest(".list-pane");
    if (!root || !title || !pane) return;
    const io = new IntersectionObserver(([e]) => pane.toggleAttribute("data-scrolled", !e.isIntersecting), { root, threshold: 0 });
    io.observe(title);
    return () => io.disconnect();
  }, []);
  // Each folder's list starts at the top.
  useLayoutEffect(() => {
    listScrollRef.current?.scrollTo({ top: 0 });
  }, [scope]);

  /** A note row's swipe actions: Pin, Move and Delete act on that note, open or not. */
  const swipeAction = (id: string, action: SwipeAction) => {
    const note = allNotes.find((n) => n.id === id);
    if (!note) return;
    run(action === "pin" ? "note.pin" : action === "move" ? "note.moveTo" : "note.trash", undefined, { ...currentContext(), targets: [note] });
  };

  const ink = folder ? folderInk(folder) : undefined;
  const paneWidths = usePaneWidths();

  return (
    <div className="app" ref={appRef} data-view={view} data-ink={ink} data-sidebar={sidebarHidden ? "hidden" : undefined} style={paneWidths}>
      <Sidebar
        scope={scope}
        folders={folders}
        counts={counts}
        showAssistants={showAssistants}
        onScope={goTo}
        onSettings={() => setShowSettings(true)}
        onSignIn={() => setShowAuth(true)}
        onRename={() => setRenaming(true)}
        naming={namingFolder}
        onNaming={setNamingFolder}
        onFolderMenu={(id) => id !== scope && goTo(id)}
        folderMenu={<FolderMenuItems />}
      />

      <section className="list-pane" aria-label={scopeName}>
        <PaneResizer pane="list" />
        <header className="list-header">
          <button className="icon-btn mobile-only back" onClick={() => goBack("list")} aria-label="Folders">
            <I.Back /> <span>Folders</span>
          </button>
          <Tip label={sidebarHidden ? "Show Sidebar" : "Hide Sidebar"} keys={keysOf("view.sidebar")}>
            <button
              className={"icon-btn desktop-only sidebar-toggle" + (sidebarHidden ? "" : " quiet")}
              onClick={() => run("view.sidebar")}
              aria-label={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
              aria-pressed={!sidebarHidden}
              data-command="view.sidebar"
            >
              <I.Sidebar />
            </button>
          </Tip>
          <div className="list-title">
            {renaming && folder ? (
              <RenameField
                name={folder.name}
                onDone={(name) => {
                  setRenaming(false);
                  if (name && name !== folder.name) void renameFolder(folder.id, name);
                }}
              />
            ) : (
              <h1>{scopeName}</h1>
            )}
            <span className="muted">{countLabel}</span>
          </div>
          <div className="toolbar-group">
            {showListMenu && (
              <Tip label={folder ? "Folder and View Options" : "View Options"}>
                <button
                  className="icon-btn"
                  aria-label={folder ? "Folder and view options" : "View options"}
                  aria-haspopup="menu"
                  aria-expanded={!!listMenu}
                  onClick={(e) => setListMenu(e.currentTarget.getBoundingClientRect())}
                >
                  <I.More />
                </button>
              </Tip>
            )}
            {scope === "trash" ? (
              counts.trash > 0 && (
                <button className="text-btn danger" onClick={() => run("trash.empty")} data-command="trash.empty">
                  Empty
                </button>
              )
            ) : (
              <Tip label={folder ? `New Note in ${folder.name}` : "New Note"} keys={newNoteKeys}>
                <button className="icon-btn accent desktop-only" onClick={() => run("note.new")} aria-label="New note" data-command="note.new">
                  <I.Compose />
                </button>
              </Tip>
            )}
          </div>
        </header>
        <div className="list-bottom">
          <SearchField
            inputRef={searchRef}
            value={query}
            onChange={setQuery}
            folders={folders}
            enterKeyHint={canStart ? "go" : "search"}
            placeholder={scope === "trash" ? "Search the Trash" : scope === "flagged" ? "Search flagged items" : "Search or start a note"}
            label={scope === "trash" ? "Search the Trash" : "Search or start a note"}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                // A second Escape (or the first, on an empty field) goes back to the list.
                if (!query) focusPane("list");
                setQuery("");
              }
              if (e.key === "ArrowDown" && !e.shiftKey && focusPane("list")) e.preventDefault();
              if (e.key !== "Enter" || !q || scope === "flagged") return;
              e.preventDefault();
              if (canStart) void startFromSearch(!(e.metaKey || e.ctrlKey));
              else if (titleMatch) {
                rememberSearch(q);
                select(titleMatch.id);
              }
            }}
          >
            {!q && (
              <button className="kbd-btn hide-touch" onClick={() => run("app.commands")} aria-label="Commands" title="Commands" data-command="app.commands">
                <kbd>{keysOf("app.commands")}</kbd>
              </button>
            )}
          </SearchField>
          {scope !== "trash" && (
            <button className="compose-btn mobile-only" onClick={() => run("note.new")} aria-label={folder ? `New note in ${folder.name}` : "New note"} data-command="note.new">
              <I.Compose />
            </button>
          )}
        </div>
        {canSearchAll && (
          <div className="search-scope" role="radiogroup" aria-label="Search in">
            {[false, true].map((all) => (
              <button
                key={String(all)}
                role="radio"
                aria-checked={searchAll === all}
                className={"scope-choice" + (searchAll === all ? " on" : "")}
                onClick={() => setSearchAll(all)}
              >
                {all ? "All Notes" : scopeName}
              </button>
            ))}
          </div>
        )}
        {canStart && scope !== "flagged" && (
          <button className="start-row" onClick={() => void startFromSearch(true)}>
            <I.Plus width={16} height={16} />
            <span className="start-label">
              Start <b>“{noteTitle(bodyFromSearch(q))}”</b>
              {/^\s*\[\s?\]/.test(q) ? " as a checklist" : ""} in{" "}
              <i className={"dot" + (folder ? "" : " hollow")} data-ink={ink} /> {folder?.name ?? "Unfiled"}
            </span>
            <kbd>↵</kbd>
          </button>
        )}
        <div className="list-scroll" ref={listScrollRef}>
          <div className="pull-sync" ref={pullRef} aria-hidden="true">
            <I.Sync />
          </div>
          <div className="large-title" ref={largeTitleRef} aria-hidden="true">
            <span className="large-title-text">{scopeName}</span>
            <span className="muted">{countLabel}</span>
          </div>
          {scope === "flagged" ? (
            <FlaggedView notes={allNotes.filter((n) => n.trashedAt === null)} folders={folders} terms={terms} onOpen={openFlagged} />
          ) : visible.length ? (
            <NoteList
              notes={visible}
              terms={terms}
              label={scopeName}
              openId={selectedId}
              picked={pickedSet}
              view={prefs}
              onPick={pick}
              onEnter={(id) => {
                if (q) rememberSearch(q);
                if (id !== selectedId || pickedSet.size) select(id);
                if (!isMobile()) id === selectedId ? focusPane("editor") : focusEditorSoon();
              }}
              onSelectAll={() => visible.length >= 2 && setPicked(visible.map((n) => n.id))}
              onClearPicked={clearPicked}
              onContext={(id) => (isMobile() ? setMenuNote(id) : !pickedSet.has(id) && select(id))}
              onMenuClose={() => setMenuNote(null)}
              menuFor={menuNote}
              menu={<NoteMenuItems />}
              listKey={`${scope}|${q}`}
              swipe={scope !== "trash"}
              onSwipeAction={swipeAction}
              showFolder={!folder && scope !== "notes"}
              folders={folders}
              seen={seen}
            />
          ) : (
            <div className="note-list">
              <p className="list-empty">{emptyText(scope, !!q)}</p>
            </div>
          )}
          {scope === "trash" && <p className="list-footnote">Notes are deleted permanently after 30 days.</p>}
        </div>
      </section>

      {multi ? (
        <SelectionSummary count={pickedSet.size} onClear={clearPicked} />
      ) : selected ? (
        <Editor
          key={selected.id}
          note={selected}
          folders={folders}
          backLabel={scopeName}
          reveal={reveal?.noteId === selected.id ? reveal : null}
          searchTerm={q && terms.length && visible.some((n) => n.id === selected.id) ? terms[0] : null}
          linkedFrom={linkedFrom}
          onBack={() => goBack("note")}
        />
      ) : (
        <section className="editor-pane empty">
          <p className="muted">
            {visible.length ? "Pick a note" : "Nothing here yet"}
            <span className="hide-touch">
              {visible.length ? ", or press" : ". Press"} {newNoteKeys} to start one.
            </span>
          </p>
        </section>
      )}

      {listMenu && (
        <Menu anchor={listMenu} onClose={() => setListMenu(null)} label={folder ? `${folder.name} options` : "View options"} width={248}>
          {folder && (
            <>
              <FolderMenuItems />
              <MenuSeparator />
            </>
          )}
          <ViewMenuItems />
        </Menu>
      )}
      {bar && (
        <CommandBar
          key={JSON.stringify(bar)}
          mode={bar}
          notes={allNotes}
          visited={hist.ids}
          onOpenNote={open}
          onCreate={async (title) => {
            const folderId = newNoteTarget();
            setQuery("");
            select(await createNote(folderId, bodyFromSearch(title)));
          }}
          onClose={() => setBar(null)}
        />
      )}
      {moving && <MoveSheet notes={allNotes.filter((n) => moving.includes(n.id))} folders={folders} onClose={() => setMoving(null)} />}
      <ShortcutsSheet open={showShortcuts} onClose={() => setShowShortcuts(false)} />
      {showSettings && (
        <SettingsSheet
          onClose={() => setShowSettings(false)}
          onSignIn={() => {
            setShowSettings(false);
            setShowAuth(true);
          }}
        />
      )}
      {(mustChoose || (showAuth && !account.token)) && (
        <AuthScreen signedOut={syncState.kind === "signedOut" && !!account.userId} onClose={mustChoose ? undefined : () => setShowAuth(false)} />
      )}
      <Overlays />
    </div>
  );
}

function emptyText(scope: Scope, searching: boolean): string {
  if (searching) return scope === "trash" ? "Nothing in the Trash matches." : "No notes match. Press Return to start one.";
  if (scope === "all") return "No notes yet. Type a title in the field above and press Return to start one.";
  if (scope === "today") return "Notes you edit today, with a reminder today, or with items due today show up here.";
  if (scope === "todo") return "Notes with unchecked items show up here. Type [] and a space to start a checklist.";
  if (scope === "notes") return "Notes that aren't in a folder show up here.";
  if (scope === "trash") return "The Trash is empty.";
  if (scope === "assistants") return "Notes that Claude or ChatGPT write or change show up here. Connect them in Settings.";
  return "This folder is empty. Type a title in the field above and press Return to start a note in it.";
}

// ---------------------------------------------------------------------------

function RenameField({ name, onDone }: { name: string; onDone: (name: string) => void }) {
  const [value, setValue] = useState(name);
  const done = useRef(false);
  const finish = (v: string) => {
    if (done.current) return;
    done.current = true;
    onDone(v.trim());
  };
  return (
    <input
      className="title-input"
      autoFocus
      aria-label="Folder name"
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        if (e.key === "Escape") finish(name);
      }}
      onBlur={() => finish(value)}
    />
  );
}
