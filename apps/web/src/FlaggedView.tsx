import { useMemo, useState } from "react";
import { PRIORITIES, flagName, folderInk, noteTitle } from "@quill/shared";
import { flagVars, listRulesOf, settings } from "./settings";
import type { LocalFolder, LocalNote } from "./db";
import { flaggedItems, setFlaggedItemChecked, type FlaggedItem } from "./actions";
import { toast } from "./ui";


/** Every open flagged item across the notes, by colour. Tick checklist items off in place. */
export function FlaggedView(props: {
  notes: LocalNote[];
  folders: LocalFolder[];
  onOpen: (item: FlaggedItem) => void;
  /** Search terms: only items (or notes) containing all of them. */
  terms: string[];
}) {
  const { notes, terms } = props;
  const items = useMemo(() => notes.flatMap((n) => flaggedItems(n)), [notes]);
  const byId = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const shown = items.filter((i) => {
    if (!terms.length) return true;
    const hay = (i.text + " " + noteTitle(byId.get(i.noteId)?.body ?? "")).toLowerCase();
    return terms.every((t) => hay.includes(t));
  });

  if (!items.length) {
    return (
      <div className="note-list">
        <p className="list-empty">
          Nothing flagged. Start a list item with <code>!!!</code>, <code>!!</code> or <code>!</code> to flag it red, yellow or
          green, and it shows up here.
        </p>
      </div>
    );
  }
  return (
    <div className="note-list flagged">
      {PRIORITIES.map((p) => {
        const group = shown.filter((i) => i.priority === p);
        if (!group.length) return null;
        return (
          <section key={p} className="note-group">
            <h2 className="group-title flag-heading" data-flag={p}>
              {/* Your defaults' name for the flag: notes and folders can have their own (each item shows its note's colour). */}
              <i /> {flagName(settings.get().listDefaults, p)} <span className="count">{group.length}</span>
            </h2>
            <ul>
              {group.map((i) => (
                <li key={`${i.noteId}:${i.index}`}>
                  <Item item={i} note={byId.get(i.noteId)!} folders={props.folders} onOpen={props.onOpen} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {!shown.length && <p className="list-empty">No flagged items match.</p>}
    </div>
  );
}

function Item({ item, note, folders, onOpen }: { item: FlaggedItem; note: LocalNote; folders: LocalFolder[]; onOpen: (i: FlaggedItem) => void }) {
  const [ticking, setTicking] = useState(false);
  const folder = note.folderId ? folders.find((f) => f.id === note.folderId) : undefined;
  const label = item.text || "Untitled item";
  return (
    <div className={"flag-item" + (ticking ? " ticking" : "")} data-flag={item.priority} style={flagVars(listRulesOf(note))}>
      {item.task ? (
        <button
          className="check-box"
          role="checkbox"
          aria-checked={ticking}
          aria-label={`Check off ${label}`}
          disabled={ticking}
          onClick={() => {
            setTicking(true);
            // Let the tick draw before the item leaves the list.
            setTimeout(async () => {
              const undo = await setFlaggedItemChecked(item, true);
              if (undo) toast(`Checked off “${label}”`, undo);
              else setTicking(false);
            }, 420);
          }}
        />
      ) : (
        <span className="bullet-mark" aria-hidden="true" />
      )}
      <button className="flag-text" onClick={() => onOpen(item)}>
        <span>{label}</span>
        <small>
          <i className={"dot" + (folder ? "" : " hollow")} data-ink={folder ? folderInk(folder) : undefined} />
          {noteTitle(note.body)}
        </small>
      </button>
    </div>
  );
}
