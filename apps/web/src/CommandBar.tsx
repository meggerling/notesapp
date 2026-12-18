import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { htmlToText, noteTitle } from "@quill/shared";
import type { LocalNote } from "./db";
import { command, commands, currentContext, isEnabled, keysOf, run, titleOf, titleOfNote, type BarMode, type Command } from "./commands";
import { keyLabel } from "./platform";
import * as I from "./icons";

interface Row {
  key: string;
  group: string;
  label: ReactNode;
  /** What the row is matched on. */
  text: string;
  /** Which note an action applies to. */
  detail?: string;
  icon: ReactNode;
  hint?: string;
  run: () => void;
}

/** Group headings, in the order they're listed. */
const GROUPS: Record<Command["group"], string> = {
  Note: "Note",
  Go: "Go to",
  Folder: "Folder",
  View: "View",
  Format: "Format",
  List: "List",
  Table: "Table",
  Edit: "Edit",
  App: "ProperNotes",
};
const ORDER = Object.keys(GROUPS);

// ---- Recently used commands come first (Linear, Raycast) -----------------------------------
const RECENT_KEY = "quill.recentCommands";
function recentKeys(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
}
function rememberCommand(key: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...recentKeys().filter((k) => k !== key)].slice(0, 8)));
  } catch {
    /* storage unavailable */
  }
}

const noteIcon = <I.Pages width={16} height={16} />;

/**
 * ⌘K: jump to a note or folder, or run any command, from the keyboard. Start with > for commands only.
 * ⌘P opens it on notes only, and makes a note of what you typed if nothing matches (Obsidian).
 * Some commands (M: Move to…) open it on their own choices.
 */
