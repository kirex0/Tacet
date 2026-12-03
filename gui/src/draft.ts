import { useCallback, useState } from "react";

/**
 * Text typed but not sent. A screen is unmounted when another is opened, and its state goes with it, so the composer
 * would come back empty after a visit to Settings. Drafts are kept here, outside React, for as long as the page is open.
 */
const drafts = new Map<string, string>();

/** The conductor composer; each worker's message box has its own. */
export const COMPOSER_DRAFT = "conversation";
export const workerDraft = (workerId: string): string => `worker:${workerId}`;

export const readDraft = (key: string): string => drafts.get(key) ?? "";

/** Empty text forgets the draft: sending, or clearing the box, leaves nothing behind. */
export function writeDraft(key: string, text: string): void {
  if (text) drafts.set(key, text);
  else drafts.delete(key);
}

export const clearDrafts = (): void => drafts.clear();

/** State for a text box that survives the box being unmounted. The same key gives the same draft back. */
export function useDraft(key: string): readonly [string, (text: string) => void] {
  const [text, setText] = useState(() => readDraft(key));
  const set = useCallback(
    (next: string) => {
      writeDraft(key, next);
      setText(next);
    },
    [key],
  );
  return [text, set] as const;
}
