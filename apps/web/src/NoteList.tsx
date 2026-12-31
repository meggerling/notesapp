import { useRef, useState, type ReactNode } from "react";
import { PRIORITIES, PRIORITY_EMOJI, dueLabel, flagName, dueLongLabel, folderInk, noteSnippet, noteTitle, type Assistant } from "@quill/shared";
import { ownerName, sharedByMe, sharedWithMe, type LocalField, type LocalFolder, type LocalNote } from "./db";
import { Pill } from "./FieldsBar";
import { isUnread } from "./seen";
import { flagVars, listRulesOf, settings } from "./settings";
import { focusPane, nextRow } from "./panes";
import { ContextMenu } from "./ui";
import type { ViewPrefs } from "./viewPrefs";
import { haptic } from "./haptics";
import { byTouch } from "./motion";
import { useRowMotion } from "./rowMotion";
import { RowActions, useRowSwipe, type SwipeAction } from "./rowSwipe";
import * as I from "./icons";
import { canDrag, endDrag, startDrag } from "./dnd";
import { run } from "./commands";
import { matchRanges, snippetAround } from "./search";
import { noteMenuEntries, popupMenu } from "./desktopMenu";
import { NotePreview } from "./notePreview";

import { openFlags, statsOf } from "./stats";

export { openFlags, statsOf };

/** The preview line. Flags show as tabs in the row, so their emoji are left out here. */
const FLAG_EMOJI = new RegExp(`(?:${PRIORITIES.map((p) => PRIORITY_EMOJI[p]).join("|")})\\s?`, "gu");
const snippet = (body: string, max?: number) => noteSnippet(body, max).replace(FLAG_EMOJI, "");

interface RowText {
  body: string;
  title: string;
  snippet: string;
  card: string;
  /** A longer preview, for showing a search's words in context (made when first needed). */
  long?: string;
}
const textCache = new Map<string, RowText>();

/** A row's title and preview lines, remembered per note until its body changes (each reads all of its HTML). */
function textOf(n: { id: string; body: string }): RowText {
  const hit = textCache.get(n.id);
  if (hit && hit.body === n.body) return hit;
  const t: RowText = { body: n.body, title: noteTitle(n.body), snippet: snippet(n.body), card: snippet(n.body, 120) };
  textCache.set(n.id, t);
  return t;
}
const longSnippet = (n: { id: string; body: string }) => {
  const t = textOf(n);
  return (t.long ??= snippet(n.body, 2000));
};

export const BADGE: Record<Assistant, string> = { claude: "Claude", chatgpt: "ChatGPT", assistant: "Assistant" };

// toLocale*String builds a new formatter on every call, which adds up over hundreds of rows.
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const shortFmt = new Intl.DateTimeFormat(undefined, { year: "2-digit", month: "numeric", day: "numeric" });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: "long" });

const DAY = 86_400_000;
function groupOf(t: number, now: number): string {
  const startOfToday = new Date(new Date(now).toDateString()).getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfToday - DAY) return "Yesterday";
  if (t >= startOfToday - 7 * DAY) return "This week";
  if (t >= startOfToday - 30 * DAY) return "Earlier this month";
  const d = new Date(t);
  return d.getFullYear() === new Date(now).getFullYear() ? monthFmt.format(d) : String(d.getFullYear());
}

function shortDate(t: number): string {
  const now = Date.now();
  if (new Date(t).toDateString() === new Date(now).toDateString()) return timeFmt.format(t);
  if (now - t < 7 * DAY) return weekdayFmt.format(t);
  return shortFmt.format(t);
}

/** How a click or key changes the selection: just this note, add or remove it, or everything from the last one to it. */
export type PickMode = "only" | "toggle" | "range" | "cursor";

interface ListProps {
  /** In display order: pinned first, then sorted as the view says. */
  notes: LocalNote[];
  /** Searched-for words, highlighted in titles and previews. */
  terms: string[];
  label: string;
  /** The note open in the editor. */
  openId: string | null;
  /** The selected notes, when there are several. */
  picked: Set<string>;
  view: ViewPrefs;
  showFolder: boolean;
  folders: LocalFolder[];
  /** Fields, for the values a row shows. */
  fields?: LocalField[];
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

