import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

// Notifications through Apprise (https://github.com/caronc/apprise), which is
// installed inside the image. A person adds Apprise URLs (ntfy://, gotify://,
// discord://, mailto://, ...) and ticks which notifications they want.
//
// A watcher looks at every server on its own, with no browser open. It keeps
// what it has already reported in the data folder, so each problem is sent
// once when it appears (and once when it clears, if wanted), never on every
// check, and a restart of Tandem does not send everything again.

const APPRISE = process.env.APPRISE_BIN || 'apprise';
const CHECK_MS = 5 * 60000; // problems
const DISK_MS = 6 * 3600000; // disk health (reads every disk through a shell)
const UPDATES_MS = 12 * 3600000; // waiting updates
const PBS_SNAPS_MS = 30 * 60000; // backup verification results (one listing per datastore)
const HISTORY = 40;

// What a person can tick. Problems are checked every few minutes.
// TrueNAS writes some alert texts as HTML for its own page; a notification is plain text.
function plainAlert(t) {
  return String(t)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .trim();
}

export const EVENTS = [
  { id: 'unreachable', group: 'problems', on: true, label: 'A server stops answering', help: 'Tandem cannot reach a Proxmox, TrueNAS or backup server for two checks in a row.' },
  { id: 'cluster', group: 'problems', on: true, label: 'A Proxmox node goes offline, or a cluster loses quorum', help: 'In a cluster, too few nodes online means Proxmox refuses changes.' },
  { id: 'storage', group: 'problems', on: true, label: 'Storage is unavailable or nearly full', help: 'Proxmox storage, TrueNAS pools and backup datastores at 90% or more, or that cannot be read.' },
  { id: 'pools', group: 'problems', on: true, label: 'A TrueNAS pool is degraded or unhealthy', help: 'A failed or missing disk, or errors found by a scrub.' },
  { id: 'alerts', group: 'problems', on: true, label: 'New TrueNAS alerts', help: 'Every alert TrueNAS raises at warning level or above, as it appears.' },
  { id: 'backups', group: 'problems', on: true, label: 'Backups fail, or a backup fails its verification', help: 'Proxmox backup jobs that end in an error, and backup server jobs or backups that fail.' },
  { id: 'jobs', group: 'problems', on: true, label: 'A TrueNAS scheduled task (cron job) fails', help: 'TrueNAS raises no alert for these, it only records a failed job. Sent once when its latest run fails, and once more when it runs fine again. Failed cloud syncs, replications and rsync tasks come as TrueNAS alerts.' },
  { id: 'tasks', group: 'problems', on: false, label: 'Any other Proxmox task fails', help: 'Starts, stops, migrations and the rest. Can be chatty.' },
  { id: 'disks', group: 'problems', on: true, label: 'A disk looks like it is failing', help: 'On TrueNAS and Proxmox hosts: a disk fails its health check, or its reallocated, pending or unreadable sector count goes up. Checked every 6 hours. On TrueNAS this needs the API key\'s user to be root or have passwordless sudo.' },
  { id: 'cleared', group: 'problems', on: true, label: 'Also tell me when a problem clears', help: 'A short "back to normal" message for each of the above that goes away.' },
  { id: 'updateRuns', group: 'updates', on: true, label: 'An update run finishes or fails', help: 'The result of "Update all" on Health & updates, server by server.' },
  { id: 'updates', group: 'updates', on: false, label: 'Updates are waiting', help: 'Checked twice a day. Sent only when a server newly has updates waiting.' },
  { id: 'tandem', group: 'updates', on: true, label: 'A new version of Tandem is out', help: 'Once per release.' },
  { id: 'cleanup', group: 'updates', on: true, label: 'Leftover backups are removed automatically', help: 'The daily clean-up on a backup server removed the backups of machines that no longer exist on Proxmox. Only sent when it removed something, or could not.' },
];

const pct = (used, total) => (total ? Math.round((used / total) * 100) : 0);
const KIND = { pve: 'Proxmox', tn: 'TrueNAS', pbs: 'Backup server' };

