import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NotesDB } from "./db.ts";
import { createApp } from "./app.ts";
import { ApnsSender, apnsConfigFromEnv } from "./push.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(here, "../../../data"));
// RENDER_EXTERNAL_URL is set automatically on Render.
const PUBLIC_URL = (process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(here, "../../web/dist"));
// Set ALLOW_SIGNUPS=false to stop new accounts being created (the first account always can be).
const ALLOW_SIGNUPS = (process.env.ALLOW_SIGNUPS ?? "true").toLowerCase() !== "false";

mkdirSync(DATA_DIR, { recursive: true });

const db = new NotesDB(join(DATA_DIR, "notes.db"));
// Push notifications (reminder sync + "changed on another device"): see README, "Push notifications".
const apns = apnsConfigFromEnv();
const app = createApp({
  db,
  publicUrl: PUBLIC_URL,
  staticDir: STATIC_DIR,
  allowSignups: ALLOW_SIGNUPS,
  legacyToken: process.env.QUILL_TOKEN || undefined,
  pushSender: apns ? new ApnsSender(apns) : undefined,
});

app.listen(PORT, () => {
  const users = db.userCount();
  console.log(`
  Quill Notes server running at ${PUBLIC_URL}
    Accounts: ${users}${users === 0 ? " (open the app and create the first account; it takes ownership of existing notes)" : ""}
    Sign-ups: ${ALLOW_SIGNUPS ? "open" : "closed"}
    Push: ${apns ? `APNs ${apns.production ? "production" : "sandbox"} (${apns.bundleId})` : "off (set APNS_KEY_ID, APNS_TEAM_ID and APNS_KEY_PATH or APNS_KEY)"}
    AI connector links are created per account in the app: Settings → Claude & ChatGPT.
`);
});
