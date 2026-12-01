/**
 * Push builder: local changes as server push operations
 *
 * Compares the current project (exploded into entity states) with the base
 * (entity states as the server last confirmed them) and produces the
 * changes for POST projects/{pid}/push (phase 0 design §4.2), then folds the
 * server's answers back into the base.
 *
 * Order inside a push: creates (parents first, as explode orders them),
 * versioned updates (field changes and moves, one op per entity; moves of
 * micrographs last, each taking the micrographs placed on it along), deletes
 * (only the topmost deleted entity; the server cascades to its children and
 * nested micrographs), then child order (separate, unversioned ops, so
 * ordering never conflicts and new children already exist when it applies).
 *
 * Field changes are dotted paths into the body; a value replaces the whole
 * value at its path (lists are atomic) and null removes the key, so a null
 * and a missing key count as the same here. The server accepts only
 * letters, digits and _ in a path (MsModel::applyFields), so an object with
 * any other key (Custom User Data headers such as "Fo (%)") is sent whole;
 * a change on both sides then meets the version check and merges per key
 * here (merge.js) before it is sent again.
 */

const { deepEqual } = require('../shared/deepEqual.mjs');
const { CHILD_KEYS } = require('../shared/entityModel.mjs');

const MAX_CHANGES = 500;
const MAX_BYTES = 5 * 1024 * 1024 - 64 * 1024; // the server's 5 MB, with room for the envelope

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function isNullish(v) {
  return v === null || v === undefined;
}

/** A key the server accepts as one segment of a field path */
const PATH_SEGMENT = /^[A-Za-z0-9_]+$/;

/**
 * Field changes from one body to another: { 'a.b': value | null }.
 * @param {object} base
 * @param {object} cur
 * @returns {Record<string, unknown>}
 */
function fieldChanges(base, cur) {
  /** @type {Record<string, unknown>} */
  const out = {};
  const walk = (b, c, prefix) => {
    for (const k of new Set([...Object.keys(b), ...Object.keys(c)])) {
      const bv = b[k];
      const cv = c[k];
      if (isNullish(bv) && isNullish(cv)) continue;
      const canDescend = isPlainObject(bv) && isPlainObject(cv) && PATH_SEGMENT.test(k) &&
        [...Object.keys(bv), ...Object.keys(cv)].every((x) => PATH_SEGMENT.test(x));
      if (canDescend) {
        walk(bv, cv, `${prefix}${k}.`);
      } else if (!deepEqual(bv, cv)) {
        out[`${prefix}${k}`] = cv === undefined ? null : cv;
      }
    }
  };
  walk(base, cur, '');
  return out;
}

/**
 * A body with field changes applied (the server's rule: null removes).
 * @param {object} body
 * @param {Record<string, unknown>} fields
 */
function applyFields(body, fields) {
  const out = JSON.parse(JSON.stringify(body));
  for (const [p, value] of Object.entries(fields)) {
    const parts = p.split('.');
    let obj = out;
    for (const part of parts.slice(0, -1)) {
      if (!isPlainObject(obj[part])) obj[part] = {};
      obj = obj[part];
    }
    const last = parts[parts.length - 1];
    if (value === null) delete obj[last];
    else obj[last] = JSON.parse(JSON.stringify(value));
  }
  return out;
}

/**
 * @typedef {Object} PlannedChange
 * @property {object} change - What goes to the server
 * @property {string} key - 'type:id'
 * @property {'create' | 'update' | 'delete' | 'order'} kind
 * @property {object} [target] - Entity state the base takes when accepted
 * @property {string[]} [cascade] - Keys removed from the base with an accepted delete
 */

/**
 * Plan the push from base to current.
 * @param {Record<string, object>} base - 'type:id' => state + version
 * @param {{ entities: Record<string, object>, order: string[] }} current - explode() of the project
 * @param {{ skip?: Set<string> }} [options] - keys to hold back (micrographs whose image is not uploaded
 *   yet, entities with an unresolved conflict or delete question); their creates, updates and deletes wait
 * @returns {PlannedChange[]}
 */
