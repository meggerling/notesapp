/**
 * The info panel (docs/ux-update-plan.md §4; ⌥⌘I, or ⓘ in the note's toolbar): the note's outline, what
 * links to it, its size and dates, and its settings. Beside the note on a wide screen; a sheet on a phone.
 */
import { useMemo, useState } from "react";
import { noteTitle } from "@quill/shared";
import type { LocalFolder, LocalNote } from "./db";
import { isMobile } from "./panes";
import { LevelOptions } from "./LevelSettings";
import { Sheet, SheetHeader } from "./ui";
import * as I from "./icons";

interface Heading {
  level: number;
  text: string;
}

/** The headings in a note's text, in order (its title, the first h1, is left out). */
export function outlineOf(body: string): Heading[] {
  const doc = new DOMParser().parseFromString(body, "text/html");
  return [...doc.body.querySelectorAll("h1, h2, h3")]
    .slice(doc.body.firstElementChild?.tagName === "H1" ? 1 : 0)
    .map((h) => ({ level: Number(h.tagName[1]), text: h.textContent?.trim() ?? "" }))
    .filter((h) => h.text);
}

/** Words, characters and minutes to read. */
export function statsOfText(body: string) {
  const doc = new DOMParser().parseFromString(body.replace(/<\/(p|h\d|li|td|th|div|blockquote)>/g, "$& "), "text/html");
  const text = (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
  const words = text ? text.split(" ").length : 0;
  return { words, characters: text.length, minutes: Math.max(1, Math.round(words / 230)) };
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface Props {
  note: LocalNote;
  folder: LocalFolder | null;
  linkedFrom: { id: string; title: string }[];
  onOpenNote: (id: string) => void;
  onClose: () => void;
}

function Body({ note, folder, linkedFrom, onOpenNote }: Props) {
  const [tab, setTab] = useState<"info" | "settings">("info");
  const outline = useMemo(() => outlineOf(note.body), [note.body]);
  const stats = useMemo(() => statsOfText(note.body), [note.body]);
  // The nth heading after the title, in the open note.
  const jump = (i: number) => {
    const all = document.querySelectorAll<HTMLElement>(".editor-pane .ProseMirror :is(h1, h2, h3)");
    const skip = all[0]?.matches("h1:first-child") ? 1 : 0;
    all[i + skip]?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  return (
    <>
      <div className="info-tabs" role="tablist" aria-label="Note info">
        <button role="tab" aria-selected={tab === "info"} onClick={() => setTab("info")}>
          Info
        </button>
        <button role="tab" aria-selected={tab === "settings"} onClick={() => setTab("settings")}>
          Settings
        </button>
      </div>
      {tab === "info" ? (
        <div className="info-body" role="tabpanel" aria-label="Info">
          <section>
            <h3>Outline</h3>
            {outline.length ? (
              <ul className="info-outline">
                {outline.map((h, i) => (
                  <li key={i}>
                    <button style={{ paddingLeft: 8 + (h.level - 1) * 12 }} onClick={() => jump(i)}>
                      {h.text}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">Headings in the note show here, to jump between them.</p>
            )}
          </section>
          <section>
            <h3>Linked From</h3>
            {linkedFrom.length ? (
              <ul className="info-outline">
                {linkedFrom.map((n) => (
                  <li key={n.id}>
                    <button onClick={() => onOpenNote(n.id)}>{n.title}</button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">No other note links to this one. Type [[ in a note to link to another.</p>
            )}
          </section>
          <section>
            <h3>About</h3>
            <dl className="info-facts">
              <dt>Words</dt>
              <dd>{stats.words.toLocaleString()}</dd>
              <dt>Characters</dt>
              <dd>{stats.characters.toLocaleString()}</dd>
              <dt>Reading time</dt>
              <dd>{stats.words ? `${stats.minutes} min` : "–"}</dd>
              <dt>Folder</dt>
              <dd>{folder?.name ?? "Unfiled"}</dd>
              <dt>Created</dt>
              <dd>{day.format(note.createdAt)}</dd>
              <dt>Edited</dt>
              <dd>{day.format(note.updatedAt)}</dd>
            </dl>
          </section>
        </div>
      ) : (
        <div className="info-body" role="tabpanel" aria-label="Settings">
          <LevelOptions level={{ kind: "note", note, folder }} />
        </div>
      )}
    </>
  );
}

export function InfoPanel(props: Props) {
  if (isMobile())
    return (
      <Sheet label="Note Info" onClose={props.onClose} className="info-sheet" stops="medium">
        <SheetHeader title={noteTitle(props.note.body) || "Untitled"} />
        <Body {...props} />
      </Sheet>
    );
  return (
    <aside className="info-panel" aria-label="Note info">
      <button className="icon-btn info-close" onClick={props.onClose} aria-label="Close note info">
        <I.Close width={16} height={16} />
      </button>
      <Body {...props} />
    </aside>
  );
}