    // In the gallery the arrows move across the grid; ← from the first card in a row goes to the sidebar.
    if (view.gallery && !mod && current && /^Arrow/.test(key)) {
      const to = gridNeighbor(rows, current, key);
      e.preventDefault();
      if (to) {
        to.focus();
        to.scrollIntoView({ block: "nearest" });
        props.onPick(to.dataset.noteId!, e.shiftKey ? "range" : "cursor");
      } else if (key === "ArrowLeft") focusPane("sidebar");
      return;
    }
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
      className={"note-list" + (view.gallery ? " gallery-list" : view.compact ? " compact" : "")}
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
            {/* Folds the shelf away to this heading (View ▸ Collapse Pinned Notes). */}
            <button
              className="group-toggle"
              aria-expanded={!view.pinnedCollapsed}
              data-command="view.pinned"
              tabIndex={-1}
              onClick={() => run("view.pinned")}
            >
              <I.Chevron width={12} height={12} className="group-chevron" />
              <I.Pin width={13} height={13} /> Pinned
              {view.pinnedCollapsed && <span className="group-count">{pinned.length}</span>}
            </button>
          </h2>
          {!view.pinnedCollapsed &&
            (view.gallery ? (
              <ul className="gallery" role="none">
                {pinned.map((n) => (
                  <li key={n.id} role="none">
                    <GalleryCard {...rowProps(n)} time={dateOf(n)} />
                  </li>
                ))}
              </ul>
            ) : view.compact ? (
              <ul role="none">
                {pinned.map((n) => (
                  <RowShell key={n.id} n={n} swiped={swiped?.id === n.id ? swiped.side : null} onChoose={(a) => choose(n.id, a)}>
                    <NoteRow {...rowProps(n)} time={dateOf(n)} />
                  </RowShell>
                ))}
              </ul>
            ) : (
              <ul className="shelf" role="none">
                {pinned.map((n) => (
                  <li key={n.id} role="none">
                    <NoteCard {...rowProps(n)} />
                  </li>
                ))}
              </ul>
            ))}
        </section>
      )}
      {groups.map((g, i) => (
        <section key={g.name || "notes"} className="note-group" role="group" aria-labelledby={g.name ? `group-${i}` : undefined} aria-label={g.name ? undefined : "Notes"}>
          {g.name && (
            <h2 className="group-title" id={`group-${i}`}>
              {g.name}
            </h2>
          )}
          {view.gallery ? (
            <ul className="gallery" role="none">
              {g.notes.map((n) => (
                <li key={n.id} role="none">
                  <GalleryCard {...rowProps(n)} time={dateOf(n)} />
                </li>
              ))}
            </ul>
          ) : (
            <ul role="none">
              {g.notes.map((n) => (
                <RowShell key={n.id} n={n} swiped={swiped?.id === n.id ? swiped.side : null} onChoose={(a) => choose(n.id, a)}>
                  <NoteRow {...rowProps(n)} time={dateOf(n)} />
                </RowShell>
              ))}
            </ul>
          )}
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
      native={() => popupMenu(noteMenuEntries())}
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
    "data-title": textOf(n).title,
    // Keep ⇧-click from selecting text.
    onMouseDown: (e: React.MouseEvent) => e.shiftKey && e.preventDefault(),
    // Drag onto a folder in the sidebar to move it: the selection, if it's one of them.
    draggable: canDrag(),
    onDragStart: (e: React.DragEvent) =>
      startDrag(e, { kind: "notes", notes: props.picked.has(n.id) ? props.notes.filter((x) => props.picked.has(x.id)) : [n] }),
    onDragEnd: endDrag,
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
      <span className="note-title">
        <Highlighted text={textOf(n).title} terms={props.terms} />
      </span>
      <span className="note-meta">
        <span className="note-time">{shortDate(time)}</span>
        <span className="note-snippet">
          {props.terms.length ? <Highlighted text={snippetAround(longSnippet(n), props.terms)} terms={props.terms} /> : textOf(n).snippet || "Just a title, so far"}
        </span>
      </span>
      <Facts n={n} showFolder={props.showFolder} folders={props.folders} fields={props.fields} />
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
      <span className="note-title">
        <Highlighted text={textOf(n).title} terms={props.terms} />
      </span>
      <span className="card-snippet">
        {props.terms.length ? <Highlighted text={snippetAround(longSnippet(n), props.terms).slice(0, 160)} terms={props.terms} /> : textOf(n).card || "Just a title, so far"}
      </span>
      <Facts n={n} showFolder={props.showFolder} folders={props.folders} fields={props.fields} compact />
    </button>
  );
}

/** A note in the gallery: its first lines on a little page, then its title, when, and the row's facts. */
function GalleryCard({ n, time, ...props }: RowProps & { time: number }) {
  const unread = isUnread(n, props.seen);
  const { picked, ...option } = optionProps({ n, ...props });
  const open = n.id === props.openId && !props.picked.size;
  return (
    <button className={"gallery-card" + (open ? " selected" : picked ? " picked" : "") + (props.menuFor === n.id ? " pressed" : "")} {...option}>
      <span className="gc-page" aria-hidden="true">
        <span className="gc-lines">
          <NotePreview body={n.body} mark={(text) => <Highlighted text={text} terms={props.terms} />} />
        </span>
      </span>
      <span className="gc-caption">
        <span className="note-title">
          {unread && <i className="unread-dot" title="Changed by an assistant since you last opened it" />}
          <Highlighted text={textOf(n).title} terms={props.terms} />
        </span>
        <span className="note-time">{shortDate(time)}</span>
        <Facts n={n} showFolder={props.showFolder} folders={props.folders} compact />
      </span>
      {n.dirty === 1 && !!settings.get().token && <span className="unsynced" title="Not yet synced" />}
    </button>
  );
}

/**
 * The card an arrow key moves to in the gallery: the one before or after in the same row (left, right), or
 * the nearest across in the row above or below (cards are found by where they are, so Pinned and the date
 * groups are rows like any other). Null where there's none.
 */
function gridNeighbor(cards: HTMLElement[], current: HTMLElement, key: string): HTMLElement | null {
  const i = cards.indexOf(current);
  const at = cards.map((c) => c.getBoundingClientRect());
  const here = at[i];
  const sameRow = (j: number) => !!at[j] && Math.abs(at[j].top - here.top) < 4;
  if (key === "ArrowLeft") return sameRow(i - 1) ? cards[i - 1] : null;
  if (key === "ArrowRight") return sameRow(i + 1) ? cards[i + 1] : null;
  const down = key === "ArrowDown";
  if (!down && key !== "ArrowUp") return null;
  // The nearest row in that direction, then the card in it nearest across.
  const rowTops = at.map((r) => r.top).filter((t) => (down ? t > here.top + 4 : t < here.top - 4));
  if (!rowTops.length) return null;
  const top = down ? Math.min(...rowTops) : Math.max(...rowTops);
  const mid = here.left + here.width / 2;
  let best: number | null = null;
  at.forEach((r, j) => {
    if (Math.abs(r.top - top) >= 4) return;
    if (best === null || Math.abs(r.left + r.width / 2 - mid) < Math.abs(at[best].left + at[best].width / 2 - mid)) best = j;
  });
  return best === null ? null : cards[best];
}

/** The row's footer: folder, checklist progress, the next due date, open flags and who wrote it. */
function Facts(props: { n: LocalNote; showFolder: boolean; folders: LocalFolder[]; fields?: LocalField[]; compact?: boolean }) {
  const { n, showFolder, folders, compact } = props;
  const s = statsOf(n);
  const folder = n.folderId ? folders.find((f) => f.id === n.folderId) : undefined;
  const tabs = PRIORITIES.flatMap((p) => Array.from({ length: s.flags[p] }, () => p)).slice(0, 6);
  // Its flags as its note's rules draw and name them (its own, its folder's, your defaults).
  const rules = tabs.length ? listRulesOf(n) : null;
  const flagText = PRIORITIES.filter((p) => s.flags[p])
    .map((p) => `${s.flags[p]} ${flagName(rules!, p)}`)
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
  if (s.due.length) {
    const next = dueLabel(s.due[0]);
    const more = s.due.length > 1 ? `, and ${s.due.length - 1} more` : "";
    parts.push(
      <span key="due" className="fact-due" data-state={next.state} title={`Next due ${dueLongLabel(s.due[0])}${more}`}>
        <I.Calendar width={12} height={12} aria-hidden="true" />
        {next.text}
      </span>,
    );
  }
  if (tabs.length) {
    parts.push(
      <span key="flags" className="ftabs" role="img" aria-label={`Flagged: ${flagText}`} title={`Flagged: ${flagText}`} style={flagVars(rules!)}>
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
  // Field values, as small pills (the field's name is in the tooltip).
  if (n.fields && props.fields?.length) {
    for (const f of props.fields) {
      const ids = n.fields[f.id];
      if (!ids?.length) continue;
      const values = f.options.filter((o) => ids.includes(o.id));
      if (!values.length) continue;
      parts.push(
        <span key={`field-${f.id}`} className="fact-field" title={`${f.name}: ${values.map((v) => v.name).join(", ")}`}>
          {values.slice(0, compact ? 1 : 3).map((v) => (
            <Pill key={v.id} name={v.name} color={v.color} />
          ))}
          {values.length > (compact ? 1 : 3) && <span className="fact-more">+{values.length - (compact ? 1 : 3)}</span>}
        </span>,
      );
    }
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

/** Text with the searched-for words marked. */
export function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [from, to] of matchRanges(text, terms)) {
    if (from > at) parts.push(text.slice(at, from));
    parts.push(
      <mark key={from} className="hit">
        {text.slice(from, to)}
      </mark>,
    );
    at = to;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

export function Ring({ p }: { p: number }) {
  return (
    <svg className={"ring" + (p >= 1 ? " done" : "")} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" />
      <circle className="rf" cx="8" cy="8" r="6" pathLength={100} strokeDasharray={`${Math.round(p * 100)} 100`} transform="rotate(-90 8 8)" />
    </svg>
  );
}
