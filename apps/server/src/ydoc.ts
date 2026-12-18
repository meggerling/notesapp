// Notes as Yjs documents (docs/sharing-plan.md §5): converting HTML to Yjs and back on the server,
// with exactly the editor's schema, and applying a whole new version of a note (an older client's
// push, an AI tool's write) as the smallest change, so it merges with live edits instead of
// replacing them.
import * as Y from "yjs";
import { generateHTML, generateJSON } from "@tiptap/html/server";
import { prosemirrorJSONToYDoc, updateYFragment, yDocToProsemirrorJSON } from "@tiptap/y-tiptap";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { noteExtensions, noteSchema } from "@quill/editor-schema";

/** The Y.XmlFragment the editor binds to (TipTap Collaboration's default field). */
export const FIELD = "default";

const extensions = noteExtensions();
let schema: Schema | undefined;
const getSchema = () => (schema ??= noteSchema());

/** HTML → ProseMirror document, parsed with the editor's schema (unknown markup is dropped, as the editor would). */
export function htmlToDoc(html: string): PMNode {
  return getSchema().nodeFromJSON(generateJSON(html || "<p></p>", extensions));
}

/** A new Yjs document holding the note. Run once per note, on the server only (see collab.ts). */
export function htmlToYDoc(html: string): Y.Doc {
  return prosemirrorJSONToYDoc(getSchema(), htmlToDoc(html).toJSON(), FIELD);
}

export function yDocToHtml(doc: Y.Doc): string {
  return generateHTML(yDocToProsemirrorJSON(doc, FIELD) as any, extensions);
}

/**
 * Makes the document match `html` by changing only what differs (y-tiptap's own reconciliation,
 * the same one the editor uses for local edits). Concurrent edits elsewhere in the note survive.
 */
export function applyHtml(doc: Y.Doc, html: string, origin: unknown = "applyHtml") {
  const node = htmlToDoc(html);
  const meta = { mapping: new Map(), isOMark: new Map() };
  doc.transact(() => updateYFragment(doc, doc.getXmlFragment(FIELD), node, meta as any), origin);
}

/** The whole document as one compact update: what's stored. Deleted content is already garbage-collected. */
export const encodeState = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);

export function decodeState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}
