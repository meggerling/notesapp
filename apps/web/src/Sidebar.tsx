import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { folderInk } from "@quill/shared";
import { db, type LocalFolder } from "./db";
import { createFolder } from "./actions";
import { syncNow, syncStatus, type SyncState } from "./sync";
import * as I from "./icons";
import { ContextMenu, Tip } from "./ui";
import { focusPane, isMobile, nextRow } from "./panes";
import { keysOf, run } from "./commands";

export type Scope = string;

export interface Counts {
  all: number;
  notes: number;
  trash: number;
  flagged: number;
  assistants: number;
  unread: number;
  folders: Record<string, number>;
}

export function Sidebar(props: {
  scope: Scope;
  folders: LocalFolder[];
  counts: Counts;
  showAssistants: boolean;
  onScope: (s: Scope) => void;
  onSettings: () => void;
  onSignIn: () => void;
  /** Return on a folder: rename it (Finder). */
  onRename: () => void;
  /** Naming a new folder (the New Folder command starts it). */
  naming: boolean;
  onNaming: (naming: boolean) => void;
  /** Right-click on a folder: open it and show its menu. */
  onFolderMenu: (id: string) => void;
  folderMenu: ReactNode;
}) {
  const { scope, folders, counts, onScope, naming, onNaming: setNaming } = props;
  const treeRef = useRef<HTMLUListElement>(null);

  const item = (key: Scope, label: string, glyph: ReactNode, count: ReactNode, isFolder = false) => (
    <li key={key} role="none">
      <button
        className={"folder-item" + (scope === key ? " selected" : "")}
        role="treeitem"
        aria-selected={scope === key}
        tabIndex={scope === key ? 0 : -1}
        data-scope={key}
        data-folder={isFolder || undefined}
        data-command="go.scope"
        onClick={() => onScope(key)}
      >
        <span className="glyph-slot">{glyph}</span>
        <span className="folder-name">{label}</span>
        {count}
      </button>
    </li>
  );
  const count = (n: number) => <span className="count">{n}</span>;

  // Arrow keys move through the views and show each one (Apple Notes); → or Return goes to its notes.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !(e.target as Element).matches('[role="treeitem"]')) return;
    const rows = Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
    const key = e.key === "j" || e.key === "k" ? "" : e.key;
    const next = nextRow(rows, document.activeElement, key);
    if (next) {
      e.preventDefault();
      next.focus();
      // On a phone the list replaces the sidebar, so moving doesn't open each one.
      if (!isMobile()) onScope(next.dataset.scope!);
    } else if (e.key === "ArrowRight" || (e.key === "Enter" && isMobile() === false)) {
      e.preventDefault();
      if (e.key === "Enter" && (e.target as HTMLElement).dataset.folder) {
        props.onRename();
        return;
      }
      focusPane("list");
    }
  };

  const tree = (
    <ul className="folder-list" role="tree" aria-label="Folders" ref={treeRef} onKeyDown={onKeyDown}>
      {item("all", "Everything", <I.Pages width={18} height={18} />, count(counts.all))}
      {item("flagged", "Flagged", <I.Flag width={18} height={18} />, count(counts.flagged))}
      {props.showAssistants &&
        item(
          "assistants",
          "From assistants",
          <I.Spark width={18} height={18} />,
          counts.unread ? (
            <span className="count unread" title={`${counts.unread} unread`}>
              {counts.unread}
            </span>
          ) : (
            count(counts.assistants)
          ),
        )}
      <li className="folder-caption" aria-hidden="true">
        Folders
      </li>
      {item("notes", "Unfiled", <i className="dot hollow" />, count(counts.notes))}
      {folders.map((f) => item(f.id, f.name, <i className="dot" data-ink={folderInk(f)} />, count(counts.folders[f.id] ?? 0), true))}
      {naming && (
        <li role="none">
          <NewFolderField
            onDone={async (name) => {
              setNaming(false);
              if (name) onScope(await createFolder(name));
            }}
          />
        </li>
      )}
      <li className="folder-gap" aria-hidden="true" />
      {item("trash", "Trash", <I.Trash width={18} height={18} />, count(counts.trash))}
    </ul>
  );

  return (
    <nav className="sidebar" aria-label="Folders">
      <header className="sidebar-header">
        <h1 className="brand">
          <I.NibMark className="brand-mark" width={26} height={26} />
          Quill
        </h1>
        <Tip label="New Folder" keys={keysOf("folder.new")}>
          <button className="icon-btn" aria-label="New folder" data-command="folder.new" onClick={() => setNaming(true)}>
            <I.FolderPlus />
          </button>
        </Tip>
      </header>
      <ContextMenu
        trigger={tree}
        label="Folder"
        width={248}
        itemAt={(target) => target.closest<HTMLElement>("[data-folder]")?.dataset.scope ?? null}
        onOpen={props.onFolderMenu}
        menu={props.folderMenu}
      />
      <footer className="sidebar-footer">
        <SyncDrop onSignIn={props.onSignIn} />
        <span className="toolbar-group">
          <Tip label="Settings" keys={keysOf("app.settings")}>
            <button className="icon-btn" onClick={props.onSettings} aria-label="Settings" data-command="app.settings">
              <I.Gear />
            </button>
          </Tip>
          {/* On a phone, a new note from the folders too, in reach of a thumb (Apple Notes). */}
          <button className="compose-btn mobile-only" onClick={() => run("note.new")} aria-label="New note" data-command="note.new">
            <I.Compose />
          </button>
        </span>
      </footer>
    </nav>
  );
}

