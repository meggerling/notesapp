import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { FOLDER_INKS, folderInk, htmlToText, noteTitle } from "@quill/shared";
import { db, sharedWithMe, type LocalFolder, type LocalNote } from "./db";
import { type InvitePreview, acceptInvite, pendingInvite, previewInvite } from "./sharing";
import { NetworkError } from "./api";
import { describeError } from "./account";
import {
  bodyFromSearch,
  createNote,
  deleteFolder,
  discardIfEmpty,
  emptyTrash,
  moveNote,
  renameFolder,
  setFolderColor,
  setPinned,
  type FlaggedItem,
} from "./actions";
import { syncNow, syncStatus } from "./sync";
import { settings } from "./settings";
import { isUnread, markSeen, seenStore } from "./seen";
import { Editor, type Reveal } from "./Editor";
import { SettingsSheet } from "./SettingsSheet";
import { AuthScreen } from "./AuthScreen";
import { Sidebar, type Counts, type Scope } from "./Sidebar";
import { NoteList, openFlags, statsOf } from "./NoteList";
import { FlaggedView } from "./FlaggedView";
import { CommandBar, type Command } from "./CommandBar";
import { Menu, Overlays, confirmDialog, keyLabel, toast, useKeyboardInset } from "./ui";
import * as I from "./icons";

/** "all" (Everything) | "notes" (Unfiled) | "flagged" | "assistants" | "shared" | "trash" | a folder id */
const SMART = new Set(["all", "notes", "flagged", "assistants", "shared", "trash"]);
const isFolder = (s: Scope) => !SMART.has(s);
type View = "folders" | "list" | "note";

