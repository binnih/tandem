// Leftover backups: backups on a backup server whose machine no longer exists on Proxmox.
//
// People build a VM or container, use it a while (so it gets backed up every night), then
// delete it. Its backups stay on the backup server forever, because pruning keeps the last
// few of every machine. This finds them and removes them, by hand or once a day.
//
// Deleting backups cannot be undone, so the rules are strict:
// - A datastore is judged only when a Proxmox server added to Tandem is set up to back up to
//   it (its storage settings name this backup server, by address or certificate fingerprint).
//   Within it, only backups owned by the user or token those storage settings log in as are
//   judged. A Proxmox Tandem does not know that uses another user or token is left alone; one
//   that backs up as the SAME user cannot be told apart (the backup server does not record which
//   Proxmox made a backup), so its machines look gone. Each Proxmox needs its own token for that.
// - When any added Proxmox server does not answer, nothing is decided: a missing answer would
//   make every one of its machines look deleted.
// - Removal checks everything again on the server at that moment; the page's list is not trusted.
// - A machine with a protected backup is never removed.
// - The automatic clean-up only removes machines that are gone (not an ID now used by another
//   machine) and have had no new backup for at least the chosen number of days.
import fs from 'node:fs';
import path from 'node:path';

const TYPE = { qemu: 'vm', lxc: 'ct' };
const WORD = { vm: 'Virtual machine', ct: 'Container' };
const DAY = 86400;
const norm = (s) => String(s || '').trim().toLowerCase();
const AT = '20:00'; // the daily clean-up runs before most backup servers' own evening clean-up
// The wall-clock date and minutes since midnight in a time zone (the browser's, sent when switched on).
function wall(tz, t = Date.now()) {
  let parts;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  } catch {
    return wall('UTC', t);
  }
  return { day: `${parts.year}-${parts.month}-${parts.day}`, min: Number(parts.hour) * 60 + Number(parts.minute) };
}
const atMin = (at) => { const [h, m] = String(at || AT).split(':').map(Number); return h * 60 + m; };
// The next moment (epoch seconds) the clean-up will run.
function nextRun(a, t = Date.now()) {
  const target = atMin(a.at);
  const w = wall(a.tz, t);
  const due = w.min >= target && a.lastDay !== w.day ? 0 : (w.min < target ? target - w.min : 24 * 60 - w.min + target);
  return Math.floor(t / 1000 / 60) * 60 + due * 60;
}
const fp = (s) => String(s || '').replace(/[^0-9a-f]/gi, '').toLowerCase();

