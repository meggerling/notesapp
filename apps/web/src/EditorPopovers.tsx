/**
 * What floats over a note while you edit it (docs/ux-plan.md §6.4): the find bar, the slash menu, the Aa
 * panel, the selection toolbar, the link editor and the block menu. None of them takes the focus from the
 * note unless it has a field to type in, so on a phone the keyboard stays up.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useEditorState, type Editor as TEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { NodeSelection } from "@tiptap/pm/state";
import * as I from "./icons";
import { command, currentContext, isEnabled, keysOf, run } from "./commands";
import { CommandButton, type ButtonState } from "./CommandButton";
import { getFind } from "./findInNote";
import { foldedAt, headings } from "./sections";
import { editorUi, useEditorUi } from "./editorUi";
import type { SlashItem } from "./slash";
import { BLOCK_KIND_NAMES, blockAtPos, cursorKind, deleteBlockAt, duplicateAt, kindOf, moveBlockAt, turnBlockInto, type BlockKind } from "./blocks";
import { normalizeHref, noteIdOf, openLink, shortHref } from "./links";
import { haptic } from "./haptics";
import { TABLE_DELETES, TABLE_HEADERS, TABLE_ROWS, cursorInTable, hasHeaderColumn, hasHeaderRow, tableAt } from "./tables";
import { flagName, dueLabel, dueLongLabel, parseDue } from "@quill/shared";
import { editorRules, flagChoices, selectedItems, type Priority } from "./listTools";
import { checklistItems, toggleChecked } from "./editorKeys";

/** Each command's state (pressed, enabled), kept up to date as the editor changes. */
export function useCommandStates(editor: TEditor, ids: string[]): Record<string, ButtonState> {
  return useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const ctx = { ...currentContext(), editor: e };
      const out: Record<string, ButtonState> = {};
      for (const id of ids) {
        const c = command(id);
        out[id] = { on: c.checked?.(ctx), enabled: isEnabled(c, ctx) };
      }
      return out;
    },
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
}

/**
 * Places a popup by an anchor rectangle (below it if it fits, else above, always on screen) and closes
 * it on a click elsewhere, Escape, or an edit to the note.
 */
export function usePopup(anchor: DOMRect, onClose: () => void, editor: TEditor, opts: { closeOnEdit?: boolean } = {}) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ left: anchor.left, top: anchor.bottom + 4, visibility: "hidden" });
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    // Deferred, so the click that opened it doesn't close it.
    const t = setTimeout(() => document.addEventListener("pointerdown", down));
    document.addEventListener("keydown", esc);
    if (opts.closeOnEdit !== false) editor.on("update", onClose);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", esc);
      editor.off("update", onClose);
    };
  }, [editor, onClose, opts.closeOnEdit]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
    const below = anchor.bottom + 4 + height <= window.innerHeight - 8;
    const top = below ? anchor.bottom + 4 : Math.max(8, anchor.top - 4 - height);
    setStyle({ left, top });
  }, [anchor]);
  return { ref, style };
}

// ---------- Find in note ------------------------------------------------------

