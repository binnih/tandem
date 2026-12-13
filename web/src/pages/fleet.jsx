import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fleetAction, hostCronAction, pbsOf, pveOf, tnOf } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { WATCHED_JOBS, ago, cloudFolders, failingJobs } from '../format.js';
import { nasDependents, pendingRestart } from '../links.js';
import { Btn, Loading, Page, Section, Status, Table, useUI } from '../ui.jsx';
import { askShell } from './servers.jsx';
import { diskReason, editSnapSchedule, smartVerdict } from './tn.jsx';
import { fromProxmox } from '../smart.js';
import { CopyDataset } from './transfer.jsx';
import { loadPbs, pbsTrouble, scheduleWords } from './pbs.jsx';

const INTERNAL = /(^|\/)(\.system|\.ix-virt|ix-apps|ix-applications)(\/|$)/;
const settle = (list, fn) => Promise.all(list.map((s) => fn(s).then((data) => ({ s, data }), (e) => ({ s, error: e.message }))));
const Tag = ({ s }) => <span className={`tag kind-${s.kind}`}>{s.name}</span>;

// Proxmox reads every disk's health report with smartctl when asked, so the answer is kept
// for five minutes rather than asked for on every refresh of the page.
const pveDiskCache = new Map(); // server id -> { t, items }
async function pveDiskTrouble(s, api, nodes) {
  const hit = pveDiskCache.get(s.id);
  if (hit && Date.now() - hit.t < 300000) return hit.items;
  const items = [];
  for (const n of nodes.filter((x) => x.status === 'online')) {
    const list = await api.get(`/nodes/${n.node}/disks/list`).catch(() => []);
    const reports = await Promise.all(list.map((d) => api.get(`/nodes/${n.node}/disks/smart`, { disk: d.devpath }).catch(() => null)));
    list.forEach((d, k) => {
      const m = fromProxmox(d, reports[k]);
      const v = smartVerdict(m);
      if (v.tone !== 'bad' && v.tone !== 'warn') return;
      items.push({ tone: v.tone, text: `Disk ${m.name} on ${n.node}${m.serial ? ` (${m.serial})` : ''} ${v.tone === 'bad' ? 'is failing' : 'needs watching'}: ${diskReason(v)}`, path: '/pve/node' });
    });
  }
  pveDiskCache.set(s.id, { t: Date.now(), items });
  return items;
}

/* ---------- everything, at a glance: updates and what is not protected ---------- */
const x_problem = (s) => s.problem || 'no answer';

