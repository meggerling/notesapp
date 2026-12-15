import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { htmlToText, noteSnippet, noteTitle } from "@quill/shared";
import { db, type LocalFolder, type LocalNote } from "./db";
import { createFolder, createNote, deleteFolder, discardIfEmpty, emptyTrash, renameFolder } from "./actions";
import { syncNow, syncStatus, type SyncState } from "./sync";
import { settings } from "./settings";
import { Editor } from "./Editor";
import { SettingsSheet } from "./SettingsSheet";
import { AuthScreen } from "./AuthScreen";
import * as I from "./icons";

/** "all" | "notes" (default folder) | "trash" | a folder id */
type Scope = string;
type View = "folders" | "list" | "note";

const isMobile = () => window.matchMedia("(max-width: 767px)").matches;

export function App() {
  const [scope, setScope] = useState<Scope>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("list");
  const [showSettings, setShowSettings] = useState(false);
  const [showAuth, setShowAuth] = useState(false);
  const account = useSyncExternalStore(settings.subscribe, settings.get);
  const syncState = useSyncExternalStore(syncStatus.subscribe, syncStatus.get);
  // First launch, or the session ended: ask to sign in (or continue without an account).
  const mustChoose = !account.token && !account.localOnly;

  const allNotes = useLiveQuery(() => db.notes.filter((n) => !n.deleted).toArray(), [], [] as LocalNote[]);
  const folders = useLiveQuery(
    () => db.folders.filter((f) => !f.deleted).sortBy("name"),
    [],
    [] as LocalFolder[],
  );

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
    return n.folderId === scope;
  };

  const visible = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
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

  // On wide screens keep a note open, like Apple Notes.
  useEffect(() => {
    if (isMobile()) return;
    // A just-created note may not be in the live query yet; don't jump away from it.
    if (selectedId && !selected) return;
    if (!selected || !inScope(selected)) setSelectedId(visible[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, selected]);

  const select = (id: string | null) => {
    if (selectedId && selectedId !== id) void discardIfEmpty(selectedId);
    setSelectedId(id);
    if (id) setView("note");
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0, notes: 0, trash: 0 };
    for (const n of allNotes) {
      if (n.trashedAt !== null) c.trash++;
      else {
        c.all++;
        const k = n.folderId ?? "notes";
        c[k] = (c[k] ?? 0) + 1;
      }
    }
    return c;
  }, [allNotes]);

  const newNote = async () => {
    const folderId = scope === "all" || scope === "notes" || scope === "trash" ? null : scope;
    if (scope === "trash") setScope("all");
    setQuery("");
    select(await createNote(folderId));
  };

  const scopeName =
    scope === "all" ? "All Notes" : scope === "notes" ? "Notes" : scope === "trash" ? "Recently Deleted" : (folders.find((f) => f.id === scope)?.name ?? "Notes");

  return (
    <div className="app" data-view={view}>
      <Sidebar
        scope={scope}
        folders={folders}
        counts={counts}
        onScope={(s) => {
          setScope(s);
          setQuery("");
          setView("list");
        }}
        onSettings={() => setShowSettings(true)}
        onSignIn={() => setShowAuth(true)}
      />

      <section className="list-pane">
        <header className="list-header">
          <button className="icon-btn mobile-only back" onClick={() => setView("folders")} aria-label="Folders">
            <I.Back /> <span>Folders</span>
          </button>
          <div className="list-title">
            <h1>{scopeName}</h1>
            <span className="muted">{visible.length} {visible.length === 1 ? "note" : "notes"}</span>
          </div>
          <div className="toolbar-group">
            {scope !== "all" && scope !== "notes" && scope !== "trash" && (
              <FolderMenu folder={folders.find((f) => f.id === scope)} onDeleted={() => setScope("all")} />
            )}
            {scope === "trash" ? (
              counts.trash > 0 && (
                <button className="text-btn danger" onClick={() => confirm("Permanently delete all notes in Recently Deleted?") && void emptyTrash()}>
                  Empty
                </button>
              )
            ) : (
              <button className="icon-btn accent" onClick={newNote} aria-label="New note" title="New note">
                <I.Compose />
              </button>
            )}
          </div>
        </header>
        <label className="search">
          <I.Search />
          <input type="search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <NoteList notes={visible} selectedId={selectedId} onSelect={select} showFolder={scope === "all"} folders={folders} />
        {scope === "trash" && <p className="list-footnote">Notes are deleted permanently after 30 days.</p>}
      </section>

      {selected ? (
        <Editor
          key={selected.id}
          note={selected}
          folders={folders}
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
          <p className="muted">{visible.length ? "Select a note" : "No notes"}</p>
        </section>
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
    </div>
  );
}

// ---------------------------------------------------------------------------

function Sidebar(props: {
  scope: Scope;
  folders: LocalFolder[];
  counts: Record<string, number>;
  onScope: (s: Scope) => void;
  onSettings: () => void;
  onSignIn: () => void;
}) {
  const { scope, folders, counts, onScope } = props;
  const item = (key: Scope, label: string, icon: React.ReactNode) => (
    <li key={key}>
      <button className={"folder-item" + (scope === key ? " selected" : "")} onClick={() => onScope(key)}>
        {icon}
        <span className="folder-name">{label}</span>
        <span className="count">{counts[key] ?? 0}</span>
      </button>
    </li>
  );
  return (
    <nav className="sidebar">
      <header className="sidebar-header">
        <h1 className="brand">Quill</h1>
        <button
          className="icon-btn"
          aria-label="New folder"
          title="New folder"
          onClick={async () => {
            const name = prompt("New folder name");
            if (name?.trim()) onScope(await createFolder(name));
          }}
        >
          <I.FolderPlus />
        </button>
      </header>
      <ul className="folder-list">
        {item("all", "All Notes", <I.FolderIcon />)}
        {item("notes", "Notes", <I.FolderIcon />)}
        {folders.map((f) => item(f.id, f.name, <I.FolderIcon />))}
        {item("trash", "Recently Deleted", <I.Trash />)}
      </ul>
      <footer className="sidebar-footer">
        <SyncPill onSignIn={props.onSignIn} />
        <button className="icon-btn" onClick={props.onSettings} aria-label="Settings" title="Settings">
          <I.Gear />
        </button>
      </footer>
    </nav>
  );
}

function FolderMenu({ folder, onDeleted }: { folder?: LocalFolder; onDeleted: () => void }) {
  if (!folder) return null;
  return (
    <select
      className="icon-select"
      aria-label="Folder actions"
      value=""
      onChange={(e) => {
        if (e.target.value === "rename") {
          const name = prompt("Rename folder", folder.name);
          if (name?.trim()) void renameFolder(folder.id, name);
        } else if (e.target.value === "delete") {
          if (confirm(`Delete "${folder.name}"? Its notes will move to Recently Deleted.`)) {
            void deleteFolder(folder.id);
            onDeleted();
          }
        }
      }}
    >
      <option value="" disabled>
        •••
      </option>
      <option value="rename">Rename Folder…</option>
      <option value="delete">Delete Folder…</option>
    </select>
  );
}

const SYNC_LABEL: Record<SyncState["kind"], string> = {
  local: "On this device",
  signedOut: "Sign in to sync",
  paused: "Offline mode",
  offline: "Offline",
  syncing: "Syncing…",
  synced: "Synced",
  error: "Sync error",
};

function SyncPill({ onSignIn }: { onSignIn: () => void }) {
  const s = useSyncExternalStore(syncStatus.subscribe, syncStatus.get);
  const pending = useLiveQuery(
    async () => (await db.notes.where("dirty").equals(1).count()) + (await db.folders.where("dirty").equals(1).count()),
    [],
    0,
  );
  // Waiting changes matter when they can't go up right now; while signed in to sync.
  const showPending = pending > 0 && (s.kind === "offline" || s.kind === "paused" || s.kind === "error" || s.kind === "signedOut");
  const waiting = `${pending} change${pending === 1 ? "" : "s"} saved on this device, waiting to sync.`;
  const status =
    s.kind === "local"
      ? "Not signed in. Notes are saved on this device only. Click to sign in."
      : s.kind === "signedOut"
        ? "Signed out. Click to sign in again."
      : s.kind === "offline"
        ? "No connection to the server. Keep working: changes are saved here and sync automatically when you're back online."
        : s.kind === "paused"
          ? "Work Offline is on. Changes are saved here."
          : s.kind === "error"
            ? `The server reported a problem (${s.message}). Changes are saved here; retrying automatically.`
            : s.kind === "synced"
              ? `Last synced ${new Date(s.at).toLocaleTimeString()}`
              : "Syncing";
  const title = showPending ? `${status} ${waiting}` : status;
  return (
    <button
      className={`sync-pill ${s.kind}`}
      title={title}
      onClick={() => (s.kind === "local" || s.kind === "signedOut" ? onSignIn() : void syncNow())}
    >
      <span className="dot" />
      {SYNC_LABEL[s.kind]}
      {showPending && <span className="pending-count">· {pending} waiting</span>}
    </button>
  );
}

// ---------------------------------------------------------------------------

const DAY = 86_400_000;
function groupOf(n: LocalNote, now: number): string {
  if (n.pinned) return "Pinned";
  const startOfToday = new Date(new Date(now).toDateString()).getTime();
  if (n.updatedAt >= startOfToday) return "Today";
  if (n.updatedAt >= startOfToday - DAY) return "Yesterday";
  if (n.updatedAt >= startOfToday - 7 * DAY) return "Previous 7 Days";
  if (n.updatedAt >= startOfToday - 30 * DAY) return "Previous 30 Days";
  const d = new Date(n.updatedAt);
  return d.getFullYear() === new Date(now).getFullYear()
    ? d.toLocaleDateString(undefined, { month: "long" })
    : String(d.getFullYear());
}

function shortDate(t: number): string {
  const d = new Date(t);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (today.getTime() - t < 7 * DAY) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { year: "2-digit", month: "numeric", day: "numeric" });
}

