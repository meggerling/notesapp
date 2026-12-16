import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { htmlToText, noteTitle } from "@quill/shared";
import type { LocalNote } from "./db";
import { commands, currentContext, isEnabled, keysOf, run, titleOf, titleOfNote, type Command } from "./commands";
import * as I from "./icons";

interface Row {
  key: string;
  group: string;
  label: string;
  /** Which note an action applies to. */
  detail?: string;
  icon: ReactNode;
  hint?: string;
  keywords?: string;
  run: () => void;
}

/** Group headings, in the order they're listed. */
const GROUPS: Record<Command["group"], string> = {
  Note: "Note",
  Go: "Go to",
  Folder: "Folder",
  Format: "Format",
  List: "List",
  Edit: "Edit",
  App: "Quill",
};
const ORDER = Object.keys(GROUPS);

/** ⌘K: jump to a note or folder, or run any command, from the keyboard. */
export function CommandBar(props: { notes: LocalNote[]; onOpenNote: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  // What's possible right now, as the bar opens: the open note, the folder, the cursor.
  const actions = useMemo<Row[]>(() => {
    const ctx = currentContext();
    const noteName = titleOfNote(ctx);
    const rows: Row[] = [];
    for (const c of [...commands()].sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group))) {
      if (c.palette === false || !isEnabled(c, ctx)) continue;
      const Icon = c.icon;
      const icon = Icon ? <Icon width={16} height={16} /> : <span className="cmd-blank" />;
      const base = { group: GROUPS[c.group], detail: c.group === "Note" && noteName ? noteName : undefined, keywords: `${c.keywords ?? ""} ${c.editor ? "editor" : ""}` };
      if (c.variants) {
        for (const v of c.variants(ctx)) {
          rows.push({ ...base, key: `${c.id}:${String(v.arg)}`, label: v.title, icon: v.icon ?? icon, keywords: `${base.keywords} ${v.keywords ?? ""}`, run: () => void run(c.id, v.arg) });
        }
      } else {
        rows.push({ ...base, key: c.id, label: titleOf(c, ctx), icon, hint: keysOf(c.id), run: () => void run(c.id) });
      }
    }
    return rows;
  }, []);

  const rows = useMemo<Row[]>(() => {
    const match = (hay: string) => terms.every((t) => hay.toLowerCase().includes(t));
    const notes = props.notes
      .filter((n) => n.trashedAt === null)
      .map((n) => ({ n, title: noteTitle(n.body) }))
      .filter(({ n, title }) => !terms.length || match(title) || match(htmlToText(n.body)))
      // Title matches first, then the most recent.
      .sort((a, b) => Number(match(b.title)) - Number(match(a.title)) || b.n.updatedAt - a.n.updatedAt)
      .slice(0, terms.length ? 8 : 5)
      .map(({ n, title }) => ({
        key: "note:" + n.id,
        group: terms.length ? "Notes" : "Recent notes",
        label: title,
        icon: <I.Pages width={16} height={16} />,
        run: () => props.onOpenNote(n.id),
      }));
    if (!terms.length) {
      // Formatting is a long list: it shows once you type.
      const editorGroups = new Set([GROUPS.Format, GROUPS.List]);
      return [...notes, ...actions.filter((r) => !editorGroups.has(r.group))];
    }
    const found = actions.filter((r) => match(`${r.label} ${r.group} ${r.keywords ?? ""}`)).slice(0, 12);
    return [...found, ...notes];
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

  let lastGroup = "";
  return (
    <div className="cmd-backdrop" onClick={props.onClose}>
      <div className="cmd" role="dialog" aria-modal="true" aria-label="Commands" onClick={(e) => e.stopPropagation()}>
        <label className="cmd-input">
          <I.Search width={18} height={18} />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-list"
            aria-activedescendant={rows[active] ? `cmd-${active}` : undefined}
            placeholder="Find a note, folder or action"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, rows.length - 1));
              else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
              else if (e.key === "Enter") choose(rows[active]);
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
              <div key={r.key} role="presentation">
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
          {!rows.length && <p className="cmd-empty">Nothing matches “{query}”.</p>}
        </div>
      </div>
    </div>
  );
}
