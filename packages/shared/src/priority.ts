// Small helpers shared by index.ts and markdown.ts.

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** List items can be flagged red (most urgent), yellow or green. */
export type Priority = "red" | "yellow" | "green";
export const PRIORITIES: readonly Priority[] = ["red", "yellow", "green"];
/** How a flag is written in Markdown/plain text: "- [ ] 🔴 Call the bank". */
export const PRIORITY_EMOJI: Record<Priority, string> = { red: "🔴", yellow: "🟡", green: "🟢" };
