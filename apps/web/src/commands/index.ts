/** Registers every command once; import from here (not ./registry) to use them. */
import { register } from "./registry";
import { appCommands } from "./app";
import { editorCommands } from "./editor";

register([...appCommands, ...editorCommands]);

export * from "./registry";
export { ICON_NAMES, INK_NAMES, titleOfNote } from "./app";

// For the end-to-end checks (e2e/commands.spec.mjs), in development builds only.
import { commands, currentContext, keyConflicts, primaryKey, run, singleKeys } from "./registry";
import { htmlToMarkdown, markdownToHtml } from "@quill/shared";
if (import.meta.env.DEV) {
  Object.assign(window, { __quill: { commands, currentContext, keyConflicts, primaryKey, run, singleKeys, htmlToMarkdown, markdownToHtml } });
}