function planPush(base, current, { skip = new Set() } = {}) {
  const creates = [];
  const updates = [];
  const deletes = [];
  const orders = [];

  const skipped = new Set(skip);
  for (const key of current.order) {
    const cur = current.entities[key];
    if (base[key]) continue;
    // Creates under a held-back create are held back too
    const parentKey = cur.parentType ? `${cur.parentType}:${cur.parentId}` : null;
    const nestKey = cur.type === 'micrograph' && cur.body.parentID ? `micrograph:${cur.body.parentID}` : null;
    if (skipped.has(key) || (parentKey && skipped.has(parentKey)) || (nestKey && skipped.has(nestKey))) {
      skipped.add(key);
      continue;
    }
    const change = { op: 'create', type: cur.type, id: cur.id, body: cur.body };
    if (cur.parentType) {
      change.parentType = cur.parentType;
      change.parentId = cur.parentId;
    }
    if (cur.childOrder) change.childOrder = cur.childOrder;
    creates.push({ change, key, kind: 'create', target: { ...cur } });
  }

  // A micrograph that changes sample takes the micrographs placed on it
  // along on the server (the result lists them as carried, applyPushResults).
  // So a micrograph that goes to the same sample as the one it is placed on
  // sends no move of its own: alone it would be turned down, the server keeps
  // the two in one sample. The key of the micrograph it rides with, or null.
  const ridesWith = (key) => {
    const cur = current.entities[key];
    const was = base[key];
    if (!cur || !was || cur.type !== 'micrograph') return null;
    if (was.parentId === cur.parentId || !was.body.parentID || cur.body.parentID !== was.body.parentID) return null;
    const upKey = `micrograph:${was.body.parentID}`;
    const up = current.entities[upKey];
    if (!up || !base[upKey] || base[upKey].parentId !== was.parentId || up.parentId !== cur.parentId) return null;
    return upKey;
  };
  // Whether the micrograph it rides with (at any depth) is held back: then it waits too
  const rideHeld = (key) => {
    let up = ridesWith(key);
    for (let guard = 0; up && guard < 1000; guard++) {
      if (skipped.has(up)) return true;
      up = ridesWith(up);
    }
    return false;
  };
  // Moves of micrographs go after the other updates: a carried micrograph's
  // own edit is then answered before the move that gives it a new version
  const micrographMoves = [];
  const movedMicrographs = new Set();

  for (const key of current.order) {
    const cur = current.entities[key];
    const was = base[key];
    if (!was || skipped.has(key)) continue;
    if (rideHeld(key)) continue;
    const fields = fieldChanges(was.body, cur.body);
    const carried = ridesWith(key) !== null;
    const moved = !carried && (was.parentType !== cur.parentType || was.parentId !== cur.parentId);
    if (carried || moved) movedMicrographs.add(key);
    if (Object.keys(fields).length > 0 || moved) {
      const change = { op: 'update', type: cur.type, id: cur.id, baseVersion: was.version };
      if (Object.keys(fields).length > 0) change.fields = fields;
      if (moved) {
        change.parentType = cur.parentType;
        change.parentId = cur.parentId;
      }
      const to = carried ? was : cur;
      (moved && cur.type === 'micrograph' ? micrographMoves : updates).push({
        change, key, kind: 'update',
        target: { ...was, parentType: to.parentType, parentId: to.parentId, body: applyFields(was.body, fields) },
      });
    }
    // Held-back children the server does not have are left out of the
    // comparison (the base records only children that exist on the server),
    // so the order is sent again once they are created
    /** @type {Record<string, string[]>} */
    const sentOrder = {};
    for (const [k, ids] of Object.entries(cur.childOrder || {})) {
      sentOrder[k] = ids.filter((id) => {
        const ck = `${CHILD_KEYS[cur.type][k]}:${id}`;
        return !skipped.has(ck) || Boolean(base[ck]);
      });
    }
    if (cur.childOrder && !deepEqual(sentOrder, was.childOrder ?? {})) {
      // content: the entity when this was planned, so a refusal of a push
      // sent again is held for that, not for edits made since (syncEngine)
      orders.push({
        change: { op: 'update', type: cur.type, id: cur.id, childOrder: cur.childOrder },
        key, kind: 'order', target: { childOrder: sentOrder },
        content: { type: cur.type, id: cur.id, parentType: cur.parentType, parentId: cur.parentId, body: cur.body },
      });
    }
  }

  // Deletes: only entities whose parent (and nesting micrograph) stay
  const gone = Object.keys(base).filter((k) => !current.entities[k] && !skip.has(k));
  const goneSet = new Set(gone);
  const rootOf = (k) => {
    let r = k;
    for (let guard = 0; guard < 1000; guard++) {
      const e = base[r];
      const parent = e.parentType ? `${e.parentType}:${e.parentId}` : null;
      const nest = e.type === 'micrograph' && e.body.parentID ? `micrograph:${e.body.parentID}` : null;
      const up = (parent && goneSet.has(parent)) ? parent : (nest && goneSet.has(nest)) ? nest : null;
      if (!up) return r;
      r = up;
    }
    return r;
  };
  const roots = new Set(gone.map(rootOf));
  // What the base has beneath each entity (structural and nested), so a
  // delete tells the server every version it knows there: anything beneath
  // that changed or was added since makes the delete a conflict, and the
  // pull asks the user (spec v3 §4.5)
  /** @type {Map<string, string[]>} */
  const baseBelow = new Map();
  for (const [k, e] of Object.entries(base)) {
    const ups = [];
    if (e.parentType) ups.push(`${e.parentType}:${e.parentId}`);
    if (e.type === 'micrograph' && e.body.parentID) ups.push(`micrograph:${e.body.parentID}`);
    for (const u of ups) {
      if (!baseBelow.has(u)) baseBelow.set(u, []);
      baseBelow.get(u).push(k);
    }
  }
  const beneath = (root) => {
    const out = [];
    const seen = new Set([root]);
    const queue = [...(baseBelow.get(root) || [])];
    while (queue.length > 0) {
      const k = queue.shift();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(k);
      queue.push(...(baseBelow.get(k) || []));
    }
    return out;
  };
  for (const root of roots) {
    const e = base[root];
    const below = beneath(root);
    if (below.some((k) => skip.has(k))) continue; // something beneath is held: the delete waits too
    // Only what is gone here goes with the delete. Something that was beneath
    // it and still exists was moved out (its update is earlier in this push;
    // linking a sample to StraboSamples gives the sample a new id, so its
    // micrographs move to the new sample and the old one is deleted): the
    // server keeps it, and so must the base. Forgetting it made the next push
    // create it again, which the server turned down for the micrograph and
    // every spot on it (Christine, 2026-11-30). Its version is left out too:
    // were its move not accepted, the server still has it beneath the entity
    // and then answers the delete with a conflict instead of removing it.
    const removed = below.filter((k) => !current.entities[k]);
    /** @type {Record<string, number>} */
    const cascadeVersions = {};
    for (const k of removed) cascadeVersions[k] = base[k].version;
    deletes.push({
      change: { op: 'delete', type: e.type, id: e.id, baseVersion: e.version, cascadeVersions },
      key: root, kind: 'delete', cascade: removed, // the server removes all of it
    });
  }

  // A new micrograph placed on one that changes sample in this push can only
  // be made once that one has arrived (and with it what is made beneath)
  const late = new Set();
  for (const c of creates) {
    const cur = c.target;
    const nestKey = cur.type === 'micrograph' && cur.body.parentID ? `micrograph:${cur.body.parentID}` : null;
    const parentKey = cur.parentType ? `${cur.parentType}:${cur.parentId}` : null;
    if ((nestKey && (movedMicrographs.has(nestKey) || late.has(nestKey))) || (parentKey && late.has(parentKey))) late.add(c.key);
  }
  return [
    ...creates.filter((c) => !late.has(c.key)), ...updates, ...micrographMoves,
    ...creates.filter((c) => late.has(c.key)), ...deletes, ...orders,
  ];
}

