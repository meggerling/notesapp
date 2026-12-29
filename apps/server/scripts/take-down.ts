// Takes down a published note that breaks the rules (phishing, spam, illegal content): the page stops
// at once and the note can't be published again. The owner keeps the note itself.
// Run it on the machine that holds the database:
//   npm run take-down -w @quill/server -- <page link or token>
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NotesDB } from "../src/db.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(here, "../../../data"));

const arg = process.argv[2];
if (!arg) {
  console.error("Usage: npm run take-down -w @quill/server -- <page link or token>");
  process.exit(1);
}
const token = arg.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop()!;

const db = new NotesDB(join(DATA_DIR, "notes.db"));
const done = db.takeDown(token);
if (!done) {
  console.error(`No published page with the token ${token}.`);
  process.exit(1);
}
const owner = done.ownerId ? db.getUser(done.ownerId) : undefined;
console.log(`Taken down. Note ${done.noteId}, owned by ${owner ? `${owner.username} (${owner.id})` : "an account that no longer exists"}.`);