export function FindBar({ editor }: { editor: TEditor }) {
  const f = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const s = getFind(e.state);
      return {
        open: s.open,
        query: s.query,
        replacing: s.replacing,
        count: s.matches.length,
        current: s.current,
        focusAt: s.focusAt,
        fromSearch: s.fromSearch,
      };
    },
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const input = useRef<HTMLInputElement>(null);
  const [replacement, setReplacement] = useState("");
  useEffect(() => {
    // Opened to show where a search of all notes matched: the focus stays in the search or the list.
    if (!f.open || f.fromSearch) return;
    input.current?.focus();
    input.current?.select();
  }, [f.open, f.focusAt, f.fromSearch]);
  if (!f.open) return null;
  // Back to the note, with the match that was showing selected.
  const close = () => editor.chain().closeFind().focus(undefined, { scrollIntoView: false }).run();
  const status = !f.query ? "" : f.count === 0 ? "Not found" : f.current >= 0 ? `${f.current + 1} of ${f.count}` : `${f.count} found`;
  const keys = (e: React.KeyboardEvent, enter: () => void) => {
    if (e.key === "Enter") {
      e.preventDefault();
      enter();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  return (
    <div className="find-bar" role="search" aria-label="Find in note">
      <div className="find-row">
        <button
          className={"icon-btn find-toggle" + (f.replacing ? " on" : "")}
          aria-label={f.replacing ? "Hide Replace" : "Show Replace"}
          aria-expanded={f.replacing}
          title="Replace"
          data-command="find.replace"
          onClick={() => editor.commands.setReplacing(!f.replacing)}
        >
          <I.Chevron width={14} height={14} />
        </button>
        <div className="find-field">
          <I.Search width={14} height={14} />
          <input
            ref={input}
            type="search"
            enterKeyHint="search"
            placeholder="Find in note"
            aria-label="Find in note"
            value={f.query}
            onChange={(e) => editor.commands.setFindQuery(e.target.value)}
            onKeyDown={(e) => keys(e, () => editor.commands.findStep(e.shiftKey ? -1 : 1))}
          />
          <span className="find-count" aria-live="polite">
            {status}
          </span>
        </div>
        <button className="icon-btn" aria-label="Previous match" title={`Previous (${keysOf("find.previous")})`} data-command="find.previous" disabled={!f.count} onClick={() => editor.commands.findStep(-1)}>
          <I.ArrowUp width={16} height={16} />
        </button>
        <button className="icon-btn" aria-label="Next match" title={`Next (${keysOf("find.next")})`} data-command="find.next" disabled={!f.count} onClick={() => editor.commands.findStep(1)}>
          <I.ArrowDown width={16} height={16} />
        </button>
        <button className="text-btn" onClick={close}>
          Done
        </button>
      </div>
      {f.replacing && (
        <div className="find-row">
          <span className="find-toggle-space" />
          <div className="find-field">
            <input
              type="text"
              placeholder="Replace with"
              aria-label="Replace with"
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => keys(e, () => editor.commands.replaceMatch(replacement))}
            />
          </div>
          <button className="text-btn" disabled={f.current < 0} onClick={() => editor.commands.replaceMatch(replacement)}>
            Replace
          </button>
          <button className="text-btn" disabled={!f.count} onClick={() => editor.commands.replaceAllMatches(replacement)}>
            All
          </button>
        </div>
      )}
    </div>
  );
}

// ---------- Slash menu --------------------------------------------------------

/** A list under the text being typed (above it, if there's no room below), kept on screen. */
function useCaretPopup(rect: DOMRect | null | undefined, count: number, index: number | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<React.CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !rect) return;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left - 8, window.innerWidth - width - 8));
    const below = rect.bottom + 6 + height <= vh - 8 || rect.top - 6 - height < 8;
    setPos(below ? { left, top: rect.bottom + 6 } : { left, top: rect.top - 6 - height });
  }, [rect?.left, rect?.top, rect?.bottom, count]);
  useEffect(() => {
    ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index]);
  return { ref, pos };
}

export function SlashMenuView() {
  const { slash } = useEditorUi();
  const rect = slash?.rect;
  const count = slash?.items.length ?? 0;
  const { ref, pos } = useCaretPopup(rect, count, slash?.index);
  if (!slash || !count) return null;
  const grouped = !slash.query;
  let last = "";
  return (
    <div className="slash-menu editor-popup" ref={ref} style={pos} role="listbox" aria-label="Insert or turn into" id="slash-menu">
      {slash.items.map((item, i) => {
        const head = grouped && item.group !== last ? item.group : null;
        last = item.group;
        return (
          <SlashRow key={`${item.group}-${item.id}`} item={item} head={head} selected={i === slash.index} onPick={() => slash.pick(item)} onHover={() => editorUi.set({ slash: { ...slash, index: i } })} />
        );
      })}
    </div>
  );
}

function SlashRow({ item, head, selected, onPick, onHover }: { item: SlashItem; head: string | null; selected: boolean; onPick: () => void; onHover: () => void }) {
  const Icon = item.icon;
  const keys = item.command ? keysOf(item.command) : undefined;
  return (
    <>
      {head && (
        <div className="slash-head" role="presentation">
          {head}
        </div>
      )}
      <div
        className={"slash-row" + (selected ? " on" : "")}
        role="option"
        aria-selected={selected}
        data-slash={item.id}
        data-command={item.command}
        onMouseDown={(e) => e.preventDefault()}
        onMouseMove={selected ? undefined : onHover}
        onClick={onPick}
      >
        <span className="slash-icon" aria-hidden="true">
          {Icon ? <Icon width={16} height={16} /> : <span className={`slash-glyph g-${item.id}`}>{item.glyph}</span>}
        </span>
        <span className="slash-title">{item.title}</span>
        {keys && <kbd className="hide-touch">{keys}</kbd>}
      </div>
    </>
  );
}

