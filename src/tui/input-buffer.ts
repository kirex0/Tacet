/**
 * Pure cursor-aware, multi-line input buffer for the terminal UI.
 * Kept free of Ink/Node dependencies so cursor movement, edits, and multi-line splitting are unit-testable.
 */

export interface InputState {
  text: string;
  cursor: number;
}

export interface RenderedInputLine {
  before: string;
  /** Present only on the line that currently holds the cursor. */
  cursorChar?: string;
  after: string;
}

export const emptyInput = (): InputState => ({ text: "", cursor: 0 });
export const setInputText = (text: string): InputState => ({ text, cursor: text.length });

const clamp = (cursor: number, length: number) => Math.max(0, Math.min(cursor, length));

/** Inserts `chunk` at the cursor, normalising CRLF/CR to LF for multi-line pastes. */
export function insertText(state: InputState, chunk: string): InputState {
  if (!chunk) return state;
  const normalized = chunk.replace(/\r\n?/g, "\n");
  const pos = clamp(state.cursor, state.text.length);
  const text = state.text.slice(0, pos) + normalized + state.text.slice(pos);
  return { text, cursor: pos + normalized.length };
}

/** Deletes the character immediately before the cursor. */
export function backspaceChar(state: InputState): InputState {
  const pos = clamp(state.cursor, state.text.length);
  if (pos === 0) return state;
  return { text: state.text.slice(0, pos - 1) + state.text.slice(pos), cursor: pos - 1 };
}

/** Deletes the character at the cursor. */
export function deleteForwardChar(state: InputState): InputState {
  const pos = clamp(state.cursor, state.text.length);
  if (pos >= state.text.length) return state;
  return { text: state.text.slice(0, pos) + state.text.slice(pos + 1), cursor: pos };
}

export function moveLeft(state: InputState): InputState {
  return { text: state.text, cursor: Math.max(0, clamp(state.cursor, state.text.length) - 1) };
}

export function moveRight(state: InputState): InputState {
  return { text: state.text, cursor: Math.min(state.text.length, clamp(state.cursor, state.text.length) + 1) };
}

/** Moves the cursor to the start of the current line (Home / Ctrl+A). */
export function moveLineStart(state: InputState): InputState {
  const pos = clamp(state.cursor, state.text.length);
  const prevNl = state.text.lastIndexOf("\n", pos - 1);
  return { text: state.text, cursor: prevNl === -1 ? 0 : prevNl + 1 };
}

/** Moves the cursor to the end of the current line (End / Ctrl+E). */
export function moveLineEnd(state: InputState): InputState {
  const pos = clamp(state.cursor, state.text.length);
  const nextNl = state.text.indexOf("\n", pos);
  return { text: state.text, cursor: nextNl === -1 ? state.text.length : nextNl };
}

/** Deletes from the cursor to the end of the current line (Ctrl+K), or removes the newline if already at line end. */
export function killToLineEnd(state: InputState): InputState {
  const pos = clamp(state.cursor, state.text.length);
  if (pos >= state.text.length) return state;
  const nextNl = state.text.indexOf("\n", pos);
  if (nextNl === -1) return { text: state.text.slice(0, pos), cursor: pos };
  if (nextNl === pos) return { text: state.text.slice(0, pos) + state.text.slice(pos + 1), cursor: pos };
  return { text: state.text.slice(0, pos) + state.text.slice(nextNl), cursor: pos };
}

/**
 * Replaces a trailing backslash right before the cursor with a newline (`\` + Enter),
 * or returns undefined if the character before the cursor is not `\`.
 */
export function continueWithBackslash(state: InputState): InputState | undefined {
  const pos = clamp(state.cursor, state.text.length);
  if (pos === 0 || state.text[pos - 1] !== "\\") return undefined;
  return { text: state.text.slice(0, pos - 1) + "\n" + state.text.slice(pos), cursor: pos };
}

/** Splits the buffer into lines and locates the cursor on its line for rendering. */
export function renderInputLines(state: InputState): RenderedInputLine[] {
  const pos = clamp(state.cursor, state.text.length);
  const rawLines = state.text.split("\n");
  const out: RenderedInputLine[] = [];
  let offset = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]!;
    const end = offset + line.length;
    if (pos >= offset && pos <= end) {
      const col = pos - offset;
      out.push({
        before: line.slice(0, col),
        cursorChar: col < line.length ? line[col]! : " ",
        after: col < line.length ? line.slice(col + 1) : "",
      });
    } else {
      out.push({ before: line, after: "" });
    }
    offset = end + 1; // +1 for the "\n"
  }

  return out;
}
