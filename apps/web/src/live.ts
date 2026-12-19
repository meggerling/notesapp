// Live editing (phase B, docs/sharing-plan.md §5): a note's Yjs document, kept on this device
// (localDocs.ts) and in step with everyone else's through the server's /collab WebSocket.
//
// A note opened live once on this device stays live here: it opens at once from what's stored, edits
// offline, and sends its changes when the connection comes back. Opening a note live for the first time
// needs the connection (the first document always comes from the server), and either a note someone
// besides the owner can edit (db.ts editedTogether) or, for any other note, turning it on for this
// device:
//   localStorage.setItem("quill.liveEditing", "1")
// Otherwise the editor edits the note's HTML as before.
import { useEffect, useState } from "react";
import type { LiveDoc } from "./liveDoc";
import { acquire, loadLocalDocIds, mayHaveLocalDoc, onAccessChanged, release, sendPendingDocs } from "./localDocs";
import { db } from "./db";
import { settings } from "./settings";
import { syncNow, syncStatus } from "./sync";

export const liveEditingOn = () => {
  try {
    return localStorage.getItem("quill.liveEditing") === "1";
  } catch {
    return false;
  }
};

export type LiveState = { kind: "off" } | { kind: "connecting" } | { kind: "ready"; doc: LiveDoc };

/** How long to wait for a note's first document from the server before editing its HTML instead. */
const CONNECT_TIMEOUT = 5000;

const COLORS = ["#2f49d1", "#c2410c", "#0f766e", "#a21caf", "#b45309", "#15803d", "#be123c", "#0369a1"];
/** A steady colour for a person's caret. */
export function colorFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

/**
 * The note's live document, if it has one or can get one. Once per mounted editor. `together`: the note
 * is shared for editing, so it goes live whether or not this device has live editing turned on.
 */
export function useLiveDoc(noteId: string, wanted: boolean, together = false): LiveState {
  const allowed = () => together || liveEditingOn();
  const [state, setState] = useState<LiveState>(() =>
    // Decided at once when this device has no document for the note and won't get one: no blank frame.
    wanted && settings.get().token && (allowed() || mayHaveLocalDoc(noteId) !== false) ? { kind: "connecting" } : { kind: "off" },
  );

  useEffect(() => {
    if (state.kind !== "connecting") return;
    let cancelled = false;
    let held = false;
    const off = (why?: string) => {
      if (why) console.warn(`Live editing unavailable for this note (${why}); editing it as before.`);
      if (held) release(noteId);
      held = false;
      setState({ kind: "off" });
    };
    void (async () => {
      const stored = await db.ydocs.get(noteId).catch(() => undefined);
      if (cancelled) return;
      if (!stored) {
        if (!allowed()) return off();
        if (!navigator.onLine) return off("offline");
        // The server only knows notes it has: upload one just written on this device first.
        await syncNow();
        if (cancelled) return;
        // Couldn't reach it (offline, or the server is down): don't keep the note blank waiting.
        if (syncStatus.get().kind !== "synced") return off("server not reachable");
      }
      const ld = await acquire(noteId);
      held = true;
      if (cancelled) return;
      if (ld.known) return setState({ kind: "ready", doc: ld });
      // First time live on this device: wait for the server's document.
      const why = await new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve("no connection"), CONNECT_TIMEOUT);
        const done = (r: string) => {
          clearTimeout(timer);
          ld.provider.off("synced", onSynced);
          ld.provider.off("authenticationFailed", onDenied);
          resolve(r);
        };
        const onSynced = () => done("");
        const onDenied = ({ reason }: { reason: string }) => done(reason || "not allowed");
        ld.provider.on("synced", onSynced);
        ld.provider.on("authenticationFailed", onDenied);
      });
      if (cancelled) return;
      if (why) off(why);
      else setState({ kind: "ready", doc: ld });
    })();
    return () => {
      cancelled = true;
      if (held) release(noteId);
    };
    // Decided once per note: the editor is remounted for another note.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return state;
}

/** After each sync, send what live notes that aren't open got while offline. */
export function startLiveDocs() {
  void loadLocalDocIds().catch(() => {});
  onAccessChanged(() => void syncNow());
  syncStatus.subscribe(() => {
    if (syncStatus.get().kind === "synced") void sendPendingDocs();
  });
}