const isMobile = () => window.matchMedia("(max-width: 767px)").matches;
const NEW_NOTE_KEYS = keyLabel("⌥⌘N", "Ctrl+Alt+N");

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

  const inScope = (n: LocalNote) => {
    if (scope === "trash") return n.trashedAt !== null;
    if (n.trashedAt !== null) return false;
    if (scope === "all") return true;
    if (scope === "notes") return n.folderId === null;
    if (scope === "flagged") return openFlags(statsOf(n)) > 0;
    if (scope === "assistants") return !!n.editedBy;
    if (scope === "shared") return sharedWithMe(n);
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
    const c: Counts = { all: 0, notes: 0, trash: 0, flagged: 0, assistants: 0, unread: 0, shared: 0, folders: {} };
    for (const n of allNotes) {
      if (n.trashedAt !== null) {
        c.trash++;
        continue;
      }
      c.all++;
      if (n.folderId) c.folders[n.folderId] = (c.folders[n.folderId] ?? 0) + 1;
      else c.notes++;
      c.flagged += openFlags(statsOf(n));
      if (sharedWithMe(n)) c.shared++;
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
              : scope === "shared"
                ? "Shared with me"
                : (folder?.name ?? "Unfiled");
  const countLabel =
    scope === "flagged"
      ? `${counts.flagged} flagged ${counts.flagged === 1 ? "item" : "items"}`
      : scope === "assistants" && counts.unread
        ? `${counts.unread} unread of ${visible.length}`
        : `${visible.length} ${visible.length === 1 ? "note" : "notes"}`;

  // ---- keyboard: ⌘K commands, ⌥⌘N new note ----
  const newNoteRef = useRef(newNote);
  newNoteRef.current = newNote;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = navigator.platform.includes("Mac") ? e.metaKey : e.ctrlKey;
      if (!mod || e.shiftKey) return;
      if (e.code === "KeyK" && !e.altKey) {
        e.preventDefault();
        setShowCommands((v) => !v);
      } else if (e.code === "KeyN" && e.altKey) {
        e.preventDefault();
        void newNoteRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [
      { id: "new", label: folder ? `New note in ${folder.name}` : "New note", icon: <I.Compose width={16} height={16} />, hint: NEW_NOTE_KEYS, run: () => void newNoteRef.current() },
    ];
    if (selected && selected.trashedAt === null) {
      const title = noteTitle(selected.body);
      list.push({
        id: "pin",
        label: `${selected.pinned ? "Unpin" : "Pin"} “${title}”`,
        icon: <I.Pin width={16} height={16} />,
        run: () => void setPinned(selected.id, !selected.pinned),
      });
      for (const f of [null, ...folders]) {
        if ((f?.id ?? null) === selected.folderId) continue;
        list.push({
          id: "move:" + (f?.id ?? "unfiled"),
          label: `Move “${title}” to ${f?.name ?? "Unfiled"}`,
          icon: <i className={"dot" + (f ? "" : " hollow")} data-ink={f ? folderInk(f) : undefined} />,
          run: async () => {
            const undo = await moveNote(selected.id, f?.id ?? null);
            toast(`Moved to ${f?.name ?? "Unfiled"}`, undo);
          },
        });
      }
    }
    const views: [Scope, string, React.ReactNode][] = [
      ["all", "Everything", <I.Pages width={16} height={16} />],
      ["flagged", "Flagged", <I.Flag width={16} height={16} />],
      ["assistants", "From assistants", <I.Spark width={16} height={16} />],
      ...(counts.shared ? [["shared", "Shared with me", <I.People width={16} height={16} />] as [Scope, string, React.ReactNode]] : []),
      ["notes", "Unfiled", <i className="dot hollow" />],
      ...folders.map((f): [Scope, string, React.ReactNode] => [f.id, f.name, <i className="dot" data-ink={folderInk(f)} />]),
      ["trash", "Trash", <I.Trash width={16} height={16} />],
    ];
    for (const [s, name, icon] of views) {
      list.push({ id: "go:" + s, label: `Go to ${name}`, keywords: "open folder view", icon, run: () => goTo(s) });
    }
    if (account.token) {
      list.push(
        { id: "sync", label: "Sync now", icon: <I.Sync width={16} height={16} />, run: () => void syncNow() },
        {
          id: "offline",
          label: account.offline ? "Turn off Work Offline" : "Work Offline",
          keywords: "pause sync online",
          icon: <I.Sync width={16} height={16} />,
          run: () => settings.set({ offline: !account.offline }),
        },
      );
    }
    list.push({ id: "settings", label: "Settings", icon: <I.Gear width={16} height={16} />, run: () => setShowSettings(true) });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder, folders, selected, account.token, account.offline]);

  const ink = folder ? folderInk(folder) : undefined;
  const showAssistants = !!account.token || counts.assistants > 0;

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
              <button
                className="icon-btn"
                aria-label="Folder options"
                title="Folder options"
                aria-haspopup="menu"
                onClick={(e) => setFolderMenu(e.currentTarget.getBoundingClientRect())}
              >
                <I.More />
              </button>
            )}
            {scope === "trash" ? (
              counts.trash > 0 && (
                <button
                  className="text-btn danger"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: "Empty the Trash?",
                      message: `${counts.trash} ${counts.trash === 1 ? "note" : "notes"} will be deleted permanently, on all your devices. This can't be undone.`,
                      confirmLabel: "Empty Trash",
                      destructive: true,
                    });
                    if (ok) void emptyTrash();
                  }}
                >
                  Empty
                </button>
              )
            ) : (
              <button className="icon-btn accent" onClick={newNote} aria-label="New note" title={`New note (${NEW_NOTE_KEYS})`}>
                <I.Compose />
              </button>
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
          {!q && <kbd title="Commands">{keyLabel("⌘K", "Ctrl K")}</kbd>}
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
          onDeleted={() => {
            setSelectedId(null);
            setView("list");
          }}
        />
      ) : (
        <section className="editor-pane empty">
          <p className="muted">
            {visible.length ? "Pick a note" : "Nothing here yet"}
            <span className="hide-touch">
              {visible.length ? ", or press" : ". Press"} {NEW_NOTE_KEYS} to start one.
            </span>
          </p>
        </section>
      )}

      {folderMenu && folder && (
        <FolderMenu
          folder={folder}
          anchor={folderMenu}
          onClose={() => setFolderMenu(null)}
          onRename={() => setRenaming(true)}
          onDeleted={() => goTo("all")}
          onRestored={() => goTo(folder.id)}
        />
      )}
      {showCommands && (
        <CommandBar
          commands={commands}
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
        <AuthScreen
          signedOut={syncState.kind === "signedOut" && !!account.userId}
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
  if (scope === "notes") return "Notes that aren't in a folder show up here.";
  if (scope === "trash") return "The Trash is empty.";
  if (scope === "assistants") return "Notes that Claude or ChatGPT write or change show up here. Connect them in Settings.";
  if (scope === "shared") return "Notes other people share with you show up here.";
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

const INK_NAMES: Record<string, string> = {
  ultramarine: "Ultramarine",
  oxblood: "Oxblood",
  teal: "Teal",
  plum: "Plum",
  moss: "Moss",
  sepia: "Sepia",
  slate: "Slate",
  rose: "Rose",
};

function FolderMenu(props: {
  folder: LocalFolder;
  anchor: DOMRect;
  onClose: () => void;
  onRename: () => void;
  onDeleted: () => void;
  onRestored: () => void;
}) {
  const { folder, onClose } = props;
  const current = folderInk(folder);
  return (
    <Menu anchor={props.anchor} onClose={onClose} label={`${folder.name} options`} width={248}>
      <button
        role="menuitem"
        className="menu-item"
        onClick={() => {
          onClose();
          props.onRename();
        }}
      >
        <I.Pencil width={16} height={16} /> Rename
      </button>
      <div className="menu-caption">Ink</div>
      <div className="ink-row" role="group" aria-label="Folder ink">
        {FOLDER_INKS.map((ink) => (
          <button
            key={ink}
            role="menuitemradio"
            aria-checked={ink === current}
            aria-label={INK_NAMES[ink]}
            title={INK_NAMES[ink]}
            className="ink-swatch"
            data-ink={ink}
            onClick={() => void setFolderColor(folder.id, ink)}
          />
        ))}
      </div>
      <div className="menu-sep" />
      <button
        role="menuitem"
        className="menu-item danger"
        onClick={async () => {
          onClose();
          const { moved, undo } = await deleteFolder(folder.id);
          props.onDeleted();
          toast(
            moved ? `Deleted “${folder.name}”. ${moved} ${moved === 1 ? "note" : "notes"} moved to the Trash.` : `Deleted “${folder.name}”`,
            async () => {
              await undo();
              props.onRestored();
            },
          );
        }}
      >
        <I.Trash width={16} height={16} /> Delete folder
      </button>
    </Menu>
  );
}
