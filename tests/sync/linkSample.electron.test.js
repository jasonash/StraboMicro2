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

    // A create turned down for something the server has as DELETED is not
    // "taken back" by the pull (it is not live there); the push asks the
    // server to bring it back instead (part D, E), and this copy's version
    // goes up as an edit
    {
      const GONE = crypto.randomUUID();
      const spot = { ...JSON.parse(JSON.stringify(micro(disk(), M2).spots[1])), id: GONE, name: 'Deleted elsewhere' };
      delete spot.isExpanded;
      const made = await otherPush([{ op: 'create', type: 'spot', id: GONE, parentType: 'micrograph', parentId: M2, body: spot }]);
      const removed = await otherPush([{ op: 'delete', type: 'spot', id: GONE, baseVersion: made[0].version }]);
      check('other machine made and deleted a spot', made[0].status === 'accepted' && removed[0].status === 'accepted', JSON.stringify({ made, removed }));
      await appPull();
      await appEdit((p) => { micro(p, M2).spots.push({ ...spot, name: 'Made here again' }); });
      const broughtBack = await svc.push(pid, SERVER, () => {});
      await appPull();
      await svc.push(pid, SERVER, () => {});
      await appPull();
      const st4 = await state();
      const snap4 = await other.snapshot(serverPid);
      check('a create of something deleted on the server brings it back there, with this copy\'s version', broughtBack.ok && broughtBack.restored > 0 &&
        (st4.refused || []).length === 0 && (st4.questions || []).length === 0 && Boolean(st4.base[`spot:${GONE}`]) &&
        onServer(snap4, 'spot', GONE)?.body.name === 'Made here again', JSON.stringify({ broughtBack, refused: st4.refused, q: st4.questions, c: st4.conflicts }).slice(0, 1200));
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
    // --- D. Linked again to an id this project gave up (Christine, 2026-12-01) ---
    // Unlinking deletes the sample's StraboSamples id on the server, and the
    // server never creates a deleted id again. 2.0.65 asked "You deleted
    // Sample ... on another computer" and showed the new sample as not
    // accepted; Delete it and Discard my change then deleted the micrographs
    // and spots. Now the server brings the id back and the link goes up.
    const settled = async (label) => {
      await appPull();
      const after = await svc.push(pid, SERVER, () => {});
      await appPull();
      const st = await state();
      check(`${label}: nothing is turned down and nothing is left to decide`, after.ok && (st.refused || []).length === 0 &&
        (st.questions || []).length === 0 && Object.keys(st.conflicts || {}).length === 0 && (st.restores || []).length === 0,
        JSON.stringify({ after, refused: st.refused, questions: st.questions, conflicts: st.conflicts, restores: st.restores }).slice(0, 1500));
      const quietNow = await svc.push(pid, SERVER, () => {});
      check(`${label}: the copy is in step (a further push sends nothing)`, quietNow.ok && quietNow.pushed === 0 && quietNow.conflicts === 0, JSON.stringify(quietNow));
      return other.snapshot(serverPid);
    };
    let givenUp = LINKED_B2;
    for (const pullBetween of [false, true]) {
      const label = pullBetween ? 'D2 (a pull between)' : 'D1';
      const UNLINKED = crypto.randomUUID();
      await appEdit((p) => { Object.assign(sampleOf(p), { id: UNLINKED, existsOnServer: false }); });
      const unlink = await svc.push(pid, SERVER, () => {});
      check(`${label}: the unlink is pushed`, unlink.ok && unlink.conflicts === 0 && ((await state()).refused || []).length === 0, JSON.stringify(unlink));
      if (pullBetween) await appPull();
      await appEdit((p) => { Object.assign(sampleOf(p), { id: givenUp, existsOnServer: true, sampleNotes: `linked again ${label}` }); });
      const relinked = await svc.push(pid, SERVER, () => {});
      check(`${label}: the server brings the given-up id back, nothing stays turned down`, relinked.ok && relinked.restored > 0 &&
        ((await state()).refused || []).length === 0, JSON.stringify({ relinked, refused: (await state()).refused }));
      const snapD = await settled(label);
      check(`${label}: the server has the sample under the given-up id, with the micrographs, the spots and the edit`,
        onServer(snapD, 'sample', givenUp)?.body.sampleNotes === `linked again ${label}` && !onServer(snapD, 'sample', UNLINKED) &&
        [M1, M2].every((id) => onServer(snapD, 'micrograph', id)?.parentId === givenUp) && [S1, S2, S3].every((id) => onServer(snapD, 'spot', id)),
        JSON.stringify(snapD.entities.filter((e) => e.type === 'sample' || e.type === 'micrograph').map((e) => [e.type, e.id, e.parentId])));
      check(`${label}: nothing is lost here`, sampleOf(disk()).id === givenUp && sampleOf(disk()).micrographs.length === 2 && micro(disk(), M2).spots.length === 3);
    }

    // --- E. Undo of a delete that was already pushed (spec v3 16p) ---------------
    // The undo makes the micrograph and its spots again under their old ids
    {
      const whole = JSON.parse(JSON.stringify(micro(disk(), M2)));
      await appEdit((p) => { sampleOf(p).micrographs = sampleOf(p).micrographs.filter((m) => m.id !== M2); });
      const gone = await svc.push(pid, SERVER, () => {});
      const snapGone = await other.snapshot(serverPid);
      check('E: the delete is pushed', gone.ok && gone.conflicts === 0 && !onServer(snapGone, 'micrograph', M2) && !onServer(snapGone, 'spot', S1), JSON.stringify(gone));
      whole.name = 'Back by undo';
      await appEdit((p) => { sampleOf(p).micrographs.push(whole); });
      const undone = await svc.push(pid, SERVER, () => {});
      check('E: the server brings the micrograph and its spots back', undone.ok && undone.restored > 0 && ((await state()).refused || []).length === 0,
        JSON.stringify({ undone, refused: (await state()).refused }).slice(0, 1500));
      const snapE = await settled('E');
      check('E: the server has the micrograph, its three spots, its files and the edit made with the undo',
        onServer(snapE, 'micrograph', M2)?.body.name === 'Back by undo' && [S1, S2, S3].every((id) => onServer(snapE, 'spot', id)) &&
        snapE.refs.some((r) => r.type === 'micrograph' && r.id === M2 && r.role === 'image'),
        JSON.stringify(snapE.refs.filter((r) => r.id === M2).map((r) => r.role)));
      check('E: nothing is lost here', micro(disk(), M2)?.spots.length === 3 && fs.existsSync(path.join(folder, 'images', M2)));
    }

    // --- F. Giving up a new sample never deletes what was moved into it ----------
    // A link the server turns down for good (here: made up, as a role would
    // do it). Discard my change, and Delete it on a "they deleted it"
    // question, take the new sample away; its micrographs and spots go back
    // to the sample the server has them in.
    for (const way of ['discard', 'delete']) {
      const before = sampleOf(disk()).id;
      const NEW = '16' + String(Date.now());
      await appEdit((p) => { Object.assign(sampleOf(p), { id: NEW }); micro(p, M2).spots.find((s) => s.id === S2).name = `Edited before ${way}`; });
      const { explode } = require(`${E}/shared/entityModel.mjs`);
      const st = await state();
      const local = explode(disk(), []).entities[`sample:${NEW}`];
      if (way === 'discard') {
        st.refused = [{ key: `sample:${NEW}`, change: { op: 'create', type: 'sample', id: NEW }, result: { status: 'forbidden', reason: 'editor_required' }, local }];
      } else {
        st.questions = [{ kind: 'theirs_deleted', key: `sample:${NEW}`, keys: [`sample:${NEW}`], by: [], localChanges: 1 }];
      }
      await sidecar.saveState(folder, st);
      const decision = way === 'discard' ? { kind: 'refused', key: `sample:${NEW}`, answer: 'discard' } : { kind: 'question', key: `sample:${NEW}`, answer: 'delete' };
      const dec = await svc.decide(pid, decision);
      check(`F (${way}): the answer is worked out`, dec.ok, JSON.stringify(dec).slice(0, 800));
      if (dec.ok) {
        const appProject = await ser.loadProjectJson(pid);
        applyEntityChanges(appProject, dec.changes || [], 'redo');
        await ser.saveProjectJson(appProject, pid);
        await svc.decideCommit(pid, dec.decisionId);
      }
      const now = disk();
      check(`F (${way}): the new sample is gone and the old one is back with both micrographs and the spots`,
        now.datasets[0].samples.length === 1 && sampleOf(now).id === before && sampleOf(now).micrographs.length === 2 &&
        micro(now, M2)?.spots.length === 3, JSON.stringify(now.datasets[0].samples.map((s) => [s.id, (s.micrographs || []).map((m) => [m.id, (m.spots || []).length])])));
      check(`F (${way}): an edit made beneath it is kept`, micro(now, M2)?.spots.find((s) => s.id === S2)?.name === `Edited before ${way}`);
      const snapF = await settled(`F (${way})`);
      check(`F (${way}): the server still has everything, in the old sample, with the edit`, !onServer(snapF, 'sample', NEW) &&
        [M1, M2].every((id) => onServer(snapF, 'micrograph', id)?.parentId === before) && [S1, S3].every((id) => onServer(snapF, 'spot', id)) &&
        onServer(snapF, 'spot', S2)?.body.name === `Edited before ${way}`,
        JSON.stringify(snapF.entities.filter((e) => e.type !== 'spot').map((e) => [e.type, e.id, e.parentId])));
    }

    // --- G. This copy's own change comes back: "on this computer" ---------------
    // The feed names the push of every change and the copy remembers its own
    // pushes, so a delete it pushed itself is not called "another computer"
    // (same account); one from another computer of the account still is.
    {
      const beforeState = await state();
      const beforeProject = fs.readFileSync(path.join(folder, 'project.json'), 'utf8');
      await appEdit((p) => { micro(p, M2).spots = micro(p, M2).spots.filter((s) => s.id !== S3); });
      const del = await svc.push(pid, SERVER, () => {});
      check('G: the delete is pushed', del.ok && del.conflicts === 0, JSON.stringify(del));
      // The copy's record of the server falls behind (as a restored folder would), with an edit of that spot
      const after = await state();
      await sidecar.saveState(folder, { ...beforeState, myPushes: after.myPushes });
      fs.writeFileSync(path.join(folder, 'project.json'), beforeProject);
      await appEdit((p) => { micro(p, M2).spots.find((s) => s.id === S3).name = 'Edited after my own delete'; });
      await appPull();
      const qHere = (await svc.listDecisions(pid)).questions.find((q) => q.key === `spot:${S3}`);
      check('G: the question says this account, on this computer', qHere && qHere.kind === 'theirs_deleted' && qHere.by.length === 1 &&
        qHere.by[0].me === true && qHere.by[0].here === true, JSON.stringify(qHere));
      const dec = await svc.decide(pid, { kind: 'question', key: `spot:${S3}`, answer: 'restore' });
      if (dec.ok) await svc.decideCommit(pid, dec.decisionId);
      await svc.push(pid, SERVER, () => {});
      const snapG = await settled('G');
      check('G: Restore with my changes brings the spot back with the edit', onServer(snapG, 'spot', S3)?.body.name === 'Edited after my own delete');

      // The same from another computer of the account
      const gone = await otherPush([{ op: 'delete', type: 'spot', id: S3, baseVersion: await v('spot', S3) }]);
      check('G: another computer of the account deletes the spot', gone[0].status === 'accepted', JSON.stringify(gone));
      await appEdit((p) => { micro(p, M2).spots.find((s) => s.id === S3).name = 'Edited after the other delete'; });
      await appPull();
      const qOther = (await svc.listDecisions(pid)).questions.find((q) => q.key === `spot:${S3}`);
      check('G: that question says this account, not this computer', qOther && qOther.by.length === 1 && qOther.by[0].me === true && !qOther.by[0].here,
        JSON.stringify(qOther));
      const dec2 = await svc.decide(pid, { kind: 'question', key: `spot:${S3}`, answer: 'restore' });
      if (dec2.ok) await svc.decideCommit(pid, dec2.decisionId);
      await svc.push(pid, SERVER, () => {});
      await settled('G (other computer)');
    }

    // --- C. A sample whose micrographs are nested ------------------------------
    // The server keeps a micrograph and the micrograph it is placed on in one
    // sample. Until 2.0.65 it turned the move of each of them down (and 2.0.64
    // then deleted them with the old sample). Now a micrograph that changes
    // sample takes the ones placed on it along, and the app sends one move
    // for the bottom micrograph only.
    {
      const idNow = () => sampleOf(disk()).id;
      const under = (snap, sampleId, ids) => ids.every((id) => onServer(snap, 'micrograph', id)?.parentId === sampleId);
      await appEdit((p) => { Object.assign(micro(p, M2), { parentID: M1, offsetInParent: { X: 10, Y: 10 }, scaleX: 0.5, scaleY: 0.5 }); });
      const nest = await svc.push(pid, SERVER, () => {});
      check('C: nesting pushed', nest.ok && nest.conflicts === 0 && ((await state()).refused || []).length === 0, JSON.stringify(nest));

      // C1: link, with an edit of the micrograph on top in the same push
      const OLD = idNow();
      const LINKED2 = '18' + String(Date.now());
      await appEdit((p) => { Object.assign(sampleOf(p), { id: LINKED2, existsOnServer: true }); micro(p, M2).name = 'on top, renamed'; });
      const push = await svc.push(pid, SERVER, () => {});
      const stC = await state();
      check('C1: the link of a sample with a nest is pushed, nothing is turned down', push.ok && push.conflicts === 0 && (stC.refused || []).length === 0,
        JSON.stringify({ push, refused: stC.refused }).slice(0, 1500));
      const snapC = await settled('C1');
      check('C1: the server has both micrographs under the new sample, the spots, and no old sample', under(snapC, LINKED2, [M1, M2]) &&
        [S1, S2, S3].every((id) => onServer(snapC, 'spot', id)) && !onServer(snapC, 'sample', OLD));
      check('C1: the micrograph on top is still placed on the other and has its edit',
        onServer(snapC, 'micrograph', M2)?.body.parentID === M1 && onServer(snapC, 'micrograph', M2)?.body.name === 'on top, renamed');
      check('C1: this copy still has the nest', micro(disk(), M2)?.parentID === M1 && micro(disk(), M2).spots.length === 3);

      // C2: unlink, then link again to the id given up
      const UNLINKED = crypto.randomUUID();
      await appEdit((p) => { Object.assign(sampleOf(p), { id: UNLINKED, existsOnServer: false }); });
      const unlink = await svc.push(pid, SERVER, () => {});
      check('C2: the unlink is pushed', unlink.ok && unlink.conflicts === 0 && ((await state()).refused || []).length === 0, JSON.stringify(unlink));
      await appEdit((p) => { Object.assign(sampleOf(p), { id: LINKED2, existsOnServer: true }); });
      await svc.push(pid, SERVER, () => {});
      const snapC2 = await settled('C2');
      check('C2: linked again, the server has the nest under that sample', under(snapC2, LINKED2, [M1, M2]) && !onServer(snapC2, 'sample', UNLINKED) &&
        [S1, S2, S3].every((id) => onServer(snapC2, 'spot', id)));

      // C3: a link and a new micrograph placed on the nest, in one push (work done offline)
      const LINKED3 = '17' + String(Date.now());
      const M3 = crypto.randomUUID();
      const S4 = crypto.randomUUID();
      for (const sub of ['images', 'compositeThumbnails']) {
        const src = path.join(folder, sub, M2);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(folder, sub, M3));
      }
      await appEdit((p) => {
        const top = micro(p, M2);
        sampleOf(p).micrographs.push({ ...JSON.parse(JSON.stringify(top)), id: M3, name: 'placed on the top one', parentID: M2,
          spots: [{ ...JSON.parse(JSON.stringify(top.spots[0])), id: S4, name: 'new spot' }] });
        Object.assign(sampleOf(p), { id: LINKED3, existsOnServer: true });
      });
      const push3 = await svc.push(pid, SERVER, () => {});
      const stC3 = await state();
      check('C3: a link and a new micrograph on the nest go in one push', push3.ok && push3.conflicts === 0 && (stC3.refused || []).length === 0,
        JSON.stringify({ push3, refused: stC3.refused }).slice(0, 1500));
      const snapC3 = await settled('C3');
      check('C3: the server has the three micrographs under the new sample and the new spot', under(snapC3, LINKED3, [M1, M2, M3]) &&
        onServer(snapC3, 'micrograph', M3)?.body.parentID === M2 && Boolean(onServer(snapC3, 'spot', S4)) && !onServer(snapC3, 'sample', LINKED2));

      // C4: another computer moves the bottom micrograph: this copy pulls the whole nest
      const SX = crypto.randomUUID();
      const DATASET = disk().datasets[0].id;
      const made = await otherPush([{ op: 'create', type: 'sample', id: SX, parentType: 'dataset', parentId: DATASET, body: { id: SX, label: 'Other sample', sampleID: 'Other sample' } }]);
      const moved = await otherPush([{ op: 'update', type: 'micrograph', id: M1, baseVersion: await v('micrograph', M1), parentType: 'sample', parentId: SX }]);
      check('C4: the other computer moves the bottom micrograph, the server carries the two on it', made[0].status === 'accepted' && moved[0].status === 'accepted' &&
        JSON.stringify((moved[0].carried || []).map((c) => c.id)) === JSON.stringify([M2, M3]), JSON.stringify({ made, moved }));
      const snapC4 = await settled('C4');
      const there = disk().datasets[0].samples.find((sm) => sm.id === SX);
      check('C4: this copy has the whole nest in the other sample, with its spots', Boolean(there) &&
        JSON.stringify(there.micrographs.map((mm) => mm.id).sort()) === JSON.stringify([M1, M2, M3].sort()) &&
        there.micrographs.find((mm) => mm.id === M2).spots.length === 3 && sampleOf(disk()).micrographs.length === 0 &&
        under(snapC4, SX, [M1, M2, M3]), JSON.stringify(disk().datasets[0].samples.map((sm) => [sm.id, (sm.micrographs || []).map((mm) => mm.id)])));

      // --- H. Move to Another Sample... (tree menu) ---------------------------
      // What the app writes (src/utils/moveMicrograph.ts): the micrograph, its
      // PPL/XPL sibling and everything placed on them leave one sample's list
      // and join another's; a sample left empty can be deleted with the move.
      const sampleById = (p, id) => p.datasets[0].samples.find((sm) => sm.id === id);
      const idsIn = (p, id) => (sampleById(p, id)?.micrographs || []).map((mm) => mm.id);
      const HOME = idNow(); // empty since C4
      // A second bottom micrograph, the sibling of the first
      const M4 = crypto.randomUUID();
      for (const sub of ['images', 'compositeThumbnails']) {
        const src = path.join(folder, sub, M1);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(folder, sub, M4));
      }
      await appEdit((p) => {
        const there4 = sampleById(p, SX);
        const bottom = there4.micrographs.find((mm) => mm.id === M1);
        there4.micrographs.push({ ...JSON.parse(JSON.stringify(bottom)), id: M4, name: 'sibling', spots: [], siblingImageId: M1, isPrimarySibling: false });
        Object.assign(bottom, { siblingImageId: M4, isPrimarySibling: true });
      });
      const pair = await svc.push(pid, SERVER, () => {});
      check('H: the sibling is pushed', pair.ok && pair.conflicts === 0 && ((await state()).refused || []).length === 0, JSON.stringify(pair));

      // H1: the pair and the nest move to the other sample, the emptied sample is deleted, one push
      await appEdit((p) => {
        const from = sampleById(p, SX);
        const to = sampleById(p, HOME);
        to.micrographs = [...(to.micrographs || []), ...from.micrographs];
        p.datasets[0].samples = p.datasets[0].samples.filter((sm) => sm.id !== SX);
      });
      const moveAll = await svc.push(pid, SERVER, () => {});
      const stH1 = await state();
      check('H1: the move and the delete of the emptied sample go in one push, nothing turned down',
        moveAll.ok && moveAll.conflicts === 0 && (stH1.refused || []).length === 0, JSON.stringify({ moveAll, refused: stH1.refused }).slice(0, 1500));
      const snapH1 = await settled('H1');
      check('H1: the server has all four under the sample they moved to', under(snapH1, HOME, [M1, M2, M3, M4]) &&
        onServer(snapH1, 'micrograph', M2)?.body.parentID === M1 && onServer(snapH1, 'micrograph', M3)?.body.parentID === M2 &&
        onServer(snapH1, 'micrograph', M4)?.body.siblingImageId === M1);
      check('H1: the emptied sample is gone on the server, the spots are not', !onServer(snapH1, 'sample', SX) &&
        [S1, S2, S3, S4].every((id) => Boolean(onServer(snapH1, 'spot', id))));
      const againH1 = await svc.push(pid, SERVER, () => {});
      check('H1: the next push has nothing to send', againH1.ok && againH1.conflicts === 0 && ((await state()).refused || []).length === 0 &&
        againH1.pushed === 0, JSON.stringify(againH1));

      // H2: one micrograph on its own moves to a new sample another computer made; its old sample stays
      const SY = crypto.randomUUID();
      const madeY = await otherPush([{ op: 'create', type: 'sample', id: SY, parentType: 'dataset', parentId: DATASET, body: { id: SY, label: 'Third sample', sampleID: 'Third sample' } }]);
      check('H2: another sample is made', madeY[0].status === 'accepted', JSON.stringify(madeY));
      await appPull();
      // Unpair first (Unlink Sibling Image), so the sibling is a micrograph on its own
      await appEdit((p) => {
        for (const mm of sampleById(p, HOME).micrographs) {
          if (mm.id === M1 || mm.id === M4) Object.assign(mm, { siblingImageId: null, isPrimarySibling: null });
        }
      });
      await svc.push(pid, SERVER, () => {});
      await appEdit((p) => {
        const from = sampleById(p, HOME);
        const one = from.micrographs.find((mm) => mm.id === M4);
        from.micrographs = from.micrographs.filter((mm) => mm.id !== M4);
        sampleById(p, SY).micrographs = [...(sampleById(p, SY).micrographs || []), one];
      });
      const moveOne = await svc.push(pid, SERVER, () => {});
      check('H2: one micrograph moves, nothing turned down', moveOne.ok && moveOne.conflicts === 0 && ((await state()).refused || []).length === 0,
        JSON.stringify(moveOne));
      const snapH2 = await settled('H2');
      check('H2: the server has it in the new sample and the rest where it was', under(snapH2, SY, [M4]) && under(snapH2, HOME, [M1, M2, M3]) &&
        Boolean(onServer(snapH2, 'sample', HOME)), JSON.stringify([idsIn(disk(), HOME), idsIn(disk(), SY)]));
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
