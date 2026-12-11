/**
 * The store's session file (src/store/sessionSaver.ts): a change to state
 * that is not saved writes nothing, changes are written at most once per
 * delay, one write at a time, flush() writes what is waiting.
 * Sentry ELECTRON-3J: the whole project was made into text on every store
 * change.
 *
 *   npm run test:session-saver
 */

import { createSessionSaver, sameFields } from '../src/store/sessionSaver.ts';

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else {
    failures++;
    console.log(`  FAIL  ${label}\n        ${JSON.stringify(detail)}`);
  }
}

interface Saved {
  project: { name: string; spots: number[] } | null;
  theme: string;
}

const NAME = 'strabomicro-storage';
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A session file in memory, timers run by hand, writes that can be held open. */
function rig(initial: string | null = null) {
  let content = initial;
  const writes: string[] = [];
  let reads = 0;
  let hold: (() => void) | null = null;
  let holdNext = false;
  let failNext = false;
  const timers: Array<{ run: () => void; ms: number; cancelled: boolean }> = [];
  const errors: string[] = [];
  const saver = createSessionSaver<Saved>(
    {
      read: async () => {
        reads++;
        return content;
      },
      write: async (json) => {
        if (failNext) {
          failNext = false;
          throw new Error('disk full');
        }
        if (holdNext) {
          holdNext = false;
          await new Promise<void>((resolve) => {
            hold = resolve;
          });
        }
        content = json;
        writes.push(json);
      },
    },
    {
      delayMs: 1000,
      setTimer: (run, ms) => {
        const timer = { run, ms, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      onError: (what) => errors.push(what),
    }
  );
  return {
    saver,
    writes,
    errors,
    reads: () => reads,
    content: () => content,
    pendingTimers: () => timers.filter((t) => !t.cancelled).length,
    /** Runs the timers that are due, then lets the write finish. */
    runTimers: async () => {
      for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run();
      await tick();
    },
    holdNextWrite: () => {
      holdNext = true;
    },
    release: async () => {
      hold?.();
      hold = null;
      await tick();
    },
    failNextWrite: () => {
      failNext = true;
    },
  };
}

const project = { name: 'P', spots: [1, 2, 3] };
const state = (over: Partial<Saved> = {}): Saved => ({ project, theme: 'dark', ...over });
const savedIn = (json: string | null): Saved | undefined => (json ? JSON.parse(json)[NAME]?.state : undefined);

// ---- sameFields
check('same fields, same values', sameFields(state(), state()));
check('a field with another identity differs', !sameFields(state(), state({ project: { ...project } })));
check('another number of fields differs', !sameFields({ a: 1 }, { a: 1, b: undefined }));
check('null and an object differ', !sameFields(null, {}));

// ---- nothing is written at the moment of a change
{
  const r = rig();
  r.saver.setItem(NAME, { state: state() });
  await tick();
  check('a change writes nothing by itself', r.writes.length === 0);
  check('a change starts one timer of 1000 ms', r.pendingTimers() === 1);
  await r.runTimers();
  check('the timer writes it', r.writes.length === 1 && savedIn(r.content())?.project?.name === 'P', r.writes);
  check('a write never reads the file', r.reads() === 0);
}

// ---- THE BUG: store changes that are not saved (tool, zoom, pan)
{
  const r = rig();
  r.saver.setItem(NAME, { state: state() });
  await r.runTimers();
  for (let i = 0; i < 500; i++) r.saver.setItem(NAME, { state: state() });
  check('500 changes to state that is not saved: no timer', r.pendingTimers() === 0);
  await r.runTimers();
  check('500 changes to state that is not saved: no write', r.writes.length === 1, r.writes.length);
}

// ---- many saved changes in one second: one write, the latest state
{
  const r = rig();
  for (let i = 0; i < 50; i++) r.saver.setItem(NAME, { state: state({ theme: `t${i}` }) });
  check('50 saved changes: one timer', r.pendingTimers() === 1);
  await r.runTimers();
  check('50 saved changes: one write', r.writes.length === 1, r.writes.length);
  check('the write holds the latest state', savedIn(r.content())?.theme === 't49');
}

// ---- back to the written state before the timer: still correct on disk
{
  const r = rig();
  r.saver.setItem(NAME, { state: state({ theme: 'dark' }) });
  await r.runTimers();
  r.saver.setItem(NAME, { state: state({ theme: 'light' }) });
  r.saver.setItem(NAME, { state: state({ theme: 'dark' }) });
  await r.runTimers();
  check('changed and changed back: the file has the last state', savedIn(r.content())?.theme === 'dark');
}

// ---- one write at a time; a change during a write goes into the next one
{
  const r = rig();
  r.holdNextWrite();
  r.saver.setItem(NAME, { state: state({ theme: 'a' }) });
  await r.runTimers();
  check('the first write is under way', r.writes.length === 0);
  r.saver.setItem(NAME, { state: state({ theme: 'b' }) });
  r.saver.setItem(NAME, { state: state({ theme: 'c' }) });
  await r.runTimers();
  check('no second write while the first is under way', r.writes.length === 0);
  await r.release();
  check('the first write finished', r.writes.length === 1 && savedIn(r.writes[0])?.theme === 'a');
  check('what arrived meanwhile waits for a timer', r.pendingTimers() === 1);
  await r.runTimers();
  check('and is written once, the latest state', r.writes.length === 2 && savedIn(r.content())?.theme === 'c', r.writes);
  check('nothing left to do', r.pendingTimers() === 0);
}

// ---- flush: before the window closes
{
  const r = rig();
  r.saver.setItem(NAME, { state: state({ theme: 'closing' }) });
  await r.saver.flush();
  check('flush writes what is waiting at once', r.writes.length === 1 && savedIn(r.content())?.theme === 'closing');
  check('flush cancels the timer', r.pendingTimers() === 0);
  await r.saver.flush();
  check('flush with nothing new writes nothing', r.writes.length === 1);
}
{
  const r = rig();
  r.holdNextWrite();
  r.saver.setItem(NAME, { state: state({ theme: 'a' }) });
  await r.runTimers();
  r.saver.setItem(NAME, { state: state({ theme: 'b' }) });
  const flushed = r.saver.flush();
  await r.release();
  await flushed;
  check('flush during a write: waits for it, then writes the rest', r.writes.length === 2 && savedIn(r.content())?.theme === 'b', r.writes);
  check('flush during a write leaves no timer', r.pendingTimers() === 0);
}
{
  // A field changed in place keeps its identity; flush still writes it
  const r = rig();
  const mine = { name: 'P', spots: [1] };
  r.saver.setItem(NAME, { state: state({ project: mine }) });
  await r.runTimers();
  mine.name = 'renamed in place';
  r.saver.setItem(NAME, { state: state({ project: mine }) });
  check('a change in place starts no timer', r.pendingTimers() === 0);
  await r.saver.flush();
  check('flush writes a change made in place', savedIn(r.content())?.project?.name === 'renamed in place');
}

// ---- a failed write is not lost
{
  const r = rig();
  r.failNextWrite();
  r.saver.setItem(NAME, { state: state({ theme: 'kept' }) });
  await r.runTimers();
  check('a failed write is reported', r.errors.length === 1 && r.writes.length === 0, r.errors);
  check('a failed write does not retry by itself', r.pendingTimers() === 0);
  await r.saver.flush();
  check('flush writes what failed', savedIn(r.content())?.theme === 'kept');
}
{
  const r = rig();
  r.failNextWrite();
  r.saver.setItem(NAME, { state: state({ theme: 'old' }) });
  await r.runTimers();
  r.saver.setItem(NAME, { state: state({ theme: 'newer' }) });
  await r.runTimers();
  check('after a failed write the next change writes the newer state', savedIn(r.content())?.theme === 'newer');
}

// ---- reading (app start)
{
  const stored = JSON.stringify({ [NAME]: { state: state({ theme: 'light' }), version: 0 }, other: { keep: true } });
  const r = rig(stored);
  const got = await r.saver.getItem(NAME);
  check('getItem returns the stored state', got?.state.theme === 'light' && got?.version === 0, got);
  check('getItem of a name that is not there', (await r.saver.getItem('nope')) === null);
  r.saver.setItem(NAME, { state: state({ theme: 'dark' }), version: 0 });
  await r.runTimers();
  const after = JSON.parse(r.content() ?? '{}');
  check('other entries of the file are kept', after.other?.keep === true && after[NAME].state.theme === 'dark', after);
}
{
  const r = rig('not json {');
  check('a damaged file reads as nothing', (await r.saver.getItem(NAME)) === null && r.errors.length === 1);
  const empty = rig(null);
  check('no file reads as nothing', (await empty.saver.getItem(NAME)) === null && empty.errors.length === 0);
}

// ---- removeItem
{
  const stored = JSON.stringify({ [NAME]: { state: state() }, other: 1 });
  const r = rig(stored);
  await r.saver.getItem(NAME);
  r.saver.removeItem(NAME);
  await r.runTimers();
  const after = JSON.parse(r.content() ?? '{}');
  check('removeItem takes the entry out and keeps the others', !(NAME in after) && after.other === 1, after);
  r.saver.setItem(NAME, { state: state() });
  await r.runTimers();
  check('a state set after a removal is written', savedIn(r.content())?.theme === 'dark');
}

console.log(`\nsessionSaver: ${passes} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
