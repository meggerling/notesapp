// Small helpers shared by index.ts and markdown.ts.

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * List items can be flagged, most urgent first: red, yellow, green, then blue, purple and gray. A note
 * offers the first few of them (its Flag Colours, 3 to 6: see listRules.ts); a flag beyond those still shows.
 */
export type Priority = "red" | "yellow" | "green" | "blue" | "purple" | "gray";
export const PRIORITIES: readonly Priority[] = ["red", "yellow", "green", "blue", "purple", "gray"];
/** How a flag is written in Markdown/plain text: "- [ ] 🔴 Call the bank". */
export const PRIORITY_EMOJI: Record<Priority, string> = { red: "🔴", yellow: "🟡", green: "🟢", blue: "🔵", purple: "🟣", gray: "⚪" };
export const PRIORITY_NAMES: Record<Priority, string> = { red: "Red", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple", gray: "Gray" };
export const isPriority = (v: unknown): v is Priority => (PRIORITIES as readonly unknown[]).includes(v);

/** How many flag colours a note can offer: at least the original three, at most all of them. */
export const MIN_FLAGS = 3;
export const MAX_FLAGS = PRIORITIES.length;
/** The colours offered when a note offers `count` of them: the most urgent ones. */
export const flagColours = (count: number): readonly Priority[] =>
  PRIORITIES.slice(0, Math.min(MAX_FLAGS, Math.max(MIN_FLAGS, Math.round(count) || MIN_FLAGS)));
