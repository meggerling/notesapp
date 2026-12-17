import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { PRIORITIES, folderInk, noteSnippet, noteStats, noteTitle, type Assistant, type NoteStats } from "@quill/shared";
import type { LocalFolder, LocalNote } from "./db";
import { isUnread } from "./seen";
import { settings } from "./settings";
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

interface RowText {
  body: string;
  title: string;
  snippet: string;
  card: string;
}
const textCache = new Map<string, RowText>();

/** A row's title and preview lines, remembered per note until its body changes (each reads all of its HTML). */
function textOf(id: string, body: string): RowText {
  const hit = textCache.get(id);
  if (hit && hit.body === body) return hit;
  const t = { body, title: noteTitle(body), snippet: snippet(body), card: snippet(body, 120) };
  textCache.set(id, t);
  return t;
}

export const BADGE: Record<Assistant, string> = { claude: "Claude", chatgpt: "ChatGPT", assistant: "Assistant" };

// toLocale*String builds a new formatter on every call, which adds up over hundreds of rows.
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const shortFmt = new Intl.DateTimeFormat(undefined, { year: "2-digit", month: "numeric", day: "numeric" });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: "long" });

const DAY = 86_400_000;
function groupOf(t: number, startOfToday: number, year: number): string {
  if (t >= startOfToday) return "Today";
  if (t >= startOfToday - DAY) return "Yesterday";
  if (t >= startOfToday - 7 * DAY) return "This week";
  if (t >= startOfToday - 30 * DAY) return "Earlier this month";
  const d = new Date(t);
  return d.getFullYear() === year ? monthFmt.format(d) : String(d.getFullYear());
}

function shortDate(t: number, now: number, startOfToday: number, startOfTomorrow: number): string {
  if (t >= startOfToday && t < startOfTomorrow) return timeFmt.format(t);
  if (now - t < 7 * DAY) return weekdayFmt.format(t);
  return shortFmt.format(t);
}

interface ListProps {
  notes: LocalNote[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  showFolder: boolean;
  folders: LocalFolder[];
  seen: Record<string, number>;
}

/**
 * Rows only re-render when something they show changes: the app re-renders on every sync and
 * every save, and redrawing hundreds of rows each time made scrolling stutter.
 */
export const NoteList = memo(function NoteList(props: ListProps) {
  const startOfToday = useToday();
  const now = Date.now();
  const today = new Date(startOfToday);
  const startOfTomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
  const year = today.getFullYear();
  const showUnsynced = useSyncExternalStore(settings.subscribe, () => !!settings.get().token);
  const folderById = new Map(props.folders.map((f) => [f.id, f]));
  const rowProps = (n: LocalNote): RowProps => ({
    id: n.id,
    body: n.body,
    time: shortDate(n.updatedAt, now, startOfToday, startOfTomorrow),
    selected: n.id === props.selectedId,
    unread: isUnread(n, props.seen),
    unsynced: n.dirty === 1 && showUnsynced,
    editedBy: n.editedBy ?? null,
    folder: props.showFolder && n.folderId ? folderById.get(n.folderId) : undefined,
    onSelect: props.onSelect,
  });

  const pinned = props.notes.filter((n) => n.pinned);
  const groups: { name: string; notes: LocalNote[] }[] = [];
  for (const n of props.notes) {
    if (n.pinned) continue;
    const g = groupOf(n.updatedAt, startOfToday, year);
    const last = groups[groups.length - 1];
    if (last?.name === g) last.notes.push(n);
    else groups.push({ name: g, notes: [n] });
  }

  return (
    <div className="note-list">
      {pinned.length > 0 && (
        <section className="note-group">
          <h2 className="group-title">
            <I.Pin width={13} height={13} /> Pinned
          </h2>
          <ul className="shelf">
            {pinned.map((n) => (
              <li key={n.id}>
                <NoteCard {...rowProps(n)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {groups.map((g) => (
        <section key={g.name} className="note-group">
          <h2 className="group-title">{g.name}</h2>
          <ul>
            {g.notes.map((n) => (
              <li key={n.id}>
                <NoteRow {...rowProps(n)} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
});

/**
 * Midnight today. Changes when the day does, so "Today" and "Yesterday" move on in a list that stays
 * open (the list only re-renders when its notes change).
 */
function useToday(): number {
  const startOf = () => new Date(new Date().toDateString()).getTime();
  const [today, setToday] = useState(startOf);
  useEffect(() => {
    const check = () => setToday(startOf());
    const t = setTimeout(check, new Date(today).setDate(new Date(today).getDate() + 1) - Date.now() + 1000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(t);
      document.removeEventListener("visibilitychange", check);
    };
  }, [today]);
  return today;
}

/** Plain values (and stable references), so memo can tell when a row is unchanged. */
interface RowProps {
  id: string;
  body: string;
  time: string;
  selected: boolean;
  unread: boolean;
  unsynced: boolean;
  editedBy: Assistant | null;
  folder: LocalFolder | undefined;
  onSelect: (id: string) => void;
}

const NoteRow = memo(function NoteRow(p: RowProps) {
  const text = textOf(p.id, p.body);
  return (
    <button
      className={"note-item" + (p.selected ? " selected" : "")}
      aria-current={p.selected ? "true" : undefined}
      onClick={() => p.onSelect(p.id)}
    >
      {p.unread && <i className="unread-dot" title="Changed by an assistant since you last opened it" />}
      <span className="note-title">{text.title}</span>
      <span className="note-meta">
        <span className="note-time">{p.time}</span>
        <span className="note-snippet">{text.snippet || "Just a title, so far"}</span>
      </span>
      <Facts {...p} />
      {p.unsynced && <span className="unsynced" title="Not yet synced" />}
    </button>
  );
});

const NoteCard = memo(function NoteCard(p: RowProps) {
  const text = textOf(p.id, p.body);
  return (
    <button
      className={"note-card" + (p.selected ? " selected" : "")}
      aria-current={p.selected ? "true" : undefined}
      onClick={() => p.onSelect(p.id)}
    >
      {p.unread && <i className="unread-dot" title="Changed by an assistant since you last opened it" />}
      <span className="note-title">{text.title}</span>
      <span className="card-snippet">{text.card || "Just a title, so far"}</span>
      <Facts {...p} compact />
    </button>
  );
});

/** The row's footer: folder, checklist progress, open flags and who wrote it. */
function Facts({ id, body, folder, editedBy, compact }: RowProps & { compact?: boolean }) {
  const s = statsOf({ id, body });
  const tabs = PRIORITIES.flatMap((p) => Array.from({ length: s.flags[p] }, () => p)).slice(0, 6);
  const flagText = PRIORITIES.filter((p) => s.flags[p])
    .map((p) => `${s.flags[p]} ${p}`)
    .join(", ");
  const parts = [];
  // Only notes in a folder say which (and only where folders are shown); Unfiled on every loose note would be noise.
  if (folder) {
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
  if (editedBy) {
    parts.push(
      <span key="ai" className="ai-badge" title={`Last changed by ${BADGE[editedBy]}`}>
        <I.Spark width={12} height={12} />
        {BADGE[editedBy]}
      </span>,
    );
  }
  return parts.length ? <span className="note-facts">{parts}</span> : null;
}

function Ring({ p }: { p: number }) {
  return (
    <svg className={"ring" + (p >= 1 ? " done" : "")} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <circle className="rf" cx="8" cy="8" r="6" pathLength={100} strokeDasharray={`${Math.round(p * 100)} 100`} transform="rotate(-90 8 8)" />
    </svg>
  );
}
