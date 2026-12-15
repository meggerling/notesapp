import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NotesDB } from "./db.ts";
import { createApp } from "./app.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(here, "../../../data"));
// RENDER_EXTERNAL_URL is set automatically on Render.
const PUBLIC_URL = (process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(here, "../../web/dist"));

mkdirSync(DATA_DIR, { recursive: true });

// The access token: QUILL_TOKEN if set, otherwise generated once and kept in the data dir.
function loadToken(): string {
  if (process.env.QUILL_TOKEN) return process.env.QUILL_TOKEN;
  const file = join(DATA_DIR, "token");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const token = randomBytes(24).toString("base64url");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  return token;
}

const token = loadToken();
const db = new NotesDB(join(DATA_DIR, "notes.db"));
const app = createApp({ db, token, publicUrl: PUBLIC_URL, staticDir: STATIC_DIR });

// Only print the token if it was generated here; a token set via QUILL_TOKEN stays out of the logs.
const shown = process.env.QUILL_TOKEN ? "<QUILL_TOKEN>" : token;

app.listen(PORT, () => {
  console.log(`
  Quill Notes server running
    App:        ${PUBLIC_URL}
    Token:      ${process.env.QUILL_TOKEN ? "(from the QUILL_TOKEN setting)" : token}
    MCP (header auth):  ${PUBLIC_URL}/mcp        (Authorization: Bearer <token>)
    MCP (URL auth):     ${PUBLIC_URL}/mcp/${shown}
`);
});
