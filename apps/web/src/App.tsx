import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useLiveQuery } from "dexie-react-hooks";
import { BUILT_IN_LIST_RULES, PRIORITIES, cleanTag, escapeHtml, folderInk, isoDay, noteListRules, noteTitle, sortFolders } from "@quill/shared";
import { db, sharedWithMe, type LocalFolder, type LocalNote } from "./db";
import { type InvitePreview, acceptInvite, pendingInvite, previewInvite } from "./sharing";
import { NetworkError } from "./api";
import { describeError } from "./account";
import {
  bodyFromSearch,
  createFolder,
  createNote,
  discardEmptyNotes,
  discardIfEmpty,
  EMPTY_BODY,
  renameFolder,
  setFolderQuery,
  startedWithTags,
  type FlaggedItem,
} from "./actions";
import { hasTag, scopeTag, tagList, tagScope } from "./tags";
import { renameTag } from "./tagEdits";
import { noteFromTemplate } from "./templates";
import { onAppLink } from "./capture";
import { CHECKLIST_BODY, type AppLink } from "./captureText";
import { syncNow, syncStatus } from "./sync";
import { flagVars, setFolderLists, settings, folderListsOf } from "./settings";
import { consumeProviderResult, peekProviderResult } from "./account";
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
import { FolderMenuItems, NoteMenuItems, TagMenuItems, TemplateMenuItems, ViewMenuItems } from "./menus";
import { bindAppKeys, command, currentContext, keysOf, places, run, setAppContext, swallowTyping, type AppActions, type BarMode } from "./commands";
import { syncDesktopMenu } from "./desktopMenu";
import { focusEditorSoon, focusPane, isMobile, refocusIfLost } from "./panes";
import { viewPrefs } from "./viewPrefs";
import { Menu, MenuSeparator, Overlays, Tip, confirmDialog, toast, useKeyboardInset } from "./ui";
import { MoveSheet } from "./MoveSheet";
import { isDark, onDarkChange } from "./appearance";
import { LevelSettingsSheet, type LevelTarget } from "./LevelSettings";
import { soloNote, viewState } from "./viewState";
import { HistorySheet } from "./HistorySheet";
import { PaneResizer, usePaneWidths } from "./PaneResizer";
import { SearchField } from "./SearchField";
import { compileSearch, rememberSearch } from "./search";
import { useFields } from "./noteFields";
import { back as slideBack, edgeSwipe, screenChanged } from "./stack";
import { byTouch, viewTransition } from "./motion";
import { usePullToSync } from "./pullToSync";
import { setStatusBarDark } from "./statusBar";
import type { SwipeAction } from "./rowSwipe";
import * as I from "./icons";