// ---------- Note links: [[ and >> ---------------------------------------------

export function NoteLinkMenuView() {
  const { noteLink } = useEditorUi();
  const count = noteLink?.items.length ?? 0;
  const { ref, pos } = useCaretPopup(noteLink?.rect, count, noteLink?.index);
  if (!noteLink || !count) return null;
  return (
    <div className="slash-menu note-link-menu editor-popup" ref={ref} style={pos} role="listbox" aria-label="Link to note" id="note-link-menu">
      {!noteLink.query && (
        <div className="slash-head" role="presentation">
          Link to Note
        </div>
      )}
      {noteLink.items.map((item, i) => {
        const selected = i === noteLink.index;
        return (
          <div
            key={item.id ?? "new"}
            className={"slash-row" + (selected ? " on" : "")}
            role="option"
            aria-selected={selected}
            data-note-link={item.id ?? "new"}
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={selected ? undefined : () => editorUi.set({ noteLink: { ...noteLink, index: i } })}
            onClick={() => noteLink.pick(item)}
          >
            <span className="slash-icon" aria-hidden="true">
              {item.id ? <I.Pages width={16} height={16} /> : <I.Compose width={16} height={16} />}
            </span>
            <span className="slash-title">{item.id ? item.title : `New Note “${item.title}”`}</span>
            {item.folder && <span className="slash-hint">{item.folder}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** The tags in use that complete the "#word" being typed (tagMarks.ts). */
export function TagMenuView() {
  const { tagMenu } = useEditorUi();
  const count = tagMenu?.items.length ?? 0;
  const { ref, pos } = useCaretPopup(tagMenu?.rect, count, tagMenu?.index);
  if (!tagMenu || !count) return null;
  return (
    <div className="slash-menu tag-menu editor-popup" ref={ref} style={pos} role="listbox" aria-label="Tags" id="tag-menu">
      {tagMenu.items.map((item, i) => {
        const selected = i === tagMenu.index;
        return (
          <div
            key={item.tag}
            className={"slash-row" + (selected ? " on" : "")}
            role="option"
            aria-selected={selected}
            data-tag-item={item.tag}
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={selected ? undefined : () => editorUi.set({ tagMenu: { ...tagMenu, index: i } })}
            onClick={() => tagMenu.pick(item)}
          >
            <span className="slash-icon" aria-hidden="true">
              <I.Hash width={16} height={16} />
            </span>
            <span className="slash-title">{item.tag}</span>
            <span className="slash-hint">{item.count}</span>
          </div>
        );
      })}
    </div>
  );
}

// ---------- Due dates on checklist items ---------------------------------------

/** The quick choices, worked out when the picker opens. */
const DUE_PRESETS: [label: string, words: string][] = [
  ["Today", "today"],
  ["Tomorrow", "tomorrow"],
  ["This Weekend", "weekend"],
  ["Next Week", "next week"],
];

/**
 * Picks a checklist item's due date: type it in words ("fri", "dec 20", "in 3 days") and press
 * Return, or choose a preset. It takes the focus (there's typing to do); closing gives it back.
 */
export function DuePicker({ editor }: { editor: TEditor }) {
  const { due } = useEditorUi();
  if (!due) return null;
  return <DuePickerOpen key={`${due.pos}-${due.rect.top}`} editor={editor} pos={due.pos} many={due.many} anchor={due.rect} />;
}

function DuePickerOpen({ editor, pos, many, anchor }: { editor: TEditor; pos: number; many: boolean; anchor: DOMRect }) {
  const [text, setText] = useState("");
  const close = useRef(() => editorUi.set({ due: null })).current;
  const { ref, style } = usePopup(anchor, close, editor, { closeOnEdit: false });
  const field = useRef<HTMLInputElement>(null);
  // Not autoFocus: the popup is hidden while it's measured, and a hidden field can't take the focus.
  const shown = style.visibility !== "hidden";
  useEffect(() => {
    if (shown) field.current?.focus({ preventScroll: true });
  }, [shown]);
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "taskItem") return null;
  const current = (node.attrs.due as string | null) ?? null;
  const now = new Date();
  const parsed = text.trim() ? parseDue(text, now) : null;
  const back = () => editor.chain().focus(undefined, { scrollIntoView: false });
  const set = (iso: string | null) => {
    close();
    // With several items selected, all of them; otherwise the one it was opened for.
    back()
      .setItemDue(iso, many ? undefined : pos)
      .run();
    haptic.tick();
  };
  const preview = !text.trim() ? (current ? `Due ${dueLongLabel(current, now)}` : "Type a day, or choose one") : parsed ? dueLongLabel(parsed, now) : "Not a date ProperNotes knows";
  return (
    <div className="due-picker editor-popup" ref={ref} style={style} role="dialog" aria-label="Due date">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed) set(parsed);
        }}
      >
        <I.Calendar width={16} height={16} aria-hidden="true" />
        <input
          ref={field}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
              back().run();
            }
          }}
          placeholder="Fri, Dec 20, in 3 days…"
          aria-label="Due date, in words"
          aria-describedby="due-preview"
          enterKeyHint="done"
          autoComplete="off"
          spellCheck={false}
        />
      </form>
      <p id="due-preview" className={"due-preview" + (text.trim() && !parsed ? " unknown" : "")} aria-live="polite">
        {preview}
      </p>
      <div className="due-presets" role="group" aria-label="Quick dates">
        {DUE_PRESETS.map(([label, words]) => {
          const iso = parseDue(words, now)!;
          return (
            <button key={label} type="button" className={"due-preset" + (iso === current ? " on" : "")} onClick={() => set(iso)}>
              <span>{label}</span>
              <span className="due-preset-day">{iso === parseDue("today", now) || iso === parseDue("tomorrow", now) ? "" : dueLabel(iso, now).text}</span>
            </button>
          );
        })}
      </div>
      {current && (
        <button type="button" className="due-remove" onClick={() => set(null)}>
          Remove Due Date
        </button>
      )}
    </div>
  );
}

