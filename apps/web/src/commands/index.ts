/** Registers every command once; import from here (not ./registry) to use them. */
import { register } from "./registry";
import { appCommands } from "./app";
import { editorCommands } from "./editor";

register([...appCommands, ...editorCommands]);

export * from "./registry";
export { INK_NAMES, titleOfNote } from "./app";
