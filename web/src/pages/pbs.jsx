import React, { useContext, useEffect, useState } from 'react';
import { fleetAction, hostCronAction, leftoversAction, pbsOf } from '../api.js';
import { KIND_OF, restoreMachine } from './restoreMachine.jsx';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { fromPbs } from '../smart.js';
import { HostDisks, KindBadge, withShellReports } from './pve.jsx';
import { HostCron } from './tn2.jsx';
import { ago, bytes, cpuClock, cpuName, duration, loadWords, when } from '../format.js';
import { Btn, Facts, HelpDot, Loading, Meter, MoreBtn, Page, Search, Section, Status, Switch, Table, useUI } from '../ui.jsx';
import { AreaChart, Ring, MemoryRing } from '../charts.jsx';

// Proxmox Backup Server: what Proxmox VE never tells you about your backups. Whether they
// have been checked and still read back, whether old ones are being cleaned up, how much
// room is left and how fast it is going. Tandem can also start and re-time its jobs and
// protect a backup. The only backups it deletes are those of machines that no longer exist
// on Proxmox (see Leftovers below and server/leftovers.js).

const JOB_NAME = {
  backup: 'Backup', reader: 'Restore or read', verificationjob: 'Verification', verify: 'Verification', verify_group: 'Verification', verify_snapshot: 'Verification of one backup',
  garbage_collection: 'Clean-up (garbage collection)', prunejob: 'Removing old backups (prune)', prune: 'Removing old backups (prune)', syncjob: 'Copy to another backup server (sync)',
  logrotate: 'Log rotation', aptupdate: 'Checking for updates',
};
export const pbsJobName = (t) => JOB_NAME[t] || String(t || 'Task').replace(/_/g, ' ');
const unescape = (s) => String(s || '').replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

// PBS writes schedules as calendar events: "daily", "05:00", "sat 05:00", "mon..fri 21:00".
const DAYS = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const clock = (h, m) => `${Number(h) % 12 === 0 ? 12 : Number(h) % 12}:${String(m).padStart(2, '0')} ${Number(h) < 12 ? 'AM' : 'PM'}`;
// The parts of a schedule Tandem's form can show, or null for one written some other way.
function parseSchedule(s) {
  const t = String(s || '').trim().toLowerCase();
  if (!t) return null;
  if (t === 'hourly') return { every: 'hour', hour: '0', minute: '0', day: 'sat' };
  if (t === 'daily') return { every: 'day', hour: '0', minute: '0', day: 'sat' };
  if (t === 'weekly') return { every: 'week', hour: '0', minute: '0', day: 'mon' };
  let m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m) return { every: 'day', hour: String(Number(m[1])), minute: String(Number(m[2])), day: 'sat' };
  m = /^([a-z]{3}) (\d{1,2}):(\d{2})$/.exec(t);
  if (m && DAYS[m[1]]) return { every: 'week', hour: String(Number(m[2])), minute: String(Number(m[3])), day: m[1] };
  return null;
}
export function scheduleWords(s) {
  if (!s) return 'Not scheduled';
  const p = parseSchedule(s);
  if (!p) return String(s) === 'monthly' ? 'On the 1st of every month' : s;
  if (p.every === 'hour') return 'Every hour';
  return `Every ${p.every === 'week' ? DAYS[p.day] : 'day'} at ${clock(p.hour, p.minute)}`;
}
const buildSchedule = (v) => (v.every === 'hour' ? 'hourly' : `${v.every === 'week' ? `${v.day} ` : ''}${String(v.hour).padStart(2, '0')}:${String(v.minute).padStart(2, '0')}`);
const scheduleFields = (s) => {
  const p = parseSchedule(s) || { every: 'day', hour: '21', minute: '0', day: 'sat' };
  return [
    { name: 'every', label: 'How often', help: 'Times are on the backup server\'s own clock.', type: 'select', value: p.every, options: [['hour', 'Every hour'], ['day', 'Every day'], ['week', 'Every week']] },
    { name: 'day', label: 'On', type: 'select', value: p.day, options: Object.entries(DAYS), show: (x) => x.every === 'week' },
    { name: 'hour', label: 'At', type: 'select', value: p.hour, options: Array.from({ length: 24 }, (_, k) => [String(k), clock(k, 0).replace(':00', '')]), show: (x) => x.every !== 'hour' },
    { name: 'minute', label: 'Minutes past the hour', type: 'select', value: ['0', '15', '30', '45'].includes(p.minute) ? p.minute : '0', options: [['0', ':00'], ['15', ':15'], ['30', ':30'], ['45', ':45']], show: (x) => x.every !== 'hour' },
  ];
};

// The space a datastore used over time, ready for a chart. The backup server gives one
// figure every half hour for a month, as a fraction of the datastore; a few hundred points draw fine.
export function usageHistory(store) {
  const raw = store.history || [];
  const step = Number(store['history-delta']) || 86400;
  const start = Number(store['history-start']) || Math.floor(Date.now() / 1000) - (raw.length - 1) * step;
  const every = Math.max(1, Math.ceil(raw.length / 240));
  const times = [];
  const values = [];
  raw.forEach((x, k) => { if (k % every === 0 || k === raw.length - 1) { times.push((start + k * step) * 1000); values.push(x == null ? null : x * store.total); } });
  return { times, values, days: Math.max(1, Math.round((raw.length * step) / 86400)), enough: values.filter((x) => x != null).length > 2 };
}

// How a finished run went, in one word plus the reason when it did not go well.
function RunState({ state, end }) {
  if (!state && !end) return <Status tone="off">Not run yet</Status>;
  const ok = state === 'OK';
  const warn = /^WARNINGS/.test(String(state)) || /abort|shutdown/i.test(String(state));
  return (
    <>
      <Status tone={ok ? 'good' : warn ? 'warn' : 'bad'}>{ok ? 'Went fine' : warn ? 'Cut short' : 'Failed'}</Status>
      {end ? <span className="sub">{ago(end)}</span> : null}
      {!ok && state ? <span className="sub" style={{ whiteSpace: 'normal' }}>{String(state).slice(0, 140)}</span> : null}
    </>
  );
}

// Everything one backup server knows, gathered once for its pages and for Health & updates.
export async function loadPbs(id) {
  const api = pbsOf(id);
  const soft = (p, q, d = []) => api.get(p, q).catch(() => d);
  const perms = await soft('/access/permissions', undefined, null);
  const [version, node, usage, verify, prune, sync, gcJobs, problems, updates, time] = await Promise.all([
    api.get('/version'), soft('/nodes/localhost/status', undefined, null), api.get('/status/datastore-usage'), soft('/admin/verify'), soft('/admin/prune'), soft('/admin/sync'),
    soft('/admin/gc'), soft('/nodes/localhost/tasks', { errors: 1, limit: 50, since: Math.floor(Date.now() / 1000) - 7 * 86400 }), soft('/nodes/localhost/apt/update', undefined, null), soft('/nodes/localhost/time', undefined, null),
  ]);
  const stores = await Promise.all(usage.map(async (u) => {
    const snaps = u.error ? [] : await soft(`/admin/datastore/${encodeURIComponent(u.store)}/snapshots`);
    const gc = gcJobs.find((g) => g.store === u.store) || u['gc-status'] || null;
    const v = { ok: 0, failed: 0, none: 0 };
    for (const s of snaps) v[s.verification ? (s.verification.state === 'ok' ? 'ok' : 'failed') : 'none'] += 1;
    const machines = new Set(snaps.map((s) => `${s['backup-type']}/${s['backup-id']}`));
    return { ...u, gc, snaps, verified: v, machines: machines.size, bad: snaps.filter((s) => s.verification && s.verification.state !== 'ok') };
  }));
  // signed in but allowed to see nothing: the token was made without its permission
  const blind = !!perms && Object.keys(perms).length === 0;
  const may = (priv) => !!perms && Object.values(perms).some((p) => p && p[priv]);
  return { version, node, stores, verify, prune, sync, problems: problems.filter((t) => t.status && t.status !== 'OK'), updates, blind, time, canChange: may('Datastore.Modify'), canVerify: may('Datastore.Verify'), seesAll: may('Sys.Audit') };
}