// Shown on the page instead of the whole URL, which usually holds a token.
export function maskUrl(url) {
  const m = /^([a-z0-9+.-]+):\/\/(.*)$/i.exec(String(url || '').trim());
  if (!m) return '••••';
  const rest = m[2].replace(/^[^@/]*@/, ''); // drop user:password@
  const host = rest.split(/[/?#]/)[0];
  const looksLikeHost = /\./.test(host) || /^localhost(:\d+)?$/i.test(host);
  return `${m[1]}://${looksLikeHost ? host : host.slice(0, 3)}…`;
}

export function makeNotify({ servers, dataDir, demo, versionCheck }) {
  const file = path.join(dataDir, 'notify.json'); // what the person set up (holds the URLs)
  const stateFile = path.join(dataDir, 'notify-state.json'); // what was reported, and the history
  const blank = () => ({ destinations: [], events: Object.fromEntries(EVENTS.map((e) => [e.id, e.on])) });
  let cfg = blank();
  let st = { known: null, seen: {}, disks: {}, updates: {}, tandem: null, history: [], misses: {} };
  if (!demo) {
    try { cfg = { ...blank(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; cfg.events = { ...blank().events, ...cfg.events }; } catch {}
    try { st = { ...st, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; } catch {}
  }
  const write = (f, obj) => {
    if (demo) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(f, JSON.stringify(obj), { mode: 0o600 });
    } catch (e) {
      console.error(`notify: could not save ${f}: ${e.message}`);
    }
  };
  const saveCfg = () => write(file, cfg);
  const saveState = () => write(stateFile, st);
  const wants = (id) => !!cfg.events[id];
  const live = () => cfg.destinations.filter((d) => d.on !== false);

  // ---- sending ----
  let available = null; // null = not checked yet
  function apprise(urls, args, timeout = 60000) {
    return new Promise((resolve) => {
      let out = '';
      let p;
      try {
        // the URLs go in through the environment, not the command line
        p = spawn(APPRISE, args, { env: { ...process.env, APPRISE_URLS: urls.join(' ') }, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        return resolve({ ok: false, text: e.message });
      }
      const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, timeout);
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { out += d; });
      p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, text: e.code === 'ENOENT' ? 'Apprise is not installed in this image.' : e.message }); });
      p.on('close', (code) => {
        clearTimeout(timer);
        // never hand a token back to the page
        const text = out.replace(/^\d{4}-\d\d-\d\d [\d:,]+ - [A-Z]+ - /gm, '').replace(/[a-z0-9+.-]+:\/\/\S+/gi, (u) => maskUrl(u)).trim().split('\n').filter((l) => /error|fail|warn|sent|unsupported|invalid/i.test(l)).slice(-3).join(' ').slice(0, 300);
        resolve({ ok: code === 0, text: code === 0 ? '' : text || `Apprise stopped with code ${code}` });
      });
    });
  }
  async function checkApprise() {
    if (demo) return (available = true);
    const r = await apprise([], ['--version'], 15000);
    available = r.ok;
    return available;
  }
  checkApprise().catch(() => {});

  // one message to every destination that is switched on
  async function send({ title, body, type = 'info', kind = 'problem' }, only) {
    const to = only || live();
    if (!to.length) return { ok: false, text: 'No destination is switched on.' };
    const entry = { t: Date.now(), title, body: body.slice(0, 2000), type, kind, to: to.map((d) => d.name) };
    let r;
    if (demo) r = { ok: true, text: 'Demo: nothing was really sent.' };
    else r = await apprise(to.map((d) => d.url), ['-t', title, '-b', body, '-n', type]);
    entry.ok = r.ok;
    entry.result = r.text;
    st.history = [entry, ...(st.history || [])].slice(0, HISTORY);
    saveState();
    if (!r.ok) console.error(`notify: "${title}" was not sent: ${r.text}`);
    return r;
  }

  // ---- what is wrong right now ----
  // Each problem has a stable key, a category (an event id), a tone and a sentence.
  async function problems() {
    const out = [];
    const add = (s, cat, key, tone, text) => out.push({ key: `${s.id}:${key}`, cat, tone, text, server: s.name, kind: s.kind });
    const once = []; // one-off events (a failed task): reported once, never "cleared"
    const event = (s, cat, key, tone, text) => once.push({ key: `${s.id}:${key}`, cat, tone, text, server: s.name, kind: s.kind });
    const dayAgo = Date.now() / 1000 - 86400;
    const near = (key, p) => p >= 90 || (p >= 85 && st.known && st.known[key]); // stays "full" until below 85%

    for (const spec of servers.list()) {
      const hit = servers.pick(spec.kind, spec.id);
      const c = hit && hit.client;
      // a server that does not answer twice in a row
      const down = async (why) => {
        st.misses[spec.id] = (st.misses[spec.id] || 0) + 1;
        if (st.misses[spec.id] >= 2) add(spec, 'unreachable', 'down', 'bad', `Tandem cannot reach it: ${String(why).slice(0, 160)}`);
      };
      if (!c) { await down(spec.problem || 'not connected'); continue; }
      try {
        if (spec.kind === 'pve') {
          const [res, nodes, tasks, cstat] = await Promise.all([
            c.request('GET', '/cluster/resources'),
            c.request('GET', '/nodes'),
            c.request('GET', '/cluster/tasks').catch(() => []),
            c.request('GET', '/cluster/status').catch(() => []),
          ]);
          st.misses[spec.id] = 0;
          const cl = cstat.find((x) => x.type === 'cluster');
          if (cl && !cl.quorate) add(spec, 'cluster', 'quorum', 'bad', `Cluster ${cl.name} has lost quorum: too few nodes are online, so Proxmox refuses changes`);
          nodes.filter((n) => n.status !== 'online').forEach((n) => add(spec, 'cluster', `node:${n.node}`, 'bad', `Node ${n.node} is offline`));
          const seen = new Set();
          for (const x of res.filter((r) => r.type === 'storage')) {
            if (x.shared && seen.has(x.storage)) continue;
            seen.add(x.storage);
            const where = x.shared ? x.storage : `${x.storage} on ${x.node}`;
            if (x.status !== 'available') {
              if (nodes.some((n) => n.node === x.node && n.status === 'online')) add(spec, 'storage', `store:${x.node}:${x.storage}`, 'bad', `Storage ${where} is unavailable`);
            } else if (x.maxdisk) {
              const p = pct(x.disk, x.maxdisk);
              const k = `${spec.id}:full:${x.node}:${x.storage}`;
              if (near(k, p)) add(spec, 'storage', `full:${x.node}:${x.storage}`, p >= 95 ? 'bad' : 'warn', `Storage ${where} is ${p}% full`);
            }
          }
          for (const t of tasks.filter((x) => x.endtime && x.endtime > dayAgo && x.status && x.status !== 'OK' && !/^WARNINGS/.test(x.status))) {
            const what = t.type === 'vzdump' ? `Backup${t.id ? ` of ${t.id}` : ''} on ${t.node} failed` : `${t.type}${t.id ? ` ${t.id}` : ''} on ${t.node} failed`;
            event(spec, t.type === 'vzdump' ? 'backups' : 'tasks', `task:${t.upid}`, 'bad', `${what}: ${String(t.status).slice(0, 140)}`);
          }
        } else if (spec.kind === 'tn') {
          const [pools, alerts] = await Promise.all([c.call('pool.query'), c.call('alert.list').catch(() => [])]);
          st.misses[spec.id] = 0;
          for (const p of pools) {
            if (!(p.status === 'ONLINE' && p.healthy)) add(spec, 'pools', `pool:${p.name}`, 'bad', `Pool ${p.name} is ${String(p.status).toLowerCase()}${p.status === 'ONLINE' ? ' but not healthy' : ''}`);
            const size = Number(p.size) || 0;
            const used = Number(p.allocated) || 0;
            if (size) {
              const q = pct(used, size);
              const k = `${spec.id}:full:${p.name}`;
              if (near(k, q)) add(spec, 'storage', `full:${p.name}`, q >= 95 ? 'bad' : 'warn', `Pool ${p.name} is ${q}% full`);
            }
          }
          // jobs whose most recent run failed (TrueNAS raises no alert for these)
          const WATCH = ['cronjob.run']; // the others raise TrueNAS alerts of their own
          const [jobs, cron] = await Promise.all([
            c.call('core.get_jobs', [[['method', 'in', WATCH]], { order_by: ['-id'], limit: 100 }]).catch(() => []),
            c.call('cronjob.query').catch(() => []),
          ]);
          const names = { 'cronjob.run': Object.fromEntries(cron.map((x) => [x.id, x.description || x.command])) };
          const word = { 'cronjob.run': 'Scheduled task', 'cloudsync.sync': 'Cloud sync', 'replication.run': 'Replication', 'rsynctask.run': 'Rsync task' };
          const seenJob = new Set();
          for (const j of jobs) {
            if (!WATCH.includes(j.method) || !(j.state === 'SUCCESS' || j.state === 'FAILED')) continue;
            const k = `${j.method}:${(j.arguments || [])[0]}`;
            if (seenJob.has(k)) continue; // only the newest finished run of each counts
            seenJob.add(k);
            if (j.state !== 'FAILED') continue;
            const id = (j.arguments || [])[0];
            if (!Object.prototype.hasOwnProperty.call(names[j.method], id)) continue; // deleted since: history, not a problem
            const raw = String(j.error || '').replace(/^\[\w+\]\s*/, '');
            const code = /exited with (\d+)/.exec(raw);
            const why = code ? `it exits with code ${code[1]}${code[1] === '127' ? ' (a command or script it runs was not found)' : ''}` : raw.split('\n')[0].slice(0, 160);
            add(spec, 'jobs', `job:${k}`, j.method === 'cronjob.run' ? 'warn' : 'bad', `${word[j.method]} "${String(names[j.method][id] || ((/CronTask "([^"]+)"/.exec(String(j.error || '')) || [])[1]) || `#${id}`).slice(0, 80)}" is failing: ${why}`);
          }
          for (const a of alerts.filter((x) => !x.dismissed && !/^(INFO|NOTICE)$/.test(String(x.level)))) {
            add(spec, 'alerts', `alert:${a.uuid || a.id || a.formatted}`, /CRIT|ALERT|EMERG|ERROR/.test(String(a.level)) ? 'bad' : 'warn', plainAlert(a.formatted || a.text || 'Alert').split('\n')[0].slice(0, 200));
          }
        } else if (spec.kind === 'pbs') {
          const [usage, tasks] = await Promise.all([
            c.request('GET', '/status/datastore-usage'),
            c.request('GET', '/nodes/localhost/tasks', { errors: 1, limit: 50, since: Math.floor(Date.now() / 1000) - 86400 }).catch(() => []),
          ]);
          st.misses[spec.id] = 0;
          for (const u of usage) {
            if (u.error) add(spec, 'storage', `ds:${u.store}`, 'bad', `Datastore ${u.store} cannot be read: ${String(u.error).slice(0, 140)}`);
            else if (u.total) {
              const q = pct(u.used, u.total);
              const k = `${spec.id}:full:${u.store}`;
              if (near(k, q)) add(spec, 'storage', `full:${u.store}`, q >= 95 ? 'bad' : 'warn', `Datastore ${u.store} is ${q}% full`);
            }
          }
          for (const t of tasks.filter((x) => x.status && x.status !== 'OK' && x.endtime && x.endtime > dayAgo)) {
            // a run cut short by a restart tries again by itself
            if (/abort|shutdown|interrupt/i.test(String(t.status))) continue;
            event(spec, 'backups', `task:${t.upid}`, 'bad', `${String(t.worker_type || 'task').replace(/_/g, ' ')}${t.worker_id ? ` ${t.worker_id}` : ''} failed: ${String(t.status).slice(0, 140)}`);
          }
          // backups that failed verification, every half hour
          if (!st.pbsAt || !st.pbsAt[spec.id] || Date.now() - st.pbsAt[spec.id] > PBS_SNAPS_MS) {
            st.pbsAt = { ...(st.pbsAt || {}), [spec.id]: Date.now() };
            st.pbsBad = st.pbsBad || {};
            for (const u of usage.filter((x) => !x.error)) {
              const snaps = await c.request('GET', `/admin/datastore/${encodeURIComponent(u.store)}/snapshots`).catch(() => null);
              if (snaps) st.pbsBad[`${spec.id}:${u.store}`] = snaps.filter((s) => s.verification && s.verification.state !== 'ok').map((s) => `${s['backup-type']}/${s['backup-id']}/${s['backup-time']}`);
            }
          }
          for (const u of usage) {
            for (const b of (st.pbsBad && st.pbsBad[`${spec.id}:${u.store}`]) || []) {
              const [type, id, time] = b.split('/');
              add(spec, 'backups', `verify:${u.store}:${b}`, 'bad', `A backup of ${type === 'vm' ? 'VM' : type === 'ct' ? 'container' : type} ${id} from ${new Date(Number(time) * 1000).toISOString().slice(0, 10)} in ${u.store} failed verification and may not restore`);
            }
          }
        }
      } catch (e) {
        await down(e.message);
      }
    }
    return { now: out, once };
  }

  // disk health on every TrueNAS, every 6 hours
  async function diskProblems() {
    const out = [];
    const ups = [];
    for (const spec of servers.list().filter((x) => x.kind === 'tn')) {
      const hit = servers.pick('tn', spec.id);
      if (!hit || !hit.client) continue;
      let disks;
      try { disks = await hit.client.call('tandem.smart'); } catch { continue; } // no root: say nothing
      for (const d of disks || []) {
        if (!d.ok) continue;
        const id = d.serial || d.name;
        const label = `${d.name}${d.model ? ` (${d.model}${d.serial ? `, ${d.serial}` : ''})` : ''}`;
        if (d.passed === false) out.push({ key: `${spec.id}:disk:${id}`, cat: 'disks', tone: 'bad', text: `Disk ${label} failed its health check`, server: spec.name, kind: 'tn' });
        if (d.nvme && d.nvme.warning) out.push({ key: `${spec.id}:diskwarn:${id}`, cat: 'disks', tone: 'bad', text: `Disk ${label} reports a critical warning`, server: spec.name, kind: 'tn' });
        const now = { realloc: d.realloc, pending: d.pending, uncorr: d.uncorr, media: d.nvme ? d.nvme.mediaErrors : null };
        const before = st.disks[`${spec.id}:${id}`];
        if (before) {
          const words = { realloc: 'reallocated sectors', pending: 'sectors waiting to be reallocated', uncorr: 'unreadable sectors', media: 'media errors' };
          const grew = Object.keys(words).filter((k) => now[k] != null && before[k] != null && Number(now[k]) > Number(before[k]));
          if (grew.length) ups.push({ key: `${spec.id}:diskup:${id}:${grew.map((k) => `${k}${now[k]}`).join(',')}`, cat: 'disks', tone: 'warn', text: `Disk ${label}: ${grew.map((k) => `${words[k]} went from ${before[k]} to ${now[k]}`).join(', ')}`, server: spec.name, kind: 'tn' });
        }
        st.disks[`${spec.id}:${id}`] = now;
      }
    }
    // Proxmox hosts report their disks through the API
    for (const spec of servers.list().filter((x) => x.kind === 'pve')) {
      const hit = servers.pick('pve', spec.id);
      const c = hit && hit.client;
      if (!c) continue;
      const nodes = await c.request('GET', '/nodes').catch(() => []);
      for (const n of nodes.filter((x) => x.status === 'online')) {
        const list = await c.request('GET', `/nodes/${n.node}/disks/list`).catch(() => []);
        for (const d of list) {
          const r = await c.request('GET', `/nodes/${n.node}/disks/smart`, { disk: d.devpath }).catch(() => null);
          const id = d.serial || `${n.node}${d.devpath}`;
          const label = `${String(d.devpath).replace('/dev/', '')} on ${n.node}${d.model ? ` (${d.model}${d.serial ? `, ${d.serial}` : ''})` : ''}`;
          const health = String((r && r.health) || d.health || '').toUpperCase();
          if (/FAIL/.test(health)) out.push({ key: `${spec.id}:disk:${id}`, cat: 'disks', tone: 'bad', text: `Disk ${label} failed its health check`, server: spec.name, kind: 'pve' });
          const raw = (num) => { const a = ((r && r.attributes) || []).find((x) => parseInt(String(x.id).trim(), 10) === num); return a ? parseInt(String(a.raw), 10) : null; };
          const txt = r && r.type === 'text' ? String(r.text || '') : '';
          const tnum = (re) => { const mm = re.exec(txt); return mm ? parseInt(mm[1].replace(/,/g, ''), /^0x/i.test(mm[1]) ? 16 : 10) : null; };
          const warn = tnum(/Critical Warning:\s+(0x[0-9a-f]+)/i);
          if (warn) out.push({ key: `${spec.id}:diskwarn:${id}`, cat: 'disks', tone: 'bad', text: `Disk ${label} reports a critical warning`, server: spec.name, kind: 'pve' });
          const now = { realloc: raw(5), pending: raw(197), uncorr: raw(198), media: tnum(/Media and Data Integrity Errors:\s+([\d,]+)/i) };
          const before = st.disks[`${spec.id}:${id}`];
          if (before) {
            const words = { realloc: 'reallocated sectors', pending: 'sectors waiting to be reallocated', uncorr: 'unreadable sectors', media: 'media errors' };
            const grew = Object.keys(words).filter((k) => now[k] != null && before[k] != null && Number(now[k]) > Number(before[k]));
            if (grew.length) ups.push({ key: `${spec.id}:diskup:${id}:${grew.map((k) => `${k}${now[k]}`).join(',')}`, cat: 'disks', tone: 'warn', text: `Disk ${label}: ${grew.map((k) => `${words[k]} went from ${before[k]} to ${now[k]}`).join(', ')}`, server: spec.name, kind: 'pve' });
          }
          st.disks[`${spec.id}:${id}`] = now;
        }
      }
    }
    return { now: out, once: ups };
  }

  const lineOf = (p) => `${p.tone === 'bad' ? '🔴' : '🟠'} ${p.server}: ${p.text}`;

  // Compare with what was reported last time and send what is new.
  async function reconcile(now, once, scope) {
    const first = !st.baselined; // a new setup: remember what is already wrong, send nothing
    const known = st.known || {};
    const fresh = now.filter((p) => !known[p.key]);
    const gone = Object.entries(known).filter(([k, v]) => v.scope === scope && !now.some((p) => p.key === k)).map(([k, v]) => ({ key: k, ...v }));
    const newOnce = once.filter((p) => !st.seen[p.key]);
    for (const p of now) known[p.key] = { cat: p.cat, text: p.text, server: p.server, tone: p.tone, scope, since: (known[p.key] && known[p.key].since) || Date.now() };
    for (const g of gone) delete known[g.key];
    for (const p of once) st.seen[p.key] = Date.now();
    // forget one-off events after four days
    for (const [k, t] of Object.entries(st.seen)) if (Date.now() - t > 4 * 86400000) delete st.seen[k];
    st.known = known;
    saveState();
    if (first || !live().length) return;
    const show = [...fresh, ...newOnce].filter((p) => wants(p.cat));
    if (show.length) {
      const bad = show.some((p) => p.tone === 'bad');
      await send({
        title: show.length === 1 ? `Tandem: ${show[0].server}` : `Tandem: ${show.length} new problems`,
        body: show.map(lineOf).join('\n'),
        type: bad ? 'failure' : 'warning',
      });
    }
    const cleared = gone.filter((p) => wants(p.cat) && wants('cleared'));
    if (cleared.length) {
      await send({ title: cleared.length === 1 ? `Tandem: ${cleared[0].server} is back to normal` : `Tandem: ${cleared.length} problems cleared`, body: cleared.map((p) => `✅ ${p.server} is fine again. It was: ${p.text}`).join('\n'), type: 'success', kind: 'cleared' });
    }
  }

  // updates waiting, twice a day
  async function updatesCheck() {
    const now = {};
    for (const spec of servers.list()) {
      const hit = servers.pick(spec.kind, spec.id);
      const c = hit && hit.client;
      if (!c) continue;
      try {
        if (spec.kind === 'tn') {
          const s = await c.call('update.status');
          const nv = s && s.status && s.status.new_version;
          if (nv) now[spec.id] = { name: spec.name, text: `TrueNAS ${nv.version} is available` };
        } else {
          const nodes = spec.kind === 'pbs' ? [{ node: 'localhost', status: 'online' }] : await c.request('GET', '/nodes');
          let n = 0;
          for (const x of nodes.filter((y) => y.status === 'online')) n += (await c.request('GET', `/nodes/${x.node}/apt/update`).catch(() => [])).length;
          if (n) now[spec.id] = { name: spec.name, text: `${n} package update${n === 1 ? '' : 's'} waiting` };
        }
      } catch {}
    }
    // new for a server, or (TrueNAS) a newer version than the one already reported
    const fresh = Object.entries(now).filter(([id, v]) => !st.updates[id] || (isTn(id) && st.updates[id].text !== v.text));
    st.updates = now;
    saveState();
    if (st.baselined && fresh.length && wants('updates') && live().length) {
      await send({ title: fresh.length === 1 ? `Tandem: updates for ${fresh[0][1].name}` : `Tandem: updates for ${fresh.length} servers`, body: fresh.map(([, v]) => `⬆️ ${v.name}: ${v.text}`).join('\n'), type: 'info', kind: 'updates' });
    }
  }
  const isTn = (id) => { const s = servers.list().find((x) => x.id === id); return s && s.kind === 'tn'; };

  async function tandemCheck() {
    const v = versionCheck && versionCheck.state;
    if (!v || !v.available || !v.latest) return;
    if (st.tandem === v.latest) return;
    st.tandem = v.latest;
    saveState();
    if (!st.baselined) return;
    if (wants('tandem') && live().length) await send({ title: `Tandem ${v.latest} is out`, body: `You are running ${v.current}. ${v.url ? `What changed: ${v.url}` : ''}\nPull the new image and recreate the container to update.`, type: 'info', kind: 'updates' });
  }

  // ---- the watcher ----
  let running = false;
  let lastCheck = null;
  let lastProblem = null;
  async function tick() {
    if (running || demo) return;
    running = true;
    try {
      const p = await problems();
      await reconcile(p.now, p.once, 'main');
      if (!st.diskAt || Date.now() - st.diskAt > DISK_MS) {
        st.diskAt = Date.now();
        const d = await diskProblems();
        await reconcile(d.now, d.once, 'disks');
      }
      if (!st.updatesAt || Date.now() - st.updatesAt > UPDATES_MS) {
        st.updatesAt = Date.now();
        await updatesCheck();
      }
      await tandemCheck();
      if (!st.baselined) { st.baselined = Date.now(); saveState(); }
      lastCheck = Date.now();
      lastProblem = null;
    } catch (e) {
      lastProblem = e.message;
      console.error(`notify: check failed: ${e.message}`);
    } finally {
      running = false;
    }
  }
  if (!demo) {
    setTimeout(() => tick().catch(() => {}), 60000).unref(); // let the servers connect first
    setInterval(() => tick().catch(() => {}), CHECK_MS).unref();
  }

  // ---- what the page uses ----
  const pub = (d) => ({ id: d.id, name: d.name, shown: maskUrl(d.url), service: String(d.url).split('://')[0].toLowerCase(), on: d.on !== false });
  const clean = (v, n) => String(v == null ? '' : v).replace(/[\r\n\t]/g, ' ').trim().slice(0, n);
  return {
    // called by the update run (fleet.js) when it ends
    async updateRunEnded(run) {
      if (!run || !wants('updateRuns') || !live().length) return;
      const failed = run.steps.filter((s) => s.state === 'failed');
      const body = run.steps.map((s) => `${s.state === 'done' ? '✅' : s.state === 'failed' ? '🔴' : s.state === 'skipped' ? '⏭️' : '⏸️'} ${s.name}: ${s.detail || s.state}`).join('\n');
      await send({ title: failed.length ? `Tandem: update run stopped at ${failed[0].name}` : 'Tandem: update run finished', body, type: failed.length ? 'failure' : 'success', kind: 'updates' }).catch(() => {});
    },
    // something another part of Tandem wants said, if that event is switched on
    async notice(event, { title, body, type = 'info' }) {
      if (!wants(event) || !live().length) return;
      await send({ title, body, type, kind: 'updates' });
    },
    status() {
      return {
        available,
        demo,
        destinations: cfg.destinations.map(pub),
        events: EVENTS.map((e) => ({ ...e, on: !!cfg.events[e.id] })),
        history: (st.history || []).slice(0, HISTORY),
        lastCheck,
        lastProblem,
        open: Object.values(st.known || {}).length,
        intervals: { problems: CHECK_MS / 60000, disks: DISK_MS / 3600000, updates: UPDATES_MS / 3600000 },
      };
    },
    async add({ name, url }) {
      const u = clean(url, 2000);
      if (!/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(u)) throw new Error('That is not an Apprise URL. It starts with the service, like ntfy://, gotify:// or discord://.');
      if (cfg.destinations.length >= 20) throw new Error('Twenty destinations is the limit.');
      if (!demo) {
        // Apprise reads it without sending anything, and refuses one it does not understand
        const r = await apprise([u], ['--dry-run', '-t', 'Tandem', '-b', 'check']);
        if (!r.ok) throw new Error(`Apprise does not recognize that URL. ${r.text}`.trim());
      }
      const d = { id: crypto.randomBytes(5).toString('hex'), name: clean(name, 60) || maskUrl(u), url: u, on: true };
      cfg.destinations.push(d);
      saveCfg();
      return pub(d);
    },
    remove(id) {
      const n = cfg.destinations.length;
      cfg.destinations = cfg.destinations.filter((d) => d.id !== id);
      if (cfg.destinations.length === n) throw new Error('That destination no longer exists.');
      saveCfg();
      return null;
    },
    update({ id, name, on }) {
      const d = cfg.destinations.find((x) => x.id === id);
      if (!d) throw new Error('That destination no longer exists.');
      if (name != null) d.name = clean(name, 60) || d.name;
      if (on != null) d.on = !!on;
      saveCfg();
      return pub(d);
    },
    events(patch) {
      for (const e of EVENTS) if (patch && Object.prototype.hasOwnProperty.call(patch, e.id)) cfg.events[e.id] = !!patch[e.id];
      saveCfg();
      return EVENTS.map((e) => ({ ...e, on: !!cfg.events[e.id] }));
    },
    async test(id) {
      const to = id ? cfg.destinations.filter((d) => d.id === id) : live();
      if (!to.length) throw new Error(id ? 'That destination no longer exists.' : 'Add a destination first.');
      const r = await send({ title: 'Tandem test', body: 'This is a test from Tandem. If you can read it, notifications work.', type: 'info', kind: 'test' }, to);
      if (!r.ok) throw new Error(r.text || 'Apprise could not send it.');
      return { sent: to.map((d) => d.name), demo };
    },
    checkNow() {
      if (demo) return { started: false };
      tick().catch(() => {});
      return { started: true };
    },
  };
}
