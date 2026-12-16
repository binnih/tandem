import React, { useContext } from 'react';
import { dockerOf, pveOf, tnOf } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { ago, alertText, bytes, duration, failingJobs, pct, WATCHED_JOBS } from '../format.js';
import { Loading, Meter, Page, Section, Status, Table } from '../ui.jsx';
import { nasDependents, pendingRestart } from '../links.js';
import { AreaChart, Ring, memParts } from '../charts.jsx';

const rate = (v) => `${bytes(v)}/s`;
import { ALERT_TONE, diskReason, smartVerdict } from './tn.jsx';
import { loadPbs, pbsTrouble, scheduleWords, usageHistory } from './pbs.jsx';

function Attention({ items, allClear }) {
  if (!items.length) {
    return (
      <ul className="list">
        <li><Status tone="good">{allClear}</Status></li>
      </ul>
    );
  }
  return (
    <ul className="list">
      {items.map((it, i) => (
        <li key={i} className={it.href ? 'click' : undefined} role={it.href ? 'link' : undefined} tabIndex={it.href ? 0 : undefined} title={it.href ? (it.cta === 'See which' ? 'See which' : 'Open it') : undefined}
          onClick={it.href ? () => { window.location.hash = it.href.replace(/^#/, ''); } : undefined}
          onKeyDown={it.href ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); window.location.hash = it.href.replace(/^#/, ''); } } : undefined}>
          <span className="grow">
            <Status tone={it.tone}><span style={{ whiteSpace: 'normal' }}>{it.text}</span></Status>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ProxmoxHost({ server }) {
  const pve = pveOf(server.id);
  const st = useLive(async () => {
    const [res, tasks] = await Promise.all([pve.get('/cluster/resources'), pve.get('/cluster/tasks').catch(() => [])]);
    const nodes = res.filter((r) => r.type === 'node');
    const first = nodes[0];
    const online = first && first.status === 'online';
    const [detail, rrd] = await Promise.all([
      online ? pve.get(`/nodes/${first.node}/status`).catch(() => null) : null,
      online ? pve.get(`/nodes/${first.node}/rrddata`, { timeframe: 'hour' }).catch(() => []) : [],
    ]);
    return { res, tasks, nodes, detail, rrd };
  }, [], 6000);
  const d = st.data;
  // checked rarely: it only changes when updates are installed or the host restarts
  const kern = useLive(() => pendingRestart(pve).catch(() => []), [], 300000);

  let body = null;
  if (d) {
    const guests = d.res.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && !r.template);
    const running = guests.filter((g) => g.status === 'running');
    const stores = d.res.filter((r) => r.type === 'storage' && r.maxdisk).sort((a, b) => a.storage.localeCompare(b.storage));
    const seen = new Set();
    const uniqueStores = stores.filter((s) => (s.shared ? !seen.has(s.storage) && seen.add(s.storage) : true));
    const cpu = d.nodes.reduce((a, n) => a + (n.cpu || 0) * (n.maxcpu || 0), 0);
    const maxcpu = d.nodes.reduce((a, n) => a + (n.maxcpu || 0), 0);
    const mem = d.nodes.reduce((a, n) => a + (n.mem || 0), 0);
    const maxmem = d.nodes.reduce((a, n) => a + (n.maxmem || 0), 0);
    const storeUsed = uniqueStores.reduce((a, x) => a + (x.disk || 0), 0);
    const storeTotal = uniqueStores.reduce((a, x) => a + (x.maxdisk || 0), 0);
    const rrd = d.rrd || [];
    const dayAgo = Date.now() / 1000 - 86400;
    const failed = d.tasks.filter((t) => t.endtime && t.endtime > dayAgo && t.status && t.status !== 'OK' && !/^WARNINGS/.test(t.status));
    const attention = [
      ...(kern.data || []).map((w) => ({ tone: 'warn', text: `${d.nodes.length > 1 ? `${w.node}: ` : ''}Restart needed to use the new kernel ${w.installed} (running ${w.running})`, href: '#/pve/node', cta: 'Look' })),
      ...d.nodes.filter((n) => n.status !== 'online').map((n) => ({ tone: 'bad', text: `Host ${n.node} is offline` })),
      ...d.res.filter((r) => r.type === 'storage' && r.status !== 'available').map((s) => ({ tone: 'bad', text: `Storage ${s.storage} is unavailable`, href: '#/pve/storage' })),
      ...uniqueStores.filter((s) => pct(s.disk, s.maxdisk) >= 85).map((s) => ({ tone: 'warn', text: `Storage ${s.storage} is ${pct(s.disk, s.maxdisk).toFixed(0)}% full`, href: '#/pve/storage' })),
      ...(failed.length ? [{ tone: 'bad', text: `${failed.length} task${failed.length === 1 ? '' : 's'} failed in the last 24 hours`, href: '#/pve/tasks', cta: 'See which' }] : []),
    ];
    const first = d.nodes[0];
    body = (
      <>
        <div className="host-head">
          <div>
            <div className="eyebrow pve">Proxmox</div>
            <h2><a className="plain" href="#/pve/node" title="Open the host page">{d.nodes.length === 1 ? first.node : `${d.nodes.length} hosts`}</a></h2>
            <div className="host-meta">
              {d.detail ? `${String(d.detail.pveversion || '').replace('pve-manager/', 'version ').split('/')[0]} · up ${duration(d.detail.uptime)}` : ''}
            </div>
          </div>
          <a className="plain" href="#/pve/node"><Status tone={d.nodes.every((n) => n.status === 'online') ? 'good' : 'bad'}>{d.nodes.every((n) => n.status === 'online') ? 'Online' : 'Problem'}</Status></a>
        </div>
        <div className="rings">
          <a className="plain jump" href="#/pve/node" title="Open the host page"><Ring label="Processor" size={112} value={maxcpu ? (cpu / maxcpu) * 100 : 0} sub={`${maxcpu} threads`} /></a>
          <a className="plain jump" href="#/pve/guests" title="See what is using the memory"><Ring label="Memory" size={112} value={pct(mem, maxmem)} sub={`${bytes(mem)} / ${bytes(maxmem)}`} /></a>
          <a className="plain jump" href="#/pve/storage" title="Open storage"><Ring label="Storage" size={112} value={pct(storeUsed, storeTotal)} sub={`${bytes(storeUsed)} / ${bytes(storeTotal)}`} /></a>
        </div>
        <a className="plain jump block" href="#/pve/node" title="Open the host page for more graphs">
        <AreaChart title="Processor, last hour" times={rrd.map((x) => x.time * 1000)} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: rrd.map((x) => (x.cpu != null ? x.cpu * 100 : null)) }]} />
        <AreaChart title="Network, last hour" times={rrd.map((x) => x.time * 1000)} format={rate} height={80} series={[{ name: 'In', color: 'var(--m-net-in)', values: rrd.map((x) => x.netin) }, { name: 'Out', color: 'var(--m-net-out)', values: rrd.map((x) => x.netout) }]} />
        <div className="u-only"><AreaChart title="Memory, last hour" times={rrd.map((x) => x.time * 1000)} max={maxmem || undefined} format={bytes} height={80} series={[{ name: 'Used', color: 'var(--m-mem)', values: rrd.map((x) => x.memused) }]} /></div>
        <div className="u-only"><AreaChart title="Load, last hour" times={rrd.map((x) => x.time * 1000)} format={(v) => v.toFixed(2)} height={80} series={[{ name: 'Load average', color: 'var(--m-cpu)', values: rrd.map((x) => x.loadavg) }]} /></div>
        <div className="u-only"><AreaChart title="Waiting on disks, last hour" times={rrd.map((x) => x.time * 1000)} format={(v) => `${v.toFixed(2)}%`} height={80} series={[{ name: 'IO delay', color: 'var(--m-io-w)', values: rrd.map((x) => (x.iowait != null ? x.iowait * 100 : null)) }, ...(rrd.some((x) => x.pressureiosome != null) ? [{ name: 'IO pressure', color: 'var(--warn)', values: rrd.map((x) => (x.pressureiosome != null ? x.pressureiosome : null)) }] : [])]} /></div>
        <div className="u-only"><AreaChart title="Processor pressure, last hour" times={rrd.map((x) => x.time * 1000)} format={(v) => `${v.toFixed(2)}%`} height={80} series={[{ name: 'Work held up', color: 'var(--warn)', values: rrd.map((x) => (x.pressurecpusome != null ? x.pressurecpusome : null)) }]} /></div>
        </a>
        <div style={{ height: 14 }} />
        <div className="figures">
          <a className="figure" href="#/pve/guests" onClick={() => sessionStorage.setItem('tandem-guest-filter', 'running')}><b>{running.length}</b><span>running</span></a>
          <a className="figure" href="#/pve/guests" onClick={() => sessionStorage.setItem('tandem-guest-filter', 'stopped')}><b>{guests.length - running.length}</b><span>stopped</span></a>
          <a className="figure" href="#/pve/guests" onClick={() => sessionStorage.setItem('tandem-guest-filter', 'all')}><b>{guests.length}</b><span>VMs and containers</span></a>
        </div>
        <div className="subhead">Needs attention</div>
        <Attention items={attention} allClear="Nothing needs you right now" />
        <div className="subhead">Storage</div>
        <ul className="list">
          {uniqueStores.map((s) => (
            <li key={s.id} className="click" onClick={() => (window.location.hash = `/pve/storage/${s.node}/${s.storage}`)} title={`See what is on ${s.storage}`}>
              <span style={{ width: 130, fontWeight: 600 }}>{s.storage}</span>
              <span className="grow"><Meter compact metric="disk" value={pct(s.disk, s.maxdisk)} text={`${bytes(s.disk)} / ${bytes(s.maxdisk)}`} /></span>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="host pve-scope">
      <Loading state={st}>{body}</Loading>
    </div>
  );
}

function TrueNASHost({ server, useDocker }) {
  const tn = tnOf(server.id);
  const st = useLive(async () => {
    const [info, pools, alerts, rt, apps, hist] = await Promise.all([
      tn('system.info'),
      tn('pool.query'),
      tn('alert.list').catch(() => []),
      tn('tandem.realtime').catch(() => null),
      tn('app.query').catch(() => []),
      tn('tandem.history').catch(() => []),
    ]);
    // With the Docker socket connected, count every running container, not only catalog apps.
    const info2 = useDocker ? await dockerOf(server.id)('info').catch(() => null) : null;
    return { info, pools, alerts, rt, apps, hist: hist || [], containers: info2 ? info2.running : null };
  }, [], 6000);
  const d = st.data;
  // disk health, read through the server's shell and refreshed every few minutes
  const sm = useLive(() => tnOf(server.id)('tandem.smart').catch(() => null), [server.id], 180000);
  // scheduled tasks whose last run failed (TrueNAS raises no alert for these)
  const jb = useLive(async () => {
    const t = tnOf(server.id);
    const [jobs, cron] = await Promise.all([t('core.get_jobs', [['method', 'in', WATCHED_JOBS]], { order_by: ['-id'], limit: 100 }), t('cronjob.query').catch(() => [])]);
    return failingJobs(jobs, { cron: Object.fromEntries(cron.map((c) => [c.id, c.description || c.command])) });
  }, [server.id], 60000);
  const sickDisks = (Array.isArray(sm.data) ? sm.data : []).map((m) => ({ m, v: smartVerdict(m) })).filter((x) => x.v.tone === 'bad' || x.v.tone === 'warn');

  let body = null;
  if (d) {
    const rt = d.rt || {};
    const cpuPct = rt.cpu && rt.cpu.cpu ? rt.cpu.cpu.usage : null;
    const m = rt.memory || {};
    const memTotal = m.physical_memory_total || d.info.physmem;
    const memAvail = m.physical_memory_available;
    const mp = memParts(memTotal, memAvail, m.arc_size);
    const active = d.alerts.filter((a) => !a.dismissed);
    const serious = active.filter((a) => !/^(INFO|NOTICE)$/.test(String(a.level)));
    const notices = active.filter((a) => /^(INFO|NOTICE)$/.test(String(a.level)));
    const poolUsed = d.pools.reduce((a, x) => a + (x.allocated || 0), 0);
    const poolTotal = d.pools.reduce((a, x) => a + (x.size || 0), 0);
    const healthy = d.pools.every((p) => p.status === 'ONLINE' && p.healthy);
    const attention = [
      ...(jb.data || []).map((x) => ({ tone: x.tone, text: x.text, href: `#${x.path}` })),
      ...sickDisks.map(({ m, v }) => ({ tone: v.tone, text: `Disk ${m.name}${m.serial ? ` (${m.serial})` : ''} ${v.tone === 'bad' ? 'is failing' : 'needs watching'}: ${diskReason(v)}`, href: '#/tn/storage' })),
      ...d.pools.filter((p) => !(p.status === 'ONLINE' && p.healthy)).map((p) => ({ tone: 'bad', text: `Pool ${p.name} is ${String(p.status).toLowerCase()}`, href: '#/tn/storage' })),
      ...d.pools.filter((p) => pct(p.allocated, p.size) >= 80 && !active.some((a) => String(a.formatted).includes(`"${p.name}"`) && /space|usage|full/i.test(a.formatted))).map((p) => ({ tone: 'warn', text: `Pool ${p.name} is ${pct(p.allocated, p.size).toFixed(0)}% full. ZFS slows down above 80%.`, href: '#/tn/storage' })),
      ...serious.slice(0, 4).map((a) => ({ tone: ALERT_TONE[a.level] || 'warn', text: alertText(a).split('\n')[0].slice(0, 160), href: '#/tn/alerts' })),
      ...(serious.length > 4 ? [{ tone: 'warn', text: `and ${serious.length - 4} more warnings`, href: '#/tn/alerts', cta: 'See all' }] : []),
      ...(notices.length ? [{ tone: 'off', text: `${notices.length} notice${notices.length === 1 ? '' : 's'} for information only (${alertText(notices[0]).split('\n')[0].slice(0, 70)}${notices.length > 1 ? ', …' : ''})`, href: '#/tn/alerts', cta: 'Read' }] : []),
    ];
    body = (
      <>
        <div className="host-head">
          <div>
            <div className="eyebrow tn">TrueNAS</div>
            <h2><a className="plain" href="#/tn/system" title="Open the system page">{d.info.hostname}</a></h2>
            <div className="host-meta">version {d.info.version} · up {duration(d.info.uptime_seconds)}</div>
          </div>
          <a className="plain" href="#/tn/storage"><Status tone={healthy ? 'good' : 'bad'}>{healthy ? 'Healthy' : 'Problem'}</Status></a>
        </div>
        <div className="rings">
          <a className="plain jump" href="#/tn/system" title="Open the system page">{cpuPct != null ? <Ring label="Processor" size={112} value={cpuPct} sub={`${d.info.cores} threads`} /> : <Ring label="Load" size={112} value={pct(d.info.loadavg ? d.info.loadavg[0] : 0, d.info.cores)} text={d.info.loadavg ? d.info.loadavg[0].toFixed(2) : '-'} sub={`${d.info.cores} threads`} />}</a>
          {mp && <a className="plain jump" href="#/tn/system" title="Open the system page"><Ring label="Memory" size={112} value={pct(mp.used, mp.total)} extra={pct(mp.cache, mp.total)} sub={`${bytes(mp.used)} / ${bytes(mp.total)}`} hint={`Memory: ${bytes(mp.used)} in use by apps and the system, ${bytes(mp.cache)} ZFS cache (given back when something needs it), ${bytes(mp.free)} free, ${bytes(mp.total)} in all`} /></a>}
          <a className="plain jump" href="#/tn/storage" title="Open pools and disks"><Ring label="Storage" size={112} value={pct(poolUsed, poolTotal)} sub={`${bytes(poolUsed)} / ${bytes(poolTotal)}`} /></a>
        </div>
        {mp && (
          <div className="mem-row num" title="Memory in use by apps and the system, the ZFS cache (given back the moment something needs it), and what is free">
            <span><i className={`mem-used ${pct(mp.used, mp.total) >= 92 ? 'bad' : pct(mp.used, mp.total) >= 80 ? 'warn' : pct(mp.used, mp.total) >= 60 ? 'mid' : 'low'}`} />{bytes(mp.used)} in use</span>
            <span><i className="mem-cache" />{bytes(mp.cache)} ZFS cache</span>
            <span><i className="mem-free" />{bytes(mp.free)} free</span>
          </div>
        )}
        <a className="plain jump block" href="#/tn/system" title="Open the system page for more graphs">
        <AreaChart title="Processor, live" times={d.hist.map((x) => x.t)} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: d.hist.map((x) => x.cpu) }]} />
        <AreaChart title="Network, live" times={d.hist.map((x) => x.t)} format={rate} height={80} series={[{ name: 'In', color: 'var(--m-net-in)', values: d.hist.map((x) => x.rx) }, { name: 'Out', color: 'var(--m-net-out)', values: d.hist.map((x) => x.tx) }]} />
        <div className="u-only"><AreaChart title="Memory, live" times={d.hist.map((x) => x.t)} max={memTotal || undefined} format={bytes} height={80} series={[{ name: 'In use', color: 'var(--m-mem)', values: d.hist.map((x) => (x.mem == null ? null : Math.max(0, x.mem - (x.arc || 0)))) }, { name: 'ZFS cache', color: 'var(--m-cache)', values: d.hist.map((x) => x.arc) }]} /></div>
        <div className="u-only"><AreaChart title="Disk activity, live" times={d.hist.map((x) => x.t)} format={rate} height={80} series={[{ name: 'Read', color: 'var(--m-io-r)', values: d.hist.map((x) => x.dr) }, { name: 'Write', color: 'var(--m-io-w)', values: d.hist.map((x) => x.dw) }]} /></div>
        </a>
        <div style={{ height: 14 }} />
        <div className="figures">
          <a className="figure" href="#/tn/storage"><b>{d.pools.length}</b><span>pool{d.pools.length === 1 ? '' : 's'}</span></a>
          <a className="figure" href="#/tn/alerts"><b>{active.length}</b><span>active alert{active.length === 1 ? '' : 's'}</span></a>
          <a className="figure" href="#/tn/apps"><b>{d.containers != null ? d.containers : d.apps.filter((a) => a.state === 'RUNNING').length}</b><span>{d.containers != null ? 'containers running' : 'apps running'}</span></a>
        </div>
        <div className="subhead">Needs attention</div>
        <Attention items={attention} allClear="Nothing needs you right now" />
        <div className="subhead">Pools</div>
        <ul className="list">
          {d.pools.map((p) => (
            <li key={p.name} className="click" onClick={() => (window.location.hash = '/tn/storage')} title="Open pools and disks">
              <span style={{ width: 130, fontWeight: 600 }}>{p.name}</span>
              <span className="grow"><Meter compact metric="disk" value={pct(p.allocated, p.size)} text={`${bytes(p.allocated)} / ${bytes(p.size)}`} /></span>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="host tn-scope">
      <Loading state={st}>{body}</Loading>
    </div>
  );
}

const HOLDS = { images: 'VM disks', rootdir: 'container disks', backup: 'backups', iso: 'install images', vztmpl: 'templates', snippets: 'snippets', import: 'imports' };

function Dependencies({ nas }) {
  const many = nas.length > 1;
  const st = useLive(async () => (await Promise.all(nas.map((n) => nasDependents(n.url, tnOf(n.id)).then((rows) => rows.map((r) => ({ ...r, nas: n.name }))).catch(() => [])))).flat(), [nas.map((n) => n.id).join()], 60000);
  if (!st.data || st.data.length === 0) return null;
  return (
    <Section title="How they depend on each other" hint="Proxmox storage that lives on a TrueNAS. If that TrueNAS restarts or stops sharing, these are what feel it.">
      <Table
        rows={st.data}
        rowKey={(d) => `${d.nas}/${d.host}/${d.storage}`}
        cols={[
          { key: 'storage', head: 'Proxmox storage', cls: 'name', cell: (d) => (<>{d.storage}<span className="sub">{d.host ? `on ${d.host} · ` : ''}{String(d.type).toUpperCase()}{d.source ? ` · ${d.source}` : ''}</span></>) },
          ...(many ? [{ key: 'nas', head: 'Lives on' }] : []),
          { key: 'holds', head: 'Holds', cell: (d) => d.holds.map((h) => HOLDS[h] || h).join(', ') },
          { key: 'guests', head: 'Machines with disks here', cell: (d) => (d.guests.length ? d.guests.map((g) => g.name).join(', ') : <span className="muted">None</span>) },
          { key: 'impact', head: 'If TrueNAS goes down', cell: (d) => (d.guests.some((g) => g.running) ? <Status tone="warn">{d.guests.filter((g) => g.running).length} running machine{d.guests.filter((g) => g.running).length === 1 ? '' : 's'} would freeze</Status> : d.holds.includes('backup') ? <Status tone="off">Backups to it would fail</Status> : <Status tone="off">Nothing running is affected</Status>) },
        ]}
      />
    </Section>
  );
}

// A Proxmox Backup Server on the Overview: how full it is, how many of its backups have
// been read back, and anything about it that needs a look.
function BackupHost({ server }) {
  const st = useLive(() => loadPbs(server.id), [server.id], 60000);
  const d = st.data;
  let body = null;
  if (d && d.blind) {
    body = (
      <>
        <div className="host-head"><div><div className="eyebrow pve">Proxmox Backup Server</div><h2><a className="plain" href="#/pbs/host">{server.name}</a></h2></div><Status tone="warn">No permissions</Status></div>
        <ul className="list"><li className="click" role="link" tabIndex={0} onClick={() => (window.location.hash = '/pbs/host')}><Status tone="warn"><span style={{ whiteSpace: 'normal' }}>Its API token has no permissions yet, so Tandem cannot see its datastores. Open it for the two steps to fix that.</span></Status></li></ul>
      </>
    );
  } else if (d) {
    const ok = d.stores.filter((x) => !x.error);
    const used = ok.reduce((a, x) => a + (x.used || 0), 0);
    const total = ok.reduce((a, x) => a + (x.total || 0), 0);
    const snaps = ok.reduce((a, x) => a + x.snaps.length, 0);
    const good = ok.reduce((a, x) => a + x.verified.ok, 0);
    const machines = ok.reduce((a, x) => a + x.machines, 0);
    const jobs = d.prune.length + d.verify.length + d.sync.length + ok.filter((x) => x.gc && x.gc.schedule).length;
    const cut = [...ok.map((x) => x.gc).filter(Boolean), ...d.prune, ...d.verify, ...d.sync].filter((j) => j['last-run-state'] && j['last-run-state'] !== 'OK').length;
    const trouble = pbsTrouble(d);
    const attention = [
      ...trouble.map((t) => ({ tone: t.tone, text: t.text, href: `#${t.path || '/pbs/host'}` })),
      ...(cut && !trouble.some((t) => /cut short|failed in the last/.test(t.text)) ? [{ tone: 'warn', text: `${cut} housekeeping job${cut === 1 ? '' : 's'} did not finish properly last time`, href: '#/pbs/jobs' }] : []),
      ...(d.updates && d.updates.length ? [{ tone: 'off', text: `${d.updates.length} update${d.updates.length === 1 ? '' : 's'} waiting`, href: '#/fleet' }] : []),
    ];
    const bad = trouble.some((t) => t.tone === 'bad');
    const hist = ok[0] ? usageHistory(ok[0]) : null;
    // extra detail for the wide layout: the jobs, the newest backups, and the machines that have gone longest without one
    const house = [
      ...d.prune.map((j) => ({ key: `p${j.id}`, what: `Prune ${j.store}`, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'] })),
      ...ok.filter((x) => x.gc && x.gc.schedule).map((x) => ({ key: `g${x.store}`, what: `Clean-up ${x.store}`, schedule: x.gc.schedule, state: x.gc['last-run-state'], end: x.gc['last-run-endtime'] })),
      ...d.verify.map((j) => ({ key: `v${j.id}`, what: `Verification ${j.store}`, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'] })),
      ...d.sync.map((j) => ({ key: `s${j.id}`, what: `Sync ${j.store}`, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'] })),
    ];
    const allSnaps = ok.flatMap((x) => x.snaps);
    const latest = [...allSnaps].sort((a, b) => b['backup-time'] - a['backup-time']).slice(0, 5);
    const byMachine = new Map();
    for (const b of allSnaps) { const k = `${b['backup-type']}/${b['backup-id']}`; const g = byMachine.get(k) || { key: k, t: 0, n: 0, name: k }; g.n += 1; if (b['backup-time'] >= g.t) { g.t = b['backup-time']; g.name = b.comment || k; } byMachine.set(k, g); }
    const stale = [...byMachine.values()].sort((a, b) => a.t - b.t).slice(0, 5);
    body = (
      <>
        <div className="host-head">
          <div>
            <div className="eyebrow pve">Proxmox Backup Server</div>
            <h2><a className="plain" href="#/pbs/host" title="Open the backup server">{server.name}</a></h2>
            <div className="host-meta">version {d.version.version}{d.node && d.node.uptime ? ` · up ${duration(d.node.uptime)}` : ''}</div>
          </div>
          <a className="plain" href="#/pbs/host"><Status tone={bad ? 'bad' : trouble.length || cut ? 'warn' : 'good'}>{bad ? 'Problem' : trouble.length || cut ? 'Needs a look' : 'Healthy'}</Status></a>
        </div>
        <div className="rings">
          {d.node && d.node.cpu != null && <a className="plain jump" href="#/pbs/host" title="Open the backup server"><Ring label="Processor" size={112} value={d.node.cpu * 100} sub={d.node.cpuinfo ? `${d.node.cpuinfo.cpus} threads` : ''} /></a>}
          <a className="plain jump" href="#/pbs/backups" title="See every machine's backups"><Ring label="Checked" metric="mem" better size={112} value={pct(good, snaps)} sub={`${good} of ${snaps} readable`} hint={`${good} of ${snaps} backups have been read back and are intact`} /></a>
          <a className="plain jump" href="#/pbs/host" title="Open the backup server"><Ring label="Storage" size={112} value={pct(used, total)} sub={`${bytes(used)} / ${bytes(total)}`} /></a>
        </div>
        <a className="plain jump block" href="#/pbs/host" title="Open the backup server">
          {hist && hist.enough && <AreaChart title={`Space used, last ${hist.days} days`} format={bytes} times={hist.times} series={[{ name: 'Used', color: 'var(--m-disk)', values: hist.values }]} />}
          <div className="u-only mini">
            <div className="mini-title">Housekeeping</div>
            <ul className="mini-list">
              {house.map((j) => (<li key={j.key}><span className="mini-main">{j.what}<i>{scheduleWords(j.schedule)}</i></span><Status tone={!j.state ? 'off' : j.state === 'OK' ? 'good' : /abort|shutdown/i.test(String(j.state)) ? 'warn' : 'bad'}>{!j.state ? 'Not run yet' : j.state === 'OK' ? `Went fine ${ago(j.end)}` : /abort|shutdown/i.test(String(j.state)) ? `Cut short ${ago(j.end)}` : `Failed ${ago(j.end)}`}</Status></li>))}
              {house.length === 0 && <li><span className="muted">No prune, clean-up or verification is scheduled.</span></li>}
            </ul>
          </div>
          <div className="u-only mini">
            <div className="mini-title">Latest backups</div>
            <ul className="mini-list">
              {latest.map((b) => (<li key={`${b['backup-type']}/${b['backup-id']}/${b['backup-time']}`}><span className="mini-main">{b.comment || `${b['backup-type']}/${b['backup-id']}`}<i>{ago(b['backup-time'])} · {bytes(b.size || 0)}</i></span><Status tone={!b.verification ? 'off' : b.verification.state === 'ok' ? 'good' : 'bad'}>{!b.verification ? 'Not checked yet' : b.verification.state === 'ok' ? 'Readable' : 'FAILED'}</Status></li>))}
              {latest.length === 0 && <li><span className="muted">No backups yet.</span></li>}
            </ul>
          </div>
          <div className="u-only mini">
            <div className="mini-title">Machines whose newest backup is oldest</div>
            <ul className="mini-list">
              {stale.map((g) => (<li key={g.key}><span className="mini-main">{g.name}<i>{g.n} backup{g.n === 1 ? '' : 's'}</i></span><Status tone={Date.now() / 1000 - g.t > 7 * 86400 ? 'warn' : 'off'}>{ago(g.t)}</Status></li>))}
            </ul>
          </div>
        </a>
        <div style={{ height: 14 }} />
        <div className="figures">
          <a className="figure" href="#/pbs/backups"><b>{snaps}</b><span>backup{snaps === 1 ? '' : 's'}</span></a>
          <a className="figure" href="#/pbs/backups"><b>{machines}</b><span>machine{machines === 1 ? '' : 's'} backed up</span></a>
          <a className="figure" href="#/pbs/jobs"><b>{jobs}</b><span>housekeeping job{jobs === 1 ? '' : 's'}</span></a>
        </div>
        <div className="subhead">Needs attention</div>
        <Attention items={attention} allClear="Nothing needs you right now" />
        <div className="subhead">Datastores</div>
        <ul className="list">
          {d.stores.map((x) => (
            <li key={x.store} className="click" onClick={() => (window.location.hash = '/pbs/host')} title="Open the backup server">
              <span style={{ width: 130, fontWeight: 600 }}>{x.store}</span>
              <span className="grow">{x.error ? <Status tone="bad">Cannot be read</Status> : <Meter compact metric="disk" value={pct(x.used, x.total)} text={`${bytes(x.used)} / ${bytes(x.total)}`} />}</span>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="host pve-scope pbs-scope">
      <Loading state={st}>{body}</Loading>
    </div>
  );
}

export default function Overview() {
  const status = useContext(StatusCtx);
  const hosts = status.servers.filter((x) => x.kind === 'pve');
  const nas = status.servers.filter((x) => x.kind === 'tn');
  const backup = status.servers.filter((x) => x.kind === 'pbs');
  const none = status.servers.length === 0;
  return (
    <Page title="Overview" lede="How your servers are doing right now, and anything that needs you.">
      {none ? (
        <div className="empty welcome">
          <strong>Welcome to Tandem</strong>
          Add your first Proxmox or TrueNAS server to get started. It takes about a minute, and Tandem walks you through it.
          <div className="page-actions" style={{ justifyContent: 'center', marginTop: 14 }}>
            <a className="btn primary" href="#/servers/add/pve">Add a Proxmox server</a>
            <a className="btn primary" href="#/servers/add/tn">Add a TrueNAS server</a>
          </div>
        </div>
      ) : (
        <div className="hosts">
          {hosts.map((x) => (
            <div className="host-wrap" key={x.id} onClickCapture={() => status.select('pve', x.id)}>
              {x.problem ? <div className="host pve-scope"><div className="banner bad"><strong>{x.name}:</strong> {x.problem}</div></div> : <ProxmoxHost server={x} />}
            </div>
          ))}
          {backup.map((x) => (
            <div className="host-wrap" key={x.id} onClickCapture={() => status.select('pbs', x.id, true)}>
              {x.problem ? <div className="host pve-scope pbs-scope"><div className="banner bad"><strong>{x.name}:</strong> {x.problem}</div></div> : <BackupHost server={x} />}
            </div>
          ))}
          {nas.map((x) => (
            <div className="host-wrap" key={x.id} onClickCapture={() => status.select('tn', x.id)}>
              {x.problem ? <div className="host tn-scope"><div className="banner bad"><strong>{x.name}:</strong> {x.problem}</div></div> : <TrueNASHost server={x} useDocker={!!x.dockerVia} />}
            </div>
          ))}
        </div>
      )}
      {hosts.length > 0 && nas.length > 0 && <Dependencies nas={nas} />}
    </Page>
  );
}
