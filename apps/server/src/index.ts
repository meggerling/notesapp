import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NotesDB } from "./db.ts";
import { COLLAB_PATH, createCollab } from "./collab.ts";
import { createApp } from "./app.ts";
import { ApnsSender, apnsConfigFromEnv } from "./push.ts";
import { AppleAuth } from "./apple.ts";
import { consoleMailer, resendMailer, type Mailer } from "./mail.ts";
import { googleProvider, type OAuthProvider } from "./oauth.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(here, "../../../data"));
// RENDER_EXTERNAL_URL is set automatically on Render.
const PUBLIC_URL = (process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
// Published notes, ideally on a domain of their own (see publish.ts). Defaults to PUBLIC_URL.
const PUBLISH_URL = (process.env.PUBLISH_URL || PUBLIC_URL).replace(/\/$/, "");
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(here, "../../web/dist"));
// Set ALLOW_SIGNUPS=false to stop new accounts being created (the first account always can be).
const ALLOW_SIGNUPS = (process.env.ALLOW_SIGNUPS ?? "true").toLowerCase() !== "false";

// Sign in with Apple. APPLE_CLIENT_IDS: accepted token audiences (the iOS bundle ID; add a Services ID
// for the web later). APPLE_SIGN_IN=false turns it off. The key settings are only for revoking access
// when an account is deleted, which the App Store requires: APPLE_TEAM_ID, APPLE_KEY_ID, and the .p8
// key as a file path (APPLE_PRIVATE_KEY_PATH) or its text (APPLE_PRIVATE_KEY). Never commit the key.
const APPLE_CLIENT_IDS = (process.env.APPLE_CLIENT_IDS ?? "com.meggerling.notes").split(",").map((s) => s.trim()).filter(Boolean);
const appleKey =
  process.env.APPLE_PRIVATE_KEY?.replace(/\\n/g, "\n") ||
  (process.env.APPLE_PRIVATE_KEY_PATH ? readFileSync(process.env.APPLE_PRIVATE_KEY_PATH, "utf8") : undefined);
const apple =
  (process.env.APPLE_SIGN_IN ?? "true").toLowerCase() !== "false" && APPLE_CLIENT_IDS.length
    ? new AppleAuth({
        clientIds: APPLE_CLIENT_IDS,
        teamId: process.env.APPLE_TEAM_ID,
        keyId: process.env.APPLE_KEY_ID,
        privateKey: appleKey,
      })
    : undefined;
// Email (verification and password-reset codes): RESEND_API_KEY and MAIL_FROM turn it on.
// Running locally without them, emails are printed to this log instead; on a hosted server they're off.
const hosted = process.env.NODE_ENV === "production" || !!process.env.RENDER;
let mailer: Mailer | undefined;
if (process.env.RESEND_API_KEY && process.env.MAIL_FROM) mailer = resendMailer(process.env.RESEND_API_KEY, process.env.MAIL_FROM);
else if (!hosted) mailer = consoleMailer();
const MAIL_STATUS = process.env.RESEND_API_KEY && process.env.MAIL_FROM ? `Resend, from ${process.env.MAIL_FROM}` : mailer ? "printed to this log (dev)" : "off (set RESEND_API_KEY and MAIL_FROM)";

// Sign in with Google: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET from a Google Cloud OAuth client
// (type "Web application") whose authorised redirect URI is PUBLIC_URL/api/auth/oauth/google/callback.
const oauthProviders: OAuthProvider[] = [];
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  oauthProviders.push(
    googleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      redirectUri: `${PUBLIC_URL}/api/auth/oauth/google/callback`,
    }),
  );
}
// Other web origins a sign-in may return to (comma-separated). Locally, the Vite dev server.
const APP_ORIGINS = (process.env.APP_ORIGINS ?? (hosted ? "" : "http://localhost:5173"))
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

mkdirSync(DATA_DIR, { recursive: true });

const db = new NotesDB(join(DATA_DIR, "notes.db"));
// Push notifications (reminder sync + "changed on another device"): see README, "Push notifications".
const apns = apnsConfigFromEnv();
// Live editing (Yjs): off unless LIVE_EDITING=1. See src/collab.ts and docs/yjs-spike.md.
const LIVE_EDITING = process.env.LIVE_EDITING === "1";
const app = createApp({
  db,
  publicUrl: PUBLIC_URL,
  publishUrl: PUBLISH_URL,
  reportEmail: process.env.REPORT_EMAIL || undefined,
  staticDir: STATIC_DIR,
  allowSignups: ALLOW_SIGNUPS,
  legacyToken: process.env.QUILL_TOKEN || undefined,
  pushSender: apns ? new ApnsSender(apns) : undefined,
  apple,
  mailer,
  // Sharing with edit access needs notes that merge: only with live editing.
  editSharing: LIVE_EDITING,
  mcpLog: (line) => console.log(line),
  oauthProviders,
  appOrigins: APP_ORIGINS,
});

const collab = LIVE_EDITING ? createCollab({ db, sessionTtlMs: 182 * 86_400_000 }) : undefined;

const httpServer = app.listen(PORT, () => {
  const users = db.userCount();
  console.log(`
  ProperNotes server running at ${PUBLIC_URL}
    Accounts: ${users}${users === 0 ? " (open the app and create the first account; it takes ownership of existing notes)" : ""}
    Sign-ups: ${ALLOW_SIGNUPS ? "open" : "closed"}
    Push: ${apns ? `APNs ${apns.production ? "production" : "sandbox"} (${apns.bundleId})` : "off (set APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_PATH or APNS_KEY)"}
    Sign in with Apple: ${apple ? `on (${APPLE_CLIENT_IDS.join(", ")})${apple.canRevoke ? "" : ", but APPLE_TEAM_ID / APPLE_KEY_ID / APPLE_PRIVATE_KEY(_PATH) aren't set, so deleted accounts can't be revoked at Apple"}` : "off"}
    Email: ${MAIL_STATUS}
    Sign in with: ${oauthProviders.map((p) => p.name).join(", ") || "password only (set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET for Google)"}
    Live editing: ${LIVE_EDITING ? `on, at ${PUBLIC_URL.replace(/^http/, "ws")}${COLLAB_PATH}` : "off (LIVE_EDITING=1 turns it on)"}
    Published notes: ${PUBLISH_URL === PUBLIC_URL ? `${PUBLISH_URL}/p/… (set PUBLISH_URL to give them a domain of their own)` : `${PUBLISH_URL}/p/…`}
    AI connector links are created per account in the app: Settings → Connected Apps (or Connector Link).
`);
});
if (collab) collab.attach(httpServer);

// Stopping (a deploy, ctrl-C): what people typed in the last seconds is only in memory, so store it first.
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  httpServer.close();
  setTimeout(() => process.exit(0), 5000).unref(); // whatever happens below, don't hang the deploy
  await collab?.close().catch((e) => console.error("Live editing: couldn't close cleanly:", e));
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
