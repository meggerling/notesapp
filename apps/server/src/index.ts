import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NotesDB } from "./db.ts";
import { createApp } from "./app.ts";
import { consoleMailer, postmarkMailer, type Mailer } from "./mail.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(here, "../../../data"));
// RENDER_EXTERNAL_URL is set automatically on Render.
const PUBLIC_URL = (process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(here, "../../web/dist"));
// Set ALLOW_SIGNUPS=false to stop new accounts being created (the first account always can be).
const ALLOW_SIGNUPS = (process.env.ALLOW_SIGNUPS ?? "true").toLowerCase() !== "false";

// Email (verification and password-reset codes): POSTMARK_TOKEN and MAIL_FROM turn it on.
// Running locally without them, emails are printed to this log instead; on a hosted server they're off.
const hosted = process.env.NODE_ENV === "production" || !!process.env.RENDER;
let mailer: Mailer | undefined;
if (process.env.POSTMARK_TOKEN && process.env.MAIL_FROM) mailer = postmarkMailer(process.env.POSTMARK_TOKEN, process.env.MAIL_FROM);
else if (!hosted) mailer = consoleMailer();
const MAIL_STATUS = process.env.POSTMARK_TOKEN && process.env.MAIL_FROM ? `Postmark, from ${process.env.MAIL_FROM}` : mailer ? "printed to this log (dev)" : "off (set POSTMARK_TOKEN and MAIL_FROM)";

mkdirSync(DATA_DIR, { recursive: true });

const db = new NotesDB(join(DATA_DIR, "notes.db"));
const app = createApp({
  db,
  publicUrl: PUBLIC_URL,
  staticDir: STATIC_DIR,
  allowSignups: ALLOW_SIGNUPS,
  legacyToken: process.env.QUILL_TOKEN || undefined,
  mailer,
});

app.listen(PORT, () => {
  const users = db.userCount();
  console.log(`
  Quill Notes server running at ${PUBLIC_URL}
    Accounts: ${users}${users === 0 ? " (open the app and create the first account; it takes ownership of existing notes)" : ""}
    Sign-ups: ${ALLOW_SIGNUPS ? "open" : "closed"}
    Email: ${MAIL_STATUS}
    AI connector links are created per account in the app: Settings → Claude & ChatGPT.
`);
});