// ---------- The Aa panel -------------------------------------------------------

const PANEL_STYLES: [id: string, kind: BlockKind][] = [
  ["format.title", "title"],
  ["format.heading", "heading"],
  ["format.subheading", "subheading"],
  ["format.body", "body"],
  ["format.mono", "mono"],
];
const PANEL_MARKS: [id: string, glyph: ReactNode][] = [
  ["format.bold", <b className="glyph">B</b>],
  ["format.italic", <i className="glyph">I</i>],
  ["format.underline", <u className="glyph">U</u>],
  ["format.strike", <s className="glyph">S</s>],
  ["format.highlight", <span className="glyph hl">H</span>],
  ["format.code", <span className="glyph mono">{"<>"}</span>],
];
const PANEL_LISTS: [id: string, glyph: ReactNode][] = [
  ["list.bullets", <I.ListIcon />],
  ["list.numbered", <I.NumberedList />],
  ["list.checklist", <I.Checklist />],
  ["format.quote", <span className="glyph serif">“</span>],
  ["list.outdent", <I.Outdent />],
  ["list.indent", <I.Indent />],
];
const PANEL_IDS = [...PANEL_STYLES.map(([id]) => id), ...PANEL_MARKS.map(([id]) => id), ...PANEL_LISTS.map(([id]) => id)];

/**
 * Text styles, marks and lists in one place (Apple Notes' Aa): a popover over the format bar on a Mac,
 * a sheet above the keyboard on a phone. It stays open while you use it.
 */
export function FormatPanel({ editor }: { editor: TEditor }) {
  const s = useCommandStates(editor, PANEL_IDS);
  const kind = useEditorState({ editor, selector: ({ editor: e }) => cursorKind(e.state) });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = () => editorUi.set({ panel: false });
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest?.('[data-command="format.panel"]')) close();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      close();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", esc);
    };
  }, []);
  return (
    <div className="format-panel editor-popup" ref={ref} role="dialog" aria-label="Text styles">
      <div className="fp-styles" role="group" aria-label="Paragraph style">
        {PANEL_STYLES.map(([id, k]) => (
          <button
            key={id}
            className={`fp-style s-${k}` + (kind === k ? " active" : "")}
            aria-pressed={kind === k}
            data-command={id}
            title={keysOf(id) ? `${BLOCK_KIND_NAMES[k]} (${keysOf(id)})` : BLOCK_KIND_NAMES[k]}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => turnBlockInto(editor, k)}
          >
            {BLOCK_KIND_NAMES[k]}
          </button>
        ))}
      </div>
      <div className="fp-row" role="group" aria-label="Text">
        {PANEL_MARKS.map(([id, glyph]) => (
          <CommandButton key={id} id={id} state={s[id]}>
            {glyph}
          </CommandButton>
        ))}
      </div>
      <div className="fp-row" role="group" aria-label="Lists">
        {PANEL_LISTS.map(([id, glyph]) => (
          <CommandButton key={id} id={id} state={s[id]}>
            {glyph}
          </CommandButton>
        ))}
      </div>
    </div>
  );
}

