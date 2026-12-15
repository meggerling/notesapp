import { App as CapApp } from "@capacitor/app";
import { LocalNotifications } from "@capacitor/local-notifications";
import { PushNotifications } from "@capacitor/push-notifications";
import { liveQuery } from "dexie";
import { noteSnippet, noteTitle, type DeviceRegistration } from "@quill/shared";
import { db, type LocalNote } from "./db";
import { isNative, settings } from "./settings";
import { syncNow } from "./sync";
import { api } from "./api";

/**
 * Notifications on iPhone:
 *  - Reminders: a note's `remindAt` syncs like any other field, and every iPhone schedules its own
 *    local notification for it, so reminders fire with no connection. They're rescheduled or
 *    cancelled whenever the field changes (here or via sync).
 *  - Staying in sync: the app registers for push; the server sends a silent push when a note
 *    changes elsewhere, and the app syncs (see AppDelegate.swift for the background case).
 * In the browser none of this runs; reminders set there still reach the iPhone.
 */

/** Opens a note, the same way links from Claude/ChatGPT do (App.tsx watches the hash). */
function openNote(id: unknown) {
  if (typeof id === "string" && id) location.hash = `#/note/${id}`;
}

let asking: Promise<boolean> | undefined;

/** Asks for permission to show notifications, if not decided yet. Returns whether it's allowed. */
export function ensureNotificationPermission(): Promise<boolean> {
  if (!isNative) return Promise.resolve(false);
  // One question at a time: a second request while iOS is still asking answers "denied" at once.
  return (asking ??= (async () => {
    try {
      let { display } = await LocalNotifications.checkPermissions();
      if (display === "prompt" || display === "prompt-with-rationale") {
        ({ display } = await LocalNotifications.requestPermissions());
        if (display === "granted") rescheduleReminders();
      }
      return display === "granted";
    } finally {
      asking = undefined;
    }
  })());
}

// ---- reminders ------------------------------------------------------------------------------

/** Local notification ids are 32-bit ints: a stable hash of the note id. */
function notificationId(noteId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < noteId.length; i++) h = Math.imul(h ^ noteId.charCodeAt(i), 0x01000193);
  return (h >>> 1) || 1;
}

/** iOS keeps at most 64 pending local notifications per app. */
const MAX_PENDING = 60;

async function reconcileReminders(notes: LocalNote[]) {
  const now = Date.now();
  const wanted = notes
    .filter((n) => !n.deleted && n.trashedAt === null && typeof n.remindAt === "number" && n.remindAt > now)
    .sort((a, b) => a.remindAt! - b.remindAt!)
    .slice(0, MAX_PENDING)
    .map((n) => ({
      id: notificationId(n.id),
      title: noteTitle(n.body),
      body: noteSnippet(n.body, 120) || "Reminder",
      at: n.remindAt!,
      noteId: n.id,
    }));
  const byId = new Map(wanted.map((w) => [w.id, w]));

  const { notifications: pending } = await LocalNotifications.getPending();
  const isOurs = (p: { extra?: any }) => typeof p.extra?.noteId === "string";
  const stale = pending.filter((p) => {
    if (!isOurs(p)) return false;
    const w = byId.get(p.id);
    return !w || w.at !== p.extra.at || w.title !== p.title || w.body !== p.body;
  });
  if (stale.length) await LocalNotifications.cancel({ notifications: stale.map((p) => ({ id: p.id })) });

  const kept = new Set(pending.filter((p) => isOurs(p) && !stale.includes(p)).map((p) => p.id));
  const toAdd = wanted.filter((w) => !kept.has(w.id));
  if (!toAdd.length || !(await ensureNotificationPermission())) return;
  await LocalNotifications.schedule({
    notifications: toAdd.map((w) => ({
      id: w.id,
      title: w.title,
      body: w.body,
      schedule: { at: new Date(w.at), allowWhileIdle: true },
      extra: { noteId: w.noteId, at: w.at },
      threadIdentifier: "reminders",
    })),
  });
}

let latest: LocalNote[] | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let running = Promise.resolve();

/** Brings the scheduled notifications in line with the notes. Bursts (a sync applying many notes) coalesce; never two at once. */
function rescheduleReminders() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const notes = latest;
    if (notes) running = running.then(() => reconcileReminders(notes)).catch((e) => console.warn("reminders", e));
  }, 300);
}

function watchReminders() {
  liveQuery(() => db.notes.filter((n) => n.remindAt != null).toArray()).subscribe({
    next(notes) {
      latest = notes;
      rescheduleReminders();
    },
    error: (e) => console.warn("reminders", e),
  });
  // Notifications may have been turned on in the Settings app meanwhile.
  void CapApp.addListener("appStateChange", ({ isActive }) => isActive && rescheduleReminders());
  void LocalNotifications.addListener("localNotificationActionPerformed", ({ notification }) =>
    openNote(notification.extra?.noteId),
  );
}

// ---- push (sync when a note changes elsewhere) ----------------------------------------------

let deviceToken = "";
let registeredAs = "";

/** Sends this device's push token to the server, for the signed-in session. Re-sent on changes. */
async function sendDeviceToken() {
  const { token: session, changeAlerts, offline } = settings.get();
  if (!deviceToken || !session || offline) return;
  const key = `${session}|${deviceToken}|${changeAlerts}`;
  if (key === registeredAs) return;
  const body: DeviceRegistration = { token: deviceToken, platform: "ios", alerts: changeAlerts };
  try {
    await api("/api/devices", { body });
    registeredAs = key;
  } catch {
    /* offline or signed out: tried again on the next settings change or app start */
  }
}

function watchPush() {
  void PushNotifications.addListener("registration", ({ value }) => {
    deviceToken = value;
    void sendDeviceToken();
  });
  void PushNotifications.addListener("registrationError", (e) => console.warn("push registration", e.error));
  // A push while the app is open: sync now.
  void PushNotifications.addListener("pushNotificationReceived", () => void syncNow());
  // Tapped a "changed on another device" alert.
  void PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => {
    void syncNow();
    openNote(notification.data?.noteId);
  });
  // Silent push while the app was in the background (fired by AppDelegate.swift).
  window.addEventListener("quillRemoteChange", () => void syncNow());

  let wasSignedIn = false;
  const update = () => {
    const signedIn = !!settings.get().token;
    // Silent pushes need no permission; register once there's an account to sync with.
    if (signedIn && !wasSignedIn) void PushNotifications.register().catch(() => {});
    if (!signedIn) registeredAs = ""; // the server dropped the token with the session
    wasSignedIn = signedIn;
    void sendDeviceToken();
  };
  update();
  settings.subscribe(update);
}

export function startNotifications() {
  if (!isNative) return;
  watchReminders();
  watchPush();
}
