/**
 * First run (docs/ux-update-plan.md §4): someone new gets a "Meet ProperNotes" folder with three short
 * notes to try things in, in place of an empty app. Made once, when an account is created or the app is
 * first used without one, and only if there's nothing here yet. It's an ordinary folder: delete it when done.
 */
import { db } from "./db";
import { createFolder, createNote } from "./actions";
import { isMac } from "./platform";

const task = (t: string) => `<li data-type="taskItem" data-checked="false"><p>${t}</p></li>`;
const tasks = (...items: string[]) => `<ul data-type="taskList">${items.map(task).join("")}</ul>`;
const cmd = isMac ? "⌘" : "Ctrl+";
const opt = isMac ? "⌥⌘" : "Ctrl+Alt+";

const NOTES = [
  "<h1>Bring Claude or ChatGPT</h1>" +
    "<p>Your assistant can find, read and write your notes, once you connect it.</p>" +
    tasks(
      "Sign in, then open Settings ▸ Claude &amp; ChatGPT for the connector link",
      "Ask it: “What's on my packing list?” or “Add milk to Groceries”",
      "Keep a note or a folder to yourself: its settings ▸ Visible to Claude &amp; ChatGPT",
    ),
  "<h1>Make it yours</h1>" +
    "<p>Settings work at three levels. Each one follows the level above until you change it there.</p>" +
    "<ul>" +
    "<li><p><strong>Your defaults</strong>: Settings ▸ Lists &amp; Notes. How every note behaves.</p></li>" +
    "<li><p><strong>A folder</strong>: the folder's menu ▸ Folder Settings. For the notes in it.</p></li>" +
    "<li><p><strong>A note</strong>: the note's ••• menu ▸ Note Settings. Just that note.</p></li>" +
    "</ul>" +
    "<p>A dot marks what a folder or a note changed, with a link to put it back.</p>" +
    "<h2>Worth a look</h2>" +
    tasks("Settings ▸ Appearance: Paper or Midnight, text size, typeface", `Note info, with an outline: ${opt}I`, `Focus mode, the note alone: ${cmd}.`),
  "<h1>Start here</h1>" +
    "<p>Three notes to try things in. Check these off as you go.</p>" +
    tasks(
      "Start a note: press N, or the pencil button",
      "Type “- ” for a list, or “[ ] ” for a checklist like this one",
      "Flag what matters: an item's menu (the grip beside it) ▸ a flag",
      "Link to another note: type [[ and its title",
      `Find any command: ${cmd}K`,
      "Done here? Delete this folder: its menu ▸ Delete Folder",
    ),
];

/** Adds the Meet ProperNotes folder, once, if this device has no notes or folders yet. */
export async function welcome() {
  if ((await db.meta.get("welcomed")) || (await db.notes.count()) || (await db.folders.count())) return;
  await db.meta.put({ key: "welcomed", value: 1 });
  const folder = await createFolder("Meet ProperNotes");
  // Last made is first in the list: Start here ends up on top.
  for (const body of NOTES) await createNote(folder, body, { open: false });
}