// ---------- Selection toolbar ------------------------------------------------------

const canHover = window.matchMedia("(hover: hover) and (pointer: fine)");
const BUBBLE_IDS = ["format.bold", "format.italic", "format.underline", "format.strike", "format.highlight", "format.code", "format.link"];
const TURN_INTO: BlockKind[] = ["title", "heading", "subheading", "body", "mono", "quote", "bullets", "numbered", "checklist"];

/**
 * The list items the selection touches: how many, their flag if they all share one ("mixed" if not),
 * which flags they have, and how many of them are checkboxes and how many of those are checked.
 */
function selectionItems(e: TEditor) {
  const items = e.state.selection.empty ? [] : selectedItems(e.state);
  const flags = new Set(items.map((i) => (i.node.attrs.priority as Priority | null) ?? null));
  const tasks = checklistItems(e.state);
  return {
    items: items.length,
    flag: flags.size === 1 ? [...flags][0] : flags.size ? ("mixed" as const) : null,
    flags: [...flags].filter((f): f is Priority => !!f),
    tasks: tasks.length,
    done: tasks.filter((t) => t.checked).length,
  };
}

/** B I U S, highlight, code, link and Turn Into over selected text (Macs and PCs; phones have the Aa panel). */
export function SelectionToolbar({ editor, hidden }: { editor: TEditor; hidden?: boolean }) {
  const s = useCommandStates(editor, BUBBLE_IDS);
  const { linkEditing } = useEditorUi();
  const [turning, setTurning] = useState(false);
  const [flagging, setFlagging] = useState(false);
  const kind = useEditorState({ editor, selector: ({ editor: e }) => cursorKind(e.state) });
  const sel = useEditorState({ editor, selector: ({ editor: e }) => `${e.state.selection.from}:${e.state.selection.to}` });
  const list = useEditorState({ editor, selector: ({ editor: e }) => selectionItems(e), equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  useEffect(() => {
    setTurning(false);
    setFlagging(false);
  }, [sel]);
  const allDone = list.tasks > 0 && list.done === list.tasks;
  const checkLabel = (allDone ? "Uncheck" : "Check") + (list.tasks > 1 ? " All" : "");
  const setFlag = (p: Priority | null) => {
    setFlagging(false);
    editor.chain().focus(undefined, { scrollIntoView: false }).setItemPriority(p).run();
  };
  return (
    <BubbleMenu
      editor={editor}
      // Gives way to a grip menu (which sits where it would).
      className={"sel-toolbar editor-popup" + (hidden ? " held" : "")}
      updateDelay={120}
      options={{ placement: "top", offset: 8, flip: true, shift: { padding: 8 } }}
      shouldShow={({ editor: e, view, state, from, to, element }) =>
        canHover.matches &&
        from !== to &&
        !linkEditing &&
        !(state.selection instanceof NodeSelection) &&
        !e.isActive("codeBlock") &&
        (view.hasFocus() || element.contains(document.activeElement))
      }
    >
      {flagging ? (
        <div className="sel-flags" role="group" aria-label={`Flag ${list.items} ${list.items === 1 ? "item" : "items"}`}>
          {flagChoices(editorRules(editor), list.flags).map((p) => (
            <button
              key={p}
              className={`flag-swatch flag-${p}` + (list.flag === p ? " on" : "")}
              aria-pressed={list.flag === p}
              data-command={`list.flag.${p}`}
              title={keysOf(`list.flag.${p}`) ? `${flagName(editorRules(editor), p)} flag (${keysOf(`list.flag.${p}`)})` : `${flagName(editorRules(editor), p)} flag`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setFlag(list.flag === p ? null : p)}
            >
              <I.Flag width={16} height={16} />
            </button>
          ))}
          <button
            className="flag-swatch flag-none"
            disabled={!list.flag}
            data-command="list.flag.clear"
            title={keysOf("list.flag.clear") ? `Clear flag (${keysOf("list.flag.clear")})` : "Clear flag"}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setFlag(null)}
          >
            ✕
          </button>
        </div>
      ) : turning ? (
        <div className="sel-turn" role="group" aria-label="Turn into">
          {TURN_INTO.map((k) => (
            <button
              key={k}
              className={"sel-turn-btn" + (kind === k ? " active" : "")}
              disabled={kind === k}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setTurning(false);
                turnBlockInto(editor, k);
              }}
            >
              {BLOCK_KIND_NAMES[k]}
            </button>
          ))}
        </div>
      ) : (
        <>
          {BUBBLE_IDS.slice(0, 6).map((id, i) => (
            <CommandButton key={id} id={id} state={s[id]}>
              {PANEL_MARKS[i][1]}
            </CommandButton>
          ))}
          <CommandButton id="format.link" state={s["format.link"]}>
            <I.Link width={16} height={16} />
          </CommandButton>
          {list.items > 0 && (
            <>
              <span className="cap-sep" aria-hidden="true" />
              <button
                className={"cap-btn flag-btn" + (list.flag && list.flag !== "mixed" ? ` flag-${list.flag}` : "")}
                aria-label="Flag"
                aria-haspopup="true"
                title="Flag"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setFlagging(true)}
              >
                <I.Flag width={16} height={16} />
              </button>
            </>
          )}
          {list.tasks > 0 && (
            <button
              className="cap-btn sel-check"
              data-command={allDone ? "list.uncheckAll" : "list.checkAll"}
              title={keysOf("list.check") ? `${checkLabel} (${keysOf("list.check")})` : checkLabel}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleChecked(editor)}
            >
              {allDone ? <I.Checklist width={16} height={16} /> : <I.Check width={16} height={16} />} {checkLabel}
            </button>
          )}
          <span className="cap-sep" aria-hidden="true" />
          <button className="cap-btn sel-turn-open" onMouseDown={(e) => e.preventDefault()} onClick={() => setTurning(true)} data-command="block.turnInto">
            {kind ? BLOCK_KIND_NAMES[kind] : "Turn Into"} <I.Chevron width={12} height={12} />
          </button>
        </>
      )}
    </BubbleMenu>
  );
}

