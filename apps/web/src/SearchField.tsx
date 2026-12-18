/**
 * The search field (docs/ux-plan.md §6.7): operators show as tokens as they're typed (an unknown one,
 * like a folder that doesn't exist, is underlined), and a list under the field (above it on a phone)
 * completes them: ↓ and ↑ choose, Return or Tab puts one in. With the field empty it lists recent
 * searches. Other keys go to the app (Return starts or opens a note, ↓ goes to the list).
 */
import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { LocalFolder } from "./db";
import type { TagInfo } from "./tags";
import type { FieldDef } from "@quill/shared";
import { applySuggestion, clearRecentSearches, recentSearches, suggest, tokenize, type Suggestion } from "./search";
import * as I from "./icons";

export function SearchField(props: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  /** Where notes can be (for in:). */
  folders: LocalFolder[];
  /** The tags in use (for #tag and tag:). */
  tags: TagInfo[];
  /** Fields (for owner:alice). */
  fields?: FieldDef[];
  placeholder: string;
  label: string;
  enterKeyHint: "go" | "search";
  /** Keys the suggestions don't use. */
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
  /** After the field, inside its box (the ⌘K button). */
  children?: ReactNode;
}) {
  const { value, folders, tags } = props;
  const fields = props.fields ?? NO_FIELDS;
  const tagKeys = useMemo(() => tags.map((t) => t.key), [tags]);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  // Escape hides the list until the search changes (or the field is left and come back to).
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [recents, setRecents] = useState<string[]>([]);
  const mirror = useRef<HTMLDivElement>(null);
  const listId = useId();

  const tokens = useMemo(() => tokenize(value, folders, tagKeys, fields), [value, folders, tagKeys, fields]);
  const hasOps = tokens.some((t) => t.kind !== "word");

  const completion = focused && value ? suggest(value, caret, folders, tags, fields) : null;
  const items: Suggestion[] = completion
    ? completion.items
    : focused && !value
      ? recents.map((r) => ({ text: r, label: r, hint: "Recent" }))
      : [];
  const open = items.length > 0 && dismissed !== value;

  const syncCaret = (el: HTMLInputElement) => {
    setCaret(el.selectionStart ?? el.value.length);
    if (mirror.current) mirror.current.scrollLeft = el.scrollLeft;
  };

  const choose = (s: Suggestion) => {
    const el = props.inputRef.current;
    // A recent search is searched again; a suggestion completes the word it's for.
    const next = completion ? applySuggestion(value, completion, s) : { text: s.text, caret: s.text.length };
    // In the field now, so the caret is in place before the next key (typing on doesn't land before it).
    flushSync(() => {
      props.onChange(next.text);
      setActive(-1);
    });
    if (el) {
      el.setSelectionRange(next.caret, next.caret);
      syncCaret(el);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
      setActive(-1);
      // Escape closes the completions; otherwise it's the app's (clear the field, then back to the list),
      // and clearing the field doesn't bring up the recent searches.
      if (open && completion) {
        e.preventDefault();
        setDismissed(value);
        return;
      }
      setDismissed("");
    }
    if (open && !e.nativeEvent.isComposing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = items.length;
        setActive((a) => (e.key === "ArrowDown" ? (a + 1 >= n ? -1 : a + 1) : a <= -1 ? n - 1 : a - 1));
        return;
      }
      const typingOp = !!completion && value.slice(completion.from, completion.to).includes(":");
      if ((e.key === "Enter" && active >= 0) || (e.key === "Tab" && !e.shiftKey && (active >= 0 || typingOp))) {
        e.preventDefault();
        choose(items[Math.max(0, active)]);
        return;
      }
    }
    props.onKeyDown(e);
  };

  return (
    <label className="search">
      <I.Search />
      <span className={"search-field" + (hasOps ? " tokens" : "")}>
        {hasOps && (
          <div className="search-mirror" ref={mirror} aria-hidden="true">
            {renderTokens(value, tokens, focused ? caret : -1)}
          </div>
        )}
        <input
          ref={props.inputRef}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          data-command="app.search"
          enterKeyHint={props.enterKeyHint}
          placeholder={props.placeholder}
          aria-label={props.label}
          value={value}
          spellCheck={false}
          onChange={(e) => {
            props.onChange(e.target.value);
            setActive(-1);
            syncCaret(e.target);
          }}
          onSelect={(e) => syncCaret(e.currentTarget)}
          onScroll={(e) => mirror.current && (mirror.current.scrollLeft = e.currentTarget.scrollLeft)}
          onFocus={(e) => {
            setFocused(true);
            setDismissed(null);
            setRecents(recentSearches());
            syncCaret(e.currentTarget);
          }}
          onBlur={() => {
            setFocused(false);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
        />
      </span>
      {props.children}
      {open && (
        <div className="search-suggest" role="listbox" id={listId} aria-label={completion ? "Suggestions" : "Recent searches"}>
          {items.map((s, i) => (
            <div
              key={s.text}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={"suggest-row" + (i === active ? " active" : "")}
              // Keep the focus in the field.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(s)}
            >
              {s.hint === "Recent" ? <I.Undo width={14} height={14} /> : <I.Search width={14} height={14} />}
              <span className="suggest-label">{s.label}</span>
              <span className="suggest-hint">{s.hint}</span>
            </div>
          ))}
          {!completion && (
            <button
              className="suggest-clear"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                clearRecentSearches();
                setRecents([]);
              }}
            >
              Clear Recent Searches
            </button>
          )}
        </div>
      )}
    </label>
  );
}

/**
 * The search with its operators marked, character for character, to draw under the (see-through) field.
 * One that isn't known (a folder that doesn't exist) is underlined, unless it's still being typed.
 */
const NO_FIELDS: FieldDef[] = [];

function renderTokens(value: string, tokens: ReturnType<typeof tokenize>, caret: number): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const t of tokens) {
    if (t.kind === "word") continue;
    if (t.start > at) out.push(value.slice(at, t.start));
    out.push(
      <span key={t.start} className={"tok" + (t.valid || t.end === caret ? "" : " bad")}>
        {value.slice(t.start, t.end)}
      </span>,
    );
    at = t.end;
  }
  out.push(value.slice(at));
  return out;
}
