/**
 * Version History: a note's earlier texts, kept by the server as it's edited (NotesDB.keepVersion). Pick
 * one to read it, and Restore makes it the note's text again; what it replaces is kept as a version too,
 * so restoring can itself be undone.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { ASSISTANT_NAMES, noteTitle } from "@quill/shared";
import { noteExtensions } from "@quill/editor-schema";
import type { LocalNote } from "./db";
import { describeError } from "./account";
import { ServerError } from "./api";
import { settings } from "./settings";
import { loadVersion, loadVersions, restoreVersion, type NoteVersion } from "./sharing";
import { Sheet, SheetHeader, toast, useCloseSheet } from "./ui";
import * as I from "./icons";

const whenFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function HistorySheet({ note, onClose }: { note: LocalNote; onClose: () => void }) {
  return (
    <Sheet label="Version History" className="history-sheet" onClose={onClose} stops="medium">
      <History note={note} />
    </Sheet>
  );
}

function History({ note }: { note: LocalNote }) {
  const close = useCloseSheet();
  const me = useSyncExternalStore(settings.subscribe, settings.get).userId;
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  const [open, setOpen] = useState<{ version: NoteVersion; body: string | null } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const title = noteTitle(note.body) || "Untitled";

  useEffect(() => {
    let gone = false;
    loadVersions(note.id).then(
      (v) => !gone && setVersions(v),
      // A server from before version history answers 404.
      (e) => !gone && setError(e instanceof ServerError && e.status === 404 ? "This note has no history on this server." : describeError(e)),
    );
    return () => void (gone = true);
  }, [note.id]);

  const show = (version: NoteVersion) => {
    setError("");
    setOpen({ version, body: null });
    loadVersion(note.id, version.id).then(
      (body) => setOpen((o) => (o?.version === version ? { version, body } : o)),
      (e) => {
        setOpen((o) => (o?.version === version ? null : o));
        setError(describeError(e));
      },
    );
  };
  const by = (v: NoteVersion) =>
    v.editedBy ? ASSISTANT_NAMES[v.editedBy] : v.editorId === me ? "You" : (v.editor ?? "Someone");

  if (open) {
    const { version, body } = open;
    return (
      <>
        <SheetHeader title={whenFmt.format(version.editedAt)} />
        <div className="history-bar">
          <button className="text-btn" onClick={() => setOpen(null)}>
            <I.Back width={16} height={16} /> All versions
          </button>
          <button
            className="primary-btn small"
            disabled={busy || body === null}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                await restoreVersion(note.id, version.id);
                toast(`Restored the version from ${whenFmt.format(version.editedAt)}`);
                close();
              } catch (e) {
                setError(describeError(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Restoring…" : "Restore"}
          </button>
        </div>
        {error && <p className="error">{error}</p>}
        {body === null ? <p className="muted">Loading…</p> : <VersionText key={version.id} body={body} />}
      </>
    );
  }

  return (
    <>
      <SheetHeader title="Version History" />
      <p className="sheet-sub muted">“{title}”</p>
      {error && <p className="error">{error}</p>}
      {!versions && !error && <p className="muted">Loading…</p>}
      {versions && !versions.length && (
        <p className="muted">No earlier versions yet. They're kept as the note is edited, for up to 90 days.</p>
      )}
      {!!versions?.length && (
        <>
          <ul className="history-list">
            {versions.map((v) => (
              <li key={v.id}>
                <button onClick={() => show(v)}>
                  <span>{whenFmt.format(v.editedAt)}</span>
                  <span className="muted">{by(v)}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="muted history-hint">Versions are kept for up to 90 days. Restoring one keeps the current text as a version too.</p>
        </>
      )}
    </>
  );
}

/** The version as the editor draws it, read through the note schema (so only what a note can hold). */
function VersionText({ body }: { body: string }) {
  const editor = useEditor({ extensions: noteExtensions(), content: body, editable: false });
  return <EditorContent editor={editor} className="note-editor history-text" />;
}