// ---------- Links -----------------------------------------------------------------

/**
 * The link under the cursor (Open, Edit, Remove), or the field for a new one (⌘K with text selected,
 * or /link).
 */
export function LinkPopover({ editor, hidden }: { editor: TEditor; hidden?: boolean }) {
  const { linkEditing, panel, slash } = useEditorUi();
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      inLink: e.isActive("link"),
      href: (e.getAttributes("link").href as string | undefined) ?? "",
      empty: e.state.selection.empty,
      from: e.state.selection.from,
      to: e.state.selection.to,
      focused: e.isFocused,
    }),
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Placed once measured. (Not visibility: hidden meanwhile, or the field couldn't take the focus.)
  const [style, setStyle] = useState<React.CSSProperties>({ opacity: 0 });
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);
  // The card for the link under the cursor gives way to menus and the Aa panel.
  const show = linkEditing || (s.inLink && s.empty && s.focused && editor.isEditable && !hidden && !panel && !slash);

  useEffect(() => {
    if (linkEditing) {
      setValue(s.inLink ? s.href : "");
      setError(false);
    }
    // Only when the editor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkEditing]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!show || !el || editor.isDestroyed) return;
    try {
      const start = editor.view.coordsAtPos(s.from);
      const end = editor.view.coordsAtPos(s.to);
      const { width, height } = el.getBoundingClientRect();
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const left = Math.max(8, Math.min(start.left, window.innerWidth - width - 8));
      const below = end.bottom + 6 + height <= vh - 8;
      setStyle({ left, top: below ? end.bottom + 6 : start.top - 6 - height });
    } catch {
      setStyle({ opacity: 0 });
    }
    if (linkEditing && document.activeElement !== field.current) field.current?.focus();
  }, [show, s.from, s.to, linkEditing, editor]);

  if (!show) return null;
  const done = () => editorUi.set({ linkEditing: false });
  const apply = () => {
    const href = noteIdOf(value.trim()) ? value.trim() : normalizeHref(value);
    if (!value.trim()) {
      if (s.inLink) editor.chain().focus().extendMarkRange("link").unsetLink().run();
      done();
      editor.commands.focus();
      return;
    }
    if (!href) {
      setError(true);
      return;
    }
    if (!s.empty || s.inLink) editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    else
      editor
        .chain()
        .focus()
        .insertContent([
          { type: "text", text: value.trim(), marks: [{ type: "link", attrs: { href } }] },
          { type: "text", text: " " },
        ])
        .run();
    done();
  };

  if (linkEditing) {
    return (
      <div className="link-popover editor-popup editing" ref={ref} style={style} role="dialog" aria-label={s.inLink ? "Edit link" : "Add link"}>
        <input
          ref={field}
          type="url"
          inputMode="url"
          enterKeyHint="done"
          placeholder="Paste or type a link"
          aria-label="Link address"
          aria-invalid={error}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              apply();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              done();
              editor.commands.focus();
            }
          }}
          onBlur={(e) => {
            if (!ref.current?.contains(e.relatedTarget as Node)) done();
          }}
        />
        <button className="text-btn" onMouseDown={(e) => e.preventDefault()} onClick={apply}>
          {s.inLink ? "Save" : "Add"}
        </button>
        {error && <p className="link-error">That doesn’t look like a web address.</p>}
      </div>
    );
  }

  return (
    <div className="link-popover editor-popup" ref={ref} style={style} role="toolbar" aria-label="Link">
      <button className="link-open" onMouseDown={(e) => e.preventDefault()} onClick={() => openLink(s.href)} title={`Open ${s.href}`} data-command="link.open">
        <I.Link width={14} height={14} />
        <span>{shortHref(s.href)}</span>
      </button>
      <button className="icon-btn" aria-label="Edit link" title="Edit link" data-command="format.link" onMouseDown={(e) => e.preventDefault()} onClick={() => editorUi.set({ linkEditing: true })}>
        <I.Pencil width={15} height={15} />
      </button>
      <button className="icon-btn" aria-label="Remove link" title="Remove link" data-command="link.remove" onMouseDown={(e) => e.preventDefault()} onClick={() => run("link.remove")}>
        ✕
      </button>
    </div>
  );
}