export function CommandBar(props: {
  mode: BarMode;
  notes: LocalNote[];
  /** Notes opened, oldest first. */
  visited: string[];
  onOpenNote: (id: string) => void;
  onCreate: (title: string) => void;
  onClose: () => void;
}) {
  const { mode } = props;
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const commandsOnly = mode === "all" && query.startsWith(">");
  const q = (commandsOnly ? query.slice(1) : query).trim();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (hay: string) => terms.every((t) => hay.toLowerCase().includes(t));

  // What's possible right now, as the bar opens: the open note or selection, the folder, the cursor.
  const ctx = useMemo(() => currentContext(), []);
  const actions = useMemo<Row[]>(() => {
    const noteName = titleOfNote(ctx);
    const only = typeof mode === "object" ? mode.command : null;
    const rows: Row[] = [];
    for (const c of [...commands()].sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group))) {
      if (only ? c.id !== only : c.palette === false) continue;
      if (!isEnabled(c, ctx)) continue;
      const Icon = c.icon;
      const icon = Icon ? <Icon width={16} height={16} /> : <span className="cmd-blank" />;
      const group = GROUPS[c.group];
      const detail = c.group === "Note" && !c.startsNote && noteName ? noteName : undefined;
      const words = `${c.keywords ?? ""} ${c.editor ? "editor" : ""} ${group}`;
      if (c.variants) {
        for (const v of c.variants(ctx)) {
          const key = `${c.id}:${JSON.stringify(v.arg)}`;
          rows.push({ key, group, detail, label: v.title, text: `${v.title} ${words} ${v.keywords ?? ""}`, icon: v.icon ?? icon, run: () => (rememberCommand(key), void run(c.id, v.arg)) });
        }
      } else {
        const title = titleOf(c, ctx);
        rows.push({ key: c.id, group, detail, label: title, text: `${title} ${words}`, icon, hint: keysOf(c.id), run: () => (rememberCommand(c.id), void run(c.id)) });
      }
    }
    return rows;
  }, [ctx, mode]);

  const noteRows = (list: LocalNote[], group: string): Row[] =>
    list.map((n) => {
      const title = noteTitle(n.body);
      return { key: "note:" + n.id, group, label: title, text: title, icon: noteIcon, run: () => props.onOpenNote(n.id) };
    });

  const rows = useMemo<Row[]>(() => {
    const live = props.notes.filter((n) => n.trashedAt === null);

    // The choices of one command, e.g. which folder to move to.
    if (typeof mode === "object") return terms.length ? actions.filter((r) => match(r.text)) : actions;

    // Find a note: titles first, then text; the most recent first.
    const findNotes = (limit: number) =>
      live
        .map((n) => ({ n, title: noteTitle(n.body) }))
        .filter(({ n, title }) => match(title) || match(htmlToText(n.body)))
        .sort((a, b) => Number(match(b.title)) - Number(match(a.title)) || b.n.updatedAt - a.n.updatedAt)
        .slice(0, limit)
        .map(({ n }) => n);

    if (mode === "notes") {
      if (!terms.length) {
        // The notes you opened, the latest first, so ↓ then Return goes back to the one before.
        const byId = new Map(live.map((n) => [n.id, n]));
        const visited = [...new Set([...props.visited].reverse())].map((id) => byId.get(id)).filter((n): n is LocalNote => !!n);
        const rest = live.filter((n) => !visited.includes(n)).sort((a, b) => b.updatedAt - a.updatedAt);
        return noteRows([...visited, ...rest].slice(0, 10), "Recent notes");
      }
      const found = noteRows(findNotes(12), "Notes");
      const exact = found.some((r) => r.text.trim().toLowerCase() === q.toLowerCase());
      const create: Row = {
        key: "create",
        group: found.length ? "New" : "Notes",
        label: (
          <>
            New note <b>“{q}”</b>
          </>
        ),
        text: q,
        icon: <I.Plus width={16} height={16} />,
        hint: keyLabel("⌘↵", "Ctrl+Enter"),
        run: () => props.onCreate(q),
      };
      return exact ? found : [...found, create];
    }

    const recent = recentKeys();
    const rank = (r: Row) => {
      const i = recent.indexOf(r.key);
      return i < 0 ? 99 : i;
    };
    if (!terms.length) {
      if (commandsOnly) return actions;
      const out: Row[] = [];
      // Recently used, still possible.
      const used = actions.filter((r) => recent.includes(r.key)).sort((a, b) => rank(a) - rank(b)).slice(0, 4);
      out.push(...used.map((r) => ({ ...r, group: "Recent" })));
      // In a list, the list's commands are what you most likely want.
      const ed = ctx.editor;
      if (ed && (ed.isActive("taskList") || ed.isActive("bulletList") || ed.isActive("orderedList"))) {
        out.push(...actions.filter((r) => r.group === GROUPS.List && !used.includes(r)).map((r) => ({ ...r, group: "This list" })));
      }
      out.push(...noteRows(live.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5), "Recent notes"));
      // Formatting is a long list: it shows once you type.
      const editing = new Set([GROUPS.Format, GROUPS.List]);
      out.push(...actions.filter((r) => !editing.has(r.group) && !used.includes(r)));
      return out;
    }
    const found = actions
      .filter((r) => match(r.text))
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 12);
    return commandsOnly ? found : [...found, ...noteRows(findNotes(8), "Notes")];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, props.notes, actions]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (r: Row | undefined) => {
    if (!r) return;
    props.onClose();
    r.run();
  };

  const placeholder =
    typeof mode === "object"
      ? titleOf(command(mode.command), ctx)
      : mode === "notes"
        ? "Go to a note, or name a new one"
        : "Find a note, folder or action (> for actions only)";

  let lastGroup = "";
  return (
    <div className="cmd-backdrop" onClick={props.onClose}>
      <div className="cmd" role="dialog" aria-modal="true" aria-label={mode === "notes" ? "Go to note" : "Commands"} onClick={(e) => e.stopPropagation()}>
        <label className="cmd-input">
          <I.Search width={18} height={18} />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-list"
            aria-activedescendant={rows[active] ? `cmd-${active}` : undefined}
            placeholder={placeholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, rows.length - 1));
              else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
              else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && mode === "notes" && q) {
                props.onClose();
                props.onCreate(q);
              } else if (e.key === "Enter") choose(rows[active]);
              else if (e.key === "Escape") props.onClose();
              else return;
              e.preventDefault();
            }}
          />
          <kbd>esc</kbd>
        </label>
        <div className="cmd-list" id="cmd-list" role="listbox" ref={listRef}>
          {rows.map((r, i) => {
            const heading = r.group !== lastGroup ? <div className="cmd-group" role="presentation">{r.group}</div> : null;
            lastGroup = r.group;
            return (
              <div key={r.key + r.group} role="presentation">
                {heading}
                <div
                  id={`cmd-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  className={"cmd-row" + (i === active ? " active" : "")}
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(r)}
                >
                  <span className="cmd-icon">{r.icon}</span>
                  <span className="cmd-label">
                    {r.label}
                    {r.detail && <span className="cmd-detail"> · {r.detail}</span>}
                  </span>
                  {r.hint && <kbd className="hint">{r.hint}</kbd>}
                </div>
              </div>
            );
          })}
          {!rows.length && <p className="cmd-empty">Nothing matches “{q}”.</p>}
        </div>
      </div>
    </div>
  );
}
