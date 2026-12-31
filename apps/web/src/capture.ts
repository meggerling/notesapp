/**
 * Quick capture on the iPhone (docs/ux-plan.md, Phase 7d). The share extension and the widgets are
 * programs of their own: they can't reach the notes, which live in the app's web view. So they meet the
 * app in its App Group (ios/App/Shared/CaptureStore.swift), through the QuickCapture plugin:
 *
 *  - the share extension leaves what's shared in an inbox there; the app turns each into a note when it
 *    opens or comes back to the front (then it syncs like any other);
 *  - the app keeps a snapshot there of its latest notes and its folders, for the widgets to show and the
 *    share extension to offer;
 *  - the widgets open the app with propernotes:// links (captureText.ts parseAppLink), which App follows.
 */
import { Capacitor, registerPlugin } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { liveQuery } from "dexie";
import { noteSnippet, noteTitle, sortFolders } from "@quill/shared";
import { createNote, deleteForever } from "./actions";
import { db } from "./db";
import { captureBody, parseAppLink, type AppLink, type Capture } from "./captureText";
import { statsOf } from "./stats";
import { toast } from "./ui";

/** What the widgets show and the share extension offers (CaptureStore.Snapshot in Swift). */
interface Snapshot {
  notes: { id: string; title: string; snippet: string; pinned: boolean; updatedAt: number; tasks: number; done: number }[];
  folders: { id: string; name: string }[];
}

/** The plugin in the iOS app target (ios/App/App/QuickCapturePlugin.swift). Lists go as JSON text. */
interface QuickCapturePlugin {
  /** What was shared and not yet added, oldest first: (Capture & { id })[]. */
  pendingCaptures(): Promise<{ json: string }>;
  /** These are notes now. */
  removeCaptures(opts: { ids: string[] }): Promise<void>;
  /** Saves the Snapshot and has the widgets redraw. */
  setSnapshot(opts: { json: string }): Promise<void>;
  /** The propernotes:// link an action left for the app (Siri, Shortcuts, a control), once. */
  takeLink(): Promise<{ url?: string }>;
  /** "link": an action left one while the app was running. */
  addListener(event: "link", cb: () => void): Promise<unknown>;
}
const QuickCapture = registerPlugin<QuickCapturePlugin>("QuickCapture");

const WIDGET_NOTES = 8;

// ---- propernotes:// links --------------------------------------------------------------------

const linkListeners = new Set<(link: AppLink) => void>();
/** A link that came before the app was listening (it opened the app). */
let waiting: AppLink | null = null;
/** iOS can hand over the same link twice when it starts the app (the launch link, then the event). */
let lastLink = { url: "", at: 0 };

function follow(url: string) {
  if (url === lastLink.url && Date.now() - lastLink.at < 3000) return;
  lastLink = { url, at: Date.now() };
  const link = parseAppLink(url);
  if (!link) return;
  if (linkListeners.size) linkListeners.forEach((l) => l(link));
  else waiting = link;
}

/** Calls `cb` with each propernotes:// link the app is opened with (one already waiting, first). */
export function onAppLink(cb: (link: AppLink) => void): () => void {
  linkListeners.add(cb);
  if (waiting) {
    const link = waiting;
    waiting = null;
    cb(link);
  }
  return () => linkListeners.delete(cb);
}

// ---- The share sheet's inbox -----------------------------------------------------------------

let taking = false;

/**
 * Turns what was shared into notes: in the folder chosen if it's still there, otherwise Unfiled. Each leaves
 * the inbox once its note is saved, so none is lost if the app is closed halfway.
 */
async function takeCaptures() {
  if (taking) return;
  taking = true;
  try {
    const captures = JSON.parse((await QuickCapture.pendingCaptures()).json) as (Capture & { id: string })[];
    if (!captures.length) return;
    const places = new Set((await db.folders.filter((f) => !f.deleted && !f.query).toArray()).map((f) => f.id));
    const made: string[] = [];
    let title = "";
    for (const c of captures) {
      const body = captureBody(c);
      title = noteTitle(body);
      made.push(await createNote(c.folderId && places.has(c.folderId) ? c.folderId : null, body, { open: false }));
      await QuickCapture.removeCaptures({ ids: [c.id] });
    }
    toast(made.length === 1 ? `Added “${title || "New Note"}” from the share sheet` : `Added ${made.length} notes from the share sheet`, async () => {
      for (const id of made) await deleteForever(id);
    });
  } catch {
    /* no plugin (an older build): nothing to take */
  } finally {
    taking = false;
  }
}

// ---- The widgets' snapshot -------------------------------------------------------------------

function publishSnapshot() {
  let last = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  liveQuery(async () => ({
    notes: await db.notes.filter((n) => !n.deleted && n.trashedAt === null && !n.template).toArray(),
    folders: await db.folders.filter((f) => !f.deleted && !f.query).toArray(),
  })).subscribe({
    next: ({ notes, folders }) => {
      clearTimeout(timer);
      // Typing changes the open note many times a second: the widgets get it once it settles.
      timer = setTimeout(() => {
        const snapshot: Snapshot = {
          notes: notes
            .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
            .slice(0, WIDGET_NOTES)
            .map((n) => {
              const { tasks, done } = statsOf(n);
              return { id: n.id, title: noteTitle(n.body), snippet: noteSnippet(n.body, 90), pinned: n.pinned, updatedAt: n.updatedAt, tasks, done };
            }),
          folders: sortFolders(folders).map((f) => ({ id: f.id, name: f.name })),
        };
        const json = JSON.stringify(snapshot);
        if (json === last) return;
        last = json;
        void QuickCapture.setSnapshot({ json }).catch(() => {});
      }, 1000);
    },
  });
}

/** On the iPhone: follow propernotes:// links, take what was shared, and keep the widgets' snapshot. */
export function startQuickCapture() {
  if (Capacitor.getPlatform() !== "ios") return;
  void CapApp.getLaunchUrl().then((r) => r?.url && follow(r.url));
  void CapApp.addListener("appUrlOpen", ({ url }) => follow(url));
  void takeCaptures();
  // Siri, Shortcuts and the Control Center controls leave their link with the plugin (ios Shared/Intents.swift).
  const takeLink = () => void QuickCapture.takeLink().then((r) => r.url && follow(r.url), () => {});
  takeLink();
  void QuickCapture.addListener("link", takeLink);
  void CapApp.addListener("appStateChange", ({ isActive }) => {
    if (!isActive) return;
    void takeCaptures();
    takeLink();
  });
  publishSnapshot();
}
