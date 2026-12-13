/**
 * The session file (what the app reopens with) is written only when saved
 * state changed, a moment after the change, and at once when the window
 * closes. Before, every store change (each zoom or pan step, a tool click)
 * wrote the whole project again; with a large project the window ran out of
 * memory (Sentry ELECTRON-3J).
 */

import fs from 'fs';
import { test, expect } from '../lib/test';
import { ACCOUNTS, type Copy } from '../lib/copy';
import { openSmz, viewMicrograph } from '../lib/actions';

function sessionWrites(copy: Copy): number {
  if (!fs.existsSync(copy.logFile)) return 0;
  return (fs.readFileSync(copy.logFile, 'utf8').match(/\[Session\] Saved session state/g) ?? []).length;
}

test('zoom, pan and tool changes write nothing; a change just before quitting is there after reopening', async ({ launch, project }) => {
  const p = await project('E2E Session File', ['Grain 1']);
  const ana = await launch('Ana', ACCOUNTS.ana, { login: false });
  await openSmz(ana, p.smzPath, p.id);
  await viewMicrograph(ana, p.micrographId);

  await ana.caption('the open project reaches the session file');
  await expect.poll(() => sessionWrites(ana)).toBeGreaterThan(0);
  await ana.page.waitForTimeout(2500); // what opening the project changed is written
  const before = sessionWrites(ana);

  await ana.caption('200 zoom, pan and tool changes');
  await ana.page.evaluate(async () => {
    const app = window.__e2e?.app;
    if (!app) throw new Error('no store');
    for (let i = 0; i < 200; i++) {
      const s = app.getState();
      if (i % 10 === 0) s.setActiveTool(i % 20 === 0 ? 'polygon' : 'select');
      else if (i % 2) s.setZoom(1 + (i % 7) * 0.01);
      else s.setPan({ x: i, y: i });
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    }
    app.getState().setActiveTool('select');
  });
  await ana.page.waitForTimeout(2500);
  expect(sessionWrites(ana) - before).toBe(0);

  await ana.caption('ten changes to saved state in one go: written once');
  await ana.page.evaluate(() => {
    const s = window.__e2e?.app.getState();
    for (let i = 0; i < 10; i++) s?.setSidebarTab(i % 2 ? 'groups' : 'tags');
  });
  await ana.page.waitForTimeout(2500);
  expect(sessionWrites(ana) - before).toBe(1);

  await ana.caption('switches to the Spots tab and quits at once');
  await ana.state((e) => e.app.getState().setSidebarTab('spots'));
  await ana.close();

  const again = await launch('Ana', ACCOUNTS.ana, { login: false });
  await again.caption('reopens: same project, same micrograph, Spots tab');
  await expect.poll(() => again.state((e) => e.app.getState().project?.id ?? null)).toBe(p.id);
  expect(await again.state((e) => e.app.getState().activeMicrographId)).toBe(p.micrographId);
  expect(await again.state((e) => e.app.getState().sidebarTab)).toBe('spots');
});
