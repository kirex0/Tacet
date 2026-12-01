/**
 * What the message box does with text that starts with a slash, with no DOM. The rule is shared with the terminal UI;
 * here it is asked for this surface.
 */
import { unknownCommandFor, unknownCommandLine } from "../../src/tui/slash.js";

export { unknownCommandLine };

/** The command as typed when it is a mistyped one on the web GUI; see `unknownCommandFor`. */
export const unknownCommand = (input: string, workflows: Array<{ name: string }> | undefined): string | undefined => unknownCommandFor("gui", input, workflows);