// What on this backup server deserves a line under "Needs attention".
export function pbsTrouble(d) {
  if (d.blind) return [{ tone: 'warn', text: 'Its API token has no permissions, so Tandem cannot see its datastores or jobs' }];
  const out = [];
  const dayAgo = Date.now() / 1000 - 86400;
  for (const s of d.stores) {
    if (s.error) out.push({ tone: 'bad', text: `Datastore ${s.store} cannot be read: ${String(s.error).slice(0, 120)}` });
    else if (s.total && s.used / s.total >= 0.85) out.push({ tone: 'warn', text: `Datastore ${s.store} is ${Math.round((s.used / s.total) * 100)}% full` });
    if (s.bad.length) out.push({ tone: 'bad', text: `${s.bad.length} backup${s.bad.length === 1 ? '' : 's'} in ${s.store} failed verification and may not restore`, path: '/pbs/backups' });
    if (!s.error && !d.verify.some((j) => j.store === s.store)) out.push({ tone: 'warn', text: `Backups in ${s.store} are never verified: no verification job is set up`, path: '/pbs/jobs' });
  }
  const recent = d.problems.filter((t) => t.endtime && t.endtime > dayAgo);
  // A run that something interrupted (a restart, a shutdown) is not the same as one that
  // found a fault: the first tries again by itself and is only worth a note.
  const cutShort = (t) => /abort|shutdown|interrupt/i.test(String(t.status));
  const byKind = {};
  for (const t of recent) { const g = (byKind[t.worker_type] = byKind[t.worker_type] || { failed: 0, cut: 0 }); if (cutShort(t)) g.cut += 1; else g.failed += 1; }
  for (const [k, g] of Object.entries(byKind)) {
    if (g.failed) out.push({ tone: k === 'backup' || /verif/.test(k) ? 'bad' : 'warn', text: `${pbsJobName(k)}: ${g.failed === 1 ? 'a run' : `${g.failed} runs`} failed in the last 24 hours`, path: '/pbs/tasks' });
    if (g.cut) out.push({ tone: 'warn', text: `${pbsJobName(k)}: ${g.cut === 1 ? 'a run was' : `${g.cut} runs were`} cut short in the last 24 hours (by a restart or shutdown) and will run again at the next scheduled time`, path: '/pbs/jobs' });
  }
  return out;
}

// Start something on the backup server and wait a little for it. Long jobs carry on by themselves.
async function startAndWait(ui, api, start, label) {
  return ui.act(async () => {
    const upid = await start();
    if (typeof upid !== 'string' || !upid.startsWith('UPID:')) return;
    for (let k = 0; k < 10; k += 1) {
      await new Promise((r) => setTimeout(r, 1200));
      const s = await api.get(`/nodes/localhost/tasks/${encodeURIComponent(upid)}/status`).catch(() => null);
      if (s && s.status === 'stopped') {
        if (s.exitstatus && s.exitstatus !== 'OK' && !/^WARNINGS/.test(s.exitstatus)) throw new Error(s.exitstatus);
        return;
      }
    }
    ui.toast(`${label} is still running. Follow it under Activity.`);
  }, `${label} started`);
}

const NoRights = () => <div className="banner">This page can only look. To start and change jobs from here, give Tandem's token the role <b>Datastore Admin</b> on path <b>/</b> in the backup server (Configuration, Access Control, Permissions).</div>;