/** Names a new folder in place, where it will appear. Return creates it; Escape cancels. */
function NewFolderField({ onDone }: { onDone: (name: string) => void }) {
  const [name, setName] = useState("");
  const done = useRef(false);
  const finish = (value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value.trim());
  };
  return (
    <label className="folder-item naming">
      <span className="glyph-slot">
        <i className="dot" data-ink="ultramarine" />
      </span>
      <input
        autoFocus
        aria-label="New folder name"
        placeholder="Folder name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(name);
          if (e.key === "Escape") finish("");
        }}
        onBlur={() => finish(name)}
      />
    </label>
  );
}

const SYNC_LABEL: Record<SyncState["kind"], string> = {
  local: "On this device",
  signedOut: "Sign in to sync",
  paused: "Working offline",
  offline: "Offline",
  syncing: "Syncing…",
  synced: "Synced",
  error: "Sync error",
};

/** Sync status as an ink drop: full when synced, filling while syncing, hollow when it can't sync. */
function SyncDrop({ onSignIn }: { onSignIn: () => void }) {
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
  const fill = s.kind === "synced" ? "full" : s.kind === "syncing" ? "filling" : "hollow";
  return (
    <button
      className={`sync-pill ${s.kind}`}
      title={showPending ? `${status} ${waiting}` : status}
      data-command={s.kind === "local" || s.kind === "signedOut" ? "app.signIn" : "sync.now"}
      onClick={() => (s.kind === "local" || s.kind === "signedOut" ? onSignIn() : void syncNow())}
    >
      <Drop fill={fill} />
      {SYNC_LABEL[s.kind]}
      {showPending && <span className="pending-count">· {pending} waiting</span>}
    </button>
  );
}

const DROP = "M12 3.5c3.4 4 5.8 7.3 5.8 10.2a5.8 5.8 0 0 1-11.6 0c0-2.9 2.4-6.2 5.8-10.2Z";

function Drop({ fill }: { fill: "full" | "filling" | "hollow" }) {
  const clip = "drop" + useId().replace(/[^\w-]/g, "");
  return (
    <svg className={`drop ${fill}`} width={16} height={16} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <clipPath id={clip}>
          <path d={DROP} />
        </clipPath>
      </defs>
      {fill !== "hollow" && (
        <g clipPath={`url(#${clip})`}>
          <rect className="drop-fill" width="24" height="24" fill="currentColor" />
        </g>
      )}
      <path d={DROP} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}
