/**
 * Move to Folder as a sheet (docs/ux-plan.md Phase 5), for touch: from a note row's swipe, its
 * long-press menu, or the folder button in a note on a phone. Each folder is a row with its ink; the
 * one the note is in is ticked. Picking one moves the notes (with Undo) and puts the sheet away.
 */
import { folderInk, noteTitle } from "@quill/shared";
import type { LocalFolder, LocalNote } from "./db";
import { currentContext, run } from "./commands";
import { Sheet, SheetHeader, useCloseSheet } from "./ui";
import * as I from "./icons";

export function MoveSheet({ notes, folders, onClose }: { notes: LocalNote[]; folders: LocalFolder[]; onClose: () => void }) {
  return (
    <Sheet label="Move to Folder" onClose={onClose} stops="medium">
      <SheetHeader title="Move to Folder" />
      {notes.length > 0 && (
        <p className="sheet-sub muted">{notes.length === 1 ? `“${noteTitle(notes[0].body)}”` : `${notes.length} notes`}</p>
      )}
      <FolderChoices notes={notes} folders={folders} />
    </Sheet>
  );
}

function FolderChoices({ notes, folders }: { notes: LocalNote[]; folders: LocalFolder[] }) {
  const close = useCloseSheet();
  const from = new Set(notes.map((n) => n.folderId));
  const here = from.size === 1 ? [...from][0] : undefined;
  return (
    <div className="choice-list" role="group" aria-label="Folders">
      {[null, ...folders].map((f) => {
        const id = f?.id ?? null;
        return (
          <button
            key={id ?? "unfiled"}
            className="choice-row"
            data-command="note.moveTo"
            aria-current={id === here || undefined}
            onClick={() => {
              run("note.moveTo", id, { ...currentContext(), targets: notes });
              close();
            }}
          >
            <i className={"dot" + (f ? "" : " hollow")} data-ink={f ? folderInk(f) : undefined} />
            <span className="choice-name">{f?.name ?? "Unfiled"}</span>
            {id === here && <I.Check width={18} height={18} className="choice-check" />}
          </button>
        );
      })}
    </div>
  );
}
