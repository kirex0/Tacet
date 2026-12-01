/**
 * What the message box does with text that starts with a slash, with no DOM and no terminal. A command that is mistyped
 * must not be sent to the conductor as if it were chat; a message that merely starts with a path must still be sent.
 * Lives here because the terminal UI builds from src; the web GUI re-exports it for its own surface.
 */
import { parseCommand, workflowOf, type Surface } from "../core/commands.js";

/** The one leading word that counts as an attempt at a command: letters and dashes, straight after a single slash. */
const ATTEMPT = /^\/([A-Za-z][A-Za-z-]*)(?=\s|$)/;

/**
 * The command as typed (with its slash) when the text is an attempt at a command this surface does not have, or
 * undefined when it should be handled or sent as it is. `workflows` is what the agent lists, and undefined until it
 * has been read: a word cannot be called unknown while the list that might hold it is missing, so it is sent.
 */
export function unknownCommandFor(surface: Surface, input: string, workflows: Array<{ name: string }> | undefined): string | undefined {
  const text = input.trim();
  const match = ATTEMPT.exec(text);
  if (!match || !workflows) return undefined;
  if (parseCommand(text, surface) || workflowOf(text, workflows)) return undefined;
  return `/${match[1]}`;
}

export const unknownCommandLine = (command: string): string => `Unknown command ${command}. Type / to see the commands.`;
