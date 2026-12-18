// Live editing (phase B spike, docs/yjs-spike.md): a note's Yjs document, kept in step with everyone
// else's through the server's /collab WebSocket. Off unless turned on for this device:
//   localStorage.setItem("quill.liveEditing", "1")
// Without a connection (offline, an older server) the editor falls back to editing HTML as before.
import { useEffect, useState } from "react";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { settings } from "./settings";
import { syncNow } from "./sync";

export const liveEditingOn = () => {
  try {
    return localStorage.getItem("quill.liveEditing") === "1";
  } catch {
    return false;
  }
};

export type LiveState = { kind: "off" } | { kind: "connecting" } | { kind: "ready"; provider: HocuspocusProvider };

/** How long to wait for the document before editing the note's HTML instead. */
const CONNECT_TIMEOUT = 5000;

const COLORS = ["#2f49d1", "#c2410c", "#0f766e", "#a21caf", "#b45309", "#15803d", "#be123c", "#0369a1"];
/** A steady colour for a person's caret. */
export function colorFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

/** Connects to the note's live document, if live editing is on. Once per mounted editor. */
export function useLiveDoc(noteId: string, wanted: boolean): LiveState {
  const [state, setState] = useState<LiveState>(() => (wanted && liveEditingOn() && settings.get().token ? { kind: "connecting" } : { kind: "off" }));

  useEffect(() => {
    if (state.kind !== "connecting") return;
    let provider: HocuspocusProvider | undefined;
    let done = false;
    const giveUp = (why: string) => {
      if (done) return;
      done = true;
      console.warn(`Live editing unavailable for this note (${why}); editing it as before.`);
      provider?.destroy();
      provider = undefined;
      setState({ kind: "off" });
    };
    const timer = setTimeout(() => giveUp("no connection"), CONNECT_TIMEOUT);
    // The server only knows notes it has: upload one just written on this device first.
    void syncNow().then(() => {
      if (done) return;
      const { serverUrl, token } = settings.get();
      provider = new HocuspocusProvider({
        url: `${serverUrl.replace(/\/$/, "").replace(/^http/, "ws")}/collab`,
        name: noteId,
        token,
        onSynced: () => {
          if (done || !provider) return;
          done = true;
          clearTimeout(timer);
          setState({ kind: "ready", provider });
        },
        onAuthenticationFailed: ({ reason }) => giveUp(reason || "not allowed"),
      });
    });
    return () => {
      done = true;
      clearTimeout(timer);
      provider?.destroy();
    };
    // Decided once per note: the editor is remounted for another note.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the note closes its connection.
  useEffect(() => () => (state.kind === "ready" ? state.provider.destroy() : undefined), [state]);
  return state;
}
