/**
 * Linking a sample to StraboSamples in a synced project, against the local
 * dev server (Christine, 2026-11-30). The link gives the sample a new id:
 * a new sample, its micrographs moved to it, the old sample deleted.
 *
 *   A. The push keeps the moved micrographs and their spots in the base, so
 *      the next push sends nothing (2.0.64 forgot them and tried to create
 *      them again; the server turned every one down).
 *   B. A copy 2.0.64 left in that state repairs itself: the push is turned
 *      down, the pull that follows takes the server's state back, and the
 *      turned-down changes are gone with nothing downloaded; an edit made
 *      here meanwhile becomes a conflict to decide, not a loss.
 *   C. Nested micrographs cannot change samples on the server: the link is
 *      turned down, and nothing is deleted there (2.0.64 deleted them).
 *
 *   npm run test:link-sample
 *
 * Needs the dev Docker stack (strabo-php) with MICROSYNC_ENABLED and the
 * fixture user owner@test.strabospot.org. Uses two micrographs of the copied
 * prod folder straboMicroFiles/727. Server projects use the mscli- prefix
 * and are removed at the end (tests/microsync/client_fixture.php).
 */

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const FIXTURE = path.join(os.homedir(), 'Desktop/Work/StraboBackendDevKit/www/straboMicroFiles/727');
const SERVER = 'http://localhost';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smlink-'));
app.setPath('documents', path.join(tmp, 'Documents'));
app.setPath('userData', path.join(tmp, 'userData'));
fs.mkdirSync(path.join(tmp, 'Documents'), { recursive: true });

const E = path.join(__dirname, '../../electron');
let failures = 0;
let passes = 0;
function check(label, ok, detail = '') {
  if (ok) passes++;
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 2000)}` : ''}`);
  }
  return ok;
}
function fixture(...args) {
  const out = execFileSync('docker', ['exec', 'strabo-php', 'php', '/srv/app/www/tests/microsync/client_fixture.php', ...args.map(String)],
    { maxBuffer: 1 << 28 }).toString();
  return JSON.parse(out);
}