/**
 * Split planned changes into pushes within the server's limits (500
 * changes, 5 MB), keeping their order.
 * @param {PlannedChange[]} planned
 * @returns {PlannedChange[][]}
 */
function batchPush(planned) {
  const batches = [];
  let batch = [];
  let bytes = 0;
  for (const p of planned) {
    const size = Buffer.byteLength(JSON.stringify(p.change));
    if (batch.length > 0 && (batch.length >= MAX_CHANGES || bytes + size > MAX_BYTES)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(p);
    bytes += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/**
 * Fold a push's results into the base. Accepted changes update it; the rest
 * are returned for the merge / conflict handling.
 * @param {Record<string, object>} base - Mutated
 * @param {PlannedChange[]} sent
 * @param {object[]} results - The server's results, one per change, in order
 * @returns {{ accepted: number, problems: Array<{ planned: PlannedChange, result: object }> }}
 */
function applyPushResults(base, sent, results) {
  let accepted = 0;
  const problems = [];
  sent.forEach((planned, i) => {
    const result = results[i];
    if (!result || result.type !== planned.change.type || result.id !== planned.change.id) {
      problems.push({ planned, result: result ?? { status: 'missing' } });
      return;
    }
    if (result.status !== 'accepted') {
      problems.push({ planned, result });
      return;
    }
    accepted++;
    if (planned.kind === 'create') {
      base[planned.key] = { ...planned.target, version: result.version };
    } else if (planned.kind === 'update') {
      base[planned.key] = { ...planned.target, childOrder: base[planned.key]?.childOrder ?? planned.target.childOrder, version: result.version };
      // The micrographs placed on a moved micrograph went with it (planPush).
      // A version that is not the next one means someone changed it in
      // between: the pull brings that, the version stays for it
      for (const c of Array.isArray(result.carried) ? result.carried : []) {
        const k = `${c.type}:${c.id}`;
        if (!base[k]) continue;
        base[k] = { ...base[k], parentType: planned.target.parentType, parentId: planned.target.parentId };
        if (base[k].version === c.version - 1) base[k].version = c.version;
      }
    } else if (planned.kind === 'order') {
      if (base[planned.key]) base[planned.key] = { ...base[planned.key], childOrder: planned.target.childOrder };
    } else if (planned.kind === 'delete') {
      delete base[planned.key];
      for (const k of planned.cascade ?? []) delete base[k];
    }
  });
  return { accepted, problems };
}

module.exports = { fieldChanges, applyFields, planPush, batchPush, applyPushResults, MAX_CHANGES, MAX_BYTES };