const Blind = () => (
  <div className="banner">
    <strong>The token works, but it is not allowed to see anything yet.</strong> A backup server gives a new API token no permissions, and then shows it empty lists instead of an error. On the backup server:
    <ol style={{ margin: '8px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
      <li>Go to <b>Configuration</b>, then <b>Access Control</b>, and open the <b>Permissions</b> tab.</li>
      <li>Click <b>Add</b>, then <b>API Token Permission</b>.</li>
      <li>Path: <b>/</b>. API Token: the one you made for Tandem (for example <b>root@pam!tandem</b>). Role: <b>Datastore Admin</b>. Leave <b>Propagate</b> ticked. Click <b>Add</b>.</li>
      <li>Do the same once more with Role <b>Audit</b>, so Tandem can see everything the backup server does.</li>
    </ol>
    <p style={{ margin: '8px 0 0' }}>This page fills in by itself within a minute.</p>
  </div>
);

// One backup server's part of a page: its name, then whatever the page shows for it.
function PerServer({ server, children }) {
  const st = useLive(() => loadPbs(server.id), [server.id], 60000);
  const d = st.data;
  return (
    <div className="server-scope pbs-block">
      <div className="stacked-tag"><span className="tag kind-pbs">{server.name}</span>{d && <span className="muted" style={{ marginLeft: 12 }}>Proxmox Backup Server {d.version.version}{d.node && d.node.uptime ? ` · up ${duration(d.node.uptime)}` : ''}{d.updates && d.updates.length ? ` · ${d.updates.length} update${d.updates.length === 1 ? '' : 's'} waiting` : ''}</span>}</div>
      <Loading state={st}>{d && (d.blind ? <Blind /> : children(d, st.reload, pbsOf(server.id), server))}</Loading>
    </div>
  );
}
function PbsPage({ title, lede, help, children }) {
  const status = useContext(StatusCtx);
  // the ones picked in the sidebar: all of them, one, or a few
  const every = status.servers.filter((x) => x.kind === 'pbs');
  const list = (status.shown && status.shown.pbs) || every;
  return (
    <Page eyebrow={`Proxmox Backup Server${every.length > 1 ? ` · ${list.length === every.length ? 'All servers' : list.length === 1 ? list[0].name : `${list.length} of ${every.length} servers`}` : ''}`} title={title} help={help} lede={lede}>
      {list.length === 0 ? <div className="banner">No backup server has been added yet. Add one under Servers.</div> : list.map((s) => (s.problem ? <div className="banner bad" key={s.id}><strong>{s.name}:</strong> {s.problem}</div> : <PerServer key={s.id} server={s}>{children}</PerServer>))}
    </Page>
  );
}

/* ---------- Overview ---------- */
// The backup server's datastores: space, how much is checked and readable, deduplication,
// when it fills up, and the gaps in its housekeeping. Part of Host & updates.
function Datastores({ d }) {
  const gaps = [
    ...d.stores.filter((s) => !s.error && !d.prune.some((j) => j.store === s.store)).map((s) => ({ tone: 'warn', text: `Nothing removes old backups from ${s.store}, so it only ever grows. (Proxmox VE may still be pruning it from its own backup job.)` })),
    ...d.stores.filter((s) => !s.error && !d.verify.some((j) => j.store === s.store)).map((s) => ({ tone: 'warn', text: `Backups in ${s.store} are never verified. A backup that cannot be read back is only discovered when you need it.` })),
    ...d.stores.filter((s) => !s.error && !(s.gc && s.gc.schedule)).map((s) => ({ tone: 'warn', text: `No clean-up is scheduled for ${s.store}, so removed backups keep taking space.` })),
    ...(d.sync.length ? [] : [{ tone: 'off', text: 'No copy is sent to a second backup server. If this one is lost, so are the backups.' }]),
  ];
  const cut = [...d.stores.map((s) => s.gc).filter(Boolean), ...d.prune, ...d.verify].filter((j) => j['last-run-state'] && j['last-run-state'] !== 'OK').length;
  return (
    <>
      <div className="panel-grid">
        {d.stores.map((s) => {
          const gc = s.gc || {};
          const dedup = gc['disk-bytes'] ? gc['index-data-bytes'] / gc['disk-bytes'] : null;
          const full = s['estimated-full-date'];
          return (
            <div className="panel wide" key={s.store}>
              <div className="panel-title">Datastore {s.store}<HelpDot label="Datastore" /></div>
              {s.error ? <div className="banner bad" style={{ marginTop: 10 }}>This datastore cannot be read: {s.error}</div> : (
                <>
                  <Meter label="Space used" metric="disk" value={s.total ? (s.used / s.total) * 100 : 0} text={`${bytes(s.used)} of ${bytes(s.total)}`} />
                  <div style={{ height: 16 }} />
                  <Facts items={[
                    ['Backups kept', `${s.snaps.length.toLocaleString()} of ${s.machines} machine${s.machines === 1 ? '' : 's'}`],
                    ['Checked and readable', `${s.verified.ok.toLocaleString()} of ${s.snaps.length.toLocaleString()}${s.verified.failed ? `, ${s.verified.failed} FAILED` : ''}${s.verified.none ? `, ${s.verified.none} not checked yet` : ''}`],
                    ['Saved by storing identical data once', dedup ? `${dedup.toFixed(1)}x: ${bytes(gc['index-data-bytes'])} of backups fit in ${bytes(gc['disk-bytes'])}` : null],
                    ['Expected to be full', full && full > Date.now() / 1000 ? `${new Date(full * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'long' })} at the current pace` : 'Not at the current pace'],
                    ['Waiting for the next clean-up', gc['pending-bytes'] ? `${bytes(gc['pending-bytes'])} of removed backups` : null],
                  ]} />
                  {usageHistory(s).enough && (
                    <div style={{ marginTop: 14 }}>
                      <AreaChart title={`Space used, last ${usageHistory(s).days} days`} height={90} format={bytes} times={usageHistory(s).times} series={[{ name: 'Used', color: 'var(--m-disk)', values: usageHistory(s).values }]} />
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      <ul className="list" style={{ margin: '4px 0 18px' }}>
        {gaps.map((g, k) => <li key={k}><Status tone={g.tone}><span style={{ whiteSpace: 'normal' }}>{g.text}</span></Status></li>)}
        <li className="click" role="link" tabIndex={0} onClick={() => (window.location.hash = '/pbs/jobs')}><Status tone={cut ? 'warn' : 'good'}>{cut ? `${cut} housekeeping job${cut === 1 ? '' : 's'} did not finish properly last time. Open Jobs to run ${cut === 1 ? 'it' : 'them'} again.` : 'Every housekeeping job finished properly last time.'}</Status></li>
        {d.stores.some((s) => s.bad.length > 0) && <li className="click" role="link" tabIndex={0} onClick={() => (window.location.hash = '/pbs/backups')}><Status tone="bad">{d.stores.reduce((a, s) => a + s.bad.length, 0)} backup(s) failed verification. Open Backups to see which.</Status></li>}
      </ul>
    </>
  );
}

// The old Overview address still works: it shows Host & updates.
export function PbsOverview() {
  return <PbsHost />;
}

/* ---------- Jobs ---------- */
export function PbsJobs() {
  const ui = useUI();
  const status = useContext(StatusCtx);
  return (
    <PbsPage title="Jobs" lede="The housekeeping that keeps backups trustworthy and the datastore from filling up: removing old backups, freeing their space, and checking that what is kept still reads back.">
      {(d, reload, api, server) => {
        const tz = d.time && String(d.time.timezone || '').trim();
        const run = (label, start) => async () => { await startAndWait(ui, api, start, label); reload(); };
        const save = async (fn, msg) => { if (await ui.act(fn, msg)) reload(); };
        const keeps = ['last', 'hourly', 'daily', 'weekly', 'monthly', 'yearly'];
        const unit = { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
        const editGc = async (s) => {
          const v = await ui.ask({ title: `When to clean up ${s.store}`, body: 'Clean-up (garbage collection) frees the space of backups that were removed. Until it runs, removing backups frees nothing. It is safe to run while backups are being made, but it keeps the disks busy, so pick a quiet hour.', fields: scheduleFields(s.gc && s.gc.schedule), action: 'Save' });
          if (v) save(() => api.put(`/config/datastore/${encodeURIComponent(s.store)}`, { 'gc-schedule': buildSchedule(v) }), 'Clean-up schedule saved');
        };
        const editPrune = async (j, store) => {
          const v = await ui.ask({
            title: j ? `Change what is kept in ${j.store}` : `Remove old backups from ${store} automatically`,
            body: 'Pruning decides which backups of each machine are kept. Everything else is removed, and its space is freed at the next clean-up. Leave a box empty to not keep backups of that kind. A backup you have protected is never removed.',
            fields: [
              ...keeps.map((k) => ({ name: k, label: k === 'last' ? 'Keep this many of the most recent' : `Keep one per ${unit[k]}, for this many ${unit[k]}s`, type: 'number', min: 0, help: k === 'last' ? 'The newest backups of each machine, whatever their age. A safety net on top of the rules below.' : k === 'daily' ? 'For example 7 keeps the last backup of each of the past seven days.' : k === 'weekly' ? 'For example 4 keeps one backup from each of the past four weeks.' : k === 'monthly' ? 'For example 6 keeps one from each of the past six months.' : k === 'yearly' ? 'One per year, for long-term keeping.' : 'Only useful when backups are made several times a day.', value: j && j[`keep-${k}`] ? String(j[`keep-${k}`]) : (!j && k === 'daily' ? '7' : !j && k === 'weekly' ? '4' : '') })),
              ...scheduleFields(j && j.schedule),
            ],
            action: j ? 'Save' : 'Add',
          });
          if (!v) return;
          const body = { schedule: buildSchedule(v) };
          const gone = [];
          for (const k of keeps) { const n = Math.max(0, Math.floor(Number(v[k]) || 0)); if (n) body[`keep-${k}`] = n; else if (j && j[`keep-${k}`]) gone.push(`keep-${k}`); }
          if (!keeps.some((k) => body[`keep-${k}`])) return ui.toast('Keep at least something, or every backup would be removed.', 'bad');
          if (gone.length) body.delete = gone;
          save(() => (j ? api.put(`/config/prune/${encodeURIComponent(j.id)}`, body) : api.post('/config/prune', { ...body, id: `tandem-${store}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 30), store })), j ? 'Saved' : 'Prune job added');
        };
        const editVerify = async (j, store) => {
          const v = await ui.ask({
            title: j ? `Change verification of ${j.store}` : `Verify the backups in ${store}`,
            body: 'Verification reads backups back from disk and checks every piece, which is the only way to know a backup can really be restored. It reads a lot, so pick a quiet hour.',
            fields: [
              ...scheduleFields(j ? j.schedule : '04:15'),
              { name: 'skip', type: 'checkbox', label: 'Skip backups that were already checked', help: 'Each run then only checks new backups, which is much quicker.', value: j ? j['ignore-verified'] !== false : true },
              { name: 'again', label: 'Check each backup again after this many days', type: 'number', min: 0, value: j ? String(j['outdated-after'] || '') : '30', help: 'Disks can go bad later. Empty means never re-check.', show: (x) => x.skip },
            ],
            action: j ? 'Save' : 'Add',
          });
          if (!v) return;
          const body = { schedule: buildSchedule(v), 'ignore-verified': !!v.skip };
          const days = Math.max(0, Math.floor(Number(v.again) || 0));
          if (v.skip && days) body['outdated-after'] = days; else if (j && j['outdated-after']) body.delete = ['outdated-after'];
          save(() => (j ? api.put(`/config/verify/${encodeURIComponent(j.id)}`, body) : api.post('/config/verify', { ...body, id: `tandem-${store}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 30), store })), j ? 'Saved' : 'Verification job added');
        };
        const removeJob = async (kind, j) => {
          const ok = await ui.confirm({ title: `Remove this ${kind === 'prune' ? 'prune' : 'verification'} job?`, body: kind === 'prune' ? `Old backups in ${j.store} would no longer be removed by the backup server, so the datastore would keep growing.` : `Backups in ${j.store} would no longer be checked.`, action: 'Remove', danger: true });
          if (ok) save(() => api.del(`/config/${kind}/${encodeURIComponent(j.id)}`), 'Job removed');
        };
        const jobs = [
          ...d.prune.map((j) => ({ key: `p-${j.id}`, what: 'Removing old backups (prune)', why: `Keeps ${keeps.filter((k) => j[`keep-${k}`]).map((k) => `${j[`keep-${k}`]} ${k === 'last' ? 'most recent' : k}`).join(', ') || 'everything'} per machine.`, store: j.store, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'], next: j['next-run'], run: run('Pruning', () => api.post(`/admin/prune/${encodeURIComponent(j.id)}/run`)), edit: () => editPrune(j), remove: () => removeJob('prune', j) })),
          ...d.stores.filter((s) => !s.error).map((s) => ({ key: `gc-${s.store}`, what: 'Clean-up (garbage collection)', why: 'Frees the space of backups that were removed. Nothing shrinks until this runs.', store: s.store, schedule: s.gc && s.gc.schedule, state: s.gc && s.gc['last-run-state'], end: s.gc && s.gc['last-run-endtime'], next: s.gc && s.gc.schedule ? s.gc['next-run'] : null, run: run('Clean-up', () => api.post(`/admin/datastore/${encodeURIComponent(s.store)}/gc`)), edit: () => editGc(s) })),
          ...d.verify.map((j) => ({ key: `v-${j.id}`, what: 'Verification', why: `Reads backups back to prove they can still be restored${j['ignore-verified'] !== false ? ', new ones only' : ''}${j['outdated-after'] ? `, and re-checks each one every ${j['outdated-after']} days` : ''}.`, store: j.store, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'], next: j['next-run'], run: run('Verification', () => api.post(`/admin/verify/${encodeURIComponent(j.id)}/run`)), edit: () => editVerify(j), remove: () => removeJob('verify', j) })),
          ...d.sync.map((j) => ({ key: `s-${j.id}`, what: 'Copy to another backup server (sync)', why: `${j['sync-direction'] === 'push' ? 'Sends to' : 'Fetches from'} ${j.remote || 'another datastore'}.`, store: j.store, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'], next: j['next-run'], run: run('Sync', () => api.post(`/admin/sync/${encodeURIComponent(j.id)}/run`)) })),
        ];
        const noPrune = d.stores.filter((s) => !s.error && !d.prune.some((j) => j.store === s.store));
        const noVerify = d.stores.filter((s) => !s.error && !d.verify.some((j) => j.store === s.store));
        const jobMenu = (j) => [d.canChange && { label: 'Run now', onClick: j.run }, d.canChange && j.edit && { label: 'Change', onClick: j.edit }, d.canChange && j.remove && '-', d.canChange && j.remove && { label: 'Remove', danger: true, onClick: j.remove }];
        const menu = (j, e) => ui.menu(e, jobMenu(j));
        return (
          <>
            {!d.canChange && <NoRights />}
            <Section title="Housekeeping" hint={`Times are on the backup server's clock${tz ? ` (${tz})` : ''}.`} actions={d.canChange ? <>{noPrune.map((s) => <Btn key={`p${s.store}`} onClick={() => editPrune(null, s.store)}>Remove old backups from {s.store}</Btn>)}{noVerify.map((s) => <Btn key={`v${s.store}`} kind="primary" onClick={() => editVerify(null, s.store)}>Verify {s.store}</Btn>)}</> : null}>
              <Table
                rows={jobs}
                rowKey={(j) => j.key}
                empty="No housekeeping jobs"
                emptyHint="This backup server has no clean-up, prune or verification scheduled."
                onContext={menu}
                cols={[
                  { key: 'what', head: 'Job', help: 'pbs-job', cls: 'name', cell: (j) => (<>{j.what}<span className="sub" style={{ whiteSpace: 'normal' }}>{j.why}</span></>) },
                  { key: 'store', head: 'Datastore' },
                  { key: 'schedule', head: 'When', help: 'pbs-when', cell: (j) => (j.schedule ? scheduleWords(j.schedule) : <Status tone="warn">Not scheduled</Status>) },
                  { key: 'state', head: 'Last run', help: 'pbs-last', sort: (j) => j.end || 0, cell: (j) => <RunState state={j.state} end={j.end} /> },
                  { key: 'next', head: 'Next run', help: 'pbs-next', sort: (j) => j.next || 0, cell: (j) => (j.next ? when(j.next) : '-') },
                  { key: 'act', head: '', right: true, cell: (j) => (d.canChange ? <div className="row-actions"><MoreBtn label={`Actions for ${j.what}`} items={() => jobMenu(j)} /></div> : null) },
                ]}
              />
            </Section>
            {!d.sync.length && <p className="muted" style={{ margin: '14px 2px 0' }}>No copy is sent to a second backup server. Sync jobs are set up in the backup server's own page; once one exists it shows here.</p>}
            <CleanupJob server={server} readOnly={!d.canChange || !!status.readOnly} />
          </>
        );
      }}
    </PbsPage>
  );
}

/* ---------- Backups, per machine ---------- */
const KIND_WORD = { vm: 'Virtual machine', ct: 'Container', host: 'Host' };
function Verified({ v }) {
  if (!v) return <Status tone="off">Not checked yet</Status>;
  return <Status tone={v.state === 'ok' ? 'good' : 'bad'}>{v.state === 'ok' ? 'Readable' : 'FAILED'}</Status>;
}
// Restore a machine from this backup server: Proxmox does it, at a node the person picks among
// every added Proxmox server set up to use this datastore.
async function restoreFromPbs(ui, serverId, store, group, onlyTime) {
  let targets;
  let snaps = group.snaps;
  try {
    targets = await leftoversAction('targets', { server: serverId, store });
    if (!snaps) {
      const all = await pbsOf(serverId).get(`/admin/datastore/${encodeURIComponent(store)}/snapshots`, { 'backup-type': group.type, 'backup-id': group.id });
      snaps = all.filter((b) => b['backup-type'] === group.type && String(b['backup-id']) === String(group.id));
    }
  } catch (e) {
    return ui.toast(e.message, 'bad');
  }
  if (!targets.length) return ui.toast(`No Proxmox server added to Tandem uses ${store} on this backup server, so none can restore from it. Add it in Proxmox under Datacenter, Storage, Add, Proxmox Backup Server.`, 'bad');
  const list = [...snaps].sort((a, b) => b['backup-time'] - a['backup-time']).filter((b) => !onlyTime || b['backup-time'] === onlyTime);
  return restoreMachine(ui, {
    name: group.name, kind: KIND_OF[group.type], vmid: Number(group.id), targets, pbsRef: { type: group.type, id: group.id },
    backups: list.map((b) => ({ time: b['backup-time'], size: b.size })),
  });
}

function MachineBackups({ api, store, group, can, canVerify, changed, serverId, canRestore }) {
  const ui = useUI();
  const [rows, setRows] = useState(group.snaps);
  const [busy, setBusy] = useState({}); // backup-time -> 'verify' | 'protect'
  const [note, setNote] = useState(null); // { ok, text }: said here, because a message behind this window would not be seen
  const alive = React.useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const load = async () => {
    const all = await api.get(`/admin/datastore/${encodeURIComponent(store)}/snapshots`, { 'backup-type': group.type, 'backup-id': group.id }).catch(() => null);
    if (all && alive.current) setRows(all.filter((b) => b['backup-type'] === group.type && String(b['backup-id']) === String(group.id)).sort((a, b) => b['backup-time'] - a['backup-time']));
    changed();
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const ref = (b) => ({ 'backup-type': b['backup-type'], 'backup-id': b['backup-id'], 'backup-time': b['backup-time'] });
  const mark = (b, what) => setBusy((o) => { const n = { ...o }; if (what) n[b['backup-time']] = what; else delete n[b['backup-time']]; return n; });
  const protect = async (b) => {
    mark(b, 'protect');
    setNote(null);
    try {
      await api.put(`/admin/datastore/${encodeURIComponent(store)}/protected`, { ...ref(b), protected: !b.protected });
      await load();
      if (alive.current) setNote({ ok: true, text: b.protected ? `The backup of ${when(b['backup-time'])} is no longer protected: pruning may remove it.` : `The backup of ${when(b['backup-time'])} is protected: pruning will never remove it.` });
    } catch (e) {
      if (alive.current) setNote({ ok: false, text: e.message });
    }
    mark(b, null);
  };
  // Reading a backup back takes from seconds to many minutes. Follow it for as long as this
  // window is open; the backup server carries on by itself when the window is closed.
  const follow = async (b, upid) => {
    mark(b, 'verify');
    let end = null;
    while (alive.current && typeof upid === 'string') {
      await new Promise((r) => setTimeout(r, 2500));
      const st = await api.get(`/nodes/localhost/tasks/${encodeURIComponent(upid)}/status`).catch(() => null);
      if (st && st.status === 'stopped') { end = st.exitstatus || 'OK'; break; }
    }
    await load();
    if (alive.current && end) setNote(end === 'OK' ? { ok: true, text: `The backup of ${when(b['backup-time'])} was read back completely and is intact.` } : { ok: false, text: `Checking the backup of ${when(b['backup-time'])} did not succeed: ${end}. Its log is under Activity.` });
    mark(b, null);
  };
  const verify = async (b) => {
    mark(b, 'verify');
    setNote(null);
    try {
      await follow(b, await api.post(`/admin/datastore/${encodeURIComponent(store)}/verify`, ref(b)));
    } catch (e) {
      if (alive.current) setNote({ ok: false, text: e.message });
      mark(b, null);
    }
  };
  // Opened while a check started earlier is still running: pick it up again.
  useEffect(() => {
    (async () => {
      const running = await api.get('/nodes/localhost/tasks', { running: 1, limit: 100 }).catch(() => []);
      for (const t of running) {
        if (!/^verify/.test(String(t.worker_type)) || t.endtime) continue;
        const m = /(ct|vm|host)\/([^/]+)\/([0-9A-Fa-f]{8})$/.exec(String(t.worker_id || '').replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))));
        if (!m || m[1] !== group.type || m[2] !== String(group.id)) continue;
        const b = group.snaps.find((x) => x['backup-time'] === parseInt(m[3], 16));
        if (b && alive.current) follow(b, t.upid);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // one list for the row's right-click and its "more" button
  const backupMenu = (b) => {
    const working = !!busy[b['backup-time']];
    return [
      canRestore && { label: 'Restore to Proxmox…', onClick: () => restoreFromPbs(ui, serverId, store, group, b['backup-time']) },
      canVerify && { label: busy[b['backup-time']] === 'verify' ? 'Being checked…' : 'Verify now', disabled: working, onClick: () => verify(b) },
      can && { label: b.protected ? 'Unprotect (pruning may remove it)' : 'Protect (never pruned)', disabled: working, onClick: () => protect(b) },
    ];
  };
  return (
    <>
      {note && <div className={`banner ${note.ok ? 'good' : 'bad'}`} style={{ marginBottom: 12 }}>{note.text}</div>}
      <Table
        rows={rows}
        rowKey={(b) => b['backup-time']}
        onContext={(b, e) => ui.menu(e, backupMenu(b))}
        cols={[
          { key: 'when', head: 'Taken', help: 'pbs-taken', sort: (b) => b['backup-time'], cell: (b) => (<>{when(b['backup-time'])}<span className="sub">{ago(b['backup-time'])}</span></>) },
          { key: 'size', head: 'Size', help: 'pbs-size', cls: 'num', right: true, sort: (b) => b.size || 0, cell: (b) => (b.size ? bytes(b.size) : '-') },
          { key: 'ver', head: 'Checked', help: 'pbs-checked', cell: (b) => (busy[b['backup-time']] === 'verify' ? <Status tone="warn">Being checked…</Status> : <Verified v={b.verification} />) },
          { key: 'prot', head: 'Protected', help: 'pbs-protected', cell: (b) => (b.protected ? <Status tone="good">Kept forever</Status> : <span className="muted">No</span>) },
          { key: 'act', head: '', right: true, cell: (b) => (can || canVerify || canRestore ? <div className="row-actions"><MoreBtn label={`Actions for the backup of ${when(b['backup-time'])}`} items={() => backupMenu(b)} /></div> : null) },
        ]}
      />
    </>
  );
}
// Backups of machines that are no longer on Proxmox: built, backed up for a while, deleted.
// Pruning keeps the last few of every machine, so these stay forever unless removed here.
const WHY = {
  gone: () => 'No longer on Proxmox',
  reused: (lo) => `ID now used by "${lo.now}" on ${lo.nowWhere}`,
};
function Leftovers({ server, reload, readOnly }) {
  const ui = useUI();
  const st = useLive(() => leftoversAction('status', { server: server.id }), [server.id], 300000);
  const d = st.data;
  const [busy, setBusy] = useState(null);
  const auto = d ? d.auto : null;
  const rows = d && d.decided ? d.stores.filter((x) => x.decided).flatMap((x) => x.leftovers.map((lo) => ({ ...lo, store: x.store, key: `${x.store}/${lo.type}/${lo.id}` }))) : [];
  const manyStores = d && d.stores.filter((x) => x.decided).length > 1;
  const remove = async (lo) => {
    const ok = await ui.confirm({
      title: `Remove all ${lo.count} backup${lo.count === 1 ? '' : 's'} of ${lo.name}?`,
      body: lo.why === 'reused'
        ? `ID ${lo.id} now belongs to "${lo.now}", which has not been backed up yet. These backups are of the earlier machine. Once removed they cannot be restored. The space comes back at the datastore's next clean-up (garbage collection).`
        : `${lo.name} no longer exists on any Proxmox server. Once removed, its backups cannot be restored. The space comes back at the datastore's next clean-up (garbage collection).`,
      action: 'Remove backups', danger: true, typed: String(lo.id),
    });
    if (!ok) return;
    setBusy(lo.key);
    try {
      await leftoversAction('remove', { server: server.id, store: lo.store, type: lo.type, id: lo.id });
      ui.toast(`Removed the backups of ${lo.name}`);
      st.reload();
      reload();
    } catch (e) {
      ui.toast(e.message, 'bad');
    }
    setBusy(null);
  };
  return (
    <Section title="Left behind" hint="Backups of machines that no longer exist on Proxmox. Pruning always keeps the last few of every machine, so these stay until they are removed here.">
      <Loading state={st}>{d && (!d.decided ? <div className="banner">{d.reason}</div> : (
        <>
          {d.stores.filter((x) => !x.decided).map((x) => <div className="banner" key={x.store} style={{ marginBottom: 12 }}><strong>{x.store}:</strong> {x.reason}</div>)}
          {d.stores.some((x) => x.decided) && (<>
          <Table
            rows={rows}
            rowKey={(lo) => lo.key}
            onContext={(lo, e) => ui.menu(e, readOnly ? [] : [{ label: 'Restore to Proxmox…', onClick: () => restoreFromPbs(ui, server.id, lo.store, lo) }, '-', { label: 'Remove its backups', danger: true, disabled: lo.protectedCount > 0, onClick: () => remove(lo) }])}
            empty="Nothing left behind"
            emptyHint={`Every machine with backups here still exists on ${d.sources.join(', ')}.`}
            cols={[
              { key: 'kind', head: 'Kind', width: 96, sort: (lo) => lo.type, cell: (lo) => <KindBadge type={KIND_OF[lo.type]} /> },
              { key: 'name', head: 'Machine', cls: 'name', sort: (lo) => lo.name, cell: (lo) => (<>{lo.name}<span className="sub">ID {lo.id}{manyStores ? ` · ${lo.store}` : ''}</span></>) },
              { key: 'why', head: 'Why', sort: (lo) => lo.why, cell: (lo) => <Status tone={lo.why === 'gone' ? 'off' : 'warn'}>{WHY[lo.why](lo)}</Status> },
              { key: 'n', head: 'Backups', cls: 'num', sort: (lo) => lo.count, cell: (lo) => (<>{lo.count}{lo.protectedCount ? <span className="sub">{lo.protectedCount} protected</span> : null}</>) },
              { key: 'last', head: 'Last backup', sort: (lo) => lo.last, cell: (lo) => (<>{when(lo.last)}<span className="sub">{ago(lo.last)}</span></>) },
              { key: 'size', head: 'Newest size', cls: 'num', right: true, sort: (lo) => lo.size, cell: (lo) => (lo.size ? bytes(lo.size) : '-') },
              { key: 'act', head: '', right: true, cell: (lo) => (readOnly ? null : <div className="row-actions"><Btn sm onClick={() => restoreFromPbs(ui, server.id, lo.store, lo)}>Restore</Btn><Btn sm kind="danger" disabled={busy === lo.key || lo.protectedCount > 0} title={lo.protectedCount ? 'Unprotect its protected backups first' : undefined} onClick={() => remove(lo)}>{busy === lo.key ? 'Removing…' : 'Remove'}</Btn></div>) },
            ]}
          />
          <p className="muted" style={{ margin: '12px 2px 0' }}>Daily clean-up: <b>{auto.on ? `on, removes machines gone for ${auto.days} days or more` : 'off'}</b>. It is set under <a href="#/pbs/jobs">Jobs</a>.</p>
          </>)}
          {d.history.length > 0 && (
            <details style={{ marginTop: 12 }}><summary className="muted">Removed so far</summary>
              <ul className="sub" style={{ margin: '8px 0 0', paddingLeft: 18 }}>{d.history.map((h, k) => <li key={k}>{when(h.t)} {h.auto ? '(daily clean-up)' : '(by hand)'}: {h.removed.length ? h.removed.join('; ') : 'nothing'}{h.note ? `. ${h.note}` : ''}</li>)}</ul>
            </details>
          )}
        </>
      ))}</Loading>
    </Section>
  );
}
// Tandem's own daily job: remove the backups of machines gone from Proxmox (see Leftovers).
function CleanupJob({ server, readOnly }) {
  const ui = useUI();
  const st = useLive(() => leftoversAction('status', { server: server.id }), [server.id], 300000);
  const d = st.data;
  const [days, setDays] = useState(null);
  const [saving, setSaving] = useState(false);
  const auto = d ? d.auto : null;
  const shownDays = days ?? (auto ? auto.days : 30);
  const rows = d && d.decided ? d.stores.filter((x) => x.decided).flatMap((x) => x.leftovers.map((lo) => ({ ...lo, store: x.store, key: `${x.store}/${lo.type}/${lo.id}` }))) : [];
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // what the clean-up would take at its next run with these settings
  const due = (n) => rows.filter((lo) => lo.why === 'gone' && !lo.protectedCount && Date.now() / 1000 - lo.last >= n * 86400);
  // the backup server does not record which Proxmox made a backup, only the user it logged in as
  const sameUser = ' Tandem tells Proxmox servers apart by the user or token they back up as. If a Proxmox that is not added to Tandem backs up here as the same user, its machines look gone too: give it its own token first.';
  const saveAuto = async (on, n) => {
    const d2 = Math.round(Number(n));
    if (!(d2 >= 7 && d2 <= 365)) { ui.toast('Choose between 7 and 365 days.', 'bad'); setDays(null); return; }
    if (on) {
      const list = due(d2);
      const ok = await ui.confirm({
        title: auto.on ? `Remove machines gone for ${d2} days or more?` : 'Switch on the daily clean-up?',
        body: list.length
          ? `At its next run (${atWords}) it will remove every backup of: ${list.map((lo) => `${lo.name} (${lo.type === 'vm' ? 'VM' : 'CT'} ${lo.id})`).join(', ')}. Removed backups cannot be restored. To keep one, protect one of its backups first.${sameUser}`
          : `Nothing qualifies right now. From then on it removes, every day at ${atWords}, the backups of machines that have been gone from Proxmox for ${d2} days. Removed backups cannot be restored.${sameUser}`,
        action: auto.on ? 'Save' : 'Switch on', danger: list.length > 0,
      });
      if (!ok) { setDays(null); return; }
    }
    setSaving(true);
    try {
      await leftoversAction('auto', { server: server.id, on, days: d2, tz: zone });
      ui.toast(on ? `Daily clean-up on: machines gone for ${d2} days or more` : 'Daily clean-up off');
      setDays(null);
      st.reload();
    } catch (e) {
      ui.toast(e.message, 'bad');
    }
    setSaving(false);
  };
  const atWords = auto ? new Date(`2000-01-01T${auto.at || '20:00'}:00`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + (auto.tz && auto.tz !== zone ? ` ${auto.tz}` : '') : '';
  const daysDone = () => { if (days != null && Number(days) !== auto.days) saveAuto(auto.on, days); };
  return (
    <Section title="Clean-up of backups left behind" hint="Run by Tandem, not by the backup server: only Tandem can tell which machines are gone from Proxmox. What it would remove now is listed on the Backups page, under Left behind.">
      <Loading state={st}>{d && (!d.decided ? <div className="banner">{d.reason}</div> : !d.stores.some((x) => x.decided) ? d.stores.map((x) => <div className="banner" key={x.store}><strong>{x.store}:</strong> {x.reason}</div>) : readOnly ? <p className="muted">Daily clean-up: <b>{auto.on ? `on, after ${auto.days} days` : 'off'}</b>.</p> : (
            <div className={`banner cleanup ${auto.on ? 'warn' : 'good'}`}>
              <div className="cleanup-head">
                <h3>Daily clean-up</h3>
                <Switch checked={auto.on} disabled={saving} label={auto.on ? 'Switch off the daily clean-up' : 'Switch on the daily clean-up'} onChange={(on) => saveAuto(on, shownDays)} />
              </div>
              <p>
                Removes the backups of machines that don&apos;t exist on Proxmox and have had no backup for{' '}
                <input className="inline-num" type="number" min="7" max="365" value={shownDays} disabled={saving} aria-label="Days without a backup before removal"
                  onChange={(e) => setDays(e.target.value)} onBlur={daysDone} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setDays(null); }} />{' '}
                days.
              </p>
              <p className="sub">
                {auto.on
                  ? <>Runs every day at {atWords}. Next run {when(auto.next)}{auto.last ? `, last ran ${ago(auto.last)}` : ''}. </>
                  : <>Off: nothing is removed unless you press Remove. When on, it runs every day at {atWords}. </>}
                It never removes a machine with a protected backup or an ID another machine now uses, and skips the day when any Proxmox server does not answer.
              </p>
            </div>
          ))}</Loading>
    </Section>
  );
}

export function PbsBackups() {
  const ui = useUI();
  const status = useContext(StatusCtx);
  const [q, setQ] = useState('');
  return (
    <PbsPage title="Backups" lede="Every machine with backups on the backup server: how many, how recent, and whether they have been read back successfully. Restore one to Proxmox from its row's menu.">
      {(d, reload, api, server) => [...d.stores.filter((s) => !s.error).map((s) => {
        const by = new Map();
        for (const b of s.snaps) {
          const k = `${b['backup-type']}/${b['backup-id']}`;
          if (!by.has(k)) by.set(k, { key: k, type: b['backup-type'], id: b['backup-id'], snaps: [] });
          by.get(k).snaps.push(b);
        }
        const groups = [...by.values()].map((g) => {
          g.snaps.sort((a, b) => b['backup-time'] - a['backup-time']);
          return { ...g, name: g.snaps[0].comment || `ID ${g.id}`, newest: g.snaps[0], ok: g.snaps.filter((b) => b.verification && b.verification.state === 'ok').length, bad: g.snaps.filter((b) => b.verification && b.verification.state !== 'ok').length, kept: g.snaps.filter((b) => b.protected).length };
        }).filter((g) => !q || `${g.name} ${g.id} ${KIND_WORD[g.type]}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        const canRestore = !status.readOnly;
        const open = (g) => ui.view({ title: `Backups of ${g.name}`, content: <MachineBackups api={api} store={s.store} group={g} can={d.canChange} canVerify={d.canVerify} changed={reload} serverId={server.id} canRestore={canRestore} /> });
        const rowMenu = (g) => [{ label: 'Show its backups', onClick: () => open(g) }, canRestore && { label: 'Restore to Proxmox…', onClick: () => restoreFromPbs(ui, server.id, s.store, g) }];
        return (
          <Section key={s.store} title={`Datastore ${s.store}`} hint="Choose a machine to see each of its backups, verify one now, or protect one from being removed." actions={<Search value={q} onChange={setQ} placeholder="Search by name or ID" />}>
            <Table
              rows={groups}
              rowKey={(g) => g.key}
              onRow={open}
              onContext={(g, e) => ui.menu(e, rowMenu(g))}
              empty="No backups"
              emptyHint="Nothing has been backed up to this datastore yet."
              cols={[
                { key: 'kind', head: 'Kind', width: 96, sort: (g) => g.type, cell: (g) => (KIND_OF[g.type] ? <KindBadge type={KIND_OF[g.type]} /> : <span className="muted">{KIND_WORD[g.type] || g.type}</span>) },
                { key: 'name', head: 'Machine', help: 'pbs-machine', cls: 'name', sort: (g) => g.name, cell: (g) => (<>{g.name}<span className="sub">ID {g.id}</span></>) },
                { key: 'n', head: 'Backups', help: 'pbs-count', cls: 'num', sort: (g) => g.snaps.length, cell: (g) => g.snaps.length },
                { key: 'new', head: 'Newest', sort: (g) => g.newest['backup-time'], cell: (g) => (<>{when(g.newest['backup-time'])}<span className="sub">{ago(g.newest['backup-time'])}</span></>) },
                { key: 'size', head: 'Newest size', cls: 'num', right: true, sort: (g) => g.newest.size || 0, cell: (g) => (g.newest.size ? bytes(g.newest.size) : '-') },
                { key: 'ver', head: 'Checked', help: 'pbs-checked', sort: (g) => (g.bad ? 0 : g.ok === g.snaps.length ? 2 : 1), cell: (g) => (g.bad ? <Status tone="bad">{g.bad} FAILED</Status> : g.ok === g.snaps.length ? <Status tone="good">All readable</Status> : <Status tone="off">{g.ok} of {g.snaps.length} checked</Status>) },
                { key: 'kept', head: 'Protected', help: 'pbs-protected', cls: 'num', sort: (g) => g.kept, cell: (g) => g.kept || <span className="muted">-</span> },
                { key: 'act', head: '', right: true, cell: (g) => <div className="row-actions"><MoreBtn label={`Actions for ${g.name}`} items={() => rowMenu(g)} /></div> },
              ]}
            />
          </Section>
        );
      }), <Leftovers key="leftovers" server={server} reload={reload} readOnly={!d.canChange || status.readOnly} />]}
    </PbsPage>
  );
}

/* ---------- Activity ---------- */
function TaskLog({ api, upid }) {
  const st = useLive(() => api.get(`/nodes/localhost/tasks/${encodeURIComponent(upid)}/log`, { limit: 1000 }), [upid], 0);
  return <Loading state={st}>{st.data && <pre className="log" style={{ maxHeight: '60vh', overflow: 'auto', whiteSpace: 'pre-wrap' }}>{st.data.map((l) => l.t).join('\n')}</pre>}</Loading>;
}
function TaskList({ api }) {
  const ui = useUI();
  const st = useLive(() => api.get('/nodes/localhost/tasks', { limit: 150 }), [], 15000);
  return (
    <Loading state={st}>
      <Table
        rows={st.data}
        rowKey={(t) => t.upid}
        onRow={(t) => ui.view({ title: `${pbsJobName(t.worker_type)}: ${unescape(t.worker_id)}`, content: <TaskLog api={api} upid={t.upid} /> })}
        empty="Nothing yet"
        cols={[
          { key: 'what', head: 'What', help: 'pbs-what', cls: 'name', sort: (t) => t.worker_type, cell: (t) => (<>{pbsJobName(t.worker_type)}<span className="sub">{unescape(t.worker_id)}</span></>) },
          { key: 'who', head: 'Started by', cell: (t) => t.user },
          { key: 'when', head: 'When', help: 'pbs-task-when', sort: (t) => t.starttime, cell: (t) => (<>{when(t.starttime)}<span className="sub">{ago(t.starttime)}</span></>) },
          { key: 'dur', head: 'Took', cls: 'num', sort: (t) => (t.endtime ? t.endtime - t.starttime : 0), cell: (t) => (t.endtime ? duration(Math.max(1, t.endtime - t.starttime)) : 'Running') },
          { key: 'res', head: 'Result', help: 'pbs-result', sort: (t) => (t.status === 'OK' ? 1 : 0), cell: (t) => (!t.endtime ? <Status tone="warn">Running</Status> : t.status === 'OK' ? <Status tone="good">Went fine</Status> : <><Status tone={/abort|shutdown|WARNINGS/i.test(String(t.status)) ? 'warn' : 'bad'}>{/abort|shutdown/i.test(String(t.status)) ? 'Cut short' : /^WARNINGS/.test(String(t.status)) ? 'Warnings' : 'Failed'}</Status><span className="sub" style={{ whiteSpace: 'normal' }}>{String(t.status).slice(0, 120)}</span></>) },
        ]}
      />
    </Loading>
  );
}
export function PbsTasks() {
  return (
    <PbsPage title="Activity" help="pbs-activity" lede="What the backup server has been doing: backups arriving, restores, verification, pruning and clean-up. Choose a line to read its log.">
      {(d, reload, api) => (<>{!d.seesAll && <div className="banner">This list is incomplete: Tandem's token can only see what it started itself, so backups arriving from Proxmox are missing. To see everything, give the token the role <b>Audit</b> on path <b>/</b> as well (Configuration, Access Control, Permissions, Add, API Token Permission).</div>}<TaskList api={api} /></>)}
    </PbsPage>
  );
}

/* ---------- the backup server's own host: disks and scheduled tasks ---------- */
function PbsDiskList({ api, server, shell }) {
  const st = useLive(async () => {
    const list = await api.get('/nodes/localhost/disks/list');
    const reports = await Promise.all(list.map((d) => api.get('/nodes/localhost/disks/smart', { disk: d.name }).catch(() => null)));
    return withShellReports(list.map((d, k) => fromPbs(d, reports[k])), server.id, shell);
  }, [server.id, shell], 300000);
  return <HostDisks state={st} where={server.name} serverId={server.id} shell={shell} />;
}
export function PbsHost() {
  const status = useContext(StatusCtx);
  return (
    <PbsPage title="Host & updates" lede="The machine the backup server runs on, and the datastores where it keeps backups.">
      {(d, reload, api, server) => <PbsHostBody d={d} api={api} server={server} shell={!!(status.servers.find((x) => x.id === server.id) || {}).shell} />}
    </PbsPage>
  );
}
export function PbsCron() {
  const status = useContext(StatusCtx);
  return (
    <PbsPage title="Scheduled tasks" lede="Commands the backup server's host runs by itself on a schedule (cron jobs). Its own housekeeping (verification, pruning, clean-up) is under Jobs.">
      {(d, reload, api, server) => ((status.servers.find((x) => x.id === server.id) || {}).shell ? <HostCron server={server} noun="backup server" /> : <div className="banner">Tandem needs shell access to {server.name} to read its scheduled tasks, because the backup server has no API for them. Set it up on the Servers page.</div>)}
    </PbsPage>
  );
}
const rate = (v) => `${bytes(v)}/s`;
function PbsHostBody({ d, api, server, shell }) {
  const ui = useUI();
  const st = useLive(() => api.get('/nodes/localhost/status'), [server.id], 6000);
  const hist = useLive(() => api.get('/nodes/localhost/rrd', { timeframe: 'hour', cf: 'AVERAGE' }).catch(() => []), [server.id], 30000);
  const upd = useLive(() => api.get('/nodes/localhost/apt/update').catch(() => []), [server.id], 0);
  const svc = useLive(() => api.get('/nodes/localhost/services').catch(() => []), [server.id], 20000);
  // the ZFS cache size: not in the backup server's API, read over shell access when there is one
  const arcSt = useLive(() => (shell ? hostCronAction(server.id, 'arc').catch(() => null) : Promise.resolve(null)), [server.id, shell], 30000);
  const arc = arcSt.data && arcSt.data.size;
  const s = st.data;
  const rr = hist.data || [];
  const rt = rr.map((x) => x.time * 1000);
  const pkgs = upd.data || [];
  // The token from the setup steps may not refresh the package lists (that needs Sys.Modify),
  // so it goes over shell access; without it, say what is needed.
  const check = async () => {
    if (!shell) return ui.toast(`Checking needs shell access to ${server.name} (Servers page), because its API token is not allowed to refresh the update list. The backup server also checks by itself once a day.`);
    if (await ui.act(() => hostCronAction(server.id, 'aptupdate'), 'Update list refreshed')) upd.reload();
  };
  const install = async () => {
    if (!shell) return ui.toast('Set up shell access for this server on the Servers page first: the backup server has no API to install updates.');
    const ok = await ui.confirm({ title: `Install ${pkgs.length} update${pkgs.length === 1 ? '' : 's'} on ${server.name}?`, body: 'Tandem installs them over its shell access, keeping your configuration files. Backups that are running carry on; the web interface may blink for a moment while the backup server restarts its services. Follow it on Health & updates.', action: 'Install updates' });
    if (ok && (await ui.act(() => fleetAction('start', { servers: [{ id: server.id }], reboot: false }), 'Update started'))) window.location.hash = '/fleet';
  };
  const restartSvc = async (x) => {
    const ok = await ui.confirm({ title: `Restart ${x.name}?`, body: x.desc, action: 'Restart service' });
    if (!ok) return;
    if (!shell) return ui.toast(`Restarting a service needs shell access to ${server.name} (Servers page), because its API token is not allowed to.`);
    if (await ui.act(() => hostCronAction(server.id, 'restartsvc', { service: x.service }), `${x.name} restarted`)) svc.reload();
  };
  const pctOf = (a, b) => (b ? (a / b) * 100 : 0);
  return (
    <>
      <Loading state={st}>
        {s && (
          <>
            <div className="panel-grid">
              <div className="panel wide">
                {/* A backup server on its own hardware or in a VM runs a Proxmox kernel (-pve). Any other
                    kernel means it is a container sharing its host's kernel, processor and, without a
                    limit, all of the host's memory (the TrueNAS container, for one). */}
                {(() => { const kr = String((s['current-kernel'] && s['current-kernel'].release) || s.kversion || ''); s.sharedOn = kr && !/pve/i.test(kr) ? (/truenas/i.test(kr) ? 'TrueNAS' : 'its host') : null; return null; })()}
                <div className="rings vitals three" style={{ padding: 0 }}>
                  <Ring label="Processor" value={(s.cpu || 0) * 100} size={118} aside={(
                    <>
                      <b className="vital-title" title={s.cpuinfo && s.cpuinfo.model}>{cpuName(s.cpuinfo && s.cpuinfo.model)}</b>
                      {s.cpuinfo && <span>{s.cpuinfo.cores ? `${(s.cpuinfo.cores || 0) * (s.cpuinfo.sockets || 1)} cores, ` : ''}{s.cpuinfo.cpus} threads{cpuClock(s.cpuinfo.model) ? ` · ${cpuClock(s.cpuinfo.model)}` : s.cpuinfo.mhz ? ` · ${(Number(s.cpuinfo.mhz) / 1000).toFixed(2)} GHz` : ''}</span>}
                      {(() => { const lw = loadWords(s.loadavg, s.cpuinfo && s.cpuinfo.cpus); return lw && <span title={lw.title}>{lw.text}</span>; })()}
                      {s.uptime != null && <span className="muted">Up {duration(s.uptime)}</span>}
                      {s.sharedOn && <span className="muted">Runs in a container on {s.sharedOn}: these are {s.sharedOn === 'TrueNAS' ? 'TrueNAS' : 'the host'}&apos;s processor, load and uptime.</span>}
                    </>
                  )} />
                  {s.sharedOn ? <Ring label="Memory" value={pctOf(s.memory.used, s.memory.total)} text={bytes(s.memory.used)} size={118} hint={`The backup server uses ${bytes(s.memory.used)}. Its container has no memory limit, so it may use any of ${s.sharedOn === 'TrueNAS' ? 'TrueNAS' : 'the host'}'s ${bytes(s.memory.total)}.`} aside={(
                    <>
                      <b className="vital-title">{bytes(s.memory.used)} in use</b>
                      <span>No limit: it can use all {bytes(s.memory.total)} of {s.sharedOn === 'TrueNAS' ? 'TrueNAS' : 'the host'}&apos;s memory</span>
                      <span className="muted">This is its own use; the rest stays free for {s.sharedOn === 'TrueNAS' ? 'TrueNAS and its apps' : 'the host'}.</span>
                    </>
                  )} /> : <MemoryRing total={s.memory.total} available={s.memory.free != null ? s.memory.free : s.memory.total - s.memory.used} arc={arc} swap={s.swap} format={bytes} host="the backup server" />}
                  {s.root && <Ring label="System disk" value={pctOf(s.root.used, s.root.total)} size={118} aside={(
                    <>
                      <b className="vital-title">{bytes(s.root.total)} system disk</b>
                      <span className="num">{bytes(s.root.used)} used</span>
                      <span className="num">{bytes(s.root.avail != null ? s.root.avail : s.root.total - s.root.used)} free</span>
                    </>
                  )} />}
                </div>
              </div>
              <div className="panel"><AreaChart title="Processor, last hour" times={rt} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: rr.map((x) => (x.cpu != null ? x.cpu * 100 : null)) }]} /></div>
              <div className="panel"><AreaChart title="Memory, last hour" times={rt} max={s.memory.total} format={bytes} series={[{ name: 'Memory', color: 'var(--m-mem)', values: rr.map((x) => x.memused) }]} /></div>
              <div className="panel"><AreaChart title="Network, last hour" times={rt} format={rate} series={[{ name: 'In', color: 'var(--m-net-in)', values: rr.map((x) => x.netin) }, { name: 'Out', color: 'var(--m-net-out)', values: rr.map((x) => x.netout) }]} /></div>
            </div>
            <Facts
              items={[
                ['Name', server.name],
                ['Backup server version', `${d.version.version}${d.version.release ? `.${d.version.release}` : ''}`],
                ['Kernel', (s['current-kernel'] && s['current-kernel'].release) || s.kversion],
                ['Processor', s.cpuinfo && `${s.cpuinfo.model || 'Processor'} (${s.cpuinfo.cpus} threads)`],
                ['Running for', s.uptime != null ? duration(s.uptime) : null],
              ]}
            />
          </>
        )}
      </Loading>
      <Section title="Datastores" hint="Where the backup server keeps backups: whether they can be trusted (checked and readable), cleaned up on time, and with room to grow.">
        <Datastores d={d} />
      </Section>
      <Section
        title="Updates"
        hint="Packages waiting to be installed on the backup server. Tandem installs them over its shell access and tells you how it went on Health & updates."
        actions={<><Btn onClick={check}>Check for updates</Btn>{pkgs.length > 0 && <Btn kind="primary" onClick={install}>Install {pkgs.length} update{pkgs.length === 1 ? '' : 's'}</Btn>}</>}
      >
        <Loading state={upd}>
          <Table
            rows={pkgs}
            rowKey={(p) => p.Package}
            empty="Up to date"
            emptyHint="No updates are waiting, as of the last check."
            cols={[
              { key: 'Package', head: 'Package', cls: 'name', cell: (p) => (<>{p.Package}{p.Title && <span className="sub">{p.Title}</span>}</>) },
              { key: 'OldVersion', head: 'Installed', cls: 'mono' },
              { key: 'Version', head: 'Available', cls: 'mono' },
              { key: 'kind', head: '', right: true, cell: (p) => (/kernel/.test(p.Package) ? <span className="tag">Needs a restart</span> : null) },
            ]}
          />
        </Loading>
      </Section>
      <Section title="Disks" hint="The drives in this host, with the health report each one keeps about itself (SMART). Choose a disk for every detail. A backup server inside a container or virtual machine sees its host's disks but usually cannot read their health.">
        <PbsDiskList api={api} server={server} shell={shell} />
      </Section>
      <Section title="Services" hint="The background programs that make the backup server work. You should rarely need to touch these.">
        <Loading state={svc}>
          <Table
            rows={(svc.data || []).filter((x) => x['unit-state'] !== 'not-found' && x['unit-state'] !== 'masked')}
            rowKey={(x) => x.service}
            cols={[
              { key: 'name', head: 'Service', cls: 'name', cell: (x) => (<>{x.name}<span className="sub">{x.desc}</span></>) },
              { key: 'state', head: 'Status', cell: (x) => <Status tone={x.state === 'running' ? 'good' : x['unit-state'] === 'disabled' ? 'off' : 'bad'}>{x.state === 'running' ? 'Running' : x['unit-state'] === 'disabled' ? 'Off' : 'Stopped'}</Status> },
              { key: 'act', head: '', right: true, cell: (x) => (x.state === 'running' ? <Btn sm onClick={() => restartSvc(x)}>Restart</Btn> : null) },
            ]}
          />
        </Loading>
      </Section>
    </>
  );
}