// ---------- The block menu -------------------------------------------------------

const KIND_GLYPHS: Record<BlockKind, ReactNode> = {
  title: <span className="glyph serif">T</span>,
  heading: <span className="glyph serif sm">H</span>,
  subheading: <span className="glyph serif xs">H</span>,
  body: <span className="glyph">¶</span>,
  mono: <span className="glyph mono">{"</>"}</span>,
  quote: <span className="glyph serif">“</span>,
  bullets: <I.ListIcon width={18} height={18} />,
  numbered: <I.NumberedList width={18} height={18} />,
  checklist: <I.Checklist width={18} height={18} />,
};

/** The grip's menu for a paragraph, heading, quote, code block or divider. */
export function BlockMenu({ editor, pos, anchor, onClose }: { editor: TEditor; pos: number; anchor: DOMRect; onClose: () => void }) {
  const { ref, style } = usePopup(anchor, onClose, editor);
  const block = blockAtPos(editor.state.doc, pos);
  if (!block) return null;
  const kind = kindOf(block.node);
  // A heading with something under it can fold that away.
  const section = headings(editor.state.doc).find((h) => h.pos === pos && h.end > h.index + 1);
  const folded = !!section && foldedAt(editor.state).includes(pos);
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const tr = (fn: Parameters<ReturnType<TEditor["chain"]>["command"]>[0]) => editor.chain().focus(undefined, { scrollIntoView: false }).command(fn).scrollIntoView().run();
  const isTable = block.node.type.name === "table";
  return (
    <div className={"item-menu editor-popup" + (isTable ? " table-menu" : "")} ref={ref} style={style} role="menu" aria-label={isTable ? "Table options" : "Block options"}>
      {isTable && <TableItems editor={editor} pos={pos} onClose={onClose} />}
      {kind && (
        <div className="kind-row wrap" role="group" aria-label="Turn into">
          {TURN_INTO.map((k) => (
            <button
              key={k}
              className={"kind-btn" + (kind === k ? " on" : "")}
              aria-pressed={kind === k}
              disabled={kind === k}
              aria-label={`Turn into ${BLOCK_KIND_NAMES[k]}`}
              title={`Turn into ${BLOCK_KIND_NAMES[k]}`}
              data-command="block.turnInto"
              onClick={act(() => turnBlockInto(editor, k, pos))}
            >
              {KIND_GLYPHS[k]}
            </button>
          ))}
        </div>
      )}
      <button role="menuitem" data-command="block.duplicate" onClick={act(() => tr(({ tr }) => duplicateAt(tr, pos)))}>
        Duplicate
      </button>
      <button role="menuitem" disabled={!moveBlockAt(null, editor.state, pos, "up")} data-command="list.move.up" onClick={act(() => tr(({ tr, state }) => moveBlockAt(tr, state, pos, "up")))}>
        Move Up <kbd className="hide-touch">{keysOf("list.move.up")}</kbd>
      </button>
      <button role="menuitem" disabled={!moveBlockAt(null, editor.state, pos, "down")} data-command="list.move.down" onClick={act(() => tr(({ tr, state }) => moveBlockAt(tr, state, pos, "down")))}>
        Move Down <kbd className="hide-touch">{keysOf("list.move.down")}</kbd>
      </button>
      <button
        role="menuitem"
        className="hide-touch"
        data-command="list.pickUp"
        onClick={act(() => {
          editor.chain().setTextSelection(block.node.isTextblock ? pos + 1 : pos + 2).run();
          run("list.pickUp");
        })}
      >
        Move with Arrow Keys <kbd>Space</kbd>
      </button>
      {section && (
        <button role="menuitem" data-command={folded ? "section.expand" : "section.collapse"} onClick={act(() => editor.commands.toggleSection(pos))}>
          {folded ? "Expand Section" : "Collapse Section"} <kbd className="hide-touch">{keysOf(folded ? "section.expand" : "section.collapse")}</kbd>
        </button>
      )}
      {/* A table has Delete Table at the top. */}
      {!isTable && (
        <>
          <div className="menu-sep" role="separator" />
          <button
            role="menuitem"
            className="danger"
            data-command="block.delete"
            onClick={act(() => {
              if (tr(({ tr }) => deleteBlockAt(tr, pos))) haptic.warning();
            })}
          >
            Delete <kbd className="hide-touch">{keysOf("block.delete")}</kbd>
          </button>
        </>
      )}
      <p className="menu-hint">
        {isTable ? (
          <>
            Tab goes to the next cell, and adds a row in the last one · drag a column's edge to widen it · drag the handle to
            move the table
          </>
        ) : (
          <>
            Drag the handle to move · type <code>/</code> to turn a line into something else
          </>
        )}
      </p>
    </div>
  );
}

