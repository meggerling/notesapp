import { PRIORITIES, folderInk, noteSnippet, noteStats, noteTitle, type Assistant, type NoteStats } from "@quill/shared";
import { ownerName, sharedByMe, sharedWithMe, type LocalFolder, type LocalNote } from "./db";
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

export const BADGE: Record<Assistant, string> = { claude: "Claude", chatgpt: "ChatGPT", assistant: "Assistant" };

const DAY = 86_400_000;
function groupOf(n: LocalNote, now: number): string {
  const startOfToday = new Date(new Date(now).toDateString()).getTime();
  if (n.updatedAt >= startOfToday) return "Today";
  if (n.updatedAt >= startOfToday - DAY) return "Yesterday";
  if (n.updatedAt >= startOfToday - 7 * DAY) return "This week";
  if (n.updatedAt >= startOfToday - 30 * DAY) return "Earlier this month";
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

interface ListProps {
  notes: LocalNote[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  showFolder: boolean;
  folders: LocalFolder[];
  seen: Record<string, number>;
}

export function NoteList(props: ListProps) {
  const now = Date.now();
  const pinned = props.notes.filter((n) => n.pinned);
  const groups: { name: string; notes: LocalNote[] }[] = [];
  for (const n of props.notes) {
    if (n.pinned) continue;
    const g = groupOf(n, now);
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
                <NoteCard {...props} n={n} />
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
                <NoteRow {...props} n={n} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function NoteRow({ n, ...props }: ListProps & { n: LocalNote }) {
  const unread = isUnread(n, props.seen);
  return (
    <button
      className={"note-item" + (n.id === props.selectedId ? " selected" : "")}
      aria-current={n.id === props.selectedId ? "true" : undefined}
      onClick={() => props.onSelect(n.id)}
    >
      {unread && <i className="unread-dot" title="Changed by an assistant since you last opened it" />}
      <span className="note-title">{noteTitle(n.body)}</span>
      <span className="note-meta">
        <span className="note-time">{shortDate(n.updatedAt)}</span>
        <span className="note-snippet">{snippet(n.body) || "Just a title, so far"}</span>
      </span>
      <Facts n={n} showFolder={props.showFolder} folders={props.folders} />
      {n.dirty === 1 && !!settings.get().token && <span className="unsynced" title="Not yet synced" />}
    </button>
  );
}

function NoteCard({ n, ...props }: ListProps & { n: LocalNote }) {
  const unread = isUnread(n, props.seen);
  return (
    <button
      className={"note-card" + (n.id === props.selectedId ? " selected" : "")}
      aria-current={n.id === props.selectedId ? "true" : undefined}
      onClick={() => props.onSelect(n.id)}
    >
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
  if (sharedWithMe(n) || sharedByMe(n)) {
    const label = sharedWithMe(n) ? ownerName(n) : "Shared";
    parts.push(
      <span
        key="shared"
        className="shared-badge"
        title={sharedWithMe(n) ? `Shared with you by ${ownerName(n)}` : `Shared with ${(n.members?.length ?? 1) - 1} more`}
      >
        <I.People width={12} height={12} />
        {label}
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

function Ring({ p }: { p: number }) {
  return (
    <svg className={"ring" + (p >= 1 ? " done" : "")} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <circle className="rf" cx="8" cy="8" r="6" pathLength={100} strokeDasharray={`${Math.round(p * 100)} 100`} transform="rotate(-90 8 8)" />
    </svg>
  );
}
