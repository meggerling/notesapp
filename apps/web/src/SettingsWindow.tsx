/**
 * The Mac app's Settings window (docs/ux-update-plan.md §4; ⌘,): Settings as a window of its own, the web
 * app's #settings page. It shares notes and settings with the app's other windows, which follow what's
 * changed here (settings.ts listens for it). Closing Settings closes the window.
 */
import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "./db";
import { SettingsSheet } from "./SettingsSheet";
import { LevelSettingsSheet, type LevelTarget } from "./LevelSettings";
import { AuthScreen } from "./AuthScreen";

export function SettingsWindow() {
  const [level, setLevel] = useState<{ kind: "note" | "folder"; id: string } | null>(null);
  const [signIn, setSignIn] = useState(false);
  // The folder or note whose settings were opened from the Folders & Notes list.
  const target = useLiveQuery(async (): Promise<LevelTarget | null> => {
    if (!level) return null;
    if (level.kind === "folder") {
      const folder = await db.folders.get(level.id);
      return folder && !folder.deleted ? { kind: "folder", folder } : null;
    }
    const note = await db.notes.get(level.id);
    if (!note || note.deleted) return null;
    return { kind: "note", note, folder: (note.folderId && (await db.folders.get(note.folderId))) || null };
  }, [level]);
  return (
    <>
      <SettingsSheet onClose={() => window.close()} onSignIn={() => setSignIn(true)} onOpenLevel={(kind, id) => setLevel({ kind, id })} />
      {target && <LevelSettingsSheet target={target} onClose={() => setLevel(null)} />}
      {signIn && <AuthScreen onClose={() => setSignIn(false)} />}
    </>
  );
}