/**
 * The table's own options, at the top of its menu: rows and columns beside the cell holding the cursor (from
 * the grip, with the cursor elsewhere, at the end: the last row and column), the header row and column, and
 * deleting.
 */
function TableItems({ editor, pos, onClose }: { editor: TEditor; pos: number; onClose: () => void }) {
  const table = tableAt(editor.state, pos);
  if (!table) return null;
  const { from } = editor.state.selection;
  const inside = from > pos && from < pos + table.node.nodeSize;
  const ctx = { ...currentContext(), editor };
  // With the cursor elsewhere, what the commands could do once it's put in the last cell.
  const possible = (id: string) =>
    inside
      ? isEnabled(command(id), ctx)
      : id === "table.deleteRow"
        ? table.node.childCount > 1
        : id === "table.deleteColumn"
          ? (table.node.firstChild?.childCount ?? 0) > 1
          : true;
  const choose = (id: string) => () => {
    onClose();
    editor
      .chain()
      .command(({ tr }) => cursorInTable(tr, pos))
      .run();
    if (run(id) && id.startsWith("table.delete")) haptic.warning();
  };
  const title = (id: string) => command(id).title as string;
  const checked = { "table.headerRow": hasHeaderRow(table.node), "table.headerColumn": hasHeaderColumn(table.node) };
  return (
    <>
      {TABLE_ROWS.map((id) => (
        <button key={id} role="menuitem" data-command={id} disabled={!possible(id)} onClick={choose(id)}>
          {title(id)}
        </button>
      ))}
      <div className="menu-sep" role="separator" />
      {TABLE_HEADERS.map((id) => (
        <button key={id} role="menuitemcheckbox" aria-checked={checked[id]} data-command={id} onClick={choose(id)}>
          {title(id)}
          <I.Check width={15} height={15} className="check-mark" aria-hidden="true" />
        </button>
      ))}
      <div className="menu-sep" role="separator" />
      {TABLE_DELETES.map((id) => (
        <button key={id} role="menuitem" className="danger" data-command={id} disabled={!possible(id)} onClick={choose(id)}>
          {title(id)}
        </button>
      ))}
      <div className="menu-sep" role="separator" />
    </>
  );
}
