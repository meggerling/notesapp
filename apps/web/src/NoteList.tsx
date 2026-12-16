import { useRef, useState, type ReactNode } from "react";
import { PRIORITIES, folderInk, noteSnippet, noteStats, noteTitle, type Assistant, type NoteStats } from "@quill/shared";
import type { LocalFolder, LocalNote } from "./db";
import { isUnread } from "./seen";
import { settings } from "./settings";
import { focusPane, nextRow } from "./panes";
import { ContextMenu } from "./ui";
import type { ViewPrefs } from "./viewPrefs";
import { haptic } from "./haptics";
import { byTouch } from "./motion";
import { useRowMotion } from "./rowMotion";
import { RowActions, useRowSwipe, type SwipeAction } from "./rowSwipe";
import * as I from "./icons";

const statsCache = new Map<string, { body: string; stats: NoteStats }>();

/** noteStats, remembered per note until its body changes. */
export function statsOf(n: Pick<LocalNote, "id" | "body">): NoteStats {
  const hit = statsCache.get(n.id);
  if (hit && hit.body === n.body) return hit.stats;
  const stats = noteStats(n.body);
  statsCache.set(n.id, { body: n.body, stats });
  return stats;
}

export const openFlags = (s: NoteStats) => s.flags.red + s.flags.yellow + s.flags.green;

/** The preview line. Flags show as tabs in the row, so their emoji are left out here. */
const snippet = (body: string, max?: number) => noteSnippet(body, max).replace(/[\u{1F534}\u{1F7E1}\u{1F7E2}]\s?/gu, "");

export const BADGE: Record<Assistant, string> = { claude: "Claude", chatgpt: "ChatGPT", assistant: "Assistant" };

const DAY = 86_400_000;
function groupOf(t: number, now: number): string {
  const startOfToday = new Date(new Date(now).toDateString()).getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfToday - DAY) return "Yesterday";
  if (t >= startOfToday - 7 * DAY) return "This week";
  if (t >= startOfToday - 30 * DAY) return "Earlier this month";
  const d = new Date(t);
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

/** How a click or key changes the selection: just this note, add or remove it, or everything from the last one to it. */
export type PickMode = "only" | "toggle" | "range" | "cursor";

interface ListProps {
  /** In display order: pinned first, then sorted as the view says. */
  notes: LocalNote[];
  label: string;
  /** The note open in the editor. */
  openId: string | null;
  /** The selected notes, when there are several. */
  picked: Set<string>;
  view: ViewPrefs;
  showFolder: boolean;
  folders: LocalFolder[];
  seen: Record<string, number>;
  /** A click (with ⌘ or ⇧) or an arrow key (with ⇧) on a note. */
  onPick: (id: string, mode: PickMode) => void;
  /** Return: start editing the note. */
  onEnter: (id: string) => void;
  onSelectAll: () => void;
  onClearPicked: () => void;
  /** Right-click or long-press on a note: select it (unless it's one of the selection). */
  onContext: (id: string) => void;
  /** The note a long-press menu is open for (on a phone, where that doesn't open it). */
  menuFor: string | null;
  onMenuClose: () => void;
  menu: ReactNode;
  /** What's listed (folder, search), so a different list doesn't animate from the last one. */
  listKey: string;
  /** Rows can be swiped for Pin, Move and Delete (touch screens, not in the Trash). */
  swipe: boolean;
  onSwipeAction: (id: string, action: SwipeAction) => void;
}

interface RowProps extends ListProps {
  n: LocalNote;
  tabStop: boolean;
}

/** A row's list item, with the swipe buttons under it while it's swiped. */
function RowShell({ n, swiped, onChoose, children }: { n: LocalNote; swiped: "lead" | "trail" | null; onChoose: (a: SwipeAction) => void; children: ReactNode }) {
  return (
    <li role="none" className={swiped ? "swiping" : undefined}>
      {swiped && <RowActions side={swiped} pinned={n.pinned} onChoose={onChoose} />}
      {children}
    </li>
  );
}

