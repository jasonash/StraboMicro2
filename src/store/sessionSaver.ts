/**
 * Storage for the store's saved session (zustand persist), written to one
 * file through the main process.
 *
 * zustand calls setItem after EVERY store change (a tool click, each zoom or
 * pan step). The saved state holds the whole project, so writing it each time
 * made several copies of a large project per change (Sentry ELECTRON-3J: the
 * renderer ran out of memory inside that JSON.stringify). Here:
 *
 *  - a change to state that is not saved writes nothing (the saved fields are
 *    compared one by one, by identity, which costs nothing);
 *  - changes are written at most once per `delayMs`, the latest state only;
 *  - one write at a time, and the state becomes text once per write;
 *  - `flush()` writes what is waiting at once (before the window closes).
 *
 * No imports from the app: the test drives it in Node.
 *   npm run test:session-saver
 */

import type { PersistStorage, StorageValue } from 'zustand/middleware';

/** The session file as a whole: one JSON object, one entry per store name. */
export interface SessionFile {
  read: () => Promise<string | null | undefined>;
  write: (json: string) => Promise<unknown>;
}

export interface SessionSaverOptions {
  /** Longest wait between a change and the start of its write. */
  delayMs?: number;
  /** For the test: a timer that can be run by hand. Returns its cancel. */
  setTimer?: (run: () => void, ms: number) => () => void;
  onError?: (what: string, error: unknown) => void;
}

export interface SessionSaver<S> extends PersistStorage<S, void> {
  /** Writes what is waiting now; resolves when the file has it. */
  flush: () => Promise<void>;
}

export const SESSION_SAVE_DELAY_MS = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True when both hold the same fields with the very same values (by identity). */
export function sameFields(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) return false;
  }
  return true;
}

export function createSessionSaver<S>(file: SessionFile, options: SessionSaverOptions = {}): SessionSaver<S> {
  const delayMs = options.delayMs ?? SESSION_SAVE_DELAY_MS;
  const setTimer =
    options.setTimer ??
    ((run: () => void, ms: number): (() => void) => {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    });
  const onError = options.onError ?? ((what: string, error: unknown): void => console.error(`[Store] ${what}:`, error));

  // What the file holds, as far as this saver knows: the other entries are
  // kept as read, so a write never has to read the file again
  let entries: Record<string, unknown> = {};
  // Per store name: the state last written, and the state waiting to be written
  const written = new Map<string, StorageValue<S>>();
  const waiting = new Map<string, StorageValue<S>>();
  const removed = new Set<string>();
  // Names given a state since their last write, changed or not. flush() writes
  // these too: a field changed in place has the same identity and would
  // otherwise never reach the file
  const touched = new Set<string>();

  let cancelTimer: (() => void) | null = null;
  let writing: Promise<void> | null = null;

  const hasWork = (): boolean => waiting.size > 0 || removed.size > 0;

  const writeOnce = async (): Promise<boolean> => {
    const batch = new Map(waiting);
    const gone = new Set(removed);
    waiting.clear();
    removed.clear();
    touched.clear();
    const next: Record<string, unknown> = { ...entries };
    for (const name of gone) delete next[name];
    for (const [name, value] of batch) next[name] = value;
    try {
      await file.write(JSON.stringify(next));
      entries = next;
      for (const name of gone) written.delete(name);
      for (const [name, value] of batch) written.set(name, value);
      return true;
    } catch (error) {
      onError('Error saving to Electron storage', error);
      // Not lost: the next change, or flush(), writes it (a newer state wins)
      for (const [name, value] of batch) {
        if (!waiting.has(name) && !removed.has(name)) waiting.set(name, value);
      }
      for (const name of gone) {
        if (!waiting.has(name)) removed.add(name);
      }
      return false;
    }
  };

  const schedule = (): void => {
    if (cancelTimer !== null) return;
    cancelTimer = setTimer(() => {
      cancelTimer = null;
      void write();
    }, delayMs);
  };

  /** One write at a time; what arrives during a write waits for the next timer. */
  const write = (): Promise<void> => {
    if (writing) return writing;
    const run = (async (): Promise<void> => {
      const ok = await writeOnce();
      // After a failure the next change (or flush) tries again: no retry loop
      if (ok && hasWork()) schedule();
    })();
    writing = run.finally(() => {
      writing = null;
    });
    return writing;
  };

  return {
    getItem: async (name) => {
      try {
        const text = await file.read();
        if (!text) return null;
        const parsed: unknown = JSON.parse(text);
        if (!isRecord(parsed)) return null;
        // Entries written since the read was asked for are newer than the file
        entries = { ...parsed, ...entries };
        const value = parsed[name];
        return isRecord(value) && 'state' in value ? (value as StorageValue<S>) : null;
      } catch (error) {
        onError('Error loading from Electron storage', error);
        return null;
      }
    },

    setItem: (name, value) => {
      removed.delete(name);
      touched.add(name);
      const last = waiting.get(name) ?? written.get(name);
      if (last && last.version === value.version && sameFields(last.state, value.state)) return;
      waiting.set(name, value);
      schedule();
    },

    removeItem: (name) => {
      waiting.delete(name);
      touched.delete(name);
      removed.add(name);
      schedule();
    },

    flush: async () => {
      if (writing) await writing;
      if (cancelTimer !== null) {
        cancelTimer();
        cancelTimer = null;
      }
      for (const name of touched) {
        const value = waiting.get(name) ?? written.get(name);
        if (value) waiting.set(name, value);
      }
      if (hasWork()) await write();
    },
  };
}
