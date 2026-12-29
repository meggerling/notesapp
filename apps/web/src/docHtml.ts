// A live note's Yjs document as HTML and back, with the editor's own schema. No app state, so the
// tests use it as the app does.
import type * as Y from "yjs";
import { DOMParser as PMDOMParser, type Schema } from "@tiptap/pm/model";
import { getHTMLFromFragment } from "@tiptap/core";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { noteSchema } from "@quill/editor-schema";

/** The Y.XmlFragment the editor binds to (TipTap Collaboration's default field). */
export const FIELD = "default";

let schema: Schema | undefined;
const getSchema = () => (schema ??= noteSchema());

/** The note's HTML, as the editor would write it. */
export function htmlOf(doc: Y.Doc): string {
  const s = getSchema();
  return getHTMLFromFragment(yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), s).content, s);
}

/** Makes the document match `html` by changing only what differs, as an edit made on this device. */
export function applyHtmlTo(doc: Y.Doc, html: string) {
  // DOMParser runs no scripts and loads no images.
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const node = PMDOMParser.fromSchema(getSchema()).parse(body);
  const meta = { mapping: new Map(), isOMark: new Map() };
  doc.transact(() => updateYFragment(doc, doc.getXmlFragment(FIELD), node, meta as any), "local");
}
