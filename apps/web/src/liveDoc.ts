// A note's Yjs document on this device (phase B, docs/sharing-plan.md §5.1): kept in local storage
// so the note opens and edits offline, and kept in step with the server's through /collab whenever
// there's a connection. No app state here (storage and the server address come in), so it runs in
// tests as it does in the app; live.ts is the app's side.
//
// What's stored per note is the whole document and one flag, `pending`: changes were made here that
// the server hasn't confirmed. There's no queue of updates: when the connection comes back, Yjs's sync
// handshake sends whatever the server is missing, and the server confirms it (Hocuspocus's
// SyncStatus), which clears the flag.
//
// A device never makes a note's first Yjs document itself, from its HTML: two devices doing that for
// the same note would merge into a doubled note. The first one always comes from the server, which
// converts each note once (apps/server/src/collab.ts).
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";

export type StoredDoc = { id: string; state: Uint8Array; pending: 0 | 1 };

export interface DocStore {
  load(id: string): Promise<StoredDoc | undefined>;
  save(doc: StoredDoc): Promise<void>;
}

export type LiveDocOptions = {
  id: string;
  /** The server's /collab WebSocket address. */
  url: string;
  token: string | (() => string);
  store: DocStore;
  /** How long to gather changes before writing them to storage. */
  saveDelay?: number;
  /** For Node, which has no WebSocket of its own in older versions. */
  WebSocketPolyfill?: unknown;
};

/** The transaction origin for state read back from storage: not a new change. */
const FROM_STORAGE = Symbol("fromStorage");

export class LiveDoc {
  readonly id: string;
  readonly doc = new Y.Doc();
  readonly provider: HocuspocusProvider;
  /** Changes made on this device that the server hasn't confirmed yet. Survives restarts. */
  pending = false;
  /** The document came from storage or from the server: it can be shown and edited. */
  known = false;
  private store: DocStore;
  private saveDelay: number;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private isDiscarded = false;
  private listeners = new Set<() => void>();

  /** Opens the note's document: what's stored on this device at once, the server's as it arrives. */
  static async open(opts: LiveDocOptions): Promise<LiveDoc> {
    return new LiveDoc(opts, await opts.store.load(opts.id));
  }

  private constructor(opts: LiveDocOptions, stored: StoredDoc | undefined) {
    this.id = opts.id;
    this.store = opts.store;
    this.saveDelay = opts.saveDelay ?? 300;
    if (stored) {
      Y.applyUpdate(this.doc, stored.state, FROM_STORAGE);
      this.pending = stored.pending === 1;
      this.known = true;
    }
    this.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin === FROM_STORAGE) return;
      if (origin !== this.provider) this.setPending(true); // typed here, not received
      this.scheduleSave();
    });
    this.provider = new HocuspocusProvider({
      url: opts.url,
      name: opts.id,
      document: this.doc,
      token: opts.token,
      ...(opts.WebSocketPolyfill ? { WebSocketPolyfill: opts.WebSocketPolyfill as any } : {}),
    });
    this.provider.on("synced", () => {
      if (!this.known) {
        this.known = true;
        this.scheduleSave();
      }
      this.checkConfirmed();
    });
    this.provider.on("unsyncedChanges", () => this.checkConfirmed());
  }

  /**
   * After a (re)connect the provider counts one change until the server confirms the reply to its
   * handshake, which carries everything made here while offline; each later change counts until
   * confirmed. At zero, while synced, the server has all of this device's changes.
   */
  private checkConfirmed() {
    if (this.pending && this.provider.synced && this.provider.unsyncedChanges === 0) {
      this.setPending(false);
      this.scheduleSave();
    }
  }

  private setPending(p: boolean) {
    if (this.pending === p) return;
    this.pending = p;
    this.listeners.forEach((l) => l());
  }

  /** Called when `pending` changes. */
  onPendingChange(l: () => void) {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  /** Resolves true once the server has every change made here, or false after `ms`. */
  whenConfirmed(ms: number): Promise<boolean> {
    if (!this.pending && this.provider.synced) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        off();
        this.provider.off("synced", check);
        resolve(ok);
      };
      const check = () => {
        if (!this.pending && this.provider.synced) done(true);
      };
      const timer = setTimeout(() => done(false), ms);
      const off = this.onPendingChange(check);
      this.provider.on("synced", check);
    });
  }

  private scheduleSave() {
    if (this.isDiscarded) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), this.saveDelay);
  }

  /** Writes the document to storage now (once it's known: before that there's nothing of this device's). */
  save(): Promise<void> {
    clearTimeout(this.saveTimer);
    if (!this.known || this.isDiscarded) return this.saving;
    const rec: StoredDoc = { id: this.id, state: Y.encodeStateAsUpdate(this.doc), pending: this.pending ? 1 : 0 };
    // One write at a time, in order, so an older state never lands after a newer one.
    this.saving = this.saving.then(() => this.store.save(rec)).catch((e) => console.error("Couldn't keep the note's document on this device", e));
    return this.saving;
  }

  /** Removed from this device: nothing more is written for it. */
  get discarded() {
    return this.isDiscarded;
  }

  /** Stops writing this document to storage (it was removed there, or replaced). */
  discard() {
    this.isDiscarded = true;
    clearTimeout(this.saveTimer);
  }

  /** Saves and disconnects. */
  async close() {
    await this.save();
    this.provider.destroy(); // and the socket it made for itself
    this.doc.destroy();
  }
}