export function NoteList(props: ListProps) {
  const now = Date.now();
  const ref = useRef<HTMLDivElement>(null);
  const { notes, view } = props;
  // The row that keeps the list's one tab stop: the last one focused, else the open note, else the first.
  const [cursor, setCursor] = useState<string | null>(null);
  const has = (id: string | null) => !!id && notes.some((n) => n.id === id);
  const stop = has(cursor) ? cursor : has(props.openId) ? props.openId : (notes[0]?.id ?? null);

  useRowMotion(ref, notes.map((n) => n.id).join(" "), props.listKey);
  const { swiped, choose } = useRowSwipe(ref, props.swipe, props.onSwipeAction);

  const pinned = notes.filter((n) => n.pinned);
  const rest = notes.filter((n) => !n.pinned);
  const dateOf = (n: LocalNote) => (view.sort === "created" ? n.createdAt : n.updatedAt);
  const groups: { name: string; notes: LocalNote[] }[] = [];
  if (view.groupByDate && view.sort !== "title") {
    for (const n of rest) {
      const g = groupOf(dateOf(n), now);
      const last = groups[groups.length - 1];
      if (last?.name === g) last.notes.push(n);
      else groups.push({ name: g, notes: [n] });
    }
  } else if (rest.length) {
    // One section; it needs a heading only to set it apart from the pinned notes.
    groups.push({ name: pinned.length ? "Notes" : "", notes: rest });
  }

  // Type to jump to a title (Things' type travel), when letters aren't shortcuts.
  const typed = useRef({ text: "", at: 0 });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.altKey) return;
    const mod = e.metaKey || e.ctrlKey;
    const rows = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const current = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="option"]') ?? null;
    const id = current?.dataset.noteId;
    const letters = settings.get().singleKeys;
    const key = !letters && (e.key === "j" || e.key === "k") ? "" : e.key;

    const next = mod ? null : nextRow(rows, current, key);
    if (next) {
      e.preventDefault();
      next.focus();
      next.scrollIntoView({ block: "nearest" });
      props.onPick(next.dataset.noteId!, e.shiftKey ? "range" : "cursor");
    } else if (key === "Enter" && id && !mod) {
      e.preventDefault();
      props.onEnter(id);
    } else if (key === "ArrowLeft" && !mod) {
      e.preventDefault();
      focusPane("sidebar");
    } else if (key === "ArrowRight" && !mod && props.picked.size === 0) {
      e.preventDefault();
      focusPane("editor");
    } else if (mod && !e.shiftKey && key.toLowerCase() === "a") {
      e.preventDefault();
      props.onSelectAll();
    } else if (key === "Escape" && props.picked.size) {
      e.preventDefault();
      props.onClearPicked();
    } else if (letters && key === "x" && id && !mod && !e.shiftKey) {
      e.preventDefault();
      props.onPick(id, "toggle");
    } else if (!letters && !mod && key.length === 1 && /\S/.test(key)) {
      // Type travel: the next title that starts with what's been typed in the last moment.
      const t = typed.current;
      t.text = (e.timeStamp - t.at < 800 ? t.text : "") + key.toLowerCase();
      t.at = e.timeStamp;
      const from = current ? rows.indexOf(current) : -1;
      const order = [...rows.slice(from + (t.text.length > 1 ? 0 : 1)), ...rows.slice(0, from + 1)];
      const hit = order.find((r) => (r.dataset.title ?? "").toLowerCase().startsWith(t.text));
      if (hit) {
        e.preventDefault();
        hit.focus();
        hit.scrollIntoView({ block: "nearest" });
        props.onPick(hit.dataset.noteId!, "cursor");
      }
    }
  };

  const rowProps = (n: LocalNote): RowProps => ({ ...props, n, tabStop: n.id === stop });
  const list = (
    <div
      ref={ref}
      className="note-list"
      role="listbox"
      aria-label={props.label}
      aria-multiselectable="true"
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
        if (row?.dataset.noteId) setCursor(row.dataset.noteId);
      }}
    >
      {pinned.length > 0 && (
        <section className="note-group" role="group" aria-labelledby="group-pinned">
          <h2 className="group-title" id="group-pinned">
            <I.Pin width={13} height={13} /> Pinned
          </h2>
          <ul className="shelf" role="none">
            {pinned.map((n) => (
              <li key={n.id} role="none">
                <NoteCard {...rowProps(n)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {groups.map((g, i) => (
        <section key={g.name || "notes"} className="note-group" role="group" aria-labelledby={g.name ? `group-${i}` : undefined} aria-label={g.name ? undefined : "Notes"}>
          {g.name && (
            <h2 className="group-title" id={`group-${i}`}>
              {g.name}
            </h2>
          )}
          <ul role="none">
            {g.notes.map((n) => (
              <RowShell key={n.id} n={n} swiped={swiped?.id === n.id ? swiped.side : null} onChoose={(a) => choose(n.id, a)}>
                <NoteRow {...rowProps(n)} time={dateOf(n)} />
              </RowShell>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );

  return (
    <ContextMenu
      trigger={list}
      label="Note"
      width={248}
      onClose={props.onMenuClose}
      itemAt={(target) => target.closest<HTMLElement>('[role="option"]')?.dataset.noteId ?? null}
      onOpen={(id) => {
        props.onContext(id);
        if (byTouch()) haptic.lift();
      }}
      menu={props.menu}
    />
  );
}

/** The row's attributes: an option in the list, picked on click (⌘-click adds, ⇧-click extends). */
function optionProps(props: RowProps) {
  const { n } = props;
  const picked = props.picked.size ? props.picked.has(n.id) : n.id === props.openId;
  return {
    role: "option",
    "aria-selected": picked,
    tabIndex: props.tabStop ? 0 : -1,
    "data-note-id": n.id,
    "data-title": noteTitle(n.body),
    // Keep ⇧-click from selecting text.
    onMouseDown: (e: React.MouseEvent) => e.shiftKey && e.preventDefault(),
    onClick: (e: React.MouseEvent) => props.onPick(n.id, e.metaKey || e.ctrlKey ? "toggle" : e.shiftKey ? "range" : "only"),
    picked,
  };
}

function NoteRow({ n, time, ...props }: RowProps & { time: number }) {
  const unread = isUnread(n, props.seen);
  const { picked, ...option } = optionProps({ n, ...props });
  const open = n.id === props.openId && !props.picked.size;
  return (
    <button className={"note-item" + (open ? " selected" : picked ? " picked" : "") + (props.menuFor === n.id ? " pressed" : "")} {...option}>
      {unread && <i className="unread-dot" title="Changed by an assistant since you last opened it" />}
      <span className="note-title">{noteTitle(n.body)}</span>
      <span className="note-meta">
        <span className="note-time">{shortDate(time)}</span>
        <span className="note-snippet">{snippet(n.body) || "Just a title, so far"}</span>
      </span>
      <Facts n={n} showFolder={props.showFolder} folders={props.folders} />
      {n.dirty === 1 && !!settings.get().token && <span className="unsynced" title="Not yet synced" />}
    </button>
  );
}

function NoteCard({ n, ...props }: RowProps) {
  const unread = isUnread(n, props.seen);
  const { picked, ...option } = optionProps({ n, ...props });
  const open = n.id === props.openId && !props.picked.size;
  return (
    <button className={"note-card" + (open ? " selected" : picked ? " picked" : "") + (props.menuFor === n.id ? " pressed" : "")} {...option}>
      {unread && <i className="unread-dot" title="Changed by an assistant since you last opened it" />}
      <span className="note-title">{noteTitle(n.body)}</span>
      <span className="card-snippet">{snippet(n.body, 120) || "Just a title, so far"}</span>
      <Facts n={n} showFolder={props.showFolder} folders={props.folders} compact />
    </button>
  );
}

/** The row's footer: folder, checklist progress, open flags and who wrote it. */
function Facts({ n, showFolder, folders, compact }: { n: LocalNote; showFolder: boolean; folders: LocalFolder[]; compact?: boolean }) {
  const s = statsOf(n);
  const folder = n.folderId ? folders.find((f) => f.id === n.folderId) : undefined;
  const tabs = PRIORITIES.flatMap((p) => Array.from({ length: s.flags[p] }, () => p)).slice(0, 6);
  const flagText = PRIORITIES.filter((p) => s.flags[p])
    .map((p) => `${s.flags[p]} ${p}`)
    .join(", ");
  const parts = [];
  // Only notes in a folder say which; Unfiled on every loose note would be noise.
  if (showFolder && folder) {
    parts.push(
      <span key="folder" className="fact-folder">
        <i className="dot" data-ink={folderInk(folder)} />
        {folder.name}
      </span>,
    );
  }
  if (s.tasks) {
    parts.push(
      <span key="tasks" title={`${s.done} of ${s.tasks} checked`}>
        <Ring p={s.done / s.tasks} />
        {compact ? `${s.done}/${s.tasks}` : `${s.done} of ${s.tasks}`}
      </span>,
    );
  }
  if (tabs.length) {
    parts.push(
      <span key="flags" className="ftabs" role="img" aria-label={`Flagged: ${flagText}`} title={`Flagged: ${flagText}`}>
        {tabs.map((p, i) => (
          <i key={i} data-flag={p} />
        ))}
      </span>,
    );
  }
  if (n.editedBy) {
    parts.push(
      <span key="ai" className="ai-badge" title={`Last changed by ${BADGE[n.editedBy]}`}>
        <I.Spark width={12} height={12} />
        {BADGE[n.editedBy]}
      </span>,
    );
  }
  return parts.length ? <span className="note-facts">{parts}</span> : null;
}

export function Ring({ p }: { p: number }) {
  return (
    <svg className={"ring" + (p >= 1 ? " done" : "")} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <circle className="rf" cx="8" cy="8" r="6" pathLength={100} strokeDasharray={`${Math.round(p * 100)} 100`} transform="rotate(-90 8 8)" />
    </svg>
  );
}
