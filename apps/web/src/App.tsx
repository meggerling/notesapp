import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { FOLDER_INKS, folderInk, htmlToText, noteTitle } from "@quill/shared";
import { db, type LocalFolder, type LocalNote } from "./db";
import { bodyFromSearch, createNote, discardEmptyNotes, discardIfEmpty, renameFolder, type FlaggedItem } from "./actions";
import { syncStatus } from "./sync";
import { settings } from "./settings";
import { isUnread, markSeen, seenStore } from "./seen";
import { Editor, type Reveal } from "./Editor";
import { SettingsSheet } from "./SettingsSheet";
import { AuthScreen } from "./AuthScreen";
import { Sidebar, type Counts, type Scope } from "./Sidebar";
import { NoteList, openFlags, statsOf } from "./NoteList";
import { FlaggedView } from "./FlaggedView";
import { CommandBar } from "./CommandBar";
import { INK_NAMES, bindAppKeys, keysOf, run, setAppContext, type AppActions } from "./commands";
import { Menu, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, Overlays, Tip, toast, useKeyboardInset } from "./ui";
import * as I from "./icons";

/** "all" (Everything) | "notes" (Unfiled) | "flagged" | "assistants" | "trash" | a folder id */
const SMART = new Set(["all", "notes", "flagged", "assistants", "trash"]);
const isFolder = (s: Scope) => !SMART.has(s);
type View = "folders" | "list" | "note";

const isMobile = () => window.matchMedia("(max-width: 767px)").matches;

export function App() {
  const [scope, setScope] = useState<Scope>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("list");
  const [showSettings, setShowSettings] = useState(false);
  const [showAuth, setShowAuth] = useState(false);
  const [showCommands, setShowCommands] = useState(false);
  const [folderMenu, setFolderMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [namingFolder, setNamingFolder] = useState(false);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const account = useSyncExternalStore(settings.subscribe, settings.get);
  const syncState = useSyncExternalStore(syncStatus.subscribe, syncStatus.get);
  const seen = useSyncExternalStore(seenStore.subscribe, seenStore.get);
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
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allNotes, scope, query]);

  const selected = allNotes.find((n) => n.id === selectedId) ?? null;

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
      if (id) setView("note");
    },
    [selectedId],
  );

  const goTo = (s: Scope) => {
    setScope(s);
    setQuery("");
    setRenaming(false);
    setView("list");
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
    goTo,
    openSettings: () => setShowSettings(true),
    openSignIn: () => setShowAuth(true),
    toggleCommandBar: () => setShowCommands((v) => !v),
    renameFolder: () => setRenaming(true),
    newFolder: () => {
      setNamingFolder(true);
      setView("folders");
    },
    closeNote: () => {
      setSelectedId(null);
      setView("list");
    },
  };
  // Set while rendering (not in an effect), so the open note's editor, rendered below, sees it too.
  setAppContext({
    note: selected,
    folder: folder ?? null,
    folders,
    scope,
    showAssistants,
    signedIn: !!account.token,
    offline: !!account.offline,
    app: actions,
  });
  useEffect(() => bindAppKeys(), []);
  const newNoteKeys = keysOf("note.new");

  const ink = folder ? folderInk(folder) : undefined;

  return (
    <div className="app" data-view={view} data-ink={ink}>
      <Sidebar
        scope={scope}
        folders={folders}
        counts={counts}
        showAssistants={showAssistants}
        onScope={goTo}
        onSettings={() => setShowSettings(true)}
        onSignIn={() => setShowAuth(true)}
        naming={namingFolder}
        onNaming={setNamingFolder}
      />

      <section className="list-pane" aria-label={scopeName}>
        <header className="list-header">
          <button className="icon-btn mobile-only back" onClick={() => setView("folders")} aria-label="Folders">
            <I.Back /> <span>Folders</span>
          </button>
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
            {folder && (
              <Tip label="Folder Options">
                <button
                  className="icon-btn"
                  aria-label="Folder options"
                  aria-haspopup="menu"
                  aria-expanded={!!folderMenu}
                  onClick={(e) => setFolderMenu(e.currentTarget.getBoundingClientRect())}
                >
                  <I.More />
                </button>
              </Tip>
            )}
            {scope === "trash" ? (
              counts.trash > 0 && (
                <button className="text-btn danger" onClick={() => run("trash.empty")}>
                  Empty
                </button>
              )
            ) : (
              <Tip label={folder ? `New Note in ${folder.name}` : "New Note"} keys={newNoteKeys}>
                <button className="icon-btn accent" onClick={() => run("note.new")} aria-label="New note">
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
            enterKeyHint={canStart ? "go" : "search"}
            placeholder={scope === "trash" ? "Search the Trash" : scope === "flagged" ? "Search flagged items" : "Search or start a note"}
            aria-label={scope === "trash" ? "Search the Trash" : "Search or start a note"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
              if (e.key !== "Enter" || !q || scope === "flagged") return;
              e.preventDefault();
              if (canStart) void startFromSearch(!(e.metaKey || e.ctrlKey));
              else if (titleMatch) select(titleMatch.id);
            }}
          />
          {!q && <kbd title="Commands">{keysOf("app.commands")}</kbd>}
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
          <NoteList notes={visible} selectedId={selectedId} onSelect={select} showFolder={!folder && scope !== "notes"} folders={folders} seen={seen} />
        ) : (
          <div className="note-list">
            <p className="list-empty">{emptyText(scope, !!q)}</p>
          </div>
        )}
        {scope === "trash" && <p className="list-footnote">Notes are deleted permanently after 30 days.</p>}
      </section>

      {selected ? (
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

      {folderMenu && folder && <FolderMenu folder={folder} anchor={folderMenu} onClose={() => setFolderMenu(null)} />}
      {showCommands && (
        <CommandBar
          notes={allNotes}
          onOpenNote={(id) => {
            const n = allNotes.find((x) => x.id === id);
            if (n && !inScope(n)) goTo("all");
            select(id);
          }}
          onClose={() => setShowCommands(false)}
        />
      )}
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

function FolderMenu(props: { folder: LocalFolder; anchor: DOMRect; onClose: () => void }) {
  const { folder } = props;
  return (
    <Menu anchor={props.anchor} onClose={props.onClose} label={`${folder.name} options`} width={248}>
      <MenuItem icon={<I.Pencil width={16} height={16} />} onClick={() => run("folder.rename")}>
        Rename
      </MenuItem>
      <MenuRadioGroup label="Ink" className="ink-row" value={folderInk(folder)} onChange={(ink) => run("folder.ink", ink)}>
        {FOLDER_INKS.map((ink) => (
          <MenuRadioItem key={ink} value={ink} label={INK_NAMES[ink]} className="ink-swatch" data-ink={ink} />
        ))}
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem danger icon={<I.Trash width={16} height={16} />} onClick={() => run("folder.delete")}>
        Delete Folder
      </MenuItem>
    </Menu>
  );
}