app.whenReady().then(async () => {
  try {
    const tokenService = require(`${E}/tokenService`);
    let stored = null;
    tokenService.getTokens = async () => (stored ? JSON.parse(JSON.stringify(stored)) : null);
    tokenService.saveTokens = async (accessToken, refreshToken, expiresIn, user) => {
      stored = { accessToken, refreshToken, expiresAt: Date.now() + expiresIn * 1000, user };
    };
    tokenService.clearTokens = async () => { stored = null; };

    const { createSyncClient, hashFile } = require(`${E}/sync/client`);
    const svc = require(`${E}/sync/syncService`);
    const sidecar = require(`${E}/sync/sidecar`);
    const ser = require(`${E}/projectSerializer`);
    const projectFolders = require(`${E}/projectFolders`);
    const { applyEntityChanges } = require(`${E}/shared/entityModel.mjs`);

    fixture('cleanup');
    const who = fixture('token');
    await tokenService.saveTokens(who.token, 'r', 3600, { pkey: String(who.pkey), email: who.email, name: 'Owner' });
    const other = createSyncClient({ restServer: SERVER, getAccessToken: async () => who.token });
    const OTHER = 'other-machine-' + crypto.randomUUID();

    // A local-only project: a reference micrograph and one child with 3 spots
    const pid = `mscli-${crypto.randomUUID()}`;
    const local = path.join(projectFolders.getStraboMicro2DataPath(), pid);
    const p0 = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'project.json'), 'utf8'));
    const ms0 = p0.datasets[0].samples[0].micrographs;
    // Two micrographs side by side (no nesting: see part C for a nested one)
    const { parentID: _nest, offsetInParent: _offset, ...flat } = ms0[1];
    const keep = [ms0[0], { ...flat, opacity: 1 }];
    p0.id = pid;
    p0.name = 'Link sample test';
    p0.datasets = [{ ...p0.datasets[0], samples: [{ ...p0.datasets[0].samples[0], micrographs: keep }] }];
    for (const sub of ['images', 'compositeThumbnails']) {
      fs.mkdirSync(path.join(local, sub), { recursive: true });
      for (const mm of keep) {
        const src = path.join(FIXTURE, sub, mm.id);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(local, sub, mm.id));
      }
    }
    fs.writeFileSync(path.join(local, 'project.json'), JSON.stringify(p0, null, 2));
    await ser.saveProjectJson(await ser.loadProjectJson(pid), pid);

    const M1 = keep[0].id;
    const M2 = keep[1].id;
    const [S1, S2, S3] = keep[1].spots.map((s) => s.id);
    const SAMPLE = p0.datasets[0].samples[0].id;

    const on = await svc.turnOn(pid, SERVER, 'manual');
    check('turn on', on.ok, JSON.stringify(on));
    const first = await svc.push(pid, SERVER, () => {});
    check('first upload', first.ok && first.ready, JSON.stringify(first));
    const folder = on.folder;
    const serverPid = on.pid;
    const base = async () => (await sidecar.loadState(folder)).base;

    /** What the app does: prepare, apply to its project, save, commit. */
    const appPull = async () => {
      const r = await svc.pull(pid, SERVER, () => {});
      if (!r.ok) throw new Error(`pull failed: ${JSON.stringify(r)}`);
      const appProject = await ser.loadProjectJson(pid);
      applyEntityChanges(appProject, r.changes, 'redo');
      await ser.saveProjectJson(appProject, pid);
      const c = await svc.commitPull(pid, r.pullId);
      if (!c.ok) throw new Error(`commit failed: ${JSON.stringify(c)}`);
      return { ...r, downloads: c.downloads };
    };
    /** Local edit, as the app saves it. */
    const appEdit = async (fn) => {
      const appProject = await ser.loadProjectJson(pid);
      fn(appProject);
      await ser.saveProjectJson(appProject, pid);
    };
    const disk = () => JSON.parse(fs.readFileSync(path.join(folder, 'project.json'), 'utf8'));
    const micro = (p, id) => p.datasets[0].samples[0].micrographs.find((m) => m.id === id);
    const otherPush = async (changes) => (await other.push(serverPid, crypto.randomUUID(), OTHER, changes)).results;
    const v = async (type, id) => (await base())[`${type}:${id}`].version;


    const state = () => sidecar.loadState(folder);
    const keysOfM2 = [`micrograph:${M2}`, `spot:${S1}`, `spot:${S2}`, `spot:${S3}`];
    const sampleOf = (p) => p.datasets[0].samples[0];
    await appPull();

    // --- A. Link: the sample takes the StraboSamples id -----------------------
    const LINKED = '17' + String(Date.now());
    await appEdit((p) => { Object.assign(sampleOf(p), { id: LINKED, existsOnServer: true }); });
    const linkPush = await svc.push(pid, SERVER, () => {});
    check('A: the link is pushed and nothing is turned down', linkPush.ok && linkPush.conflicts === 0 &&
      ((await state()).refused || []).length === 0, JSON.stringify(linkPush));
    const b1 = await base();
    check('A: the base has the new sample, not the old one', Boolean(b1[`sample:${LINKED}`]) && !b1[`sample:${SAMPLE}`]);
    check('A: the base keeps the moved micrographs and their spots',
      [`micrograph:${M1}`, ...keysOfM2].every((k) => b1[k]) && b1[`micrograph:${M2}`].parentId === LINKED,
      JSON.stringify(Object.keys(b1)));
    const snap1 = await other.snapshot(serverPid);
    const onServer = (snap, type, id) => snap.entities.find((e) => e.type === type && e.id === id);
    check('A: the server has both micrographs under the new sample and the spots',
      [M1, M2].every((id) => onServer(snap1, 'micrograph', id)?.parentId === LINKED) &&
      [S1, S2, S3].every((id) => onServer(snap1, 'spot', id)) && !onServer(snap1, 'sample', SAMPLE));
    const refsBefore = Object.keys((await state()).refs).filter((rk) => rk.startsWith(`micrograph:${M2}|`)).sort();
    check('A: the server still has the files of the moved micrograph',
      snap1.refs.some((r) => r.type === 'micrograph' && r.id === M2 && r.role === 'image') && refsBefore.length > 0, JSON.stringify(refsBefore));
    const again = await svc.push(pid, SERVER, () => {});
    check('A: the next push sends nothing and nothing is turned down', again.ok && again.pushed === 0 && again.conflicts === 0 &&
      ((await state()).refused || []).length === 0, JSON.stringify(again));
    const afterLink = await appPull();
    check('A: the pull after the link changes nothing here', afterLink.changes.length === 0, JSON.stringify(afterLink.summary));

    // --- B. A copy 2.0.64 left broken: the base forgot what was moved -----------
    {
      const st = await state();
      for (const k of keysOfM2) delete st.base[k];
      // 2.0.64 then also dropped the files it knew of them (never on the server)
      for (const rk of Object.keys(st.refs)) if (rk.startsWith(`micrograph:${M2}|`)) delete st.refs[rk];
      for (const rk of Object.keys(st.tileSources || {})) if (rk.startsWith(`micrograph:${M2}|`)) delete st.tileSources[rk];
      await sidecar.saveState(folder, st);
    }
    const broken = await svc.push(pid, SERVER, () => {});
    const refused1 = (await state()).refused || [];
    const reasons = Object.fromEntries(refused1.map((p) => [p.key, p.result.reason]));
    check('B: as in 2.0.64, the creates are turned down (exists, parent_rejected)', broken.ok && refused1.length === 4 &&
      reasons[`micrograph:${M2}`] === 'exists' && [S1, S2, S3].every((id) => reasons[`spot:${id}`] === 'parent_rejected'),
      JSON.stringify({ broken, reasons }));
    check('B: the push asks for a pull', broken.conflicts > 0, JSON.stringify(broken));
    // Meanwhile a spot is renamed here, and the image file is untouched
    await appEdit((p) => { micro(p, M2).spots.find((s) => s.id === S1).name = 'Renamed while broken'; });
    const imageBefore = fs.statSync(path.join(folder, 'images', M2)).mtimeMs;
    const repair = await appPull();
    const st2 = await state();
    check('B: the pull takes the server\'s state back into the base', keysOfM2.every((k) => st2.base[k] && st2.base[k].version > 0) &&
      st2.base[`micrograph:${M2}`].parentId === LINKED, JSON.stringify(keysOfM2.map((k) => [k, st2.base[k]?.version])));
    check('B: nothing is turned down any more', (st2.refused || []).length === 0, JSON.stringify(st2.refused));
    check('B: nothing is removed or changed here', repair.changes.length === 0 && micro(disk(), M2).spots.length === 3 &&
      micro(disk(), M2).spots.find((s) => s.id === S1).name === 'Renamed while broken', JSON.stringify(repair.summary));
    check('B: no file is fetched again', repair.downloads === 0 && fs.statSync(path.join(folder, 'images', M2)).mtimeMs === imageBefore,
      JSON.stringify({ downloads: repair.downloads, list: Object.keys(st2.downloads) }));
    const refsAfter = Object.keys(st2.refs).filter((rk) => rk.startsWith(`micrograph:${M2}|`)).sort();
    check('B: the files the server has of it are known again', JSON.stringify(refsAfter) === JSON.stringify(refsBefore),
      JSON.stringify({ refsBefore, refsAfter }));
    const conflictKeys = Object.keys(st2.conflicts || {});
    check('B: the rename made here is a conflict to decide, on that spot only', conflictKeys.length === 1 && conflictKeys[0] === `spot:${S1}` &&
      st2.conflicts[`spot:${S1}`].some((f) => JSON.stringify(f.path) === '["body","name"]' || JSON.stringify(f.path) === '["name"]'),
      JSON.stringify(st2.conflicts));
    // Keep mine: it goes up as an edit
    const fieldPaths = Object.fromEntries(st2.conflicts[`spot:${S1}`].map((f) => [JSON.stringify(f.path), 'mine']));
    const dec = await svc.decide(pid, { kind: 'conflict', key: `spot:${S1}`, choices: fieldPaths });
    if (dec.ok) {
      // Keep mine changes nothing here; the app applies, saves, then commits
      const appProject = await ser.loadProjectJson(pid);
      applyEntityChanges(appProject, dec.changes || [], 'redo');
      await ser.saveProjectJson(appProject, pid);
      await svc.decideCommit(pid, dec.decisionId);
    }
    const healed = await svc.push(pid, SERVER, () => {});
    const st3 = await state();
    check('B: after Keep mine the rename goes up and nothing is turned down', healed.ok && healed.conflicts === 0 &&
      (st3.refused || []).length === 0 && Object.keys(st3.conflicts || {}).length === 0, JSON.stringify({ dec, healed, conflicts: st3.conflicts }));
    const snap2 = await other.snapshot(serverPid);
    check('B: the server has the rename, the micrograph and all three spots', onServer(snap2, 'spot', S1)?.body.name === 'Renamed while broken' &&
      onServer(snap2, 'micrograph', M2)?.parentId === LINKED && [S2, S3].every((id) => onServer(snap2, 'spot', id)));
    const quiet = await svc.push(pid, SERVER, () => {});
    check('B: the copy is in step again (a further push sends nothing)', quiet.ok && quiet.pushed === 0 && quiet.conflicts === 0, JSON.stringify(quiet));

    // A create turned down for something the server deleted is not taken back
    {
      const GONE = crypto.randomUUID();
      const spot = { ...JSON.parse(JSON.stringify(micro(disk(), M2).spots[1])), id: GONE, name: 'Deleted elsewhere' };
      delete spot.isExpanded;
      const made = await otherPush([{ op: 'create', type: 'spot', id: GONE, parentType: 'micrograph', parentId: M2, body: spot }]);
      const removed = await otherPush([{ op: 'delete', type: 'spot', id: GONE, baseVersion: made[0].version }]);
      check('other machine made and deleted a spot', made[0].status === 'accepted' && removed[0].status === 'accepted', JSON.stringify({ made, removed }));
      await appPull();
      await appEdit((p) => { micro(p, M2).spots.push(spot); });
      const refusedPush = await svc.push(pid, SERVER, () => {});
      await appPull();
      const st4 = await state();
      check('a create of something deleted on the server stays turned down (not taken back)', refusedPush.ok &&
        (st4.refused || []).some((p) => p.key === `spot:${GONE}`) && !st4.base[`spot:${GONE}`], JSON.stringify(st4.refused));
      // Removed here again, so the next part starts with nothing waiting
      await appEdit((p) => { micro(p, M2).spots = micro(p, M2).spots.filter((x) => x.id !== GONE); });
      await svc.push(pid, SERVER, () => {});
    }
    // --- B2. Christine's order: linked again, NO pull, then 2.0.64 forgets ------
    // Her copy never pulled between the link and the update, so the pull that
    // repairs it also finds its own moves of the micrographs in the feed
    // (those are not "taken back"; the spots, unchanged since, are).
    const LINKED_B2 = '19' + String(Date.now());
    {
      await appEdit((p) => { Object.assign(sampleOf(p), { id: LINKED_B2 }); });
      const relink = await svc.push(pid, SERVER, () => {});
      check('B2: the second link is pushed', relink.ok && relink.conflicts === 0 && ((await state()).refused || []).length === 0, JSON.stringify(relink));
      const st = await state();
      const moved = Object.keys(st.base).filter((k) => k.startsWith('micrograph:') || k.startsWith('spot:'));
      for (const k of moved) delete st.base[k];
      for (const rk of Object.keys(st.refs)) if (rk.startsWith('micrograph:')) delete st.refs[rk];
      for (const rk of Object.keys(st.tileSources || {})) if (rk.startsWith('micrograph:')) delete st.tileSources[rk];
      await sidecar.saveState(folder, st);
      const turnedDown = await svc.push(pid, SERVER, () => {});
      const refusedB2 = (await state()).refused || [];
      check('B2: every micrograph and spot is turned down', turnedDown.ok && refusedB2.length === moved.length, JSON.stringify(refusedB2.map((p) => [p.key, p.result.reason])));
      // 2.0.65 opens the project: push (the turned-down items wait), pull, push
      await svc.push(pid, SERVER, () => {});
      const repairB2 = await appPull();
      const stB2 = await state();
      check('B2: the pull settles every turned-down item', (stB2.refused || []).length === 0 && moved.every((k) => stB2.base[k] && stB2.base[k].version > 0),
        JSON.stringify((stB2.refused || []).map((p) => [p.key, p.result.reason])));
      check('B2: nothing changes here and nothing is left to decide', repairB2.changes.length === 0 &&
        Object.keys(stB2.conflicts || {}).length === 0 && (stB2.questions || []).length === 0, JSON.stringify({ c: stB2.conflicts, q: stB2.questions }).slice(0, 800));
      check('B2: no file this copy already has is fetched again', repairB2.downloads === 0 && Object.keys(stB2.downloads || {}).length === 0,
        JSON.stringify(Object.keys(stB2.downloads || {})));
      check('B2: the files the server has are known again', [M1, M2].every((id) => stB2.refs[`micrograph:${id}|image`]), JSON.stringify(Object.keys(stB2.refs)));
      const quietB2 = await svc.push(pid, SERVER, () => {});
      check('B2: the copy is in step again', quietB2.ok && quietB2.pushed === 0 && quietB2.conflicts === 0 && ((await state()).refused || []).length === 0, JSON.stringify(quietB2));
    }
    // --- C. A sample whose micrographs are nested ------------------------------
    // The server does not let a micrograph with micrographs nested under it
    // change samples, so the moves are turned down. 2.0.64 still sent the
    // delete of the old sample with the versions of all beneath it, and the
    // server deleted the micrographs and their spots for everyone. Now the
    // delete names none of them, so the server answers it with a conflict
    // and keeps everything.
    {
      await appEdit((p) => { Object.assign(micro(p, M2), { parentID: M1, offsetInParent: { X: 10, Y: 10 }, scaleX: 0.5, scaleY: 0.5 }); });
      const nest = await svc.push(pid, SERVER, () => {});
      check('C: nesting pushed', nest.ok && nest.conflicts === 0 && ((await state()).refused || []).length === 0, JSON.stringify(nest));
      const LINKED2 = '18' + String(Date.now());
      await appEdit((p) => { Object.assign(sampleOf(p), { id: LINKED2 }); });
      const push = await svc.push(pid, SERVER, () => {});
      const stC = await state();
      const snapC = await other.snapshot(serverPid);
      check('C: the server still has both micrographs and the spots', [M1, M2].every((id) => onServer(snapC, 'micrograph', id)) &&
        [S1, S2, S3].every((id) => onServer(snapC, 'spot', id)));
      check('C: the moves are turned down and the old sample is not deleted', push.ok && push.conflicts > 0 &&
        (stC.refused || []).length === 2 && (stC.refused || []).every((p) => p.result.reason === 'parent_other_sample') &&
        Boolean(onServer(snapC, 'sample', LINKED_B2)) && Boolean(stC.base[`sample:${LINKED_B2}`]), JSON.stringify({ push, refused: stC.refused }).slice(0, 1500));
    }
  } catch (e) {
    failures++;
    console.log('ERROR', e && e.stack);
  }
  try { fixture('cleanup'); } catch (_) { /* reported above */ }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASSED (${passes} checks)`);
  app.exit(failures ? 1 : 0);
});