function NoteList(props: {
  notes: LocalNote[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  showFolder: boolean;
  folders: LocalFolder[];
}) {
  const now = Date.now();
  const groups: { name: string; notes: LocalNote[] }[] = [];
  for (const n of props.notes) {
    const g = groupOf(n, now);
    const last = groups[groups.length - 1];
    if (last?.name === g) last.notes.push(n);
    else groups.push({ name: g, notes: [n] });
  }
  const hasServer = !!settings.get().token;
  const folderName = (id: string | null) => (id ? (props.folders.find((f) => f.id === id)?.name ?? "Notes") : "Notes");

  return (
    <div className="note-list">
      {groups.map((g) => (
        <div key={g.name} className="note-group">
          <h2 className="group-title">{g.name}</h2>
          <ul>
            {g.notes.map((n) => (
              <li key={n.id}>
                <button className={"note-item" + (n.id === props.selectedId ? " selected" : "")} onClick={() => props.onSelect(n.id)}>
                  <span className="note-title">
                    {n.pinned && <I.Pin className="pin-mark" width={14} height={14} />}
                    {noteTitle(n.body)}
                  </span>
                  <span className="note-meta">
                    <span className="note-time">{shortDate(n.updatedAt)}</span>
                    <span className="note-snippet">{noteSnippet(n.body) || "No additional text"}</span>
                  </span>
                  {props.showFolder && (
                    <span className="note-folder">
                      <I.FolderIcon width={13} height={13} /> {folderName(n.folderId)}
                    </span>
                  )}
                  {n.dirty === 1 && hasServer && <span className="unsynced" title="Not yet synced" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
