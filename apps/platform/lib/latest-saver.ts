/**
 * Saves typed text one request at a time, always the latest value (the knowledge text editor).
 *
 * Two saves at once sent the same version and the second was refused as stale; and a save's answer refilled the
 * box, dropping letters typed while it was on its way. `dirty()` says the box is ahead of the server, so nothing
 * from the server should replace it.
 */
export interface LatestSaver<T> {
  /** Something was typed: remember it (call `flush` to save it). */
  push(value: T): void;
  /** Save the latest value; while a save is on its way, it saves again when that one is back. */
  flush(): Promise<void>;
  /** Typed but not saved yet (including a save that failed). */
  dirty(): boolean;
}

export function latestSaver<T>(
  save: (value: T) => Promise<void>,
  on: { saved?: (caughtUp: boolean) => void; failed?: (err: unknown) => void } = {},
): LatestSaver<T> {
  let latest: T | undefined;
  let edits = 0;
  let saved = 0;
  let running = false;
  const flush = async (): Promise<void> => {
    if (running || edits === saved) return;
    running = true;
    const edit = edits;
    try {
      await save(latest as T);
      saved = edit;
    } catch (err) {
      running = false;
      on.failed?.(err);
      return;
    }
    running = false;
    on.saved?.(edits === saved);
    if (edits !== saved) await flush();
  };
  return {
    push(value) {
      latest = value;
      edits += 1;
    },
    flush,
    dirty: () => edits !== saved,
  };
}
