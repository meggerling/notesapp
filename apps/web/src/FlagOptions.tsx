/**
 * Choosing flags: how many a note offers, and each one's colour and name. The same controls at every
 * level (Settings ▸ Lists for your defaults, a folder's List Options, a note's), each showing what it
 * would follow from the level outside it until it sets its own.
 */
import { useEffect, useRef, useState } from "react";
import { MAX_FLAG_NAME, flagColours, flagName, noteListRules, type FlagLooks, type ListRules, type Priority } from "@quill/shared";
import { FLAG_COUNTS, flagVars } from "./settings";

/** A flag's colour in the current theme (Paper or Midnight), when you haven't chosen one. */
function themeColor(p: Priority): string {
  // Your colours go on <body> and below (App.tsx); <html> keeps the theme's.
  return getComputedStyle(document.documentElement).getPropertyValue(`--flag-${p}`).trim() || "#888888";
}

/** The flags offered under `rules`, as a row of the small tabs flags are drawn with. */
export function FlagDots({ rules }: { rules: ListRules }) {
  return (
    <span className="flag-dots" aria-hidden="true" style={flagVars(rules)}>
      {flagColours(rules.flagCount).map((p) => (
        <i key={p} data-flag={p} />
      ))}
    </span>
  );
}

/** 3 · 4 · 5 · 6: how many flags to offer. */
export function FlagCountPicker({ value, onChange, command }: { value: number; onChange: (n: number) => void; command?: string }) {
  return (
    <div className="flag-counts" role="radiogroup" aria-label="Number of flags">
      {FLAG_COUNTS.map((n) => (
        <button key={n} type="button" className="flag-count" role="radio" aria-checked={value === n} data-command={command} onClick={() => onChange(n)}>
          {n}
        </button>
      ))}
    </div>
  );
}

/**
 * A colour well that reports the colour once it's picked, not on every step of dragging through the
 * picker (each report is a saved change, with its own Undo).
 */
function ColorWell({ value, label, onPick }: { value: string; label: string; onPick: (hex: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const el = ref.current!;
    const done = () => pick.current(el.value.toLowerCase());
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  // Not controlled by React, so dragging doesn't snap back; kept in step with `value` from outside.
  useEffect(() => {
    if (ref.current && ref.current.value.toLowerCase() !== value) ref.current.value = value;
  }, [value]);
  return <input ref={ref} type="color" className="flag-well" defaultValue={value} aria-label={label} title={label} />;
}

/** A flag's name: saved when you leave the field or press Return; Escape puts it back. */
function NameField({ value, placeholder, label, onSave }: { value: string; placeholder: string; label: string; onSave: (name: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => {
    const name = text.replace(/\s+/g, " ").trim();
    if (name !== value) onSave(name);
  };
  return (
    <input
      type="text"
      className="flag-name"
      value={text}
      placeholder={placeholder}
      maxLength={MAX_FLAG_NAME}
      aria-label={label}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setText(value);
          e.stopPropagation();
        }
      }}
    />
  );
}

/**
 * One row per flag offered: its colour, its name, and ↺ to go back to what the level outside gives it.
 * `outer`: the rules from outside this level (for your defaults, the built-in ones). `own`: this level's
 * own flag looks. `onChange` gets the whole new set for this level (null: none of its own).
 */
export function FlagEditor({
  outer,
  own,
  count,
  outerName,
  onChange,
}: {
  outer: ListRules;
  own: FlagLooks | null | undefined;
  count: number;
  /** What ↺ goes back to: "your defaults", "the folder's", "the built-in one". */
  outerName: string;
  onChange: (flags: FlagLooks | null) => void;
}) {
  const mine = own ?? {};
  const rules = noteListRules(outer, { flags: mine });
  const set = (p: Priority, look: { color?: string; name?: string }) => {
    const next: FlagLooks = { ...mine, [p]: { ...mine[p], ...look } };
    // An empty name means "none of my own".
    if (look.name === "") delete next[p]!.name;
    if (!next[p]!.color && !next[p]!.name) delete next[p];
    onChange(Object.keys(next).length ? next : null);
  };
  const reset = (p: Priority) => {
    const next = { ...mine };
    delete next[p];
    onChange(Object.keys(next).length ? next : null);
  };
  return (
    <div className="flag-editor">
      {flagColours(count).map((p, i) => {
        const name = flagName(rules, p);
        // The name it would have without one of its own: what it gets from outside, or its colour's name.
        const nameless: FlagLooks = { ...mine };
        if (mine[p]?.color) nameless[p] = { color: mine[p]!.color };
        else delete nameless[p];
        const unnamed = flagName(noteListRules(outer, { flags: nameless }), p);
        return (
          <div key={p} className="flag-edit-row">
            <span className="flag-rank" aria-hidden="true">
              {i + 1}
            </span>
            <ColorWell value={rules.flags[p]?.color ?? themeColor(p)} label={`Colour of flag ${i + 1} (${name})`} onPick={(color) => set(p, { color })} />
            <NameField value={mine[p]?.name ?? ""} placeholder={unnamed} label={`Name of flag ${i + 1}`} onSave={(n) => set(p, { name: n })} />
            <button
              type="button"
              className="icon-btn flag-reset"
              disabled={!mine[p]}
              onClick={() => reset(p)}
              aria-label={`Flag ${i + 1}: back to ${outerName}`}
              title={`Back to ${outerName}`}
            >
              ↺
            </button>
          </div>
        );
      })}
    </div>
  );
}
