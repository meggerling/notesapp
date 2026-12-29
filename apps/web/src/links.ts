/**
 * Links in notes: to the web, to email and phone, and to other notes (as the same address Copy Link
 * gives, …/#/note/<id>, so assistants can follow them too).
 */
import { noteTitle, safeHref } from "@quill/shared";
import { settings } from "./settings";
import { currentContext } from "./commands";

/** The note a link points to, if it's a link to a note. */
export function noteIdOf(href: string): string | null {
  return /#\/note\/([\w-]+)\/?$/.exec(href)?.[1] ?? null;
}

export const noteHref = (id: string) => `${settings.get().serverUrl.replace(/\/+$/, "")}/#/note/${id}`;

/**
 * What someone typed or pasted as a link, as an address: "example.com" is a web address, "me@x.com" an
 * email. Null if it can't be one.
 */
export function normalizeHref(input: string): string | null {
  const t = input.trim();
  if (!t) return null;
  if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(t)) return `mailto:${t}`;
  if (/^\+?[\d\s().-]{6,}$/.test(t)) return `tel:${t.replace(/[^\d+]/g, "")}`;
  const direct = safeHref(t);
  if (direct) return direct;
  // "example.com/path": a web address without its https://.
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(t) && !/\s/.test(t)) return `https://${t}`;
  return null;
}

/** Opens a link: a note in ProperNotes, anything else in the browser (the Mac and iPhone apps hand it on). */
export function openLink(href: string) {
  const id = noteIdOf(href);
  if (id) {
    currentContext().app.open(id);
    return;
  }
  const safe = safeHref(href);
  if (safe) window.open(safe, "_blank", "noopener,noreferrer");
}

/** "example.com/some/path", for showing a link without its scheme. */
export function shortHref(href: string): string {
  const id = noteIdOf(href);
  if (id) {
    const n = currentContext().notes.find((x) => x.id === id);
    return n ? `Note: ${noteTitle(n.body) || "Untitled"}` : "A note";
  }
  return href.replace(/^(https?:\/\/)?(www\.)?/i, "").replace(/^mailto:/i, "").replace(/\/$/, "");
}
