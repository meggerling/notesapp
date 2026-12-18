/**
 * Tags (docs/ux-plan.md, Phase 7): "#word" anywhere in a note's text tags the note, as in Apple Notes
 * and Bear. A tag starts with a letter and goes on with letters, digits, _, - and /; a slash nests it
 * (#work/clients is under #work). It has to start a word: "C#", "a#b" and "example.com/#top" aren't
 * tags. Text in code and in links doesn't count. Tags are the same whatever their case.
 */

/** A tag where it is in some text: what comes before it (kept), then the tag without its "#". */
const TAG = /(^|[\s([{"'“‘,;:])#(\p{L}[\p{L}\p{N}_\-/]*)/gu;

/** A tag as it's kept: without a "/" or "-" at its end (from "#work/" or "#to-"), and with no "//". */
export function cleanTag(raw: string): string {
  return raw.replace(/\/{2,}/g, "/").replace(/[/-]+$/, "");
}

/** Its key: tags that differ only in case are one tag. */
export const tagKey = (tag: string) => tag.toLowerCase();

/** Whether `tag` is `parent` or under it (#work/clients is under #work). Both as keys. */
export const tagWithin = (tag: string, parent: string) => tag === parent || tag.startsWith(parent + "/");

/** Every tag in some plain text, each once (the first way it's written), in order. */
export function tagsInText(text: string): string[] {
  const seen = new Map<string, string>();
  for (const m of text.matchAll(TAG)) {
    const tag = cleanTag(m[2]);
    if (tag && !seen.has(tagKey(tag))) seen.set(tagKey(tag), tag);
  }
  return [...seen.values()];
}

/** Where each tag is in some text: [start, end) of "#tag", for highlighting. */
export function tagRanges(text: string): { from: number; to: number; tag: string }[] {
  const out: { from: number; to: number; tag: string }[] = [];
  for (const m of text.matchAll(TAG)) {
    const tag = cleanTag(m[2]);
    if (!tag) continue;
    const from = m.index + m[1].length;
    out.push({ from, to: from + 1 + tag.length, tag });
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

/** The tags in a note's HTML, leaving out code and link text. */
export function noteTags(html: string): string[] {
  if (!html.includes("#")) return [];
  // As the editor sees it: formatting doesn't split words (<b>x</b>#y is "x#y", not a tag); blocks do.
  // Link and inline code text stand in as a letter, so a tag can't start right after one either.
  const text = html
    .replace(/<pre[\s\S]*?<\/pre>/gi, " ")
    .replace(/<code[\s\S]*?<\/code>/gi, "x")
    .replace(/<a\b[\s\S]*?<\/a>/gi, "x")
    .replace(/<\/?(?:b|strong|i|em|u|s|del|strike|mark|span|sub|sup)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]);
  return tagsInText(text);
}

/**
 * The text with one tag (and the tags under it) renamed, or with `to` null, taken out. Only whole
 * tags change: renaming #work leaves #workshop alone. Used on text nodes, never on HTML.
 */
export function replaceTag(text: string, from: string, to: string | null): string {
  const key = tagKey(from);
  const GONE = "\u0000";
  const out = text.replace(TAG, (whole, before: string, raw: string) => {
    const tag = cleanTag(raw);
    if (!tagWithin(tagKey(tag), key)) return whole;
    const rest = raw.slice(tag.length); // a "/" or "-" that ended it
    if (to === null) return before + GONE;
    return `${before}#${to}${tag.slice(from.length)}${rest}`;
  });
  // A tag taken out from between two words leaves one space; at either end, none.
  return to === null ? out.replace(/(\s?)\u0000(\s?)/g, (_, a: string, b: string) => (a && b ? a : "")) : out;
}
