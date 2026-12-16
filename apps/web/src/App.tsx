import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { folderInk, htmlToText, noteTitle } from "@quill/shared";
import { db, type LocalFolder, type LocalNote } from "./db";
import { bodyFromSearch, createNote, discardEmptyNotes, discardIfEmpty, renameFolder, type FlaggedItem } from "./actions";
import { syncStatus } from "./sync";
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
import { bindAppKeys, keysOf, run, setAppContext, type AppActions, type BarMode } from "./commands";
import { syncDesktopMenu } from "./desktopMenu";
import { focusEditorSoon, focusPane, isMobile, refocusIfLost } from "./panes";
import { viewPrefs } from "./viewPrefs";
import { Menu, MenuSeparator, Overlays, Tip, toast, useKeyboardInset } from "./ui";
import * as I from "./icons";

/** "all" (Everything) | "notes" (Unfiled) | "flagged" | "assistants" | "trash" | a folder id */
const SMART = new Set(["all", "notes", "flagged", "assistants", "trash"]);
const isFolder = (s: Scope) => !SMART.has(s);
type View = "folders" | "list" | "note";

const SIDEBAR_KEY = "quill.sidebarHidden";
const byTitle = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function App() {
  const [scope, setScope] = useState<Scope>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Notes selected together (⌘-click, ⇧-click, ⌘A). Two or more replace the editor with a summary. */
  const [picked, setPicked] = useState<string[]>([]);
  /** Where a ⇧-click or ⇧↓ range starts. */
  const anchor = useRef<string | null>(null);
  const [query, setQuery] = useState("");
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
  const searchRef = useRef<HTMLInputElement>(null);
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
    () => db.folders.filter((f) => !f.deleted).sortBy("name"),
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
    if (scope === "notes") return n.folderId === null;
    if (scope === "flagged") return openFlags(statsOf(n)) > 0;
    if (scope === "assistants") return !!n.editedBy;
    return n.folderId === scope;
  };

  const q = query.trim();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = useMemo(() => {
    return allNotes
      .filter(inScope)
      .filter((n) => {
        if (!terms.length) return true;
        const text = htmlToText(n.body).toLowerCase();
        return terms.every((t) => text.includes(t));
      })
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
  }, [allNotes, scope, query, prefs]);

  const selected = allNotes.find((n) => n.id === selectedId) ?? null;
  // The selection, minus notes that have left the list. One note isn't a selection: it's just open.
  const pickedSet = useMemo(() => {
    const shown = new Set(visible.map((n) => n.id));
    const still = picked.filter((id) => shown.has(id));
    return new Set(still.length >= 2 ? still : []);
  }, [picked, visible]);
  const multi = pickedSet.size >= 2;
  const targets = multi ? visible.filter((n) => pickedSet.has(n.id)) : selected ? [selected] : [];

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
    const c: Counts = { all: 0, notes: 0, trash: 0, flagged: 0, assistants: 0, unread: 0, folders: {} };
    for (const n of allNotes) {
      if (n.trashedAt !== null) {
        c.trash++;
        continue;
      }
      c.all++;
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
    if (!folder && scope !== "all" && scope !== "notes") setScope("all");
    return folderId;
  };
  const folderLabel = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? "Unfiled") : "Unfiled");

  const newNote = async () => {
    const folderId = newNoteTarget();
    setQuery("");
    select(await createNote(folderId));
  };

  // Find or start: Return opens the first note whose title matches, otherwise starts a note with that title.
  const titleMatch = q ? visible.find((n) => noteTitle(n.body).toLowerCase().includes(q.toLowerCase())) : undefined;
  const canStart = !!q && scope !== "trash" && !titleMatch;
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

  const scopeName =
    scope === "all"
      ? "Everything"
      : scope === "notes"
        ? "Unfiled"
        : scope === "trash"
          ? "Trash"
          : scope === "flagged"
            ? "Flagged"
            : scope === "assistants"
              ? "From assistants"
              : (folder?.name ?? "Unfiled");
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
    toggleSidebar: () =>
      setSidebarHidden((h) => {
        localStorage.setItem(SIDEBAR_KEY, h ? "0" : "1");
        return !h;
      }),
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
    closeNote: () => {
      // Show the note after the ones that went (or before, at the end of the list), as Apple Notes does.
      const gone = new Set(targets.map((n) => n.id));
      const order = visible.map((n) => n.id);
      const at = order.findIndex((id) => gone.has(id));
      const next = order.slice(Math.max(at, 0)).find((id) => !gone.has(id)) ?? order.slice(0, Math.max(at, 0)).reverse().find((id) => !gone.has(id));
      setPicked([]);
      if (isMobile()) {
        setSelectedId(null);
        setView("list");
      } else setSelectedId(next ?? null);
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

  const ink = folder ? folderInk(folder) : undefined;

  return (
    <div className="app" data-view={view} data-ink={ink} data-sidebar={sidebarHidden ? "hidden" : undefined}>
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
        <header className="list-header">
          <button className="icon-btn mobile-only back" onClick={() => setView("folders")} aria-label="Folders">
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
                <button className="icon-btn accent" onClick={() => run("note.new")} aria-label="New note" data-command="note.new">
                  <I.Compose />
                </button>
              </Tip>
            )}
          </div>
        </header>
        <label className="search">
          <I.Search />
          <input
            ref={searchRef}
            type="search"
            data-command="app.search"
            enterKeyHint={canStart ? "go" : "search"}
            placeholder={scope === "trash" ? "Search the Trash" : scope === "flagged" ? "Search flagged items" : "Search or start a note"}
            aria-label={scope === "trash" ? "Search the Trash" : "Search or start a note"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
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
              else if (titleMatch) select(titleMatch.id);
            }}
          />
          {!q && (
            <button className="kbd-btn hide-touch" onClick={() => run("app.commands")} aria-label="Commands" title="Commands" data-command="app.commands">
              <kbd>{keysOf("app.commands")}</kbd>
            </button>
          )}
        </label>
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
        {scope === "flagged" ? (
          <FlaggedView notes={allNotes.filter((n) => n.trashedAt === null)} folders={folders} terms={terms} onOpen={openFlagged} />
        ) : visible.length ? (
          <NoteList
            notes={visible}
            label={scopeName}
            openId={selectedId}
            picked={pickedSet}
            view={prefs}
            onPick={pick}
            onEnter={(id) => {
              if (id !== selectedId || pickedSet.size) select(id);
              if (!isMobile()) id === selectedId ? focusPane("editor") : focusEditorSoon();
            }}
            onSelectAll={() => visible.length >= 2 && setPicked(visible.map((n) => n.id))}
            onClearPicked={clearPicked}
            onContext={(id) => !pickedSet.has(id) && select(id)}
            menu={<NoteMenuItems />}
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
          onBack={() => {
            void discardIfEmpty(selected.id);
            setView("list");
            if (isMobile()) setSelectedId(null);
          }}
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
