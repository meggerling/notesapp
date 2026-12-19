// Live editing (docs/sharing-plan.md §5.1, phase B spike): Hocuspocus on the server's own HTTP port,
// at /collab. One Yjs document per note (named by the note's id), kept in memory while anyone has it
// open and stored in SQLite (notes.ydoc) with its HTML, so everything that reads notes keeps working.
//
// Two paths into one document: live edits come over the WebSocket; a whole note pushed through
// /api/v2/sync or written by an AI tool is applied to the same document as the smallest change
// (db.onBodyWritten → applyBody), so neither overwrites the other.
import type { Server as HttpServer, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import * as Y from "yjs";
import { Hocuspocus } from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import type { NotesDB } from "./db.ts";
import { sha256 } from "./auth.ts";
import { applyHtml, encodeState, htmlToYDoc, yDocToHtml } from "./ydoc.ts";

export const COLLAB_PATH = "/collab";

export interface CollabContext {
  userId: string;
  role: string;
}

export interface CollabOptions {
  db: NotesDB;
  sessionTtlMs: number;
  /** How long after the last edit a document is stored (ms). Short in tests. */
  debounce?: number;
  maxDebounce?: number;
}

export function createCollab({ db, sessionTtlMs, debounce = 1500, maxDebounce = 10_000 }: CollabOptions) {
  const hocuspocus = new Hocuspocus<CollabContext>({
    name: "quill",
    quiet: true,
    debounce,
    maxDebounce,

    // The session token comes in the provider's `token` (browsers can't set headers on a WebSocket).
    async onAuthenticate({ token, documentName, connectionConfig }) {
      const userId = token ? db.useSession(sha256(token), sessionTtlMs) : undefined;
      if (!userId) throw new Error("signed_out");
      const role = db.roleOf(documentName, userId);
      if (!role) throw new Error("not_found");
      // Viewers get the document and live changes, but nothing they send is applied.
      if (role === "viewer") connectionConfig.readOnly = true;
      return { userId, role };
    },

    // The first time a note is opened live, the server converts its HTML, once, and stores the
    // result straight away: two separate conversions of one note would double it when they merge.
    // Access can change while someone has the note open (removed, or made a viewer). Each message
    // checks it again; a change closes the connection, and the client reconnects with what it has now.
    async beforeHandleMessage({ context, documentName, connection }) {
      if (db.roleOf(documentName, context.userId) === context.role) return;
      // Closing only this document's session leaves the provider signed out on an open socket, and
      // it never signs in again: close the socket, so it reconnects and authenticates afresh.
      setTimeout(() => connection.webSocket.close(4403, "access changed"), 0);
      throw new Error("access_changed");
    },

    async onLoadDocument({ document, documentName }) {
      const row = db.noteYdoc(documentName);
      if (!row) throw new Error("not_found");
      if (row.ydoc) {
        Y.applyUpdate(document, row.ydoc);
      } else {
        Y.applyUpdate(document, encodeState(htmlToYDoc(row.body)));
        db.saveYdoc(documentName, encodeState(document));
      }
    },

    async onStoreDocument({ document, documentName, lastContext }) {
      db.storeLive(documentName, encodeState(document), yDocToHtml(document), lastContext?.userId ?? null);
    },
  });

  /**
   * A whole new version of a note, from sync or an AI tool, merged into its Yjs document.
   *
   * Three-way: the device (or tool) edited the note as it was last stored, so the change is worked out
   * against the stored state (notes.ydoc always matches notes.body) and only that difference goes into
   * the live document. Typing that's live but not stored yet stays; making the live document equal
   * to the pushed HTML would erase it.
   */
  async function applyBody(noteId: string, html: string) {
    const row = db.noteYdoc(noteId);
    if (!row?.ydoc) return; // never opened live: the HTML is all there is
    const fork = new Y.Doc();
    Y.applyUpdate(fork, row.ydoc);
    const before = Y.encodeStateVector(fork);
    applyHtml(fork, html);
    db.saveYdoc(noteId, encodeState(fork)); // stays in step with the body the push just stored
    const change = Y.encodeStateAsUpdate(fork, before);
    fork.destroy();

    const loading = hocuspocus.loadingDocuments.get(noteId);
    if (loading) await loading;
    // Connected editors get the change at once; Hocuspocus stores the document as usual.
    const live = hocuspocus.documents.get(noteId);
    if (live) Y.applyUpdate(live, change, { source: "local" });
  }
  // The owner changed someone's role or removed them: close that person's connections to the note now,
  // rather than when they next send something (a viewer sends nothing). They reconnect with what they
  // have now, and the app syncs on this close code to pick up the new role.
  db.onAccessChanged = (noteId, userId) => {
    setTimeout(() => {
      for (const c of hocuspocus.documents.get(noteId)?.getConnections() ?? []) {
        if (c.context?.userId === userId && db.roleOf(noteId, userId) !== c.context.role) c.webSocket.close(4403, "access changed");
      }
    }, 0); // after the change is committed
  };
  db.onBodyWritten = (noteId, html) => {
    void applyBody(noteId, html).catch((e) => console.error(`Live editing: couldn't merge a synced edit into ${noteId}:`, e));
  };

  const ws = crossws({
    hooks: {
      open(peer) {
        const conn = hocuspocus.handleConnection(peer.websocket as any, peer.request as any);
        (peer as any)._hp = conn;
        (peer.websocket as any).on?.("pong", () => conn.touch());
      },
      message(peer, message) {
        (peer as any)._hp?.handleMessage(message.uint8Array());
      },
      close(peer, event) {
        (peer as any)._hp?.handleClose({ code: event.code, reason: event.reason });
      },
      error(peer, error) {
        console.error("Live editing: WebSocket error", peer.id, error);
      },
    },
  });

  return {
    hocuspocus,
    applyBody,
    /** Serves live editing on an HTTP server (the one Express listens on). */
    attach(server: HttpServer) {
      server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const path = (req.url ?? "").split("?")[0];
        if (path !== COLLAB_PATH && !path.startsWith(`${COLLAB_PATH}/`)) return void socket.destroy();
        ws.handleUpgrade(req, socket, head);
      });
    },
    /** Stores open documents and closes connections (on shutdown, and between tests). */
    async close() {
      hocuspocus.closeConnections();
      hocuspocus.flushPendingStores();
      await hocuspocus.destroy();
    },
  };
}

export type Collab = ReturnType<typeof createCollab>;
