// Phase B spike (docs/yjs-spike.md): checks every note in a database converts to Yjs and back without
// changing, and how big the Yjs documents would be. Read-only: run it on a COPY of the database.
//   npm run yjs-check -w @quill/server -- path/to/notes-copy.db
import { DatabaseSync } from "node:sqlite";
import { htmlToDoc, htmlToYDoc, yDocToHtml, encodeState } from "../src/ydoc.ts";

const path = process.argv[2];
if (!path) {
  console.error("Usage: npm run yjs-check -w @quill/server -- <copy of notes.db>");
  process.exit(1);
}
const db = new DatabaseSync(path, { readOnly: true });
const rows = db.prepare("SELECT id, body FROM notes WHERE deleted = 0").all() as { id: string; body: string }[];

let html = 0;
let yjs = 0;
let largest = { id: "", bytes: 0 };
const changed: { id: string; why: string }[] = [];
const failed: { id: string; error: string }[] = [];
const started = Date.now();

for (const { id, body } of rows) {
  try {
    const doc = htmlToYDoc(body);
    const back = yDocToHtml(doc);
    const bytes = encodeState(doc).length;
    html += Buffer.byteLength(body);
    yjs += bytes;
    if (bytes > largest.bytes) largest = { id, bytes };
    // Same document as the editor would load (attribute order and whitespace may differ in the HTML).
    if (!htmlToDoc(back).eq(htmlToDoc(body))) changed.push({ id, why: "the document changed on the way through Yjs" });
    else if (yDocToHtml(htmlToYDoc(back)) !== back) changed.push({ id, why: "a second conversion differs from the first" });
    doc.destroy();
  } catch (e) {
    failed.push({ id, error: String(e instanceof Error ? e.message : e) });
  }
}

const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
console.log(`${rows.length} notes in ${Date.now() - started} ms`);
console.log(`  HTML ${kb(html)}, Yjs ${kb(yjs)} (largest: ${kb(largest.bytes)}, note ${largest.id || "–"})`);
console.log(`  Converted unchanged: ${rows.length - changed.length - failed.length}`);
for (const c of changed) console.log(`  CHANGED ${c.id}: ${c.why}`);
for (const f of failed) console.log(`  FAILED ${f.id}: ${f.error}`);
process.exit(changed.length || failed.length ? 1 : 0);