/** "all" (Everything) | "today" | "todo" (Open To-dos) | "notes" (Unfiled) | "flagged" | "assistants" | "shared" | "templates" | "trash" | a folder id */
const SMART = new Set(["all", "today", "todo", "notes", "flagged", "assistants", "shared", "templates", "trash"]);
const SCOPE_NAMES: Record<string, string> = {
  all: "Everything",
  today: "Today",
  todo: "Open To-dos",
  notes: "Unfiled",
  flagged: "Flagged",
  assistants: "From assistants",
  shared: "Shared with me",
  templates: "Templates",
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
/** A folder (or Smart Folder) id: not a view, and not a tag ("#work"). */
const isFolder = (s: Scope) => !SMART.has(s) && !s.startsWith("#");
/** What a tag can be renamed to: a letter first, then letters, digits, _ - and /. */
const TAG_NAME = /^\p{L}[\p{L}\p{N}_\-/]*$/u;
const quoteName = (name: string) => (/\s/.test(name) ? `"${name}"` : name);
type View = "folders" | "list" | "note";

const SIDEBAR_KEY = "quill.sidebarHidden";
const byTitle = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function App() {
  const [scope, setScope] = useState<Scope>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Notes selected together (⌘-click, ⇧-click, ⌘A). Two or more replace the editor with a summary. */
  const [picked, setPicked] = useState<string[]>([]);
  /** A phone's Select mode (the list's ••• ▸ Select Notes): taps tick notes, and a bar acts on them. */
  const [selecting, setSelecting] = useState(false);
  /** Where a ⇧-click or ⇧↓ range starts. */
  const anchor = useRef<string | null>(null);
  const [query, setQuery] = useState("");
  /** Searching in a folder or view: All Notes instead (the scope toggle under the field). */
  const [searchAll, setSearchAll] = useState(false);
  const [view, setView] = useState<View>("list");
  const [showSettings, setShowSettings] = useState(false);
  // Back from a Google sign-in started on the sign-in screen: show that screen to finish it.
  const [showAuth, setShowAuth] = useState(() => {
    const r = peekProviderResult();
    return !!r && !("linked" in r) && !settings.get().token;
  });
  const [bar, setBar] = useState<BarMode | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "1");
  /** Notes opened, for Back and Forward (⌥⌘[ ⌥⌘]) and the ⌘P list. */
  const [hist, setHist] = useState<{ ids: string[]; pos: number }>({ ids: [], pos: -1 });
  const viaHistory = useRef(false);
  const [listMenu, setListMenu] = useState<DOMRect | null>(null);
  /** In the gallery on a wide screen: the open note is showing in place of the cards. */
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  /** A Smart Folder whose search is in the search field to be changed (Edit Search). */
  const [editingSmart, setEditingSmart] = useState<string | null>(null);
  const [namingFolder, setNamingFolder] = useState(false);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  /** On a phone, the note a long-press menu is open for: its commands act on it without opening it. */
  const [menuNote, setMenuNote] = useState<string | null>(null);
  /** Notes being moved with the Move to Folder sheet. */
  const [moving, setMoving] = useState<string[] | null>(null);
  /** The note or folder whose List Options sheet is showing. */
  const [listOptionsOf, setListOptionsOf] = useState<{ kind: "note" | "folder"; id: string } | null>(null);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const largeTitleRef = useRef<HTMLDivElement>(null);
  const pullRef = useRef<HTMLDivElement>(null);
  const dark = useSyncExternalStore(onDarkChange, isDark);
  const account = useSyncExternalStore(settings.subscribe, settings.get);
  // Just the one fact this needs: the whole state changes twice a sync, and re-rendering everything
  // that often made the note list stutter while scrolling.
  const sessionEnded = useSyncExternalStore(syncStatus.subscribe, () => syncStatus.get().kind === "signedOut");
  const seen = useSyncExternalStore(seenStore.subscribe, seenStore.get);
  const views = useSyncExternalStore(viewPrefs.subscribe, viewPrefs.get);
  const prefs = useMemo(() => viewPrefs.of(scope), [views, scope]);
  // The cards (Flagged lists items, not notes, so it has none).
  const gallery = prefs.gallery && scope !== "flagged";
  useKeyboardInset();
  // First launch, or the session ended: ask to sign in (or continue without an account).
  const mustChoose = !account.token && !account.localOnly;

  const everyNote = useLiveQuery(() => db.notes.filter((n) => !n.deleted).toArray(), [], [] as LocalNote[]);
  // Templates are kept apart: only the Templates view has them (and the Trash, once deleted).
  const allNotes = useMemo(() => everyNote.filter((n) => !n.template || n.trashedAt !== null), [everyNote]);
  const templates = useMemo(
    () => everyNote.filter((n) => n.template && n.trashedAt === null).sort((a, b) => byTitle.compare(noteTitle(a.body), noteTitle(b.body))),
    [everyNote],
  );
  const folders = useLiveQuery(
    async () => sortFolders(await db.folders.filter((f) => !f.deleted).toArray()),
    [],
    [] as LocalFolder[],
  );
  // Folders' list options, for working out their notes' rules anywhere (settings.ts).
  useLayoutEffect(() => setFolderLists(folders), [folders]);
  // Your flag colours (Settings ▸ Lists), on <body> so everything shows them; <html> keeps the theme's.
  const defaultFlags = account.listDefaults.flags;
  useLayoutEffect(() => {
    const vars = flagVars(noteListRules(BUILT_IN_LIST_RULES, { flags: defaultFlags }));
    for (const p of PRIORITIES) {
      const v = vars[`--flag-${p}`];
      if (v) document.body.style.setProperty(`--flag-${p}`, v);
      else document.body.style.removeProperty(`--flag-${p}`);
    }
  }, [defaultFlags]);
  const folder = isFolder(scope) ? folders.find((f) => f.id === scope) : undefined;
  // The List Options sheet's note or folder, as it is now (gone: no sheet).
  const listOptionsTarget = useMemo((): LevelTarget | null => {
    if (!listOptionsOf) return null;
    if (listOptionsOf.kind === "folder") {
      const f = folders.find((x) => x.id === listOptionsOf.id);
      return f ? { kind: "folder", folder: f } : null;
    }
    const n = everyNote.find((x) => x.id === listOptionsOf.id);
    return n ? { kind: "note", note: n, folder: folders.find((x) => x.id === n.folderId) ?? null } : null;
  }, [listOptionsOf, folders, everyNote]);
  // Smart Folders are saved searches: they're in the sidebar with the folders, but notes aren't put in them.
  const placeList = useMemo(() => places(folders), [folders]);
  const smart = folder?.query ? folder : undefined;
  const place = folder && !folder.query ? folder : undefined;
  const tags = useMemo(() => tagList(allNotes), [allNotes]);
  const fieldDefs = useFields();
  const tagKeys = useMemo(() => tags.map((t) => t.key), [tags]);
  const openTagKey = scopeTag(scope);
  const openTag = openTagKey === null ? null : (tags.find((t) => t.key === openTagKey) ?? null);
  const smartSearches = useMemo(
    () => new Map(folders.filter((f) => f.query).map((f) => [f.id, compileSearch(f.query!, placeList, tagKeys, fieldDefs)])),
    [folders, placeList, tagKeys, fieldDefs],
  );

  // Back from adding Google in Settings (signed in): say how it went, in Settings.
  useEffect(() => {
    if (!settings.get().token || !peekProviderResult()) return;
    const r = consumeProviderResult()!;
    if ("linked" in r) toast("Google sign-in added to your account.");
    else if ("error" in r) toast(r.error);
    setShowSettings(true);
  }, []);

  // Links from Claude/ChatGPT look like  https://server/#/note/<id>
  useEffect(() => {
    const open = () => {
      // …and a note's own window is  #/window/<id>  (it keeps its address, so a reload is still that note).
      const m = location.hash.match(/^#\/(note|window)\/([\w-]+)/);
      if (!m) return;
      setScope("all");
      setSelectedId(m[2]);
      setView("note");
      if (m[1] === "note") history.replaceState(null, "", location.pathname);
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);

  // Invite emails link to  https://server/#/invite/<token>, and edit links to  #/join/<token>. Signed in,
  // the note opens; otherwise the sign-in screen says who shared it, and the token waits through
  // sign-up or sign-in.
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [inviteLinks, setInviteLinks] = useState(0);
  useEffect(() => {
    const take = () => {
      const m = location.hash.match(/^#\/(invite|join)\/([\w-]+)/);
      if (!m) return;
      pendingInvite.set(m[1] as "invite" | "join", m[2]);
      history.replaceState(null, "", location.pathname);
      setInviteLinks((n) => n + 1);
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  useEffect(() => {
    const link = pendingInvite.get();
    if (!link) return;
    let alive = true;
    const failed = (e: unknown) => {
      if (!alive || e instanceof NetworkError) return; // offline: try again next time
      pendingInvite.clear();
      setInvite(null);
      void confirmDialog({ title: "Couldn't open the shared note", message: describeError(e), confirmLabel: "OK", notice: true });
    };
    if (account.token) {
      setInvite(null);
      acceptInvite(link.kind, link.token).then((noteId) => {
        pendingInvite.clear();
        if (!alive) return;
        setScope("all");
        setQuery("");
        setSelectedId(noteId);
        setView("note");
        toast(link.kind === "join" ? "You can edit this note now" : "The shared note is in your notes now");
      }, failed);
    } else {
      previewInvite(link.kind, link.token, settings.get().serverUrl).then((p) => {
        if (!alive) return;
        setInvite(p);
        setShowAuth(true);
      }, failed);
    }
    return () => {
      alive = false;
    };
  }, [account.token, inviteLinks]);

  const matchesScope = (n: LocalNote) => {
    if (scope === "trash") return n.trashedAt !== null;
    if (n.trashedAt !== null) return false;
    if (scope === "templates" || n.template) return scope === "templates" && !!n.template;
    if (scope === "all") return true;
    if (scope === "today") return isToday(n, startOfToday());
    if (scope === "todo") return hasTodos(n);
    if (scope === "notes") return n.folderId === null;
    if (scope === "flagged") return openFlags(statsOf(n)) > 0;
    if (scope === "assistants") return !!n.editedBy;
    if (scope === "shared") return sharedWithMe(n);
    if (openTagKey !== null) return hasTag(n, openTagKey);
    const saved = smartSearches.get(scope);
    if (saved) return saved.test(n);
    return n.folderId === scope;
  };
  // In a tag's view or a Smart Folder, the open note stays while it's open, even once it stops matching
  // (its tag being retyped, say), rather than vanishing mid-edit.
  const kept = useRef<{ scope: Scope; id: string } | null>(null);
  const dynamic = openTagKey !== null || !!smart;
  const inScope = (n: LocalNote) =>
    matchesScope(n) || (dynamic && n.trashedAt === null && n.id === selectedId && kept.current?.scope === scope && kept.current.id === n.id);
  {
    // Only while you stay: leaving the view (or changing a Smart Folder's search) starts afresh.
    if (kept.current && kept.current.scope !== scope) kept.current = null;
    const open = everyNote.find((n) => n.id === selectedId);
    if (dynamic && open && matchesScope(open)) kept.current = { scope, id: open.id };
  }

  const q = query.trim();
  const search = useMemo(() => compileSearch(q, placeList, tagKeys, fieldDefs), [q, placeList, tagKeys, fieldDefs]);
  const terms = search.terms;
  // The scope toggle shows while searching a folder or a view (not Everything, the Trash or Flagged).
  const canSearchAll = !!q && scope !== "all" && scope !== "trash" && scope !== "flagged" && scope !== "templates";
  const everywhere = canSearchAll && searchAll;
  const visible = useMemo(() => {
    return (scope === "templates" ? templates : allNotes)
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
  }, [allNotes, templates, scope, search, everywhere, prefs, smartSearches, selectedId]);

  // A new folder or view starts by searching just there.
  useEffect(() => setSearchAll(false), [scope]);

  const selected = everyNote.find((n) => n.id === selectedId) ?? null;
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
    return new Set(still.length >= (selecting ? 1 : 2) ? still : []);
  }, [picked, visible, selecting]);
  const multi = pickedSet.size >= (selecting ? 1 : 2);
  const menuTarget = menuNote ? everyNote.find((n) => n.id === menuNote) : undefined;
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

  // Stable, so the note list's rows don't all re-render when the selection changes.
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;

  // Clear away blank notes left from earlier sessions, at launch and when the app comes back to the
  // front (an iPhone app is resumed far more often than it's launched).
  useEffect(() => {
    const sweep = () => {
      if (document.visibilityState === "visible") void discardEmptyNotes(selectedRef.current);
    };
    sweep();
    document.addEventListener("visibilitychange", sweep);
    return () => document.removeEventListener("visibilitychange", sweep);
  }, []);

  /** Opens a note. In the gallery on a wide screen it fills the room of the cards, unless `show` is false (an arrow key moving among them). */
  const select = useCallback((id: string | null, show = true) => {
    const current = selectedRef.current;
    if (current && current !== id) void discardIfEmpty(current);
    selectedRef.current = id;
    setSelectedId(id);
    setPicked([]);
    if (id) setView("note");
    if (id && show) setGalleryOpen(true);
  }, []);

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
    else if (galleryOpen) {
      // Back to the cards, with the keyboard on the one just open.
      setGalleryOpen(false);
      setTimeout(() => focusPane("list"));
    }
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

  // The open note can go away under the reader: its owner stops sharing it, or it's deleted for good on
  // another device. On a phone that would leave an empty screen with no Back button, so go back to the
  // list; on a wide screen, open another note. Leaving or deleting it here closes it anyway, so wait a
  // moment and only step in if it's still the open one.
  const lastOpen = useRef<LocalNote | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    if (selected) lastOpen.current = selected;
    const gone = lastOpen.current;
    if (selected || !gone || gone.id !== selectedId) return;
    if (sharedWithMe(gone)) swallowTyping();
    const timer = setTimeout(() => {
      lastOpen.current = null;
      if (!isMobile()) setSelectedId(visibleRef.current[0]?.id ?? null);
      else if (viewRef.current === "note") goBackRef.current("note");
      else setSelectedId(null);
      if (sharedWithMe(gone)) toast(`“${noteTitle(gone.body)}” is no longer shared with you`);
    }, 800);
    return () => clearTimeout(timer);
  }, [selected, selectedId]);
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
    setSelecting(false);
    setScope(s);
    setQuery("");
    setRenaming(false);
    setPicked([]);
    setView("list");
    setGalleryOpen(false);
  };

  /** Opens a note, switching to a view that shows it if this one doesn't. */
  const open = (id: string) => {
    const n = everyNote.find((x) => x.id === id);
    if (n && !inScope(n)) goTo(n.trashedAt !== null ? "trash" : n.template ? "templates" : "all");
    select(id);
  };

  /** Back (-1) or Forward (+1) along the notes opened, skipping any deleted since. */
  const step = (dir: -1 | 1) => {
    for (let pos = hist.pos + dir; pos >= 0 && pos < hist.ids.length; pos += dir) {
      const id = hist.ids[pos];
      if (!everyNote.some((n) => n.id === id)) continue;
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
    if (selecting) return setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
    // A search that led somewhere is worth offering again.
    if (q && mode === "only") rememberSearch(q);
    // On a phone the list and the note take turns, so there's no selecting several.
    if (mode === "cursor" && isMobile()) return;
    if (mode === "only" || mode === "cursor" || isMobile()) {
      anchor.current = id;
      select(id, mode !== "cursor");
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
    const c: Counts = { all: 0, today: 0, todo: 0, notes: 0, trash: 0, flagged: 0, assistants: 0, unread: 0, shared: 0, templates: templates.length, folders: {} };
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
      if (sharedWithMe(n)) c.shared++;
      if (n.editedBy) {
        c.assistants++;
        if (isUnread(n, seen)) c.unread++;
      }
    }
    // A Smart Folder's count is how many notes its search finds.
    for (const [id, s] of smartSearches) c.folders[id] = allNotes.filter((n) => n.trashedAt === null && s.test(n)).length;
    return c;
  }, [allNotes, templates, seen, smartSearches]);

  /**
   * Where new notes go: the open folder, or Unfiled (a Smart Folder's own in:Folder, if its search has
   * one). Views a new note wouldn't show in switch to Everything; a tag's view and a Smart Folder keep it.
   */
  const targetFolder = (): string | null => {
    if (place) return place.id;
    if (smart) {
      const inOp = smartSearches.get(smart.id)?.tokens.find((t) => t.kind === "op" && t.op === "in" && t.valid);
      return (inOp && placeList.find((f) => f.name.toLowerCase() === (inOp as { value: string }).value.toLowerCase())?.id) || null;
    }
    return null;
  };
  const newNoteTarget = () => {
    if (!folder && openTagKey === null && scope !== "all" && scope !== "notes" && scope !== "today") goTo("all");
    return targetFolder();
  };
  /** Starts a note from a template, where a new note would go (Everything, from the Templates view). */
  const fromTemplate = async (templateId: string) => {
    const t = templates.find((n) => n.id === templateId);
    if (!t) return;
    const id = await noteFromTemplate(t, newNoteTarget());
    if (dynamic) kept.current = { scope, id };
    select(id);
  };
  const folderLabel = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? "Unfiled") : "Unfiled");
  /** The tags a new note starts with: the open tag, or those in the Smart Folder's search. */
  const startingTags = (): string[] => {
    if (openTag) return [openTag.tag];
    if (smart) return (smartSearches.get(smart.id)?.tokens ?? []).flatMap((t) => (t.kind === "op" && t.op === "tag" && t.valid ? [t.value] : []));
    return [];
  };

  const newNote = async () => {
    // In Templates, a new template.
    if (scope === "templates") {
      setQuery("");
      return select(await createNote(null, EMPTY_BODY, { template: true }));
    }
    const folderId = newNoteTarget();
    const withTags = startingTags();
    setQuery("");
    // New Notes Start From (your defaults, or this folder's): a copy of that template. In a tag's view
    // the note starts with the tag instead, so it shows where you made it.
    const start = withTags.length ? null : templates.find((t) => t.id === noteListRules(settings.get().listDefaults, folderListsOf(folderId)).template);
    if (start) {
      const id = await noteFromTemplate(start, folderId);
      if (dynamic) kept.current = { scope, id };
      return select(id);
    }
    const id = await createNote(folderId, withTags.length ? `<h1></h1><p>${withTags.map((t) => `#${escapeHtml(t)}`).join(" ")}</p>` : EMPTY_BODY);
    if (withTags.length) startedWithTags.add(id);
    if (dynamic) kept.current = { scope, id };
    select(id);
  };

  // Find or start: Return opens the first note whose title matches, otherwise starts a note with that title.
  // With operators (in:Recipes), Return opens the first result rather than starting a note.
  const titleMatch = !q
    ? undefined
    : search.hasOps
      ? visible[0]
      : visible.find((n) => noteTitle(n.body).toLowerCase().includes(q.toLowerCase()));
  const canStart = !!q && scope !== "trash" && !titleMatch && !search.hasOps;
  // Where Return would start it, for the row that says so.
  const startFolder = canStart ? placeList.find((f) => f.id === targetFolder()) : undefined;
  const startTags = canStart ? startingTags() : [];
  const startFromSearch = async (open: boolean) => {
    if (scope === "templates") {
      const id = await createNote(null, bodyFromSearch(q), { template: true });
      setQuery("");
      if (open) select(id);
      return;
    }
    const folderId = newNoteTarget();
    const withTags = startingTags();
    let body = bodyFromSearch(q);
    // In a tag's view (or a Smart Folder of tags), it's tagged, so it's here.
    if (withTags.length) body = body.replace(/<p><\/p>$/, "") + `<p>${withTags.map((t) => `#${escapeHtml(t)}`).join(" ")}</p>`;
    setQuery(""); // straight away, so nothing typed while the note is saved lands in the search field
    const id = await createNote(folderId, body);
    if (dynamic) kept.current = { scope, id };
    if (open) select(id);
    else toast(`Added “${noteTitle(body)}” to ${folderLabel(folderId)}`);
  };

  const openFlagged = (item: FlaggedItem) => {
    setReveal({ noteId: item.noteId, index: item.index, text: item.text, at: Date.now() });
    select(item.noteId);
  };

  const scopeName = SCOPE_NAMES[scope] ?? (openTagKey !== null ? `#${openTag?.tag ?? openTagKey}` : (folder?.name ?? "Unfiled"));

  /** The search as it reads from here: searching in a folder or tag (not All Notes) searches that too. */
  const scopedQuery = () => {
    if (searchAll) return q;
    const hasIn = search.tokens.some((t) => t.kind === "op" && t.op === "in");
    if (place && !hasIn) return `in:${quoteName(place.name)} ${q}`;
    if (scope === "notes" && !hasIn) return `in:unfiled ${q}`;
    if (openTag) return `#${openTag.tag} ${q}`;
    if (smart) return `${smart.query} ${q}`;
    if (scope === "todo") return `todo:open ${q}`;
    if (scope === "flagged") return `flag:any ${q}`;
    return q;
  };
  const saveSearch = async () => {
    if (!q) return;
    if (editingSmart) {
      const id = editingSmart;
      const name = folders.find((f) => f.id === id)?.name ?? "Smart Folder";
      await setFolderQuery(id, q);
      goTo(id);
      toast(`Changed the search of “${name}”`);
      return;
    }
    const query = scopedQuery();
    const id = await createFolder(query.replace(/\s+/g, " ").slice(0, 40), query);
    goTo(id);
    // Named in place, like a new folder: the search is the name until it's changed.
    setRenaming(true);
    setSidebarHidden(false);
  };
  // Clearing the search stops changing a Smart Folder's.
  useEffect(() => {
    if (!q) setEditingSmart(null);
  }, [q]);

  /** Renames the open tag in every note, from the title's rename field. */
  const renameOpenTag = async (from: string, raw: string) => {
    const to = cleanTag(raw.trim().replace(/^#/, ""));
    if (!to || to === from) return;
    if (!TAG_NAME.test(to)) {
      toast("A tag starts with a letter, then letters, numbers, - _ or /");
      return;
    }
    const { changed, undo } = await renameTag(from, to);
    goTo(tagScope(to));
    toast(`Renamed #${from} to #${to} in ${changed} ${changed === 1 ? "note" : "notes"}`, async () => {
      await undo();
      goTo(tagScope(from));
    });
  };
  const countLabel =
    scope === "flagged"
      ? `${counts.flagged} flagged ${counts.flagged === 1 ? "item" : "items"}`
      : scope === "assistants" && counts.unread
        ? `${counts.unread} unread of ${visible.length}`
        : `${visible.length} ${scope === "templates" ? (visible.length === 1 ? "template" : "templates") : visible.length === 1 ? "note" : "notes"}`;

  const showAssistants = !!account.token || counts.assistants > 0;

  // ---- Commands: they act on what's open now. Keys are bound once, from the registry. ----
  const actions: AppActions = {
    newNote,
    fromTemplate: (id) => void fromTemplate(id),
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
    selectNotes: () => {
      setPicked([]);
      setSelecting((on) => !on);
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
    saveSearch: () => void saveSearch(),
    editSmartFolder: () => {
      if (!smart?.query) return;
      const { id, query: saved } = smart;
      goTo("all");
      setQuery(saved);
      setEditingSmart(id);
      requestAnimationFrame(() => searchRef.current?.focus());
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
    listOptions: (id) => setListOptionsOf({ kind: "note", id }),
    folderListOptions: (id) => setListOptionsOf({ kind: "folder", id }),
    history: (id) => setHistoryOf(id),
    chooseFolder: (ids) => {
      // By touch, a sheet of folders; with a keyboard or mouse, the ⌘K bar lists them.
      if (isMobile() || byTouch()) setMoving(ids);
      else setBar({ command: "note.moveTo" });
    },
    setView: (patch) => {
      viewPrefs.set(scope, patch);
      if (patch.gallery !== undefined) setGalleryOpen(false);
    },
    leaveGalleryNote: () => {
      if (!gallery || !galleryOpen || isMobile()) return false;
      goBack("note");
      return true;
    },
  };
  // Set while rendering (not in an effect), so the open note's editor, rendered below, sees it too.
  const context = {
    note: selected,
    notes: allNotes,
    templates,
    targets,
    folder: folder ?? null,
    folders,
    scope,
    tags,
    tag: openTag,
    query: q,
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
    const note = everyNote.find((n) => n.id === id);
    if (!note) return;
    run(action === "pin" ? "note.pin" : action === "move" ? "note.moveTo" : "note.trash", undefined, { ...currentContext(), targets: [note] });
  };

  // propernotes:// links, from the iPhone's widgets (capture.ts): a new note or checklist in Unfiled, a note, or search.
  const followLink = useRef<(link: AppLink) => void>(() => {});
  followLink.current = (link) => {
    setShowSettings(false);
    setBar(null);
    if (link.kind === "open") return open(link.id);
    if (link.kind === "search") return actions.focusSearch();
    if (scope !== "all" && scope !== "notes" && scope !== "today") goTo("all");
    setQuery("");
    void createNote(null, link.checklist ? CHECKLIST_BODY : EMPTY_BODY).then((id) => select(id));
  };
  useEffect(() => onAppLink((link) => followLink.current(link)), []);

  const ink = folder ? folderInk(folder) : undefined;
  const paneWidths = usePaneWidths();
  const { focus } = useSyncExternalStore(viewState.subscribe, viewState.get);
  // A note's own window shows that note alone, for as long as the note is there to show.
  const solo = !!soloNote && selectedId === soloNote;

  return (
    <div
      className="app"
      ref={appRef}
      data-view={view}
      data-ink={ink}
      data-sidebar={sidebarHidden ? "hidden" : undefined}
      data-focus={(focus || solo) && selected && !multi ? "" : undefined}
      data-solo={solo ? "" : undefined}
      data-gallery={gallery ? (galleryOpen && selected && !multi ? "note" : "grid") : undefined}
      style={paneWidths}
    >
      <Sidebar
        scope={scope}
        folders={folders}
        tags={tags}
        counts={counts}
        showAssistants={showAssistants}
        onScope={goTo}
        onSettings={() => setShowSettings(true)}
        onSignIn={() => setShowAuth(true)}
        onRename={() => setRenaming(true)}
        naming={namingFolder}
        onNaming={setNamingFolder}
        onFolderMenu={(id) => id !== scope && goTo(id)}
        folderMenu={openTagKey !== null ? <TagMenuItems /> : <FolderMenuItems />}
      />

      <section className="list-pane" aria-label={scopeName} data-selecting={selecting || undefined}>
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
            ) : renaming && openTag ? (
              <RenameField
                name={openTag.tag}
                label="Tag name"
                onDone={(name) => {
                  setRenaming(false);
                  void renameOpenTag(openTag.tag, name);
                }}
              />
            ) : (
              <h1>{scopeName}</h1>
            )}
            <span className="muted">{countLabel}</span>
          </div>
          <div className="toolbar-group">
            {showListMenu && (
              <Tip label={folder ? "Folder and View Options" : openTag ? "Tag and View Options" : "View Options"}>
                <button
                  className="icon-btn"
                  aria-label={folder ? "Folder and view options" : openTag ? "Tag and view options" : "View options"}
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
        {selecting && (
          <div className="list-bottom select-bar" role="toolbar" aria-label="Selected notes">
            <span className="select-count" aria-live="polite">
              {pickedSet.size ? `${pickedSet.size} selected` : "Select notes"}
            </span>
            {(scope === "trash" ? ["note.restore", "note.deleteForever"] : ["note.moveTo", "note.pin", "note.trash"]).map((id) => (
              <button key={id} className="icon-btn" disabled={!pickedSet.size} onClick={() => run(id)} aria-label={command(id).name ?? id} data-command={id}>
                {(() => {
                  const Icon = command(id).icon ?? I.FolderIcon; // (Move to Folder has no icon of its own)
                  return <Icon />;
                })()}
              </button>
            ))}
            <button className="text-btn" onClick={() => actions.selectNotes()} data-command="view.select">
              Done
            </button>
          </div>
        )}
        <div className="list-bottom" hidden={selecting}>
          <SearchField
            inputRef={searchRef}
            value={query}
            onChange={setQuery}
            folders={placeList}
            tags={tags}
            fields={fieldDefs}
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
              // Changing a Smart Folder's search: Return saves it.
              if (editingSmart) run("search.save");
              else if (canStart) void startFromSearch(!(e.metaKey || e.ctrlKey));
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
            {q && scope !== "trash" && !editingSmart && (
              <Tip label="Save as Smart Folder">
                <button className="icon-btn search-save" onClick={() => run("search.save")} aria-label="Save as Smart Folder" data-command="search.save">
                  <I.SmartFolder width={18} height={18} />
                </button>
              </Tip>
            )}
          </SearchField>
          {scope !== "trash" && (
            <button className="compose-btn mobile-only" onClick={() => run("note.new")} aria-label={folder ? `New note in ${folder.name}` : "New note"} data-command="note.new">
              <I.Compose />
            </button>
          )}
        </div>
        {editingSmart && q && (
          <div className="smart-editing" role="group" aria-label="Changing a Smart Folder">
            <I.SmartFolder width={16} height={16} aria-hidden="true" />
            <span>
              Search for <b>{folders.find((f) => f.id === editingSmart)?.name}</b>
            </span>
            <button className="text-btn" onClick={() => setQuery("")}>
              Cancel
            </button>
            <button className="text-btn accent" onClick={() => run("search.save")} data-command="search.save">
              Save
            </button>
          </div>
        )}
        {smart && !q && (
          <div className="smart-query">
            <I.SmartFolder width={15} height={15} aria-hidden="true" />
            <code title="This Smart Folder’s search">{smart.query}</code>
            <button className="text-btn" onClick={() => run("smart.edit")} data-command="smart.edit">
              Edit
            </button>
          </div>
        )}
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
        {canStart && scope !== "flagged" && !editingSmart && (
          <button className="start-row" onClick={() => void startFromSearch(true)}>
            <I.Plus width={16} height={16} />
            <span className="start-label">
              Start <b>“{noteTitle(bodyFromSearch(q))}”</b>
              {/^\s*\[\s?\]/.test(q) ? " as a checklist" : ""} in{" "}
              <i className={"dot" + (startFolder ? "" : " hollow")} data-ink={startFolder ? folderInk(startFolder) : undefined} />{" "}
              {startFolder?.name ?? "Unfiled"}
              {startTags.length > 0 && <>, tagged {startTags.map((t) => `#${t}`).join(" ")}</>}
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
                if (gallery) setGalleryOpen(true);
                if (isMobile()) return;
                if (id !== selectedId) focusEditorSoon();
                // In the gallery the note opens in place of the cards: its editor can take focus once it shows.
                else if (gallery) setTimeout(() => focusPane("editor"));
                else focusPane("editor");
              }}
              onSelectAll={() => visible.length >= 2 && setPicked(visible.map((n) => n.id))}
              onClearPicked={clearPicked}
              onContext={(id) => (isMobile() ? setMenuNote(id) : !pickedSet.has(id) && select(id))}
              onMenuClose={() => setMenuNote(null)}
              menuFor={menuNote}
              menu={<NoteMenuItems />}
              listKey={`${scope}|${q}`}
              swipe={scope !== "trash" && !selecting}
              onSwipeAction={swipeAction}
              showFolder={!folder && scope !== "notes"}
              folders={folders}
              fields={fieldDefs}
              seen={seen}
            />
          ) : (
            <div className="note-list">
              <p className="list-empty">{smart && !q ? "No notes match this Smart Folder’s search now." : emptyText(scope, !!q)}</p>
              {scope === "templates" && !q && (
                <button className="text-btn accent list-empty-action" onClick={() => run("templates.starters")} data-command="templates.starters">
                  Add Starter Templates
                </button>
              )}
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
          folders={placeList}
          backLabel={scopeName}
          reveal={reveal?.noteId === selected.id ? reveal : null}
          searchTerm={q && terms.length && visible.some((n) => n.id === selected.id) ? terms[0] : null}
          linkedFrom={linkedFrom}
          onBack={() => goBack("note")}
          onDeleted={() => actions.closeNote([selected.id])}
        />
      ) : (
        <section className="editor-pane empty">
          <I.Compose className="empty-mark" aria-hidden="true" />
          <p className="muted">
            {visible.length ? "Pick a note" : "Nothing here yet"}
            <span className="hide-touch">
              {visible.length ? ", or press" : ". Press"} {newNoteKeys} to start one.
            </span>
          </p>
          {scope !== "trash" && (
            <p className="empty-actions hide-touch">
              <button className="text-btn accent" onClick={() => run("note.new")}>
                New Note
              </button>
              <button className="text-btn" onClick={() => run("app.commands")}>
                All Commands <kbd>{keysOf("app.commands")}</kbd>
              </button>
            </p>
          )}
        </section>
      )}

      {listMenu && (
        <Menu
          anchor={listMenu}
          onClose={() => setListMenu(null)}
          label={folder ? `${folder.name} options` : openTag ? `#${openTag.tag} options` : "View options"}
          width={248}
        >
          <TemplateMenuItems />
          {folder && (
            <>
              <FolderMenuItems />
              <MenuSeparator />
            </>
          )}
          {openTag && (
            <>
              <TagMenuItems />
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
      {moving && <MoveSheet notes={allNotes.filter((n) => moving.includes(n.id))} folders={placeList} onClose={() => setMoving(null)} />}
      {historyOf && everyNote.some((n) => n.id === historyOf) && (
        <HistorySheet note={everyNote.find((n) => n.id === historyOf)!} onClose={() => setHistoryOf(null)} />
      )}
      {listOptionsTarget && <LevelSettingsSheet target={listOptionsTarget} onClose={() => setListOptionsOf(null)} />}
      <ShortcutsSheet open={showShortcuts} onClose={() => setShowShortcuts(false)} />
      {showSettings && (
        <SettingsSheet
          onClose={() => setShowSettings(false)}
          onSignIn={() => {
            setShowSettings(false);
            setShowAuth(true);
          }}
          onOpenLevel={(kind, id) => setListOptionsOf({ kind, id })}
        />
      )}
      {(mustChoose || (showAuth && !account.token)) && (
        <AuthScreen
          signedOut={sessionEnded && !!account.userId}
          invite={invite}
          key={invite?.token ?? "auth"}
          onClose={mustChoose ? undefined : () => setShowAuth(false)}
        />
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
  if (scope === "shared") return "Notes other people share with you show up here.";
  if (scope === "templates")
    return "Templates are notes to start others from, such as meeting notes or a daily journal. Write {{date}} or {{time}} in one to have it filled in, and {{cursor}} where typing starts.";
  if (scope.startsWith("#")) return `No notes have ${scope} now. Type it in a note to tag the note.`;
  return "This folder is empty. Type a title in the field above and press Return to start a note in it.";
}

// ---------------------------------------------------------------------------

function RenameField({ name, label = "Folder name", onDone }: { name: string; label?: string; onDone: (name: string) => void }) {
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
      aria-label={label}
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
