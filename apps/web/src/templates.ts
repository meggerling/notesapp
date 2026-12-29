/**
 * Templates (docs/ux-plan.md, Phase 7c): notes to start others from. A template is a note with
 * `template: true`; it lives in the Templates view and nowhere else. A note started from one gets its text
 * with {{date}} and {{time}} filled in, and the cursor where {{cursor}} was (the editor takes that out).
 */
import { noteTitle } from "@quill/shared";
import { createNote } from "./actions";
import { db, type LocalNote } from "./db";

/** Where the cursor goes in a note started from a template. */
export const CURSOR = "{{cursor}}";

/** A template's text for a new note: {{date}} and {{time}} as they are now, here. */
export function fillTemplate(body: string, at = new Date()): string {
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "full" }).format(at);
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(at);
  return body.replace(/\{\{\s*date\s*\}\}/gi, date).replace(/\{\{\s*time\s*\}\}/gi, time);
}

/** A template's name, as lists and menus show it: its title, placeholders and all. */
export const templateName = (t: LocalNote) => noteTitle(t.body) || "Untitled Template";

/** Starts a note from a template, in `folderId`. */
export const noteFromTemplate = (t: LocalNote, folderId: string | null) => createNote(folderId, fillTemplate(t.body), { lists: t.lists });

/** Saves a copy of a note as a template. */
export const saveAsTemplate = (n: LocalNote) => createNote(null, n.body, { template: true, lists: n.lists });

const task = (text = "") => `<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>${text}</p></div></li>`;
const tasks = (...items: string[]) => `<ul data-type="taskList">${items.map(task).join("")}</ul>`;
const bullets = (...items: string[]) => `<ul>${items.map((t) => `<li><p>${t}</p></li>`).join("")}</ul>`;

/** Templates to start with, from the Templates view. */
export const STARTERS: { title: string; body: string }[] = [
  {
    title: "Meeting Notes",
    body:
      "<h1>Meeting Notes · {{date}}</h1>" +
      `<p><strong>Who:</strong> ${CURSOR}</p>` +
      "<h2>Agenda</h2>" +
      bullets("") +
      "<h2>Notes</h2><p></p>" +
      "<h2>Action items</h2>" +
      tasks(""),
  },
  {
    title: "Daily Journal",
    body:
      "<h1>Journal · {{date}}</h1>" +
      "<h2>Today I want to</h2>" +
      tasks(CURSOR, "") +
      "<h2>Grateful for</h2>" +
      bullets("") +
      "<h2>Notes</h2><p></p>",
  },
  {
    title: "To-do List",
    body: "<h1>To-do</h1>" + tasks(CURSOR, "", ""),
  },
  {
    title: "Project Plan",
    body:
      "<h1>Project Plan</h1>" +
      `<p><strong>Goal:</strong> ${CURSOR}</p>` +
      "<h2>Milestones</h2>" +
      '<table><tbody><tr><th><p>Milestone</p></th><th><p>Owner</p></th><th><p>Due</p></th></tr>' +
      "<tr><td><p></p></td><td><p></p></td><td><p></p></td></tr><tr><td><p></p></td><td><p></p></td><td><p></p></td></tr></tbody></table>" +
      "<h2>Tasks</h2>" +
      tasks("") +
      "<h2>Notes</h2><p></p>",
  },
];

/** Adds the starter templates you don't have yet (by name); how many it added. */
export async function addStarterTemplates(): Promise<string[]> {
  const have = new Set(
    (await db.notes.filter((n) => !!n.template && !n.deleted && n.trashedAt === null).toArray()).map((n) => noteTitle(n.body).toLowerCase()),
  );
  const added: string[] = [];
  for (const s of STARTERS) {
    if (have.has(noteTitle(s.body).toLowerCase())) continue;
    added.push(await createNote(null, s.body, { template: true, open: false }));
  }
  return added;
}