export function makeLeftovers({ servers, dataDir, demo, notify }) {
  const file = path.join(dataDir, 'leftover-backups.json');
  let cfg = { auto: {}, history: [] }; // auto: pbsId -> { on, days, last }
  if (!demo) {
    try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  }
  const save = () => {
    if (demo) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 });
    } catch (e) {
      console.error(`leftovers: could not save: ${e.message}`);
    }
  };

  // How a Proxmox storage entry would name this backup server.
  async function identity(hit) {
    const host = norm(new URL(hit.spec.url).hostname);
    const certs = await hit.client.request('GET', '/nodes/localhost/certificates/info').catch(() => []);
    return { host, prints: (certs || []).map((c) => fp(c.fingerprint)).filter(Boolean) };
  }
  const pointsHere = (st, me) => st.type === 'pbs' && (norm(st.server) === me.host || (st.fingerprint && me.prints.includes(fp(st.fingerprint))));

  async function check(pbsId) {
    const hit = servers.pick('pbs', pbsId);
    if (!hit || !hit.client) throw new Error((hit && hit.problem) || 'That backup server is not connected.');
    const me = await identity(hit);
    const pves = servers.list().filter((s) => s.kind === 'pve');
    const out = { decided: false, reason: null, sources: [], stores: [] };
    if (!pves.length) {
      out.reason = 'No Proxmox server has been added to Tandem, so there is nothing to compare the backups against.';
      return out;
    }
    const guests = new Map(); // 'vm/100' -> { name, where }
    const sources = []; // { pve, store, ns }
    for (const p of pves) {
      const c = servers.pick('pve', p.id);
      if (!c || !c.client) {
        out.reason = `Proxmox "${p.name}" is not connected, so Tandem cannot tell which machines still exist. Nothing is treated as left over until every Proxmox server answers.`;
        return out;
      }
      let res, storage;
      try {
        [res, storage] = await Promise.all([c.client.request('GET', '/cluster/resources', { type: 'vm' }), c.client.request('GET', '/storage')]);
      } catch (e) {
        out.reason = `Proxmox "${p.name}" did not answer (${e.message}), so Tandem cannot tell which machines still exist. Nothing is treated as left over until every Proxmox server answers.`;
        return out;
      }
      // the same ID can exist on two separate Proxmox servers: keep every one
      for (const r of res || []) {
        if (!TYPE[r.type] || r.vmid == null) continue;
        const k = `${TYPE[r.type]}/${r.vmid}`;
        if (!guests.has(k)) guests.set(k, []);
        guests.get(k).push({ name: r.name || '', where: p.name });
      }
      for (const st of storage || []) if (pointsHere(st, me)) sources.push({ pve: p.name, store: st.datastore, ns: st.namespace || '', owner: st.username || '' });
    }
    out.decided = true;
    out.sources = [...new Set(sources.map((s) => s.pve))];
    const stores = await hit.client.request('GET', '/admin/datastore');
    for (const ds of stores || []) {
      const from = sources.filter((s) => s.store === ds.store);
      const entry = { store: ds.store, decided: false, reason: null, from: [...new Set(from.map((s) => s.pve))], leftovers: [] };
      out.stores.push(entry);
      if (!from.length) { entry.reason = 'No Proxmox server added to Tandem backs up to this datastore, so its backups are not judged.'; continue; }
      if (!from.some((s) => !s.ns)) { entry.reason = 'Proxmox backs up into a namespace here; Tandem only checks the top level of a datastore.'; continue; }
      // the user or token each Proxmox logs in as owns its backups; anyone else's are not ours to judge
      const owners = new Set(from.filter((s) => !s.ns && s.owner).map((s) => s.owner));
      if (!owners.size) { entry.reason = 'Proxmox\'s storage settings do not say which user it backs up as, so Tandem cannot tell its backups from anyone else\'s here.'; continue; }
      const snaps = await hit.client.request('GET', `/admin/datastore/${encodeURIComponent(ds.store)}/snapshots`).catch(() => null);
      if (!snaps) { entry.reason = 'The backup server would not list this datastore\'s backups.'; continue; }
      entry.decided = true;
      const by = new Map();
      for (const b of snaps) {
        if (!WORD[b['backup-type']]) continue; // host backups belong to no Proxmox machine
        if (!owners.has(b.owner)) continue; // made by a Proxmox (or user) Tandem does not know
        const k = `${b['backup-type']}/${b['backup-id']}`;
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(b);
      }
      for (const [k, list] of by) {
        list.sort((a, b) => b['backup-time'] - a['backup-time']);
        const newest = list[0];
        const name = newest.comment || '';
        const all = guests.get(k) || [];
        let why = null;
        if (!all.length) why = 'gone';
        // a machine renamed since its last backup looks the same; the daily clean-up never
        // removes these, and its next backup carries the new name
        else if (name && !all.some((g) => !g.name || norm(g.name) === norm(name))) why = 'reused';
        if (!why) continue;
        const g = all[0];
        entry.leftovers.push({
          type: newest['backup-type'], id: String(newest['backup-id']), name: name || `${WORD[newest['backup-type']]} ${newest['backup-id']}`,
          why, now: g ? g.name : null, nowWhere: g ? g.where : null, count: list.length, last: newest['backup-time'],
          size: newest.size || 0, protectedCount: list.filter((b) => b.protected).length,
        });
      }
      entry.leftovers.sort((a, b) => a.last - b.last);
    }
    return out;
  }

  // Remove every backup of one machine, after checking again that it really is left over.
  async function remove(pbsId, store, type, id) {
    const fresh = await check(pbsId);
    if (!fresh.decided) throw new Error(fresh.reason);
    const st = fresh.stores.find((s) => s.store === store);
    if (!st || !st.decided) throw new Error((st && st.reason) || 'That datastore no longer exists.');
    const lo = st.leftovers.find((x) => x.type === type && x.id === String(id));
    if (!lo) throw new Error(`${WORD[type] || 'Machine'} ${id} exists on Proxmox, so its backups are kept.`);
    if (lo.protectedCount) throw new Error(`${lo.protectedCount} of its backups ${lo.protectedCount === 1 ? 'is' : 'are'} protected. Unprotect ${lo.protectedCount === 1 ? 'it' : 'them'} first if you really want ${lo.protectedCount === 1 ? 'it' : 'them'} gone.`);
    const hit = servers.pick('pbs', pbsId);
    await hit.client.request('DELETE', `/admin/datastore/${encodeURIComponent(store)}/groups`, { 'backup-type': type, 'backup-id': String(id) });
    return lo;
  }

  const record = (entry) => {
    cfg.history = [{ t: Math.floor(Date.now() / 1000), ...entry }, ...(cfg.history || [])].slice(0, 50);
    save();
  };

  // ---- the daily clean-up ----
  async function autoRun(pbsId, force) {
    const a = cfg.auto[pbsId];
    if (!a || !a.on) return null;
    const now = Math.floor(Date.now() / 1000);
    const w = wall(a.tz);
    if (!force && (w.min < atMin(a.at) || a.lastDay === w.day)) return null;
    a.last = now;
    a.lastDay = w.day;
    save();
    const hit = servers.pick('pbs', pbsId);
    const label = hit ? hit.spec.name : pbsId;
    let res;
    try {
      res = await check(pbsId);
    } catch (e) {
      record({ pbs: label, auto: true, removed: [], note: `Skipped: ${e.message}` });
      return null;
    }
    if (!res.decided) { record({ pbs: label, auto: true, removed: [], note: `Skipped: ${res.reason}` }); return null; }
    const removed = [];
    const failed = [];
    for (const st of res.stores.filter((s) => s.decided)) {
      for (const lo of st.leftovers) {
        if (lo.why !== 'gone' || lo.protectedCount || now - lo.last < a.days * DAY) continue;
        try {
          await remove(pbsId, st.store, lo.type, lo.id);
          removed.push(`${lo.name} (${lo.type} ${lo.id}, ${lo.count} backup${lo.count === 1 ? '' : 's'}, last ${Math.round((now - lo.last) / DAY)} days ago) from ${st.store}`);
        } catch (e) {
          failed.push(`${lo.name}: ${e.message}`);
        }
      }
    }
    record({ pbs: label, auto: true, removed, note: failed.length ? `Not removed: ${failed.join('; ')}` : null });
    if ((removed.length || failed.length) && notify) {
      await notify.notice('cleanup', {
        title: `Tandem: ${removed.length} leftover machine${removed.length === 1 ? '\'s' : 's\''} backups removed from ${label}`,
        body: [...removed.map((r) => `🗑️ ${r}`), ...failed.map((f) => `⚠️ ${f}`)].join('\n'),
        type: failed.length ? 'warning' : 'info',
      }).catch(() => {});
    }
    return removed;
  }
  if (!demo) {
    // once a minute: the clean-up runs at its time, or as soon as Tandem is back if it was down then
    setInterval(() => tick().catch(() => {}), 60000).unref();
  }
  async function tick() {
    for (const id of Object.keys(cfg.auto)) await autoRun(id).catch(() => {});
  }

  // Where a backup on this datastore can be restored: every added Proxmox server whose storage
  // settings point at it, with the nodes that may use that storage.
  async function targets(pbsId, store) {
    const hit = servers.pick('pbs', pbsId);
    if (!hit || !hit.client) throw new Error((hit && hit.problem) || 'That backup server is not connected.');
    const me = await identity(hit);
    const out = [];
    for (const p of servers.list().filter((s) => s.kind === 'pve')) {
      const c = servers.pick('pve', p.id);
      if (!c || !c.client) continue;
      const [storage, nodes] = await Promise.all([c.client.request('GET', '/storage').catch(() => []), c.client.request('GET', '/nodes').catch(() => [])]);
      const online = (nodes || []).filter((n) => n.status === 'online').map((n) => n.node).sort();
      for (const st of storage || []) {
        if (!pointsHere(st, me) || st.datastore !== store || st.namespace || Number(st.disable) === 1) continue;
        const allowed = st.nodes ? String(st.nodes).split(',').map((x) => x.trim()) : null;
        const usable = allowed ? online.filter((n) => allowed.includes(n)) : online;
        if (usable.length) out.push({ pveId: p.id, pveName: p.name, storage: st.storage, nodes: usable });
      }
    }
    return out;
  }

  return {
    targets,
    async status(pbsId) {
      const res = await check(pbsId);
      const a = cfg.auto[pbsId] || { on: false, days: 30 };
      const hit = servers.pick('pbs', pbsId);
      return { ...res, auto: { on: !!a.on, days: a.days || 30, at: a.at || AT, tz: a.tz || null, last: a.last || null, next: a.on ? nextRun(a) : null }, history: (cfg.history || []).filter((h) => hit && h.pbs === hit.spec.name).slice(0, 10) };
    },
    async remove(pbsId, store, type, id) {
      const lo = await remove(pbsId, store, type, id);
      const hit = servers.pick('pbs', pbsId);
      record({ pbs: hit.spec.name, auto: false, removed: [`${lo.name} (${lo.type} ${lo.id}, ${lo.count} backup${lo.count === 1 ? '' : 's'}) from ${store}`] });
      return lo;
    },
    setAuto(pbsId, { on, days, tz }) {
      if (!servers.pick('pbs', pbsId)) throw new Error('That backup server no longer exists.');
      const d = Math.round(Number(days));
      if (!(d >= 7 && d <= 365)) throw new Error('Choose between 7 and 365 days.');
      let zone = cfg.auto[pbsId] && cfg.auto[pbsId].tz;
      if (tz) {
        try { new Intl.DateTimeFormat('en', { timeZone: String(tz) }); zone = String(tz); } catch { /* keep the one we had */ }
      }
      const was = cfg.auto[pbsId] || {};
      // switched on after today's time: start tomorrow, not right away
      const w = wall(zone);
      const lastDay = !was.on && on && w.min >= atMin(was.at) ? w.day : was.lastDay;
      cfg.auto[pbsId] = { ...was, on: !!on, days: d, tz: zone || 'UTC', at: was.at || AT, lastDay };
      save();
      return { ...cfg.auto[pbsId], next: on ? nextRun(cfg.auto[pbsId]) : null };
    },
  };
}