export function Fleet() {
  const status = useContext(StatusCtx);
  const hosts = status.servers.filter((x) => x.kind === 'pve' && !x.problem);
  const nas = status.servers.filter((x) => x.kind === 'tn' && !x.problem);
  const go = (s, path) => { if (s.kind !== 'pbs') status.select(s.kind, s.id); window.location.hash = path; };

  // What each server could update to, and what would feel a restart.
  const upd = useLive(async () => {
    const p = await settle(hosts, async (s) => {
      const api = pveOf(s.id);
      const [ver, nodes] = await Promise.all([api.get('/version'), api.get('/nodes')]);
      const online = nodes.filter((n) => n.status === 'online');
      const counts = await Promise.all(online.map((n) => api.get(`/nodes/${n.node}/apt/update`).then((l) => l.length, () => null)));
      const waiting = await pendingRestart(api).catch(() => []);
      return { version: ver.version, packages: counts.every((c) => c == null) ? null : counts.reduce((a, c) => a + (c || 0), 0), nodes: nodes.length, restart: waiting };
    });
    const t = await settle(nas, async (s) => {
      const tn = tnOf(s.id);
      const [info, st, apps, deps] = await Promise.all([tn('system.info'), tn('update.status').catch(() => null), tn('app.query').catch(() => []), hosts.length ? nasDependents(s.url, tn).catch(() => []) : []]);
      const nv = st && st.status && st.status.new_version;
      const live = deps.flatMap((d) => d.guests.filter((g) => g.running));
      return { version: info.version, next: nv ? nv.version : null, apps: apps.filter((a) => a.upgrade_available).length, running: live.map((g) => g.name), guests: live };
    });
    const b = await settle(status.servers.filter((x) => x.kind === 'pbs' && !x.problem), async (s) => {
      const api = pbsOf(s.id);
      const [ver, pending] = await Promise.all([api.get('/version'), api.get('/nodes/localhost/apt/update').then((l) => l.length, () => null)]);
      return { version: ver.release ? `${ver.version}.${ver.release}` : ver.version, packages: pending, nodes: 1, restart: [] };
    });
    return [...p, ...b, ...t];
  }, [], 120000);

  // "Check again" asks every server to look for updates now (Proxmox refreshes its package
  // lists, a backup server with shell access refreshes too; TrueNAS's update status is always
  // asked fresh),
  // then reads the results again. The button says what it is doing while it works.
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState(null);
  const checkAgain = async () => {
    setChecking(true);
    try {
      await Promise.all([
        ...hosts.map(async (s) => {
          const api = pveOf(s.id);
          const nodes = (await api.get('/nodes').catch(() => [])).filter((n) => n.status === 'online');
          await Promise.all(nodes.map(async (n) => {
            const upid = await api.post(`/nodes/${n.node}/apt/update`, {}).catch(() => null);
            for (let k = 0; upid && k < 60; k++) {
              const t = await api.get(`/nodes/${n.node}/tasks/${encodeURIComponent(upid)}/status`).catch(() => null);
              if (!t || t.status === 'stopped') break;
              await new Promise((r) => setTimeout(r, 1500));
            }
          }));
        }),
        ...status.servers.filter((x) => x.kind === 'pbs' && !x.problem && x.shell).map((s) => hostCronAction(s.id, 'aptupdate').catch(() => null)),
      ]);
      await upd.reload();
      setCheckedAt(new Date());
      ui.toast('Checked every server for updates');
    } finally {
      setChecking(false);
    }
  };

  // What is wrong right now, on any server: the things the Overview flags, in one list.
  const trouble = useLive(async () => {
    const out = [];
    for (const s of status.servers.filter((x) => x.problem)) out.push({ s, tone: 'bad', text: `Tandem cannot reach it: ${String(x_problem(s)).slice(0, 140)}`, path: '/servers' });
    for (const s of status.servers.filter((x) => x.via)) out.push({ s, tone: 'warn', text: `Its usual address ${s.url} is not answering, so Tandem is reaching the cluster through another node (${s.via})`, path: '/pve/node' });
    const p = await settle(hosts, async (s) => {
      const api = pveOf(s.id);
      const [res, nodes, tasks, cstat] = await Promise.all([api.get('/cluster/resources'), api.get('/nodes'), api.get('/cluster/tasks').catch(() => []), api.get('/cluster/status').catch(() => [])]);
      const list = [];
      (await pveDiskTrouble(s, api, nodes).catch(() => [])).forEach((x) => list.push(x));
      const cl = cstat.find((x) => x.type === 'cluster');
      if (cl && !cl.quorate) list.push({ tone: 'bad', text: `Cluster ${cl.name} has too few nodes online to agree (no quorum), so Proxmox refuses changes and will not start machines until more are back`, path: '/pve/node' });
      nodes.filter((n) => n.status !== 'online').forEach((n) => list.push({ tone: 'bad', text: `Host ${n.node} is offline`, path: '/pve/node' }));
      const seen = new Set();
      res.filter((r) => r.type === 'storage' && r.status !== 'available').forEach((x) => { if (seen.has(x.storage)) return; seen.add(x.storage); list.push({ tone: 'bad', text: `Storage ${x.storage} is unavailable${String(x.content || '').split(',').includes('backup') ? ', so backups to it cannot run' : ''}`, path: '/pve/storage' }); });
      res.filter((r) => r.type === 'storage' && r.status === 'available' && r.maxdisk && r.disk / r.maxdisk >= 0.85).forEach((x) => { if (seen.has(x.storage)) return; seen.add(x.storage); list.push({ tone: 'warn', text: `Storage ${x.storage} is ${Math.round((x.disk / x.maxdisk) * 100)}% full`, path: '/pve/storage' }); });
      const dayAgo = Date.now() / 1000 - 86400;
      const failed = tasks.filter((t) => t.endtime && t.endtime > dayAgo && t.status && t.status !== 'OK' && !/^WARNINGS/.test(t.status));
      const backups = failed.filter((t) => t.type === 'vzdump');
      if (backups.length) list.push({ tone: 'bad', text: `${backups.length === 1 ? 'A backup job' : `${backups.length} backup jobs`} failed in the last 24 hours`, path: '/pve/tasks' });
      const rest = failed.length - backups.length;
      if (rest > 0) list.push({ tone: 'bad', text: `${rest} ${backups.length ? 'other ' : ''}task${rest === 1 ? '' : 's'} failed in the last 24 hours`, path: '/pve/tasks' });
      return list;
    });
    const t = await settle(nas, async (s) => {
      const tn = tnOf(s.id);
      // disk health goes through the server's shell (it needs root or passwordless sudo); without it, nothing is said
      const [pools, alerts, smart, jobs, cron] = await Promise.all([
        tn('pool.query').catch(() => []), tn('alert.list').catch(() => []), tn('tandem.smart').catch(() => null),
        tn('core.get_jobs', [['method', 'in', WATCHED_JOBS]], { order_by: ['-id'], limit: 100 }).catch(() => []),
        tn('cronjob.query').catch(() => [])
      ]);
      const list = [];
      failingJobs(jobs, {
        cron: Object.fromEntries(cron.map((c) => [c.id, c.description || c.command])),
      }).forEach((x) => list.push({ tone: x.tone, text: x.text, path: x.path }));
      for (const m of Array.isArray(smart) ? smart : []) {
        const v = smartVerdict(m);
        if (v.tone !== 'bad' && v.tone !== 'warn') continue;
        list.push({ tone: v.tone, text: `Disk ${m.name}${m.serial ? ` (${m.serial})` : ''} ${v.tone === 'bad' ? 'is failing' : 'needs watching'}: ${diskReason(v)}`, path: '/tn/storage' });
      }
      pools.filter((x) => !(x.status === 'ONLINE' && x.healthy)).forEach((x) => list.push({ tone: 'bad', text: `Pool ${x.name} is ${String(x.status).toLowerCase()}${x.status === 'ONLINE' ? ' but not healthy' : ''}`, path: '/tn/storage' }));
      const serious = alerts.filter((a) => !a.dismissed && !/^(INFO|NOTICE)$/.test(String(a.level)));
      serious.slice(0, 3).forEach((a) => list.push({ tone: /CRIT|ALERT|EMERG|ERROR/.test(String(a.level)) ? 'bad' : 'warn', text: String(a.formatted).split('\n')[0].slice(0, 160), path: '/tn/alerts' }));
      if (serious.length > 3) list.push({ tone: 'warn', text: `and ${serious.length - 3} more warnings`, path: '/tn/alerts' });
      return list;
    });
    const b = await settle(status.servers.filter((x) => x.kind === 'pbs' && !x.problem), async (s) => pbsTrouble(await loadPbs(s.id)).map((x) => ({ path: '/pbs/host', ...x })));
    for (const r of [...p, ...t, ...b]) for (const it of r.data || []) out.push({ s: r.s, ...it });
    return out.sort((a, b) => (a.tone === 'bad' ? 0 : 1) - (b.tone === 'bad' ? 0 : 1));
  }, [], 30000);

  // What has no safety net.
  const prot = useLive(async () => {
    const guests = await settle(hosts, async (s) => {
      const api = pveOf(s.id);
      const res = await api.get('/cluster/resources');
      const stores = res.filter((r) => r.type === 'storage' && r.status === 'available' && String(r.content || '').split(',').includes('backup'));
      const seen = new Set();
      const last = {};
      const newest = {}; // per machine: was its newest backup read back successfully (backup servers only)
      for (const st of stores) {
        if (st.shared && seen.has(st.storage)) continue;
        seen.add(st.storage);
        const list = await api.get(`/nodes/${st.node}/storage/${st.storage}/content`, { content: 'backup' }).catch(() => []);
        for (const b of list) {
          if (b.vmid == null) continue;
          if ((b.ctime || 0) >= (last[b.vmid] || 0)) newest[b.vmid] = b.verification ? (b.verification.state === 'ok' ? 'ok' : 'failed') : String(b.format || '').startsWith('pbs-') ? 'none' : null;
          last[b.vmid] = Math.max(last[b.vmid] || 0, b.ctime || 0);
        }
      }
      return res.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && !r.template).map((g) => ({ g, last: last[g.vmid] || 0, ver: newest[g.vmid] || null }));
    });
    const sets = await settle(nas, async (s) => {
      const tn = tnOf(s.id);
      const [ds, snaps, repl, cloud] = await Promise.all([
        tn('pool.dataset.query', [], { extra: { flat: true, properties: [] } }),
        tn('pool.snapshottask.query').catch(() => []), tn('replication.query').catch(() => []), tn('cloudsync.query').catch(() => []),
      ]);
      const under = (d, root, rec) => d === root || (rec && d.startsWith(root + '/'));
      // a schedule on a dataset inside this one counts as partly covered, so only fully bare ones are listed
      const touched = (d, roots) => roots.some((r) => under(d, r.root, r.rec) || r.root.startsWith(d + '/'));
      const snapRoots = snaps.filter((t) => t.enabled).map((t) => ({ root: t.dataset, rec: t.recursive }));
      const copyRoots = [...repl.filter((t) => t.enabled).flatMap((t) => t.source_datasets.map((d) => ({ root: d, rec: t.recursive !== false }))), ...cloud.filter((t) => t.enabled && t.direction === 'PUSH' && t.path).flatMap((t) => cloudFolders(t).map((f) => ({ root: f.replace(/^\/mnt\//, ''), rec: true })))];
      // a dataset that replication writes into is itself the copy, not data that needs one
      const targets = repl.map((t) => t.target_dataset).filter(Boolean);
      const isCopy = (d) => targets.some((t) => under(d, t, true));
      return ds.filter((d) => d.id.split('/').length === 2 && !INTERNAL.test(d.id) && !isCopy(d.id)).map((d) => ({ id: d.id, snaps: touched(d.id, snapRoots), copy: touched(d.id, copyRoots) }));
    });
    return { guests, sets };
  }, [], 300000);

  // An update run across several TrueNAS servers (it lives in Tandem's server, so it
  // carries on when this page is closed).
  const ui = useUI();
  const runSt = useLive(() => fleetAction('status'), [], 4000);
  const run = runSt.data || null;
  const ready = (upd.data || []).filter((r) => r.s.kind === 'tn' && r.data && r.data.next);
  const startAll = async () => {
    const plan = await ui.custom((close) => <UpdateAll rows={ready} close={close} />);
    if (!plan) return;
    if (await ui.act(() => fleetAction('start', plan), 'Update run started')) runSt.reload();
  };
  const readyPve = (upd.data || []).filter((r) => r.s.kind !== 'tn' && r.data && r.data.packages > 0);
  const startPve = async () => {
    const plan = await ui.custom((close) => <UpdateAllPve rows={readyPve} close={close} refresh={status.refresh} />);
    if (!plan) return;
    if (await ui.act(() => fleetAction('start', plan), 'Update run started')) runSt.reload();
  };
  // Update just one server, with the same plan window.
  const canUpdate = (r) => !!r.data && !(run && run.status === 'running') && (r.s.kind !== 'tn' ? r.data.packages > 0 : !!r.data.next);
  const startOne = async (r) => {
    const plan = await ui.custom((close) => (r.s.kind !== 'tn' ? <UpdateAllPve rows={[r]} close={close} refresh={status.refresh} /> : <UpdateAll rows={[r]} close={close} />));
    if (!plan) return;
    if (await ui.act(() => fleetAction('start', plan), 'Update started')) runSt.reload();
  };
  const dismiss = async () => { await fleetAction('dismiss').catch(() => {}); runSt.reload(); upd.reload(); };
  const TONE = { waiting: 'off', checking: 'warn', saving: 'warn', guests: 'warn', updating: 'warn', rebooting: 'warn', verifying: 'warn', done: 'good', skipped: 'off', failed: 'bad' };
  const WORD = { waiting: 'Waiting its turn', checking: 'Checking', saving: 'Saving its configuration', guests: 'Shutting down machines', updating: 'Updating', rebooting: 'Restarting', verifying: 'Checking it is healthy', done: 'Done', skipped: 'Skipped', failed: 'Failed' };

  // Show the two reports for every server or for one.
  const [only, setOnly] = useState('');
  const Pick = ({ kind }) => {
    const list = kind === 'pve' ? hosts : nas;
    if (list.length < 2) return null;
    return (
      <select className="server-filter" value={list.some((x) => x.id === only) ? only : ''} onChange={(e) => setOnly(e.target.value)} aria-label="Show which server">
        <option value="">All servers</option>
        {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
    );
  };
  const mine = (r) => !only || r.s.id === only || r.s.kind !== (status.servers.find((x) => x.id === only) || {}).kind;
  // Fix a bare dataset straight from the report.
  const addSnaps = async (r) => { if (await editSnapSchedule(ui, tnOf(r.s.id), r.id, null)) prot.reload(); };
  const otherNas = (r) => nas.filter((x) => x.id !== r.s.id);
  const addCopy = async (r) => {
    await ui.custom((close) => <CopyDataset dataset={{ id: r.id }} from={r.s} others={otherNas(r)} close={close} backup />);
    prot.reload();
  };
  const setMenu = (r) => [
    !r.snaps && { label: 'Snapshot it on a schedule', onClick: () => addSnaps(r) },
    !r.copy && { label: 'Back it up on a schedule', onClick: () => addCopy(r) },
    (!r.snaps || !r.copy) && '-',
    { label: `Open Data protection on ${r.s.name}`, onClick: () => go(r.s, '/tn/protection') },
    { label: 'Open the dataset', onClick: () => go(r.s, `/tn/snapshots/${r.id}`) },
  ];
  const week = Date.now() / 1000 - 7 * 86400;
  const bareGuests = prot.data ? prot.data.guests.flatMap((x) => (x.data || []).filter((r) => r.last < week || r.ver === 'failed').map((r) => ({ ...r, s: x.s }))) : [];
  const bareSets = prot.data ? prot.data.sets.flatMap((x) => (x.data || []).filter((r) => !r.snaps || !r.copy).map((r) => ({ ...r, s: x.s }))) : [];

  return (
    <Page title="Health & updates" lede="Every server in one place: what needs attention, what can be updated, what a restart would interrupt, and what has no backup.">
      {run && (
        <Section
          title={run.status === 'running' ? 'Updating your servers' : run.status === 'done' ? 'Update run finished' : 'Update run stopped'}
          hint={run.status === 'running' ? 'One server at a time. You can close this page: the run carries on. If the server Tandem runs on is in the list it goes last, and Tandem will be unreachable for a few minutes while it restarts.' : run.status === 'done' ? 'Every server in the run was dealt with.' : 'A server failed, so the ones after it were not touched.'}
          actions={run.status !== 'running' ? <Btn onClick={dismiss}>Dismiss</Btn> : null}
        >
          <Table
            rows={run.steps}
            rowKey={(x) => x.id}
            sortable={false}
            cols={[
              { key: 'name', head: 'Server', cell: (x) => (<><span className={`tag kind-${x.kind === 'pve' ? 'pve' : 'tn'}`}>{x.name}</span>{x.local ? <span className="sub">Tandem runs here: last</span> : null}</>) },
              { key: 'ver', head: 'Version', cls: 'mono', cell: (x) => (x.from ? (x.to && x.to !== x.from ? `${x.from} → ${x.to}` : x.from) : '-') },
              { key: 'state', head: 'Status', cell: (x) => <Status tone={TONE[x.state] || 'off'}>{WORD[x.state] || x.state}</Status> },
              { key: 'detail', head: 'Detail', cell: (x) => (<span style={{ whiteSpace: 'normal' }}>{x.detail}{x.note ? ` ${x.note}` : ''}</span>) },
            ]}
          />
        </Section>
      )}
      <Section title="Needs attention" hint="Problems on any server, most serious first. Click one to go to it.">
        <Loading state={trouble}>
          {trouble.data && trouble.data.length === 0 ? (
            <ul className="list"><li><Status tone="good">Nothing needs you right now</Status></li></ul>
          ) : (
            <div className="table-wrap"><ul className="list attention-list">
              {(trouble.data || []).map((it, k) => (
                <li key={k} className="click" role="link" tabIndex={0} onClick={() => go(it.s, it.path)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(it.s, it.path); } }}>
                  <span className="grow"><Status tone={it.tone}><span style={{ whiteSpace: 'normal' }}>{it.text}</span></Status></span>
                  <Tag s={it.s} />
                </li>
              ))}
            </ul></div>
          )}
        </Loading>
      </Section>

      <Section title="Updates" hint={`Choose a server to update it on its own page. Restart a TrueNAS only when the machines that keep their disks on it can pause.${checkedAt ? ` Last checked at ${checkedAt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.` : ''}`} actions={<>{ready.length > 0 && !(run && run.status === 'running') && <Btn kind="primary" onClick={startAll}>Update all TrueNAS ({ready.length})</Btn>}{readyPve.length > 0 && !(run && run.status === 'running') && <Btn kind="primary" onClick={startPve}>Update all Proxmox ({readyPve.length})</Btn>}<Btn onClick={checkAgain} disabled={checking}>{checking ? 'Checking every server…' : 'Check again'}</Btn></>}>
        <Loading state={upd}>
          <Table
            rows={upd.data || []}
            rowKey={(r) => r.s.id}
            onRow={(r) => go(r.s, r.s.kind === 'pve' ? '/pve/node' : r.s.kind === 'pbs' ? '/pbs/host' : '/tn/system')}
            onContext={(r, e) => ui.menu(e, [
              canUpdate(r) && { label: r.s.kind !== 'tn' ? `Update ${r.s.name} (${r.data.packages} package${r.data.packages === 1 ? '' : 's'})` : `Update ${r.s.name} to ${r.data.next}`, onClick: () => startOne(r) },
              canUpdate(r) && '-',
              { label: `Open ${r.s.name}`, onClick: () => go(r.s, r.s.kind === 'pve' ? '/pve/node' : r.s.kind === 'pbs' ? '/pbs/host' : '/tn/system') },
              r.s.kind === 'tn' && r.data && r.data.apps > 0 && { label: 'See its app updates', onClick: () => go(r.s, '/tn/apps') },
            ])}
            empty="No servers yet"
            cols={[
              { key: 'server', head: 'Server', sort: (r) => r.s.name, cell: (r) => <Tag s={r.s} /> },
              { key: 'kind', head: 'Kind', sort: (r) => r.s.kind, cell: (r) => <span style={{ whiteSpace: 'nowrap' }}>{r.s.kind === 'pve' ? `Proxmox${r.data && r.data.nodes > 1 ? ` (${r.data.nodes} nodes)` : ''}` : r.s.kind === 'pbs' ? 'Backup server' : 'TrueNAS'}</span> },
              { key: 'version', head: 'Version', cls: 'mono', sort: (r) => (r.data ? r.data.version : ''), cell: (r) => (r.data ? r.data.version : '-') },
              {
                key: 'upd', head: 'System update', sort: (r) => (r.error ? -1 : r.s.kind !== 'tn' ? (r.data.packages || 0) + (r.data.restart.length ? 0.5 : 0) : r.data.next ? 1 : 0),
                cell: (r) => (r.error ? <Status tone="bad"><span style={{ whiteSpace: 'normal' }}>{r.error}</span></Status>
                  : r.s.kind !== 'tn' ? (
                    <>
                      {r.data.packages == null ? <span className="muted">Not checked yet</span> : r.data.packages > 0 ? <Status tone="warn">{r.data.packages} package{r.data.packages === 1 ? '' : 's'}</Status> : r.data.restart.length ? null : <Status tone="good">Up to date</Status>}
                      {r.data.restart.length > 0 && <span title={r.data.restart.map((w) => `${w.node}: running ${w.running}, installed ${w.installed}`).join('\n')} style={{ display: 'block' }}><Status tone="warn"><span style={{ whiteSpace: 'normal' }}>Restart needed for kernel {r.data.restart[0].installed}{r.data.restart.length > 1 ? ` (${r.data.restart.length} nodes)` : ''}</span></Status></span>}
                    </>
                  )
                  : r.data.next ? <Status tone="warn">{r.data.next} available</Status> : <Status tone="good">Up to date</Status>),
              },
              { key: 'apps', head: 'App updates', sort: (r) => (r.data && r.data.apps) || 0, cell: (r) => (r.s.kind === 'tn' && r.data ? (r.data.apps ? `${r.data.apps} app${r.data.apps === 1 ? '' : 's'}` : <span className="muted">None</span>) : '-') },
              { key: 'deps', head: 'A restart would pause', cell: (r) => (r.s.kind === 'tn' && r.data ? (r.data.running.length ? <Status tone="warn"><span style={{ whiteSpace: 'normal' }}>{r.data.running.length} running machine{r.data.running.length === 1 ? '' : 's'}: {r.data.running.slice(0, 4).join(', ')}{r.data.running.length > 4 ? '…' : ''}</span></Status> : <span className="muted">Nothing on Proxmox</span>) : r.s.kind === 'pve' ? <span className="muted">Its own machines</span> : '-') },
              { key: 'act', head: '', right: true, cell: (r) => (<div className="row-actions">{canUpdate(r) && <Btn sm kind="primary" onClick={() => startOne(r)}>Update</Btn>}<Btn sm onClick={() => go(r.s, r.s.kind === 'pve' ? '/pve/node' : r.s.kind === 'pbs' ? '/pbs/host' : '/tn/system')}>Open</Btn></div>) },
            ]}
          />
        </Loading>
      </Section>

      {hosts.length > 0 && (
        <Section title="Machines with no recent backup" hint="Virtual machines and containers with no backup in the last 7 days on any backup storage of their server, or whose newest backup failed its check on a backup server." actions={<Pick kind="pve" />}>
          <Loading state={prot}>
            <Table
              rows={bareGuests.filter(mine)}
              rowKey={(r) => `${r.s.id}/${r.g.id}`}
              onRow={(r) => go(r.s, `/pve/guest/${r.g.node}/${r.g.type}/${r.g.vmid}`)}
              empty="Every machine has a backup from the last week, and none of the newest ones failed its check"
              cols={[
                { key: 'name', head: 'Machine', cls: 'name', sort: (r) => r.g.name, cell: (r) => (<>{r.g.name || '(unnamed)'}<span className="sub">ID {r.g.vmid} · {r.g.type === 'qemu' ? 'virtual machine' : 'container'}</span></>) },
                { key: 'server', head: 'Server', sort: (r) => r.s.name, cell: (r) => <Tag s={r.s} /> },
                { key: 'state', head: 'Status', sort: (r) => r.g.status, cell: (r) => (r.g.status === 'running' ? 'Running' : 'Stopped') },
                { key: 'last', head: 'Last backup', sort: (r) => r.last, cell: (r) => (r.last ? <Status tone={r.last < week ? 'warn' : 'good'}>{ago(r.last * 1000)}</Status> : <Status tone="bad">Never</Status>) },
                { key: 'ver', head: 'Newest backup checked', help: 'pbs-checked', sort: (r) => r.ver || '', cell: (r) => (r.ver === 'ok' ? <Status tone="good">Readable</Status> : r.ver === 'failed' ? <Status tone="bad">FAILED</Status> : r.ver === 'none' ? <Status tone="off">Not checked yet</Status> : <span className="muted">-</span>) },
              ]}
            />
          </Loading>
        </Section>
      )}

      {nas.length > 0 && (
        <Section title="Datasets with no safety net" hint="Top-level datasets that have no snapshot schedule, or no copy leaving the server (replication or cloud sync). A snapshot protects against mistakes; only a copy elsewhere protects against losing the server. Datasets that replication copies into are the copies themselves, so they are not listed." actions={<Pick kind="tn" />}>
          <Loading state={prot}>
            <Table
              rows={bareSets.filter(mine)}
              rowKey={(r) => `${r.s.id}/${r.id}`}
              onRow={(r) => go(r.s, '/tn/protection')}
              onContext={(r, e) => ui.menu(e, setMenu(r))}
              empty="Every dataset has snapshots and a copy elsewhere"
              cols={[
                { key: 'id', head: 'Dataset', cls: 'name' },
                { key: 'server', head: 'Server', sort: (r) => r.s.name, cell: (r) => <Tag s={r.s} /> },
                { key: 'snaps', head: 'Snapshot schedule', sort: (r) => (r.snaps ? 1 : 0), cell: (r) => (r.snaps ? <Status tone="good">Yes</Status> : <Status tone="warn">None</Status>) },
                { key: 'copy', head: 'Copy elsewhere', sort: (r) => (r.copy ? 1 : 0), cell: (r) => (r.copy ? <Status tone="good">Yes</Status> : <Status tone="bad">None</Status>) },
                { key: 'act', head: '', right: true, cell: (r) => (<div className="row-actions">{!r.snaps && <Btn sm onClick={() => addSnaps(r)}>Add snapshots</Btn>}{!r.copy && <Btn sm onClick={() => addCopy(r)}>Back up</Btn>}</div>) },
              ]}
            />
          </Loading>
        </Section>
      )}
    </Page>
  );
}

/* ---------- the plan for updating several TrueNAS servers ---------- */
function UpdateAll({ rows, close }) {
  const [on, setOn] = useState(() => new Set(rows.map((r) => r.s.id)));
  const [shutdown, setShutdown] = useState(false);
  const [sure, setSure] = useState(false);
  const flip = (id) => setOn((old) => { const n = new Set(old); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const major = (r) => String(r.data.version).split('.')[0] !== String(r.data.next).split('.')[0];
  const chosen = rows.filter((r) => on.has(r.s.id)).sort((a, b) => (a.s.dockerVia === 'socket' ? 1 : 0) - (b.s.dockerVia === 'socket' ? 1 : 0));
  const guests = chosen.reduce((n, r) => n + r.data.guests.length, 0);
  const local = chosen.some((r) => r.s.dockerVia === 'socket');
  return (
    <>
      <div className="dlg-body">
        <h2>{rows.length === 1 ? `Update ${rows[0].s.name}` : 'Update all TrueNAS servers'}</h2>
        <p className="plan-lede">Tandem updates them one after another: it checks the pools, saves a copy of the configuration, installs the update, restarts the server and waits for it to come back healthy before starting the next. If one fails, the rest are left alone.</p>
        <div className="plan-list">
          {rows.map((r) => (
            <label key={r.s.id} className={`plan-row ${on.has(r.s.id) ? 'on' : ''}`}>
              <input type="checkbox" checked={on.has(r.s.id)} onChange={() => flip(r.s.id)} />
              <span className="plan-main">
                <b>{r.s.name}</b>
                <span className="plan-note">{r.data.guests.length ? `${r.data.guests.length} running Proxmox machine${r.data.guests.length === 1 ? '' : 's'} keep disks here: ${r.data.guests.slice(0, 5).map((g) => g.name).join(', ')}${r.data.guests.length > 5 ? '…' : ''}` : 'No Proxmox machine depends on it.'}</span>
              </span>
              <span className="plan-side">
                <span className="mono">{r.data.version} → {r.data.next}</span>
                {major(r) && <span className="tag" style={{ color: 'var(--warn)', borderColor: 'var(--warn)' }}>Major upgrade</span>}
                {r.s.dockerVia === 'socket' && <span className="tag">Tandem runs here · last</span>}
              </span>
            </label>
          ))}
        </div>
        {guests > 0 && (
          <div className="field" style={{ marginTop: 14 }}>
            <label>Machines that keep their disks on these servers</label>
            <div className="seg" role="group">
              <button type="button" aria-pressed={!shutdown} onClick={() => setShutdown(false)}>Leave them running (they freeze during the restart)</button>
              <button type="button" aria-pressed={shutdown} onClick={() => setShutdown(true)}>Shut them down first, start them after</button>
            </div>
            <div className="help">{shutdown ? 'Cleaner: each machine is shut down before its server restarts and started again once it is back.' : 'Faster and usually fine: the machines pause while their disks are away and carry on afterwards. A machine that is writing at that moment can be unhappy about it.'}</div>
          </div>
        )}
        {chosen.some(major) && <div className="banner" style={{ marginTop: 12 }}><strong>This includes a major upgrade.</strong> A new major version can change how apps and virtual machines work on that server. Read its release notes first; the previous version stays available as a boot environment to go back to.</div>}
        {local && <div className="banner" style={{ marginTop: 12 }}>The server Tandem runs on is in the list. It goes last. Tandem will be unreachable while it restarts, then shows the result here.</div>}
        <label className="plan-check">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          <span><b>I understand that each of these {chosen.length} server{chosen.length === 1 ? '' : 's'} will restart, and everything on it will be unavailable for a few minutes.</b></span>
        </label>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        <button type="button" className="btn primary" disabled={!sure || chosen.length === 0} onClick={() => close({ shutdown, servers: chosen.map((r) => ({ id: r.s.id, from: r.data.version, to: r.data.next, guests: r.data.guests })) })}>Update {chosen.length} server{chosen.length === 1 ? '' : 's'}</button>
      </div>
    </>
  );
}

/* ---------- the plan for updating several Proxmox servers ---------- */
function UpdateAllPve({ rows, close, refresh }) {
  const ui = useUI();
  const [okShell, setOkShell] = useState(() => new Set(rows.filter((r) => r.s.shell).map((r) => r.s.id)));
  const [on, setOn] = useState(() => new Set(rows.filter((r) => r.s.shell).map((r) => r.s.id)));
  const [reboot, setReboot] = useState(false);
  const flip = (id) => setOn((old) => { const n = new Set(old); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const setup = async (r) => {
    if (!(await askShell(ui, r.s, `Tandem installs updates through that server's shell, so it needs shell access to ${r.s.name} first.`))) return;
    refresh();
    setOkShell((o) => new Set(o).add(r.s.id));
    setOn((o) => new Set(o).add(r.s.id));
  };
  const chosen = rows.filter((r) => on.has(r.s.id) && okShell.has(r.s.id));
  return (
    <>
      <div className="dlg-body">
        <h2>{rows.length === 1 ? `Update ${rows[0].s.name}` : 'Update all Proxmox servers'}</h2>
        <p className="plan-lede">Tandem installs the waiting packages on each server, one after another, the same way the Upgrade button in Proxmox does. Your existing configuration files are kept and nothing is asked. If one fails, the rest are left alone.</p>
        <div className="plan-list">
          {rows.map((r) => (
            <label key={r.s.id} className={`plan-row ${on.has(r.s.id) && okShell.has(r.s.id) ? 'on' : ''}`}>
              <input type="checkbox" disabled={!okShell.has(r.s.id)} checked={on.has(r.s.id) && okShell.has(r.s.id)} onChange={() => flip(r.s.id)} />
              <span className="plan-main">
                <b>{r.s.name}</b>
                <span className="plan-note">{!okShell.has(r.s.id) ? 'Needs shell access first: Proxmox has no other way to install updates.' : r.s.kind === 'pbs' ? 'Backup server. A backup running at that moment may be interrupted while its service restarts.' : 'Its machines keep running while packages are installed.'}</span>
              </span>
              <span className="plan-side">
                <span className="mono">{r.data.version}</span>
                <span className="tag">{r.data.packages} package{r.data.packages === 1 ? '' : 's'}</span>
                {!okShell.has(r.s.id) && <button type="button" className="btn sm" onClick={(e) => { e.preventDefault(); setup(r); }}>Set up shell access</button>}
              </span>
            </label>
          ))}
        </div>
        {rows.some((r) => r.s.kind === 'pve') && <label className="plan-check">
          <input type="checkbox" checked={reboot} onChange={(e) => setReboot(e.target.checked)} />
          <span><b>Restart a server afterwards if a new kernel was installed</b><span className="plan-note">A new kernel only takes effect after a restart, and a restart stops every machine on that server until it is back. Left off, Tandem tells you which servers are waiting for one.</span></span>
        </label>}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        <button type="button" className="btn primary" disabled={chosen.length === 0} onClick={() => close({ reboot, servers: chosen.map((r) => ({ id: r.s.id, from: r.data.version })) })}>Update {chosen.length} server{chosen.length === 1 ? '' : 's'}</button>
      </div>
    </>
  );
}

/* ---------- find anything on any server ---------- */
// The search bar across the top of every page. It looks through every server once (and
// again when what it knows is over a minute old), then narrows the list as you type.
// Ctrl+K (or Cmd+K) puts the cursor in it; the arrow keys and Enter pick a result.
export function TopSearch() {
  const status = useContext(StatusCtx);
  const [q, setQ] = useState('');
  const [items, setItems] = useState(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const box = useRef(null);
  const wrap = useRef(null);
  const loaded = useRef(0);
  const load = async () => {
    if (Date.now() - loaded.current < 60000) return;
    loaded.current = Date.now();
    const found = await (async () => {
      const servers = status.servers.filter((x) => !x.problem);
      const out = [];
      await Promise.all(servers.map(async (s) => {
        try {
          if (s.kind === 'pve') {
            const res = await pveOf(s.id).get('/cluster/resources');
            res.filter((r) => r.type === 'qemu' || r.type === 'lxc').forEach((g) => out.push({ s, kind: g.type === 'qemu' ? 'Virtual machine' : 'Container', name: g.name || `ID ${g.vmid}`, sub: `ID ${g.vmid} · ${g.status}`, path: `/pve/guest/${g.node}/${g.type}/${g.vmid}` }));
            res.filter((r) => r.type === 'storage').forEach((x) => out.push({ s, kind: 'Storage', name: x.storage, sub: `on ${x.node}`, path: `/pve/storage/${x.node}/${x.storage}` }));
          } else if (s.kind === 'pbs') {
            const api = pbsOf(s.id);
            const stores = await api.get('/admin/datastore').catch(() => []);
            const [prune, verify, sync] = await Promise.all([api.get('/admin/prune').catch(() => []), api.get('/admin/verify').catch(() => []), api.get('/admin/sync').catch(() => [])]);
            for (const st of stores) {
              out.push({ s, kind: 'Datastore', name: st.store, sub: st.comment || '', path: '/pbs/host' });
              // the machine's name is only on its backups (as their note), so read those and group them
              const snaps = await api.get(`/admin/datastore/${encodeURIComponent(st.store)}/snapshots`).catch(() => []);
              const groups = new Map();
              for (const b of snaps) {
                const k = `${b['backup-type']}/${b['backup-id']}`;
                const g = groups.get(k) || { n: 0, t: 0, name: '' };
                g.n += 1;
                if (b['backup-time'] >= g.t) { g.t = b['backup-time']; if (b.comment) g.name = b.comment; }
                groups.set(k, g);
              }
              for (const [k, g] of groups) out.push({ s, kind: 'Backups of', name: g.name || `${k.startsWith('vm') ? 'Virtual machine' : k.startsWith('ct') ? 'Container' : 'Host'} ${k.split('/')[1]}`, sub: `${k} · ${g.n} backup${g.n === 1 ? '' : 's'} in ${st.store}`, path: '/pbs/backups' });
            }
            prune.forEach((j) => out.push({ s, kind: 'Backup job', name: `Removing old backups (prune) in ${j.store}`, sub: scheduleWords(j.schedule), path: '/pbs/jobs' }));
            verify.forEach((j) => out.push({ s, kind: 'Backup job', name: `Verification of ${j.store}`, sub: scheduleWords(j.schedule), path: '/pbs/jobs' }));
            sync.forEach((j) => out.push({ s, kind: 'Backup job', name: `Copy of ${j.store} to another backup server`, sub: scheduleWords(j.schedule), path: '/pbs/jobs' }));
          } else if (s.kind === 'tn') {
            const tn = tnOf(s.id);
            const [ds, apps, smb, nfs] = await Promise.all([tn('pool.dataset.query', [], { extra: { flat: true, properties: [] } }).catch(() => []), tn('app.query').catch(() => []), tn('sharing.smb.query').catch(() => []), tn('sharing.nfs.query').catch(() => [])]);
            ds.filter((d) => !INTERNAL.test(d.id)).forEach((d) => out.push({ s, kind: d.id.includes('/') ? 'Dataset' : 'Pool', name: d.id, sub: '', path: `/tn/snapshots/${d.id}` }));
            apps.forEach((a) => out.push({ s, kind: 'App', name: (a.metadata && a.metadata.title) || a.name, sub: String(a.state).toLowerCase(), path: '/tn/apps' }));
            smb.forEach((x) => out.push({ s, kind: 'Share (SMB)', name: x.name, sub: x.path, path: '/tn/shares' }));
            nfs.forEach((x) => out.push({ s, kind: 'Share (NFS)', name: x.path, sub: '', path: '/tn/shares' }));
            const cron = await tn('cronjob.query').catch(() => []);
            cron.forEach((c) => out.push({ s, kind: 'Scheduled task', name: c.description || String(c.command || '').slice(0, 60), sub: c.description ? String(c.command || '').slice(0, 80) : (c.enabled === false ? 'switched off' : ''), path: '/tn/cron' }));
          }
        } catch {}
      }));
      return out.sort((a, b) => a.name.localeCompare(b.name));

    })();
    setItems(found);
  };
  useEffect(() => {
    const key = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) { e.preventDefault(); if (box.current) { box.current.focus(); box.current.select(); } } };
    const away = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', key);
    document.addEventListener('pointerdown', away);
    return () => { window.removeEventListener('keydown', key); document.removeEventListener('pointerdown', away); };
  }, []);
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!items || !t) return [];
    const words = t.split(/\s+/);
    return items.filter((i) => { const hay = `${i.name} ${i.sub} ${i.kind} ${i.s.name}`.toLowerCase(); return words.every((w) => hay.includes(w)); }).slice(0, 30);
  }, [q, items]);
  useEffect(() => { setAt(0); }, [q]);
  const go = (i) => { status.select(i.s.kind, i.s.id, i.s.kind === 'pbs'); window.location.hash = i.path; setOpen(false); setQ(''); if (box.current) box.current.blur(); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((k) => Math.min(k + 1, Math.max(0, hits.length - 1))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((k) => Math.max(k - 1, 0)); }
    else if (e.key === 'Enter' && hits[at]) go(hits[at]);
    else if (e.key === 'Escape') { if (q) setQ(''); else { setOpen(false); e.currentTarget.blur(); } }
  };
  const show = open && q.trim();
  return (
    <div className="top-search" ref={wrap}>
      <input
        ref={box} className="search find-box" type="search" value={q} role="combobox" aria-expanded={!!show} aria-controls="find-drop" aria-label="Find anything on any server"
        placeholder="Find a machine, dataset, app, share, backup, scheduled task or storage on any server"
        onFocus={() => { setOpen(true); load(); }} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onKeyDown={onKey}
      />
      {!q && <kbd className="kbd find-key">Ctrl K</kbd>}
      {show && (
        <div className="find-drop" id="find-drop" role="listbox">
          {!items ? <p className="muted find-note">Looking through your servers…</p> : hits.length === 0 ? <p className="muted find-note">Nothing matches "{q.trim()}".</p> : hits.map((i, k) => (
            <button key={k} type="button" role="option" aria-selected={k === at} className={`find-hit ${k === at ? 'on' : ''}`} onMouseEnter={() => setAt(k)} onClick={() => go(i)}>
              <span className="find-kind">{i.kind}</span>
              <span className="find-name"><b>{i.name}</b>{i.sub ? <i>{i.sub}</i> : null}</span>
              <Tag s={i.s} />
            </button>
          ))}
          {items && hits.length === 30 && <p className="muted find-note">Showing the first 30. Keep typing to narrow it down.</p>}
        </div>
      )}
    </div>
  );
}
