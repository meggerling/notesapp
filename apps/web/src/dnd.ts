/**
 * Dragging with a mouse (docs/ux-plan.md §6.5–6.6): notes from the list onto a folder in the sidebar,
 * and folders up and down the sidebar. It uses the browser's own drag and drop, which also works in
 * the Mac app. Touch screens have the Move sheet and the folder menu's Move Up and Move Down instead,
 * since a long press there opens the menu.
 *
 * What's being dragged is kept here: while dragging, a page may only read the types of the data.
 */
import { noteTitle } from "@quill/shared";
import type { LocalNote } from "./db";

export type Dragged = { kind: "notes"; notes: LocalNote[] } | { kind: "folder"; id: string };

let current: Dragged | null = null;

export const dragged = () => current;

/** Rows can be dragged with a mouse or trackpad (not by touch). */
export const canDrag = () => typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;

/** Starts a drag: what it carries, and a small label under the pointer ("Pancakes", "3 Notes"). */
export function startDrag(e: React.DragEvent, what: Dragged, label?: string) {
  current = what;
  e.dataTransfer.effectAllowed = "move";
  // Some browsers start a drag only with data in it. Plain text: the titles, if it's dropped elsewhere.
  e.dataTransfer.setData("text/plain", what.kind === "notes" ? what.notes.map((n) => noteTitle(n.body)).join("\n") : (label ?? ""));
  const text = label ?? (what.kind === "notes" ? (what.notes.length === 1 ? noteTitle(what.notes[0].body) : `${what.notes.length} Notes`) : "");
  if (!text) return;
  const ghost = document.createElement("div");
  ghost.className = "drag-ghost";
  ghost.textContent = text;
  document.body.append(ghost);
  e.dataTransfer.setDragImage(ghost, 14, 14);
  // The browser takes its picture of it straight away.
  requestAnimationFrame(() => ghost.remove());
}

export function endDrag() {
  current = null;
}
