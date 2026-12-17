import React, { useContext, useState } from 'react';
import { StatusCtx } from '../ctx.js';
import { fleetAction, hostCronAction, pve, serverOf } from '../api.js';
import { snap, useApi } from '../scope.jsx';
import { MigrateGuest } from './transfer.jsx';
import { BrowseBackup } from './restore.jsx';
import { restoreMachine } from './restoreMachine.jsx';
import { askShell } from './servers.jsx';
import { useLive } from '../hooks.js';
import { fromProxmox } from '../smart.js';
import { SmartReport, diskReason, diskRowClass, smartVerdict } from './tn.jsx';
import { ago, bytes, cpuClock, cpuName, duration, loadWords, pct, when } from '../format.js';
import { Btn, Facts, Loading, Md, Meter, MoreBtn, Page, Search, Section, Status, Switch, Table, Tabs, useUI } from '../ui.jsx';

import { AreaChart, Ring, SERIES, StackBar } from '../charts.jsx';
import Term from '../Term.jsx';
import VmWizard from './VmWizard.jsx';
import Vnc from '../Vnc.jsx';
import CtWizard from './CtWizard.jsx';

const enc = encodeURIComponent;
const rate = (v) => `${bytes(v)}/s`;
const KIND = { qemu: 'Virtual machine', lxc: 'Container' };
const KIND_SHORT = { qemu: 'VM', lxc: 'Container' };
const OS_WORDS = { l26: 'Linux', l24: 'Linux (old 2.4 kernel)', win11: 'Windows 11 / Server 2022+', win10: 'Windows 10 / Server 2016+', win8: 'Windows 8 / Server 2012', win7: 'Windows 7', other: 'Other', solaris: 'Solaris' };

// Icon shapes are from the Lucide icon set (ISC license): "monitor" and "container".
const VmIcon = () => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="3" width="20" height="14" rx="2.2" />
    <path d="M8 21h8M12 17v4" />
  </svg>
);
const CtIcon = () => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M22 7.700c0-.600-.400-1.200-.800-1.500l-6.300-3.900a1.720 1.720 0 0 0-1.700 0l-10.300 6c-.500.200-.900.800-.900 1.400v6.600c0 .500.400 1.200.800 1.500l6.300 3.900a1.720 1.720 0 0 0 1.700 0l10.300-6c.500-.300.900-1 .900-1.500Z" />
    <path d="M10 21.900V14L2.100 9.100M10 14l11.900-6.900M14 19.800v-8.100M18 17.500V9.400" />
  </svg>
);
// One badge that says, at a glance, virtual machine or LXC container.
export function KindBadge({ type, label = true }) {
  return (
    <span className={`gkind ${type === 'qemu' ? 'vm' : 'ct'}`} title={type === 'qemu' ? 'Virtual machine: a complete computer in software' : 'LXC container: a lightweight Linux system that shares the host kernel'}>
      <span className="gkind-icon">{type === 'qemu' ? <VmIcon /> : <CtIcon />}</span>
      {label && <span>{type === 'qemu' ? 'VM' : 'LXC'}</span>}
    </span>
  );
}

/* ---------- helpers ---------- */

// Most Proxmox actions return a task id (UPID). Wait for it to finish and
// turn a failed task into an error.
// Wait for a Proxmox task to finish, on the server it was started on.
const busyGuests = new Map(); // "server/type/vmid" -> what is being done to it

export async function waitTaskWith(pve, node, upid, timeoutMs = 120000) {
  if (typeof upid !== 'string' || !upid.startsWith('UPID:')) return;
  const start = Date.now();
  for (;;) {
    const s = await pve.get(`/nodes/${node}/tasks/${enc(upid)}/status`);
    if (s.status === 'stopped') {
      if (s.exitstatus && s.exitstatus !== 'OK' && !/^WARNINGS/.test(s.exitstatus)) throw new Error(s.exitstatus);
      return;
    }
    if (Date.now() - start > timeoutMs) return; // still running; leave it to the Activity page
    await new Promise((r) => setTimeout(r, 1200));
  }
}

export function guestTone(g) {
  if (g.status === 'running') return 'good';
  if (g.status === 'paused' || g.status === 'suspended') return 'warn';
  return 'off';
}
export const guestWord = (g) => ({ running: 'Running', stopped: 'Stopped', paused: 'Paused' }[g.status] || g.status);

function useNodes() {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  return useLive(() => pve.get('/nodes'), [], 0);
}

function NodePicker({ nodes, value, onChange }) {
  if (!nodes || nodes.length < 2) return null;
  return (
    <div className="seg" role="group" aria-label="Host">
      {nodes.map((n) => (
        <button key={n.node} type="button" aria-pressed={value === n.node} onClick={() => onChange(n.node)} title={n.status === 'online' ? undefined : 'This node is switched off or cannot be reached by the rest of the cluster'}>
          {n.node}{n.status === 'online' ? '' : ' (offline)'}
        </button>
      ))}
    </div>
  );
}

function usePickedNode() {
  const nodes = useNodes();
  const [picked, setPicked] = useState(null);
  // by name, and opening on one that is switched on
  const list = [...(nodes.data || [])].sort((x, y) => String(x.node).localeCompare(String(y.node)));
  const node = picked || ((list.find((n) => n.status === 'online') || list[0] || {}).node) || null;
  return { nodes: list, node, setPicked, state: nodes };
}

function powerActions(ui, g, reload) {
  const { tn, pve, docker } = snap();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const base = `/nodes/${g.node}/${g.type}/${g.vmid}/status`;
  const name = g.name || `${KIND_SHORT[g.type]} ${g.vmid}`;
  // One action at a time per machine. A second click while Proxmox is still shutting it
  // down only produced a confusing "can't lock file" error from Proxmox.
  const key = `${serverOf('pve')}/${g.type}/${g.vmid}`;
  const go = (verb, done, body, doing) => async () => {
    if (busyGuests.has(key)) return ui.toast(`Proxmox is still ${busyGuests.get(key)} ${name}. Give it a moment.`);
    busyGuests.set(key, doing || 'working on');
    if (doing) ui.toast(`${doing[0].toUpperCase()}${doing.slice(1)} ${name}. A machine can take a few minutes to shut down.`);
    try {
      await ui.act(async () => {
        try {
          const upid = await pve.post(`${base}/${verb}`, body);
          await waitTask(g.node, upid, body && body.timeout ? (body.timeout + 90) * 1000 : undefined);
        } catch (e) {
          const m = String(e.message || e);
          if (/can't lock file/.test(m)) throw new Error(`Proxmox is still busy with an earlier action on ${name}. Wait for it to finish, then try again.`);
          if (/powerdown failed|got timeout/.test(m) && verb !== 'start') throw new Error(`${name} did not shut down within ${Math.round(((body && body.timeout) || 60) / 60)} minutes${verb === 'reboot' ? ', so it was not started again' : ''}. It may still be shutting down: look at its status, and start it yourself once it has stopped.`);
          throw e;
        }
      }, `${name} ${done}`);
    } finally {
      busyGuests.delete(key);
    }
    reload();
  };
  return {
    start: go('start', 'started'),
    // TrueNAS, Windows and the like often need more than Proxmox's default minute to power off.
    shutdown: go('shutdown', 'shut down', { timeout: 300 }, 'shutting down'),
    reboot: go('reboot', 'restarted', { timeout: 300 }, 'restarting'),
    stop: async () => {
      const ok = await ui.confirm({
        title: `Force stop ${name}?`,
        body: 'This is like pulling the power cord. Anything not saved inside it is lost. Use Shut down when you can.',
        action: 'Force stop',
        danger: true,
      });
      if (ok) await go('stop', 'force stopped')();
    },
  };
}

/* ---------- Create a container or a virtual machine ---------- */

async function createContext(ui) {
  const { tn, pve, docker } = snap();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const nodes = (await pve.get('/nodes')).filter((n) => n.status === 'online');
  if (!nodes.length) throw new Error('No Proxmox host is online.');
  const node = nodes[0].node;
  const [vmid, stores, bridges] = await Promise.all([
    pve.get('/cluster/nextid'),
    pve.get(`/nodes/${node}/storage`, { enabled: 1 }),
    pve.get(`/nodes/${node}/network`, { type: 'any_bridge' }).catch(() => []),
  ]);
  const holding = (kind) => stores.filter((x) => String(x.content || '').split(',').includes(kind) && x.active !== 0);
  const files = async (kind) => (await Promise.all(holding(kind).map((x) => pve.get(`/nodes/${node}/storage/${x.storage}/content`, { content: kind }).catch(() => [])))).flat();
  const diskOptions = (kind) => holding(kind).map((x) => [x.storage, `${x.storage}${x.avail != null ? ` (${bytes(x.avail)} free)` : ''}`]);
  const bridgeOptions = (bridges.length ? bridges : [{ iface: 'vmbr0' }]).map((b) => [b.iface, b.iface]);
  return { node, vmid, files, diskOptions, bridgeOptions };
}

const validName = (n) => /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(n);

async function createContainer(ui, done) {
  const { tn, pve, docker } = snap();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const made = await ui.custom((close) => <CtWizard close={close} />);
  if (!made) return;
  ui.toast(`Creating ${made.name}…`);
  const ok = await ui.act(() => waitTask(made.node, made.upid, 300000), `${made.name} created (ID ${made.vmid})`);
  done();
  if (ok) window.location.hash = `/pve/guest/${made.node}/lxc/${made.vmid}`;
}

async function createVm(ui, done) {
  const { tn, pve, docker } = snap();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const made = await ui.custom((close) => <VmWizard close={close} />);
  if (!made) return;
  ui.toast(`Creating ${made.name}…`);
  const ok = await ui.act(() => waitTask(made.node, made.upid, 300000), `${made.name} created (ID ${made.vmid}). Open its console to install the operating system.`);
  done();
  if (ok) window.location.hash = `/pve/guest/${made.node}/qemu/${made.vmid}`;
}

/* ---------- Guests list ---------- */

// Open the "move to another node" window for a virtual machine or container.
function migrateGuest(ui, status, g, after) {
  return ui.custom((close) => <MigrateGuest guest={g} from={status.curPve} servers={(status.servers || []).filter((x) => x.kind === 'pve')} close={close} />).then((moved) => moved && after && after());
}

export function Guests() {
  const { tn, pve, docker } = useApi();
  const status = useContext(StatusCtx);
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const [q, setQ] = useState('');
  // The Overview's "running" and "stopped" tiles jump here with that filter already chosen.
  const [filter, setFilter] = useState(() => { const f = sessionStorage.getItem('tandem-guest-filter'); sessionStorage.removeItem('tandem-guest-filter'); return ['running', 'stopped'].includes(f) ? f : 'all'; });
  const [kind, setKind] = useState('all');
  const st = useLive(() => pve.get('/cluster/resources', { type: 'vm' }), [], 6000);
  const all = (st.data || []).filter((g) => !g.template).sort((a, b) => a.vmid - b.vmid);
  const rows = all.filter(
    (g) =>
      (filter === 'all' || (filter === 'running' ? g.status === 'running' : g.status !== 'running')) &&
      (kind === 'all' || g.type === kind) &&
      (!q || `${g.name} ${g.vmid}`.toLowerCase().includes(q.toLowerCase()))
  );
  const running = all.filter((g) => g.status === 'running').length;

  // one list for the row's right-click and its "more" button
  const guestMenu = (g) => {
    const a = powerActions(ui, g, st.reload);
    return [
      { label: 'Open', onClick: () => (window.location.hash = `/pve/guest/${g.node}/${g.type}/${g.vmid}`) },
      { label: 'Move to another node', onClick: () => migrateGuest(ui, status, g, st.reload) },
      '-',
      g.status !== 'running' && { label: 'Start', onClick: a.start },
      g.status === 'running' && { label: 'Restart', onClick: a.reboot },
      g.status === 'running' && { label: 'Shut down', onClick: a.shutdown },
      g.status === 'running' && { label: 'Force stop', danger: true, onClick: a.stop },
    ];
  };
  return (
    <Page
      scope="pve"
      eyebrow="Proxmox"
      title="Virtual machines & containers"
      lede="Everything Proxmox runs for you. A virtual machine is a whole computer in software; a container is a lighter, faster box that shares the host's kernel."
      actions={<><Btn kind="primary" onClick={() => createContainer(ui, st.reload)}>New container</Btn><Btn kind="primary" onClick={() => createVm(ui, st.reload)}>New virtual machine</Btn></>}
    >
      {all.length > 0 && <GuestsSummary all={all} />}
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Filter">
          {[
            ['all', `All ${all.length}`],
            ['running', `Running ${running}`],
            ['stopped', `Stopped ${all.length - running}`],
          ].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Kind">
          {[
            ['all', 'Both kinds'],
            ['qemu', `Virtual machines ${all.filter((g) => g.type === 'qemu').length}`],
            ['lxc', `LXC containers ${all.filter((g) => g.type === 'lxc').length}`],
          ].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>
              {label}
            </button>
          ))}
        </div>
        <Search value={q} onChange={setQ} placeholder="Search by name or ID" />
      </div>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(g) => g.id}
          onRow={(g) => (window.location.hash = `/pve/guest/${g.node}/${g.type}/${g.vmid}`)}
          onContext={(g, e) => ui.menu(e, guestMenu(g))}
          empty="No virtual machines or containers match"
          cols={[
            { key: 'kind', head: 'Kind', width: 96, sort: (g) => g.type, cell: (g) => <KindBadge type={g.type} /> },
            { key: 'name', head: 'Name', cls: 'name', sort: (g) => g.name, cell: (g) => (<>{g.name || '(unnamed)'}<span className="sub">ID {g.vmid}{g.node ? ` · on ${g.node}` : ''}</span></>) },
            { key: 'status', head: 'Status', sort: (g) => guestWord(g), cell: (g) => <Status tone={guestTone(g)}>{guestWord(g)}</Status> },
            { key: 'cpu', head: 'Processor', width: 140, sort: (g) => (g.status === 'running' ? g.cpu || 0 : null), cell: (g) => (g.status === 'running' ? <Meter compact metric="cpu" value={(g.cpu || 0) * 100} text={`${((g.cpu || 0) * 100).toFixed(0)}% of ${g.maxcpu}`} /> : <span className="muted">-</span>) },
            { key: 'mem', head: 'Memory', width: 140, sort: (g) => (g.status === 'running' ? g.mem || 0 : null), cell: (g) => (g.status === 'running' ? <Meter compact metric="mem" value={pct(g.mem, g.maxmem)} text={`${bytes(g.mem)} / ${bytes(g.maxmem)}`} /> : <span className="muted num">{bytes(g.maxmem)}</span>) },
            { key: 'disk', head: 'Disk', width: 140, cls: 'hide-below-1220', hideBelow: 1220, sort: (g) => (g.type === 'lxc' && g.status === 'running' && g.maxdisk ? g.disk / g.maxdisk : null), cell: (g) => (g.type === 'lxc' && g.status === 'running' && g.maxdisk ? <Meter compact metric="disk" value={pct(g.disk, g.maxdisk)} text={`${bytes(g.disk)} / ${bytes(g.maxdisk)}`} /> : g.maxdisk ? <span className="muted num" title={g.type === 'qemu' ? 'Proxmox knows how big a virtual machine\'s disk is, but not how full it is inside.' : 'Its size. How full it is shows while it runs.'}>{bytes(g.maxdisk)}</span> : '-') },
            { key: 'up', head: 'Running for', cls: 'num hide-below-1400', hideBelow: 1400, sort: (g) => (g.status === 'running' ? g.uptime || 0 : null), cell: (g) => (g.status === 'running' ? duration(g.uptime) : '-') },
            {
              key: 'act', head: '', right: true,
              cell: (g) => (
                <div className="row-actions">
                  {g.status !== 'running' && <Btn sm kind="primary" onClick={powerActions(ui, g, st.reload).start}>Start</Btn>}
                  <MoreBtn label={`Actions for ${g.name || g.vmid}`} items={() => guestMenu(g)} />
                </div>
              ),
            },
          ]}
        />
      </Loading>
    </Page>
  );
}

function GuestsSummary({ all }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const nodes = useLive(() => pve.get('/nodes'), [], 15000);
  const running = all.filter((g) => g.status === 'running');
  const hostMem = (nodes.data || []).reduce((a, n) => a + (n.maxmem || 0), 0);
  const top = [...running].sort((a, b) => (b.mem || 0) - (a.mem || 0));
  const shown = top.slice(0, 6);
  const rest = top.slice(6).reduce((a, g) => a + (g.mem || 0), 0);
  const segments = shown.map((g, i) => ({ label: g.name || `ID ${g.vmid}`, value: g.mem || 0, color: SERIES[i] }));
  if (rest > 0) segments.push({ label: `${top.length - 6} more`, value: rest, color: 'var(--muted)' });
  const cpuTop = [...running].sort((a, b) => (b.cpu || 0) * b.maxcpu - (a.cpu || 0) * a.maxcpu).slice(0, 4);
  return (
    <div className="panel-grid">
      <div className="panel panel-split">
        <Ring label="running" value={pct(running.length, all.length)} text={`${running.length}/${all.length}`} size={118} tone="scope" />
        <div>
          <div className="panel-title">Busiest right now</div>
          <ul className="list">
            {cpuTop.map((g) => (
              <li key={g.id}>
                <span style={{ width: 120, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.name || g.vmid}</span>
                <span className="grow"><Meter compact metric="cpu" value={(g.cpu || 0) * 100} text={`${((g.cpu || 0) * 100).toFixed(0)}% of ${g.maxcpu} cores`} /></span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="panel">
        <div className="panel-title">Who is using the host's memory</div>
        <StackBar segments={segments} total={hostMem || undefined} format={bytes} freeLabel="Not used by guests" />
      </div>
    </div>
  );
}

const RANGES = [['hour', 'Hour'], ['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year']];
const RANGE_WORD = { hour: 'last hour', day: 'last day', week: 'last week', month: 'last month', year: 'last year' };

function GuestCharts({ base, isVm }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const [tf, setTf] = useState('hour');
  const [cf, setCf] = useState('AVERAGE');
  const st = useLive(() => pve.get(`${base}/rrddata`, { timeframe: tf, cf }), [base, tf, cf], tf === 'hour' ? 30000 : 120000);
  const d = st.data || [];
  const t = d.map((x) => x.time * 1000);
  const w = RANGE_WORD[tf];
  const pctf = (v) => `${v.toFixed(v < 10 ? 2 : 0)}%`;
  const has = (k) => d.some((x) => x[k] != null);
  const maxmem = d.length ? Math.max(...d.map((x) => x.maxmem || 0)) || undefined : undefined;
  return (
    <>
      <div className="toolbar" style={{ marginTop: 4 }}>
        <div className="seg" role="group" aria-label="Time range">
          {RANGES.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={tf === id} onClick={() => setTf(id)}>{label}</button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Average or maximum" title="Each point on a longer graph stands for many measurements. Average smooths them; Maximum shows the peaks.">
          <button type="button" aria-pressed={cf === 'AVERAGE'} onClick={() => setCf('AVERAGE')}>Average</button>
          <button type="button" aria-pressed={cf === 'MAX'} onClick={() => setCf('MAX')}>Maximum</button>
        </div>
      </div>
      <div className="panel-grid two">
        <div className="panel"><AreaChart title={`Processor, ${w}`} times={t} max={100} format={pctf} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: d.map((x) => (x.cpu != null ? x.cpu * 100 : null)) }]} /></div>
        <div className="panel"><AreaChart title={`Memory, ${w}`} times={t} max={maxmem} format={bytes} series={[{ name: 'Used', color: 'var(--m-mem)', values: d.map((x) => x.mem) }, ...(isVm && has('memhost') ? [{ name: 'Taken from the host', color: 'var(--series-4)', values: d.map((x) => x.memhost) }] : [])]} /></div>
        <div className="panel"><AreaChart title={`Network, ${w}`} times={t} format={rate} series={[{ name: 'In', color: 'var(--m-net-in)', values: d.map((x) => x.netin) }, { name: 'Out', color: 'var(--m-net-out)', values: d.map((x) => x.netout) }]} /></div>
        <div className="panel"><AreaChart title={`Disk activity, ${w}`} times={t} format={rate} series={[{ name: 'Read', color: 'var(--m-io-r)', values: d.map((x) => x.diskread) }, { name: 'Write', color: 'var(--m-io-w)', values: d.map((x) => x.diskwrite) }]} /></div>
      </div>
      {(has('pressurecpusome') || has('pressureiosome') || has('pressurememorysome')) && (
        <Section title="Waiting time (pressure)" hint="Proxmox reports these already as percentages. How much of the time this machine had work ready but was held up waiting for processor, disk or memory. Near zero is healthy. 'Some' means part of it was waiting; 'All' means everything in it was stalled.">
          <div className="panel-grid">
            {[['cpu', 'Waiting for processor'], ['io', 'Waiting for disk'], ['memory', 'Waiting for memory']].map(([k, title]) => (
              <div className="panel" key={k}>
                <AreaChart title={`${title}, ${w}`} times={t} format={pctf} height={90} series={[{ name: 'Some', color: 'var(--warn)', values: d.map((x) => (x[`pressure${k}some`] != null ? x[`pressure${k}some`] : null)) }, ...(has(`pressure${k}full`) ? [{ name: 'All', color: 'var(--bad)', values: d.map((x) => (x[`pressure${k}full`] != null ? x[`pressure${k}full`] : null)) }] : [])]} />
              </div>
            ))}
          </div>
        </Section>
      )}
    </>
  );
}

/* ---------- Guest detail ---------- */

export function Guest({ node, kind, vmid }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const [tab, setTab] = useState('summary');
  const status = useContext(StatusCtx);
  const consoleUrl = `${status.proxmox.url}/?console=${kind === 'qemu' ? 'kvm' : 'lxc'}&novnc=1&vmid=${vmid}&node=${node}${kind === 'qemu' ? '' : '&xtermjs=1'}`;
  const base = `/nodes/${node}/${kind}/${vmid}`;
  const st = useLive(async () => {
    const [cur, cfg] = await Promise.all([pve.get(`${base}/status/current`), pve.get(`${base}/config`)]);
    return { cur, cfg };
  }, [base], 5000);
  const cur = st.data && st.data.cur;
  const cfg = st.data && st.data.cfg;
  const g = cur ? { ...cur, node, type: kind, vmid, name: cur.name || (cfg && (cfg.name || cfg.hostname)) } : null;
  const name = g ? g.name || `${KIND_SHORT[kind]} ${vmid}` : `${KIND_SHORT[kind]} ${vmid}`;
  const a = g ? powerActions(ui, g, st.reload) : null;

  const remove = async () => {
    const ok = await ui.confirm({
      title: `Delete ${name}?`,
      body: `This permanently deletes the ${KIND[kind].toLowerCase()} and every disk attached to it. Backups of it are kept.`,
      checks: [
        { name: 'purge', value: true, label: 'Remove it from backup jobs and other schedules', help: 'Takes it out of scheduled backup jobs, replication and high-availability settings, so they do not fail looking for it later.' },
        { name: 'unreferenced', value: false, label: 'Also delete leftover disks that belong to it', help: `Looks on every storage for disks made for ID ${vmid} that are no longer attached (detached or unused ones), and deletes those too.` },
      ],
      warning: 'There is no undo. If you are not sure, take a backup first.',
      typed: String(vmid),
      action: 'Delete forever',
      danger: true,
    });
    if (!ok) return;
    const done = await ui.act(async () => {
      const upid = await pve.del(base, { purge: ok.purge ? 1 : 0, 'destroy-unreferenced-disks': ok.unreferenced ? 1 : 0 });
      await waitTask(node, upid);
    }, `${name} deleted`);
    if (done) window.location.hash = '/pve/guests';
  };

  return (
    <Page
      scope="pve"
      crumb={<a href="#/pve/guests">Virtual machines & containers</a>}
      eyebrow={<span className="eyebrow-kind"><KindBadge type={kind} label={false} /> {kind === 'qemu' ? 'Virtual machine' : 'LXC container'} · ID {vmid}</span>}
      title={name}
      actions={
        g &&
        (g.status === 'running' ? (
          <>
            <Btn onClick={() => migrateGuest(ui, status, { node, type: kind, vmid, name, status: g.status }, () => (window.location.hash = '/pve/guests'))}>Move</Btn>
            {status.shell && <Btn kind="primary" onClick={() => ui.view({ title: `${kind === 'lxc' ? 'Shell' : 'Serial console'}: ${name}`, content: <><Term params={{ target: 'pve', kind, node, vmid }} />{kind === 'qemu' && <p className="muted small" style={{ marginTop: 8 }}>A virtual machine only answers here if it has a serial port set up. For its normal screen use "Screen in Proxmox".</p>}</> })}>{kind === 'lxc' ? 'Shell' : 'Serial console'}</Btn>}
            {status.shell ? (
              kind === 'qemu' ? <Btn kind="primary" onClick={() => ui.view({ title: `Screen: ${name}`, content: <Vnc node={node} kind="qemu" vmid={vmid} /> })}>Screen</Btn> : null
            ) : (
              <a className="btn" href={consoleUrl} target="_blank" rel="noreferrer noopener" title={`Opens this machine's screen in Proxmox's own page. It only works if this browser is already logged in to Proxmox at ${status.proxmox.url}; otherwise Proxmox shows "Error 401: No ticket".`}>Screen in Proxmox</a>
            )}
            <Btn onClick={a.reboot}>Restart</Btn>
            <Btn onClick={a.shutdown}>Shut down</Btn>
            <Btn kind="danger" onClick={a.stop}>Force stop</Btn>
          </>
        ) : (
          <>
            <Btn kind="primary" onClick={a.start}>Start</Btn>
            <Btn onClick={() => migrateGuest(ui, status, { node, type: kind, vmid, name, status: g.status }, () => (window.location.hash = '/pve/guests'))}>Move</Btn>
            <Btn kind="danger" onClick={remove}>Delete</Btn>
          </>
        ))
      }
    >
      <Loading state={st}>
        {g && (
          <>
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                ['summary', 'Summary'],
                ['snapshots', 'Snapshots'],
                ['backups', 'Backups'],
                ['settings', kind === 'qemu' ? 'Hardware' : 'Resources'],
                ['network', 'Network'],
                ['options', 'Options'],
              ]}
            />
            {tab === 'summary' && <GuestSummary g={g} cfg={cfg} base={base} reload={st.reload} />}
            {tab === 'snapshots' && <GuestSnapshots g={g} base={base} />}
            {tab === 'backups' && <GuestBackups g={g} />}
            {tab === 'settings' && <GuestSettings g={g} cfg={cfg} base={base} reload={st.reload} />}
            {tab === 'network' && <GuestNetwork g={g} cfg={cfg} base={base} reload={st.reload} />}
            {tab === 'options' && <GuestOptions g={g} cfg={cfg} base={base} reload={st.reload} />}
          </>
        )}
      </Loading>
    </Page>
  );
}

function GuestSummary({ g, cfg, base, reload }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const running = g.status === 'running';
  const editNotes = async () => {
    const v = await ui.ask({
      title: `Notes for ${g.name || g.vmid}`,
      body: 'Anything worth remembering about this machine: what it is for, where its web page is, logins to look up. Markdown works: # headings, - lists, **bold**, and links.',
      fields: [{ name: 'notes', label: 'Notes', type: 'textarea', value: cfg.description || '', placeholder: '# What this is\n\n- Web page: http://192.168.1.50:8096\n- Set up on 2026-12-08' }],
    });
    if (!v) return;
    await ui.act(() => pve.put(`${base}/config`, v.notes.trim() ? { description: v.notes } : { delete: 'description' }), 'Notes saved');
    reload && reload();
  };
  // Addresses: containers report theirs directly; virtual machines only through the guest agent.
  const ips = useLive(async () => {
    if (!running) return [];
    if (g.type === 'lxc') {
      const l = await pve.get(`${base}/interfaces`).catch(() => []);
      return l.filter((i) => i.name !== 'lo').map((i) => String(i.inet || '').split('/')[0]).filter(Boolean);
    }
    const r = await pve.get(`${base}/agent/network-get-interfaces`).catch(() => null);
    if (!r || !r.result) return null;
    return r.result.filter((i) => i.name !== 'lo').flatMap((i) => (i['ip-addresses'] || []).filter((a) => a['ip-address-type'] === 'ipv4').map((a) => a['ip-address']));
  }, [base, running], 30000);
  const facts = [
    ['Processor cores', cfg.cores || g.cpus],
    ['Memory', bytes(g.maxmem)],
    g.type === 'lxc' ? ['Swap', cfg.swap != null ? `${cfg.swap} MB` : null] : null,
    ['Disk size', g.maxdisk ? bytes(g.maxdisk) : null],
    ['Starts with the host', Number(cfg.onboot) ? 'Yes' : 'No'],
    ['Runs', OS_WORDS[cfg.ostype] || cfg.ostype],
    ['Host', g.node],
    ['Addresses', !running ? null : ips.data === null ? 'Unknown (guest agent not running)' : ips.data && ips.data.length ? ips.data.join(', ') : null],
    ['Tags', cfg.tags ? String(cfg.tags).replace(/;/g, ', ') : null],
  ].filter((x) => x && x[1] != null && x[1] !== '');
  return (
    <>
      <div className={`panel guest-top ${running ? '' : 'stopped'}`} style={{ marginBottom: 16 }}>
        <div className="guest-state">
          <KindBadge type={g.type} />
          <Status tone={guestTone(g)}>{guestWord(g)}</Status>
          <div className="muted small">{running ? `for ${duration(g.uptime)}` : 'Not using any processor or memory'}</div>
        </div>
        {running && (
          <div className="rings" style={{ padding: 0, gap: 14 }}>
            <Ring label="Processor" value={(g.cpu || 0) * 100} sub={`${g.cpus} cores`} size={112} />
            <Ring label="Memory" value={pct(g.mem, g.maxmem)} sub={`${bytes(g.mem)} / ${bytes(g.maxmem)}`} size={112} />
            {g.type === 'lxc' && g.maxdisk ? <Ring label="Disk" value={pct(g.disk, g.maxdisk)} sub={`${bytes(g.disk)} / ${bytes(g.maxdisk)}`} size={112} /> : null}
          </div>
        )}
        <dl className="guest-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="section-head" style={{ marginBottom: 6 }}>
          <div className="panel-title" style={{ margin: 0 }}>Notes</div>
          <Btn sm onClick={editNotes}>{cfg.description ? 'Edit' : 'Add notes'}</Btn>
        </div>
        {cfg.description ? <Md text={cfg.description} /> : <p className="muted small">No notes yet. Write down what this machine is for and how to reach it.</p>}
      </div>
      <GuestCharts base={base} isVm={g.type === 'qemu'} />
    </>
  );
}

function GuestSnapshots({ g, base }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const st = useLive(() => pve.get(`${base}/snapshot`), [base], 10000);
  const rows = (st.data || []).filter((s) => s.name !== 'current').sort((a, b) => (b.snaptime || 0) - (a.snaptime || 0));
  const name = g.name || g.vmid;

  const create = async () => {
    const fields = [
      { name: 'snapname', label: 'Snapshot name', required: true, value: `before-change-${new Date().toISOString().slice(0, 10)}`, help: 'Letters, numbers, dashes and underscores. Must start with a letter.' },
      { name: 'description', label: 'Note (optional)', placeholder: 'Why you took it' },
    ];
    if (g.type === 'qemu' && g.status === 'running') fields.push({ name: 'vmstate', type: 'checkbox', label: 'Include memory', help: 'Also saves what is running right now, so a rollback resumes exactly here. Slower and larger.' });
    const v = await ui.ask({ title: `Take a snapshot of ${name}`, body: 'A snapshot is a save point. You can roll back to it later if a change goes wrong.', fields, action: 'Take snapshot' });
    if (!v) return;
    const body = { snapname: v.snapname.trim() };
    if (v.description) body.description = v.description;
    if (v.vmstate) body.vmstate = 1;
    await ui.act(async () => waitTask(g.node, await pve.post(`${base}/snapshot`, body)), 'Snapshot taken');
    st.reload();
  };
  const rollback = async (s) => {
    const ok = await ui.confirm({
      title: `Roll back to "${s.name}"?`,
      body: `${name} goes back to exactly how it was on ${when(s.snaptime)}.`,
      warning: 'Everything changed inside it since then is lost.',
      action: 'Roll back',
      danger: true,
    });
    if (!ok) return;
    await ui.act(async () => waitTask(g.node, await pve.post(`${base}/snapshot/${enc(s.name)}/rollback`)), `Rolled back to ${s.name}`);
    st.reload();
  };
  const remove = async (s) => {
    const ok = await ui.confirm({ title: `Delete snapshot "${s.name}"?`, body: 'Only the save point is removed. The machine itself is not touched.', action: 'Delete snapshot', danger: true });
    if (!ok) return;
    await ui.act(async () => waitTask(g.node, await pve.del(`${base}/snapshot/${enc(s.name)}`)), 'Snapshot deleted');
    st.reload();
  };

  return (
    <Section title="Snapshots" hint="Save points stored next to the disk. Fast to take and to roll back, but they are not backups: if the storage dies, they go with it." actions={<Btn kind="primary" onClick={create}>Take snapshot</Btn>}>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(s) => s.name}
          empty="No snapshots yet"
          emptyHint="Take one before you change something risky."
          cols={[
            { key: 'name', head: 'Name', cls: 'name', cell: (s) => (<>{s.name}{s.description && <span className="sub">{s.description}</span>}</>) },
            { key: 'time', head: 'Taken', sort: (s) => s.snaptime, cell: (s) => when(s.snaptime) },
            { key: 'ram', head: 'Memory', cell: (s) => (s.vmstate ? 'Included' : '-') },
            { key: 'act', head: '', right: true, cell: (s) => (<div className="row-actions"><Btn sm onClick={() => rollback(s)}>Roll back</Btn><Btn sm kind="danger" onClick={() => remove(s)}>Delete</Btn></div>) },
          ]}
        />
      </Loading>
    </Section>
  );
}

async function backupStores(pve, node) {
  const res = await pve.get('/cluster/resources', { type: 'storage' });
  return res.filter((s) => s.node === node && String(s.content || '').split(',').includes('backup') && s.status === 'available');
}

function GuestBackups({ g }) {
  const { tn, pve, docker, pveId } = useApi();
  const fileStatus = useContext(StatusCtx);
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const [where, setWhere] = useState('all');
  const st = useLive(async () => {
    const stores = await backupStores(pve, g.node);
    const failed = [];
    const lists = await Promise.all(
      stores.map((s) => pve.get(`/nodes/${g.node}/storage/${s.storage}/content`, { content: 'backup', vmid: g.vmid }).then((l) => l.map((x) => ({ ...x, storage: s.storage })), (e) => { failed.push(`${s.storage}: ${e.message}`); return []; }))
    );
    const backups = lists.flat().sort((a, b) => (b.ctime || 0) - (a.ctime || 0));
    // Proxmox quietly hides backups from an API token that lacks VM.Backup on the guest plus
    // Datastore.AllocateSpace on the storage (PVE::Storage::check_volume_access), so an empty
    // list is not always the truth.
    let hidden = false;
    if (!backups.length && stores.length) {
      const perms = await pve.get('/access/permissions', { path: `/vms/${g.vmid}` }).catch(() => null);
      const mine = perms && perms[`/vms/${g.vmid}`];
      hidden = !!perms && !(mine && mine['VM.Backup']);
    }
    return { stores, backups, failed, hidden };
  }, [g.node, g.vmid], 20000);
  const name = g.name || g.vmid;

  const backup = async () => {
    const stores = (st.data && st.data.stores) || [];
    if (!stores.length) return ui.toast('No storage on this host accepts backups. Add one in Proxmox first.', 'bad');
    const v = await ui.ask({
      title: `Back up ${name} now`,
      body: 'Makes a full copy you can restore from, stored away from the machine itself.',
      fields: [
        { name: 'storage', label: 'Save the backup to', type: 'select', value: stores[0].storage, options: stores.map((s) => [s.storage, `${s.storage} (${bytes(s.maxdisk - s.disk)} free)`]) },
        { name: 'mode', label: 'How', type: 'select', value: 'snapshot', options: [['snapshot', 'Keep it running (recommended)'], ['suspend', 'Pause briefly for a more consistent copy'], ['stop', 'Shut it down, back up, start again (most consistent)']] },
      ],
      action: 'Start backup',
    });
    if (!v) return;
    await ui.act(() => pve.post(`/nodes/${g.node}/vzdump`, { vmid: String(g.vmid), storage: v.storage, mode: v.mode, compress: 'zstd' }), 'Backup started. Follow it under Activity.');
  };

  const volPath = (b) => `/nodes/${g.node}/storage/${b.storage}/content/${enc(b.volid)}`;
  // Single files can be taken out of a backup that lives on a Proxmox Backup Server.
  const canBrowse = (b) => String(b.format || '').startsWith('pbs-');
  const browse = (b) => ui.view({ title: `Files in the backup of ${when(b.ctime)}`, content: <BrowseBackup pve={pve} server={pveId} node={g.node} storage={b.storage} volid={b.volid} isVm={b.format === 'pbs-vm'} canDownload={!fileStatus || fileStatus.fileTransfer !== false} /> });
  const editNote = async (b) => {
    const v = await ui.ask({ title: 'Note on this backup', body: `Backup of ${name} taken ${when(b.ctime)}.`, fields: [{ name: 'notes', label: 'Note', type: 'textarea', rows: 4, value: b.notes || '', placeholder: 'Before the big upgrade' }], action: 'Save note' });
    if (!v) return;
    await ui.act(() => pve.put(volPath(b), { notes: v.notes }), 'Note saved');
    st.reload();
  };
  const toggleProtect = async (b) => {
    await ui.act(() => pve.put(volPath(b), { protected: b.protected ? 0 : 1 }), b.protected ? 'Protection removed' : 'Protected: this backup cannot be removed or pruned');
    st.reload();
  };
  const showConfig = async (b) => {
    let text = null;
    if (!(await ui.act(async () => { text = await pve.get(`/nodes/${g.node}/vzdump/extractconfig`, { volume: b.volid }); }))) return;
    ui.view({ title: `Settings stored in the backup of ${when(b.ctime)}`, content: <><p className="muted small">This is how {name} was configured when the backup was taken. Restoring brings these settings back along with the disks.</p><pre className="log">{String(text || '').trim()}</pre></> });
  };
  const removeBackup = async (b) => {
    if (b.protected) return ui.toast('This backup is protected. Remove the protection first.', 'bad');
    const ok = await ui.confirm({ title: 'Remove this backup?', body: `The backup of ${name} taken ${when(b.ctime)} on ${b.storage} (${bytes(b.size)}) will be deleted.`, warning: 'There is no undo. The other backups of this machine are not affected.', action: 'Remove backup', danger: true });
    if (!ok) return;
    await ui.act(async () => waitTask(g.node, await pve.del(volPath(b)), 120000), 'Backup removed');
    st.reload();
  };
  const restore = async (b) => {
    let nextid = '';
    let stores = [];
    let ctStore = '';
    try {
      const [n, all] = await Promise.all([pve.get('/cluster/nextid'), pve.get(`/nodes/${g.node}/storage`, { enabled: 1 })]);
      nextid = String(n);
      const need = g.type === 'lxc' ? 'rootdir' : 'images';
      stores = all.filter((x) => String(x.content || '').split(',').includes(need) && x.active !== 0);
      if (g.type === 'lxc') {
        const cfg = await pve.get(`/nodes/${g.node}/lxc/${g.vmid}/config`).catch(() => ({}));
        const cur = String(cfg.rootfs || '').split(':')[0];
        ctStore = stores.some((x) => x.storage === cur) ? cur : (stores[0] && stores[0].storage) || '';
      }
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const kind = g.type === 'lxc' ? 'container' : 'virtual machine';
    const v = await ui.ask({
      title: `Restore the backup of ${when(b.ctime)}`,
      body: `Brings ${name} back exactly as it was when this backup was taken: its disks and its settings.`,
      fields: [
        { name: 'how', label: 'Restore it as', type: 'select', value: 'new', options: [['new', `A new ${kind}, next to the existing one (safe)`], ['replace', `Replace ${name} (its current disks are destroyed)`]] },
        { name: 'vmid', label: 'ID for the new one', type: 'number', min: 100, value: nextid, required: true, show: (f) => f.how === 'new', help: 'The next free ID is filled in. It gets new network addresses (MAC) so it does not clash with the original.' },
        { name: 'storage', label: 'Put its disks on', type: 'select', value: g.type === 'lxc' ? ctStore : '', options: [...(g.type === 'lxc' ? [] : [['', 'The same storage as when it was backed up']]), ...stores.map((x) => [x.storage, `${x.storage}${x.avail != null ? ` (${bytes(x.avail)} free)` : ''}`])] },
        { name: 'start', type: 'checkbox', label: 'Start it when the restore is finished', value: false, help: (f) => (f.how === 'new' ? 'Leave this off if the original is still running: two copies of the same machine on one network usually conflict.' : undefined) },
      ],
      action: 'Continue',
    });
    if (!v) return;
    const replace = v.how === 'replace';
    if (replace) {
      if (g.status === 'running') return ui.toast(`${name} is running. Shut it down first, then restore over it.`, 'bad');
      const ok = await ui.confirm({ title: `Replace ${name} with this backup?`, body: `Everything in ${name} as it is now is destroyed and replaced by the backup of ${when(b.ctime)}.`, warning: 'Anything changed since that backup is lost. There is no undo.', typed: String(name), action: 'Replace it', danger: true });
      if (!ok) return;
    } else if (!(Number(v.vmid) >= 100)) {
      return ui.toast('The ID must be a whole number, 100 or higher.', 'bad');
    }
    const body = g.type === 'lxc' ? { vmid: replace ? g.vmid : Number(v.vmid), ostemplate: b.volid, restore: 1 } : { vmid: replace ? g.vmid : Number(v.vmid), archive: b.volid };
    if (replace) body.force = 1;
    else body.unique = 1;
    if (v.storage) body.storage = v.storage;
    if (v.start) body.start = 1;
    await ui.act(() => pve.post(`/nodes/${g.node}/${g.type}`, body), replace ? `Restoring over ${name}. Follow it under Activity.` : `Restoring as ID ${body.vmid}. Follow it under Activity; it appears in the list when done.`);
  };

  return (
    <Section title="Backups" hint="Full copies kept on backup storage. Restore one as a new machine, or over the existing one." actions={<Btn kind="primary" onClick={backup}>Back up now</Btn>}>
      <Loading state={st}>
        {st.data && st.data.stores.length > 1 && (
          <div className="seg" role="group" aria-label="Backup storage" style={{ marginBottom: 12 }}>
            <button type="button" aria-pressed={where === 'all'} onClick={() => setWhere('all')}>All storages <span className="count">{st.data.backups.length}</span></button>
            {st.data.stores.map((x) => (
              <button key={x.storage} type="button" aria-pressed={where === x.storage} onClick={() => setWhere(x.storage)}>
                {x.storage} <span className="count">{st.data.backups.filter((bk) => bk.storage === x.storage).length}</span>
              </button>
            ))}
          </div>
        )}
        {st.data && st.data.failed.length > 0 && <div className="banner" style={{ marginBottom: 12 }}><span><strong>Some backup storage could not be read.</strong> {st.data.failed.join('; ')}</span></div>}
        {st.data && st.data.hidden && (
          <div className="banner" style={{ marginBottom: 12 }}>
            <span><strong>Backups may exist that Tandem is not allowed to see.</strong> Proxmox only lists a backup for an API token that holds VM.Backup on the machine and Datastore.AllocateSpace on the backup storage (or Datastore.Allocate on the storage). The token Tandem uses does not, and Proxmox answers with an empty list instead of an error. A root-level token sees them.</span>
          </div>
        )}
        <Table
          rows={st.data && st.data.backups.filter((bk) => where === 'all' || bk.storage === where)}
          rowKey={(b) => b.volid}
          onContext={(b, e) => ui.menu(e, [
            { label: 'Restore', onClick: () => restore(b) },
            canBrowse(b) && { label: 'Get files back from it', onClick: () => browse(b) },
            { label: 'Edit note', onClick: () => editNote(b) },
            { label: b.protected ? 'Remove protection' : 'Protect from removal', onClick: () => toggleProtect(b) },
            { label: 'Show its settings', onClick: () => showConfig(b) },
            '-',
            { label: 'Remove backup', danger: true, disabled: !!b.protected, onClick: () => removeBackup(b) },
          ])}
          empty={where === 'all' ? 'No backups of this one yet' : `No backups of this one on ${where}`}
          cols={[
            { key: 'ctime', head: 'Taken', cls: 'name', sort: (b) => b.ctime, cell: (b) => (<>{when(b.ctime)}{b.protected ? <span className="tag" style={{ marginLeft: 8 }} title="Protected: cannot be removed or pruned">Protected</span> : null}<span className="sub">{ago(b.ctime)}</span></>) },
            { key: 'storage', head: 'Stored on' },
            { key: 'size', head: 'Size', cls: 'num', right: true, sort: (b) => b.size, cell: (b) => bytes(b.size) },
            { key: 'notes', head: 'Note', sort: (b) => b.notes, cell: (b) => b.notes || <span className="muted">-</span> },
            { key: 'ver', head: 'Verified', cell: (b) => (b.verification ? <Status tone={b.verification.state === 'ok' ? 'good' : 'bad'}>{b.verification.state === 'ok' ? 'Passed' : 'Failed'}</Status> : <span className="muted">-</span>) },
            {
              key: 'act', head: '', right: true,
              cell: (b) => (
                <div className="row-actions">
                  <Btn sm onClick={() => restore(b)}>Restore</Btn>
                  {canBrowse(b) && <Btn sm onClick={() => browse(b)} title="Look inside this backup and download single files or folders, without restoring the whole machine">Get files</Btn>}
                  <Btn sm onClick={(e) => ui.menu(e, [
                    { label: 'Edit note', onClick: () => editNote(b) },
                    { label: b.protected ? 'Remove protection' : 'Protect from removal', onClick: () => toggleProtect(b) },
                    { label: 'Show its settings', onClick: () => showConfig(b) },
                    '-',
                    { label: 'Remove backup', danger: true, disabled: !!b.protected, onClick: () => removeBackup(b) },
                  ])}>More</Btn>
                </div>
              ),
            },
          ]}
        />
      </Loading>
    </Section>
  );
}

// "local-lvm:vm-101-disk-0,iothread=1,size=16G" -> { storage, volume, size, opts }
function parseDisk(slot, value) {
  const [vol, ...rest] = String(value).split(',');
  const opts = Object.fromEntries(rest.map((kv) => { const k = kv.indexOf('='); return k < 0 ? [kv, true] : [kv.slice(0, k), kv.slice(k + 1)]; }));
  const c = vol.indexOf(':');
  const kind = /^(rootfs)$/.test(slot) ? 'System disk' : /^mp\d+$/.test(slot) ? 'Extra storage' : /^efidisk/.test(slot) ? 'Firmware settings' : /^tpmstate/.test(slot) ? 'Security chip (TPM)' : /^unused/.test(slot) ? 'Detached disk' : 'Disk';
  return { slot, storage: c > 0 ? vol.slice(0, c) : '', volume: c > 0 ? vol.slice(c + 1) : vol, size: opts.size || '', mp: opts.mp || '', kind, cdrom: opts.media === 'cdrom', passthrough: c < 0 || vol.startsWith('/') };
}

const CPU_TYPES = [['x86-64-v2-AES', 'x86-64-v2-AES (safe default)'], ['host', 'host (fastest, same as the real processor)'], ['x86-64-v3', 'x86-64-v3'], ['x86-64-v4', 'x86-64-v4'], ['max', 'max'], ['kvm64', 'kvm64 (oldest, most compatible)'], ['qemu64', 'qemu64']];
const VGA_TYPES = [['', 'Default'], ['std', 'Standard VGA'], ['virtio', 'VirtIO-GPU'], ['qxl', 'SPICE (qxl)'], ['vmware', 'VMware compatible'], ['serial0', 'Serial terminal'], ['none', 'None']];
const SCSI_TYPES = [['virtio-scsi-single', 'VirtIO SCSI single (recommended)'], ['virtio-scsi-pci', 'VirtIO SCSI'], ['lsi', 'LSI 53C895A'], ['megasas', 'MegaRAID SAS'], ['pvscsi', 'VMware PVSCSI']];
const NIC_MODELS = [['virtio', 'VirtIO (fastest)'], ['e1000', 'Intel E1000 (works without drivers)'], ['e1000e', 'Intel E1000E'], ['rtl8139', 'Realtek RTL8139'], ['vmxnet3', 'VMware vmxnet3']];
const wordOf = (list, v) => (list.find(([id]) => id === (v || '')) || [null, v || 'Default'])[1];

// "virtio=BC:24:11:D6:51:61,bridge=vmbr0,firewall=1,tag=10" (VM) or
// "name=eth0,bridge=vmbr0,hwaddr=..,ip=dhcp,gw=..,tag=10" (container)
function parseNet(value, isCt) {
  const o = kv(value);
  if (isCt) return { ...o, mac: o.hwaddr };
  const model = NIC_MODELS.map(([id]) => id).find((m) => o[m] != null) || Object.keys(o)[0];
  return { ...o, model, mac: o[model] };
}

// Network cards of a VM or container: list, add, edit, remove. Used by the
// Hardware / Resources tab and by the Network tab.
function netTools(ui, g, cfg, base, reload, pve) {
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const isCt = g.type === 'lxc';
  const name = g.name || g.vmid;
  const nets = Object.entries(cfg).filter(([k]) => /^net\d+$/.test(k)).map(([k, v]) => ({ slot: k, ...parseNet(v, isCt) }));
  const put = async (body, msg) => {
    const ok = await ui.act(() => pve.put(`${base}/config`, body), msg);
    reload();
    return ok;
  };
  const ip4 = (x) => /^(\d{1,3}\.){3}\d{1,3}$/.test(x);
  const editNet = async (n) => {
    let cx;
    try {
      cx = await createContext(ui);
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    let slot = n ? n.slot : null;
    for (let k = 0; k < 10 && !slot; k++) if (cfg[`net${k}`] == null) slot = `net${k}`;
    if (!slot) return ui.toast('No free network slot.', 'bad');
    const fields = [];
    if (isCt) fields.push({ name: 'name', label: 'Name inside the container', required: true, value: (n && n.name) || `eth${slot.slice(3)}` });
    fields.push({ name: 'bridge', label: 'Connect it to', type: 'select', value: (n && n.bridge) || cx.bridgeOptions[0][0], options: cx.bridgeOptions, help: 'The Proxmox network bridge. vmbr0 is normally your home network.' });
    if (!isCt) fields.push({ name: 'model', label: 'Card type', type: 'select', value: (n && n.model) || 'virtio', options: NIC_MODELS });
    fields.push({ name: 'mac', label: 'Hardware (MAC) address', value: (n && n.mac) || '', placeholder: 'Automatic', help: 'Leave empty to let Proxmox pick one. Keep the existing one if your router gives this machine a reserved address.' });
    if (isCt) {
      const static4 = n && n.ip && n.ip !== 'dhcp' && n.ip !== 'manual';
      const static6 = n && n.ip6 && !['dhcp', 'auto', 'manual'].includes(n.ip6);
      fields.push(
        { name: 'mode', label: 'IPv4 address', type: 'select', value: static4 ? 'static' : n && !n.ip ? 'none' : 'dhcp', options: [['dhcp', 'Automatic (DHCP, from your router)'], ['static', 'Fixed address (fill in below)'], ['none', 'No IPv4 address']] },
        { name: 'ip', label: 'Fixed IPv4 address with prefix', value: static4 ? n.ip : '', placeholder: '192.168.1.50/24', help: '/24 is the usual home network size.' },
        { name: 'gw', label: 'IPv4 gateway (your router)', value: (n && n.gw) || '', placeholder: '192.168.1.1' },
        { name: 'mode6', label: 'IPv6 address', type: 'select', value: static6 ? 'static' : n && n.ip6 === 'dhcp' ? 'dhcp' : n && n.ip6 === 'auto' ? 'auto' : 'none', options: [['none', 'None'], ['auto', 'Automatic (SLAAC)'], ['dhcp', 'Automatic (DHCPv6)'], ['static', 'Fixed address (fill in below)']] },
        { name: 'ip6', label: 'Fixed IPv6 address with prefix', value: static6 ? n.ip6 : '', placeholder: '2001:db8::50/64' },
        { name: 'gw6', label: 'IPv6 gateway', value: (n && n.gw6) || '' }
      );
    }
    fields.push(
      { name: 'tag', label: 'VLAN tag (optional)', type: 'number', min: 1, value: (n && n.tag) || '', placeholder: 'No VLAN' },
      { name: 'mtu', label: 'MTU (optional)', type: 'number', min: 64, value: (n && n.mtu) || '', placeholder: 'Same as the bridge' },
      { name: 'rate', label: 'Speed limit in MB/s (optional)', type: 'number', min: 0, value: (n && n.rate) || '', placeholder: 'Unlimited' },
      { name: 'firewall', type: 'checkbox', label: 'Use the Proxmox firewall on this card', value: n ? n.firewall === '1' : false },
      { name: 'down', type: 'checkbox', label: 'Disconnected (as if the cable were unplugged)', value: n ? n.link_down === '1' : false }
    );
    const v = await ui.ask({ title: n ? `Network card ${n.slot} of ${name}` : `Add a network card to ${name}`, body: isCt ? 'Changes apply straight away, so the container may briefly drop off the network.' : 'Changes apply straight away to a running machine.', fields, action: n ? 'Save' : 'Add card' });
    if (!v) return;
    const mac = v.mac.trim().toUpperCase();
    if (mac && !/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) return ui.toast('A hardware address looks like BC:24:11:AA:BB:CC.', 'bad');
    const parts = [];
    if (isCt) {
      if (!/^[a-zA-Z][\w-]{0,14}$/.test(v.name.trim())) return ui.toast('The name should be short, like eth0.', 'bad');
      parts.push(`name=${v.name.trim()}`, `bridge=${v.bridge}`);
      if (mac) parts.push(`hwaddr=${mac}`);
      if (v.mode === 'static') {
        if (!/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(v.ip.trim())) return ui.toast('A fixed IPv4 address needs the form 192.168.1.50/24.', 'bad');
        parts.push(`ip=${v.ip.trim()}`);
        if (v.gw.trim()) {
          if (!ip4(v.gw.trim())) return ui.toast('The IPv4 gateway is not a valid address.', 'bad');
          parts.push(`gw=${v.gw.trim()}`);
        }
      } else if (v.mode === 'dhcp') parts.push('ip=dhcp');
      if (v.mode6 === 'static') {
        if (!/^[0-9a-fA-F:]+\/\d{1,3}$/.test(v.ip6.trim())) return ui.toast('A fixed IPv6 address needs the form 2001:db8::50/64.', 'bad');
        parts.push(`ip6=${v.ip6.trim()}`);
        if (v.gw6.trim()) parts.push(`gw6=${v.gw6.trim()}`);
      } else if (v.mode6 !== 'none') parts.push(`ip6=${v.mode6}`);
      if (n && n.type) parts.push(`type=${n.type}`);
    } else {
      parts.push(mac ? `${v.model}=${mac}` : v.model, `bridge=${v.bridge}`);
      if (n && n.queues) parts.push(`queues=${n.queues}`);
    }
    if (v.tag !== '') parts.push(`tag=${Math.floor(Number(v.tag))}`);
    if (v.mtu !== '') parts.push(`mtu=${Math.floor(Number(v.mtu))}`);
    if (v.rate !== '' && Number(v.rate) > 0) parts.push(`rate=${Number(v.rate)}`);
    if (v.firewall) parts.push('firewall=1');
    if (v.down) parts.push('link_down=1');
    const newIp = isCt ? (v.mode === 'static' ? v.ip.trim() : v.mode) : null;
    const oldIp = isCt && n ? n.ip || 'none' : null;
    if (isCt && n && newIp !== oldIp) {
      const ok = await ui.confirm({ title: `Change the address of ${name}?`, body: `It moves from ${oldIp === 'dhcp' ? 'an automatic address' : oldIp} to ${newIp === 'dhcp' ? 'an automatic address' : newIp}.`, warning: 'Anything that points at the old address (port forwards, tunnels, bookmarks, other servers) stops reaching it until you update it too.', action: 'Change address', danger: true });
      if (!ok) return;
    }
    await put({ [slot]: parts.join(',') }, n ? 'Network card saved' : 'Network card added');
  };
  const removeNet = async (n) => {
    const ok = await ui.confirm({ title: `Remove network card ${n.slot} from ${name}?`, body: 'It loses that connection immediately.', warning: nets.length === 1 ? 'This is its only network card: it will be unreachable over the network.' : undefined, action: 'Remove card', danger: true });
    if (ok) await put({ delete: n.slot }, 'Network card removed');
  };
  return { nets, editNet, removeNet, put };
}

function GuestNetwork({ g, cfg, base, reload }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const isCt = g.type === 'lxc';
  const { nets, editNet, removeNet, put } = netTools(ui, g, cfg, base, reload, pve);
  const live = useLive(() => (isCt && g.status === 'running' ? pve.get(`${base}/interfaces`).catch(() => []) : Promise.resolve([])), [base, g.status], 20000);
  const liveOf = (n) => (live.data || []).find((i) => i.name === n.name) || {};
  const editDns = async () => {
    const v = await ui.ask({
      title: `Name lookup (DNS) for ${g.name || g.vmid}`,
      body: 'Leave these empty to use the same settings as the Proxmox host. Changes take effect the next time the container starts.',
      fields: [
        { name: 'hostname', label: 'Hostname', required: true, value: cfg.hostname || '' },
        { name: 'searchdomain', label: 'Search domain', value: cfg.searchdomain || '', placeholder: 'Same as the host' },
        { name: 'nameserver', label: 'DNS servers', value: cfg.nameserver || '', placeholder: 'Same as the host', help: 'Separate several with spaces, for example 1.1.1.1 9.9.9.9' },
      ],
    });
    if (!v) return;
    const body = { hostname: v.hostname.trim() };
    const del = [];
    if (v.searchdomain.trim()) body.searchdomain = v.searchdomain.trim(); else if (cfg.searchdomain) del.push('searchdomain');
    if (v.nameserver.trim()) body.nameserver = v.nameserver.trim().split(/[\s,]+/).join(' '); else if (cfg.nameserver) del.push('nameserver');
    if (del.length) body.delete = del.join(',');
    await put(body, 'DNS settings saved');
  };
  return (
    <>
      <Section title="Network cards" hint={isCt ? 'How this container is connected, and which address it uses.' : 'The virtual network cards of this machine. Its addresses are set inside its own operating system.'} actions={<Btn kind="primary" onClick={() => editNet(null)}>Add</Btn>}>
        <Table
          rows={nets}
          rowKey={(n) => n.slot}
          onRow={(n) => editNet(n)}
          onContext={(n, e) => ui.menu(e, [{ label: 'Edit', onClick: () => editNet(n) }, '-', { label: 'Remove', danger: true, onClick: () => removeNet(n) }])}
          empty="No network cards"
          emptyHint="Without one, nothing can reach this machine over the network."
          cols={[
            { key: 'slot', head: 'Card', cls: 'name', cell: (n) => (<>{isCt ? n.name || n.slot : wordOf(NIC_MODELS, n.model).split(' (')[0]}<span className="sub">{n.slot}</span></>) },
            { key: 'bridge', head: 'Connected to', cell: (n) => (<>{n.bridge || '-'}{n.tag && <span className="sub">VLAN {n.tag}</span>}</>) },
            ...(isCt
              ? [
                  { key: 'ip', head: 'IPv4 address', cls: 'mono', cell: (n) => (<>{!n.ip ? 'none' : n.ip === 'dhcp' ? String(liveOf(n).inet || 'automatic').split('/')[0] : n.ip}<span className="sub">{!n.ip ? '' : n.ip === 'dhcp' ? 'automatic (DHCP)' : 'fixed'}</span></>) },
                  { key: 'gw', head: 'Gateway', cls: 'mono', cell: (n) => n.gw || <span className="muted">{n.ip === 'dhcp' ? 'from DHCP' : '-'}</span> },
                  { key: 'ip6', head: 'IPv6', cell: (n) => (!n.ip6 ? <span className="muted">none</span> : n.ip6 === 'auto' ? 'Automatic (SLAAC)' : n.ip6 === 'dhcp' ? 'Automatic (DHCPv6)' : <span className="mono">{n.ip6}</span>) },
                ]
              : []),
            { key: 'mac', head: 'Hardware address', cls: 'mono', cell: (n) => n.mac || '-' },
            { key: 'fw', head: 'Firewall', cell: (n) => (n.firewall === '1' ? 'On' : 'Off') },
            { key: 'state', head: 'Cable', cell: (n) => <Status tone={n.link_down === '1' ? 'bad' : 'good'}>{n.link_down === '1' ? 'Disconnected' : 'Connected'}</Status> },
            { key: 'act', head: '', right: true, cell: (n) => (<div className="row-actions"><Btn sm onClick={() => editNet(n)}>Edit</Btn><Btn sm kind="danger" onClick={() => removeNet(n)}>Remove</Btn></div>) },
          ]}
        />
      </Section>
      {isCt && (
        <Section title="Name lookup (DNS)" actions={<Btn onClick={editDns}>Edit</Btn>}>
          <Facts items={[['Hostname', cfg.hostname], ['Search domain', cfg.searchdomain || 'Same as the Proxmox host'], ['DNS servers', cfg.nameserver || 'Same as the Proxmox host']]} />
        </Section>
      )}
    </>
  );
}

function GuestSettings({ g, cfg, base, reload }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const isCt = g.type === 'lxc';
  const name = g.name || g.vmid;
  const put = async (body, msg) => {
    const ok = await ui.act(() => pve.put(`${base}/config`, body), msg);
    reload();
    return ok;
  };
  const restartNote = isCt ? 'Container changes apply straight away.' : 'On a running virtual machine this takes effect after its next full shutdown and start.';

  /* ---- processor and memory ---- */
  const editCpu = async () => {
    const fields = isCt
      ? [
          { name: 'cores', label: 'Processor cores', type: 'number', min: 1, value: cfg.cores || 1, required: true },
          { name: 'cpulimit', label: 'Processor limit (optional)', type: 'number', min: 0, value: cfg.cpulimit || '', placeholder: 'No limit', help: 'How many cores worth of processor time it may use in total. Leave empty for no limit.' },
        ]
      : [
          { name: 'sockets', label: 'Sockets', type: 'number', min: 1, value: cfg.sockets || 1, required: true, help: 'Almost always 1.' },
          { name: 'cores', label: 'Cores per socket', type: 'number', min: 1, value: cfg.cores || 1, required: true },
          { name: 'cpu', label: 'Processor type', type: 'select', value: String(cfg.cpu || 'x86-64-v2-AES').split(',')[0], options: CPU_TYPES.some(([id]) => id === String(cfg.cpu || 'x86-64-v2-AES').split(',')[0]) ? CPU_TYPES : [[String(cfg.cpu).split(',')[0], String(cfg.cpu).split(',')[0]], ...CPU_TYPES] },
          { name: 'cpulimit', label: 'Processor limit (optional)', type: 'number', min: 0, value: cfg.cpulimit || '', placeholder: 'No limit' },
        ];
    const v = await ui.ask({ title: `Processors for ${name}`, body: restartNote, fields });
    if (!v) return;
    const body = { cores: Number(v.cores) };
    const del = [];
    if (!isCt) { body.sockets = Number(v.sockets); body.cpu = v.cpu; }
    if (v.cpulimit === '' || Number(v.cpulimit) === 0) { if (cfg.cpulimit) del.push('cpulimit'); } else body.cpulimit = Number(v.cpulimit);
    if (del.length) body.delete = del.join(',');
    await put(body, 'Processors saved');
  };
  const editMem = async () => {
    const fields = [{ name: 'memory', label: 'Memory (MB)', type: 'number', min: 16, value: parseInt(cfg.memory, 10) || 512, required: true, help: '1024 MB is 1 GB.' }];
    if (isCt) fields.push({ name: 'swap', label: 'Swap (MB)', type: 'number', min: 0, value: cfg.swap ?? 0, help: 'Disk space used as overflow memory. 0 switches it off.' });
    else fields.push({ name: 'balloon', label: 'Minimum memory (MB, optional)', type: 'number', min: 0, value: cfg.balloon || '', placeholder: 'Same as memory', help: 'If lower than Memory, Proxmox may take memory back down to this amount when the host runs short.' });
    const v = await ui.ask({ title: `Memory for ${name}`, body: restartNote, fields });
    if (!v) return;
    const body = isCt ? { memory: Number(v.memory), swap: Number(v.swap || 0) } : { memory: String(v.memory) };
    if (!isCt) { if (v.balloon === '') { if (cfg.balloon != null) body.delete = 'balloon'; } else body.balloon = Math.min(Number(v.balloon), Number(v.memory)); }
    await put(body, 'Memory saved');
  };
  const editSelect = async (key, title, options, warning) => {
    const cur = String(cfg[key] || '').split(',')[0];
    const v = await ui.ask({ title: `${title} for ${name}`, body: `${warning ? warning + ' ' : ''}${restartNote}`, fields: [{ name: 'v', label: title, type: 'select', value: cur, options: options.some(([id]) => id === cur) ? options : [[cur, cur || 'Default'], ...options] }] });
    if (!v || v.v === cur) return;
    await put(v.v === '' ? { delete: key } : { [key]: v.v }, `${title} saved`);
  };

  /* ---- disks ---- */
  const disks = Object.entries(cfg).filter(([k]) => /^(rootfs|mp\d+|scsi\d+|virtio\d+|sata\d+|ide\d+|efidisk\d+|tpmstate\d+|unused\d+)$/.test(k)).map(([k, v]) => parseDisk(k, v));
  const growable = (d) => !d.cdrom && !d.passthrough && !/^(efidisk|tpmstate|unused)/.test(d.slot);
  const grow = async (d) => {
    const v = await ui.ask({
      title: `Make ${d.slot} of ${name} bigger`,
      body: `It is ${d.size || 'an unknown size'} now. Disks can only grow, never shrink, so add what you need rather than a lot extra.`,
      fields: [{ name: 'add', label: 'Add how many GB', type: 'number', min: 1, required: true, value: 8, help: isCt ? 'The container sees the extra space right away.' : 'The virtual machine sees a bigger disk, but the system inside it still has to extend its partition and filesystem to use the new space.' }],
      action: 'Grow disk',
    });
    if (!v) return;
    const add = Math.floor(Number(v.add));
    if (!(add >= 1)) return ui.toast('Enter a whole number of GB, 1 or more.', 'bad');
    const ok = await ui.confirm({ title: `Add ${add} GB to ${d.slot}?`, body: `${d.slot} on ${d.storage} grows from ${d.size || '?'} by ${add} GB.`, warning: 'This cannot be undone: a disk cannot be made smaller again.', action: `Add ${add} GB` });
    if (!ok) return;
    await ui.act(async () => waitTask(g.node, await pve.put(`${base}/resize`, { disk: d.slot, size: `+${add}G` }), 300000), `${d.slot} is now ${add} GB bigger`);
    reload();
  };
  const move = async (d) => {
    let cx;
    try {
      cx = await createContext(ui);
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const targets = cx.diskOptions(isCt ? 'rootdir' : 'images').filter(([st]) => st !== d.storage);
    if (!targets.length) return ui.toast('There is no other storage on this host that can hold this disk.', 'bad');
    const v = await ui.ask({
      title: `Move ${d.slot} of ${name} to other storage`,
      body: `It is on ${d.storage} now. Proxmox copies it to the storage you pick.${!isCt && g.status === 'running' ? ' The virtual machine keeps running while it copies.' : ''}`,
      fields: [
        { name: 'storage', label: 'Move it to', type: 'select', value: targets[0][0], options: targets },
        { name: 'delete', type: 'checkbox', label: 'Remove the original after a successful copy', value: true, help: 'If you leave this off, the old copy stays as a detached disk that still takes up space.' },
      ],
      action: 'Move disk',
    });
    if (!v) return;
    if (isCt && g.status === 'running') return ui.toast('Shut the container down first: its disks can only be moved while it is stopped.', 'bad');
    await ui.act(() => (isCt ? pve.post(`${base}/move_volume`, { volume: d.slot, storage: v.storage, delete: v.delete ? 1 : 0 }) : pve.post(`${base}/move_disk`, { disk: d.slot, storage: v.storage, delete: v.delete ? 1 : 0 })), 'Move started. Follow it under Activity; big disks take a while.');
    setTimeout(reload, 2500);
  };
  const addDisk = async () => {
    let cx;
    try {
      cx = await createContext(ui);
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const targets = cx.diskOptions(isCt ? 'rootdir' : 'images');
    if (!targets.length) return ui.toast('No storage on this host can hold a new disk.', 'bad');
    const fields = [
      { name: 'size', label: 'Size (GB)', type: 'number', min: 1, required: true, value: 32 },
      { name: 'storage', label: 'Keep it on', type: 'select', value: targets[0][0], options: targets },
    ];
    if (isCt) fields.push({ name: 'mp', label: 'Where it appears inside the container', required: true, value: '/mnt/data', help: 'A folder path. The container sees the new space there.' });
    const v = await ui.ask({ title: `Add a disk to ${name}`, body: isCt ? 'Adds extra storage to the container, separate from its system disk.' : 'Adds another, empty disk. The system inside the virtual machine still has to format it before use.', fields, action: 'Add disk' });
    if (!v) return;
    const size = Math.floor(Number(v.size));
    if (!(size >= 1)) return ui.toast('Enter a whole number of GB, 1 or more.', 'bad');
    const slot = freeSlot(isCt ? 'mp' : 'scsi');
    if (!slot) return ui.toast('This machine has no free disk slot left.', 'bad');
    if (isCt && !/^\/[\w./-]+$/.test(v.mp.trim())) return ui.toast('The path must start with / and contain no spaces.', 'bad');
    await put({ [slot]: isCt ? `${v.storage}:${size},mp=${v.mp.trim()}` : `${v.storage}:${size},discard=on,iothread=1` }, `Added a ${size} GB disk as ${slot}`);
  };
  const freeSlot = (prefix, max = 30) => {
    for (let n = 0; n < max; n++) if (cfg[`${prefix}${n}`] == null) return `${prefix}${n}`;
    return null;
  };
  const detach = async (d) => {
    const unused = /^unused/.test(d.slot);
    const ok = await ui.confirm(
      unused
        ? { title: `Delete the detached disk ${d.volume}?`, body: 'This destroys the disk and everything on it.', warning: 'There is no undo.', typed: 'delete', action: 'Delete disk', danger: true }
        : { title: `Detach ${d.slot} from ${name}?`, body: `The ${isCt ? 'container' : 'virtual machine'} no longer sees this disk. Its data is kept: it stays listed here as a detached disk, and you can delete it from there.`, warning: g.status === 'running' && !isCt ? 'The machine is running. Detaching a disk it is using will crash whatever is on it.' : undefined, action: 'Detach', danger: true }
    );
    if (!ok) return;
    await put({ delete: d.slot }, unused ? 'Disk deleted' : `${d.slot} detached`);
  };

  /* ---- CD/DVD ---- */
  const editCd = async (d) => {
    let cx;
    let isos = [];
    try {
      cx = await createContext(ui);
      isos = await cx.files('iso');
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const cur = d && !/^none/.test(String(cfg[d.slot])) ? `${d.storage}:${d.volume}` : '';
    const v = await ui.ask({
      title: d ? `Disc in the ${d.slot} drive of ${name}` : `Add a CD/DVD drive to ${name}`,
      body: 'An install image (ISO file) appears to the virtual machine as a disc in a CD/DVD drive.',
      fields: [{ name: 'iso', label: 'Disc', type: 'select', value: cur, options: [['', 'No disc (empty drive)'], ...isos.map((t) => [t.volid, t.volid.split('/').pop()])] }],
    });
    if (!v) return;
    const slot = d ? d.slot : freeSlot('ide', 4);
    if (!slot) return ui.toast('No free CD/DVD slot.', 'bad');
    await put({ [slot]: `${v.iso || 'none'},media=cdrom` }, v.iso ? 'Disc inserted' : 'Drive is now empty');
  };

  const { nets, editNet, removeNet } = netTools(ui, g, cfg, base, reload, pve);
  const removeDevice = async (slot, what) => {
    const ok = await ui.confirm({ title: `Remove ${what} (${slot}) from ${name}?`, body: restartNote, action: 'Remove', danger: true });
    if (ok) await put({ delete: slot }, `${what} removed`);
  };

  /* ---- one hardware list, like Proxmox's own ---- */
  const B = (label, onClick, kind) => <Btn sm kind={kind} onClick={onClick}>{label}</Btn>;
  const rows = [];
  rows.push({ k: 'mem', what: 'Memory', value: `${(parseInt(cfg.memory, 10) / 1024).toFixed(parseInt(cfg.memory, 10) % 1024 ? 2 : 0)} GB${!isCt && cfg.balloon ? ` (may shrink to ${cfg.balloon} MB)` : ''}${isCt && cfg.swap != null ? ` · swap ${cfg.swap} MB` : ''}`, act: B('Edit', editMem) });
  rows.push({ k: 'cpu', what: 'Processors', value: isCt ? `${cfg.cores || 'all'} core${Number(cfg.cores) === 1 ? '' : 's'}${cfg.cpulimit ? ` · limited to ${cfg.cpulimit}` : ''}` : `${(cfg.sockets || 1) * (cfg.cores || 1)} (${cfg.sockets || 1} socket${(cfg.sockets || 1) > 1 ? 's' : ''}, ${cfg.cores || 1} core${(cfg.cores || 1) > 1 ? 's' : ''}) · type ${String(cfg.cpu || 'default').split(',')[0]}${cfg.cpulimit ? ` · limited to ${cfg.cpulimit}` : ''}`, act: B('Edit', editCpu) });
  if (!isCt) {
    rows.push({ k: 'bios', what: 'Firmware (BIOS)', value: cfg.bios === 'ovmf' ? 'UEFI (OVMF)' : 'Default (SeaBIOS)', act: B('Edit', () => editSelect('bios', 'Firmware', [['', 'Default (SeaBIOS)'], ['seabios', 'SeaBIOS'], ['ovmf', 'UEFI (OVMF)']], 'Changing firmware on an installed system usually stops it booting.')) });
    rows.push({ k: 'vga', what: 'Display', value: wordOf(VGA_TYPES, String(cfg.vga || '').split(',')[0]), act: B('Edit', () => editSelect('vga', 'Display', VGA_TYPES)) });
    rows.push({ k: 'machine', what: 'Machine', value: cfg.machine || 'Default (i440fx)', act: B('Edit', () => editSelect('machine', 'Machine', [['', 'Default (i440fx)'], ['q35', 'q35']], 'Changing the machine type can stop Windows from booting.')) });
    rows.push({ k: 'scsihw', what: 'Disk controller', value: wordOf(SCSI_TYPES, cfg.scsihw), act: B('Edit', () => editSelect('scsihw', 'Disk controller', SCSI_TYPES, 'The system inside needs a driver for the controller you pick.')) });
  }
  for (const d of disks) {
    if (d.cdrom) {
      const empty = /^none/.test(String(cfg[d.slot]));
      rows.push({ k: d.slot, what: 'CD/DVD drive', sub: d.slot, value: empty ? 'Empty' : d.volume.split('/').pop(), act: <>{B('Change disc', () => editCd(d))}{B('Remove', () => removeDevice(d.slot, 'CD/DVD drive'), 'danger')}</> });
      continue;
    }
    const unused = /^unused/.test(d.slot);
    rows.push({
      k: d.slot, what: d.kind === 'Disk' ? 'Hard disk' : d.kind, sub: `${d.slot}${d.mp ? ` · appears at ${d.mp}` : ''}`,
      value: d.passthrough ? `${d.volume} (passed through from the host)` : `${d.size ? d.size.replace(/([KMGT])$/, ' $1B') : ''} on ${d.storage}`, mono: d.passthrough ? '' : d.volume,
      act: <>{growable(d) && B('Make bigger', () => grow(d))}{!d.passthrough && !unused && B('Move', () => move(d))}{d.slot !== 'rootfs' && !/^(efidisk|tpmstate)/.test(d.slot) && B(unused ? 'Delete' : 'Detach', () => detach(d), 'danger')}</>,
    });
  }
  for (const n of nets) {
    rows.push({
      k: n.slot, what: 'Network card', sub: n.slot,
      value: isCt ? `${n.name || n.slot} on ${n.bridge || '?'} · ${!n.ip ? 'no address' : n.ip === 'dhcp' ? 'automatic address (DHCP)' : `fixed ${n.ip}${n.gw ? ` via ${n.gw}` : ''}`}${n.tag ? ` · VLAN ${n.tag}` : ''}` : `${wordOf(NIC_MODELS, n.model).split(' (')[0]} on ${n.bridge || '?'}${n.tag ? ` · VLAN ${n.tag}` : ''}${n.firewall === '1' ? ' · firewall on' : ''}`,
      mono: n.mac || '',
      act: <>{B('Edit', () => editNet(n))}{B('Remove', () => removeNet(n), 'danger')}</>,
    });
  }
  for (const [k, v] of Object.entries(cfg)) {
    if (/^usb\d+$/.test(k)) rows.push({ k, what: 'USB device', sub: k, value: String(v), act: B('Remove', () => removeDevice(k, 'USB device'), 'danger') });
    else if (/^hostpci\d+$/.test(k)) rows.push({ k, what: 'PCI device (passed through)', sub: k, value: String(v), act: B('Remove', () => removeDevice(k, 'PCI device'), 'danger') });
    else if (/^serial\d+$/.test(k)) rows.push({ k, what: 'Serial port', sub: k, value: String(v), act: B('Remove', () => removeDevice(k, 'Serial port'), 'danger') });
    else if (/^dev\d+$/.test(k)) rows.push({ k, what: 'Device passed through', sub: k, value: String(v), act: B('Remove', () => removeDevice(k, 'Device'), 'danger') });
  }

  return (
    <Section
      title={isCt ? 'Resources' : 'Hardware'}
      hint={isCt ? 'What this container may use: memory, processors, disks and network.' : 'The virtual hardware of this machine: memory, processors, firmware, disks, drives and network cards.'}
      actions={
        <Btn kind="primary" onClick={(e) => ui.menu(e, [{ label: isCt ? 'Storage (mount point)' : 'Hard disk', onClick: addDisk }, !isCt && { label: 'CD/DVD drive', onClick: () => editCd(null) }, { label: 'Network card', onClick: () => editNet(null) }])}>Add</Btn>
      }
    >
      {isCt && g.maxdisk > 0 && g.status === 'running' && (
        <div className="panel" style={{ marginBottom: 12 }}>
          <Meter label="System disk in use" metric="disk" value={pct(g.disk, g.maxdisk)} text={`${bytes(g.disk)} / ${bytes(g.maxdisk)}`} />
        </div>
      )}
      <Table
        rows={rows}
        rowKey={(r) => r.k}
        cols={[
          { key: 'what', head: 'Hardware', cls: 'name', width: '24%', cell: (r) => (<>{r.what}{r.sub && <span className="sub">{r.sub}</span>}</>) },
          { key: 'value', head: 'Value', cell: (r) => (<>{r.value}{r.mono && <span className="sub mono">{r.mono}</span>}</>) },
          { key: 'act', head: '', right: true, cell: (r) => <div className="row-actions">{r.act}</div> },
        ]}
      />
    </Section>
  );
}

const kv = (str) => Object.fromEntries(String(str || '').split(',').filter(Boolean).map((p) => { const k = p.indexOf('='); return k < 0 ? [p, '1'] : [p.slice(0, k), p.slice(k + 1)]; }));
const yes = (v) => (Number(v) ? 'Yes' : 'No');

function GuestOptions({ g, cfg, base, reload }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const isCt = g.type === 'lxc';
  const name = g.name || g.vmid;
  const startup = kv(cfg.startup);
  const features = kv(cfg.features);
  const agentOn = /(^1$|enabled=1)/.test(String(cfg.agent || ''));

  const edit = async () => {
    const fields = [
      { name: 'onboot', type: 'checkbox', label: 'Start at boot', value: !!Number(cfg.onboot), help: 'Start this automatically whenever the Proxmox host starts.' },
      { name: 'order', label: 'Start order (optional)', type: 'number', min: 0, value: startup.order && startup.order !== 'any' ? startup.order : '', placeholder: 'Any', help: 'Lower numbers start first and shut down last. Leave empty if the order does not matter.' },
      { name: 'up', label: 'Wait after starting (seconds, optional)', type: 'number', min: 0, value: startup.up || '', placeholder: 'No wait', help: 'How long Proxmox waits after starting this one before starting the next.' },
      { name: 'protection', type: 'checkbox', label: 'Protection', value: !!Number(cfg.protection), help: 'Blocks deleting it or removing its disks until you switch this off again.' },
    ];
    if (isCt) {
      fields.push(
        { name: 'nesting', type: 'checkbox', label: 'Nesting', value: features.nesting === '1', help: 'Needed to run Docker or other containers inside this container.' },
        { name: 'keyctl', type: 'checkbox', label: 'Keyctl', value: features.keyctl === '1', help: 'Needed by Docker in unprivileged containers.' },
        { name: 'fuse', type: 'checkbox', label: 'FUSE', value: features.fuse === '1', help: 'Lets programs inside mount their own filesystems (rclone, AppImage, and similar).' }
      );
    } else {
      fields.push(
        { name: 'agent', type: 'checkbox', label: 'QEMU guest agent', value: agentOn, help: 'Turn on if the guest agent is installed inside the machine. It gives clean shutdowns, IP addresses and consistent backups.' },
        { name: 'ostype', label: 'Operating system type', type: 'select', value: cfg.ostype || 'other', options: Object.entries(OS_WORDS) }
      );
    }
    fields.push(
      { name: 'tags', label: 'Tags (optional)', value: String(cfg.tags || '').replace(/;/g, ', '), placeholder: 'media, test', help: 'Separate with commas.' },
      { name: 'description', label: 'Notes (optional)', value: cfg.description || '' }
    );
    const v = await ui.ask({ title: `Options for ${name}`, body: isCt ? 'Feature changes take effect the next time the container starts.' : 'Guest agent and system type changes take effect after the next full shutdown and start.', fields });
    if (!v) return;
    const body = { onboot: v.onboot ? 1 : 0, protection: v.protection ? 1 : 0 };
    const del = [];
    const st = { ...startup };
    if (v.order === '') delete st.order; else st.order = String(Math.floor(Number(v.order)));
    if (v.up === '') delete st.up; else st.up = String(Math.floor(Number(v.up)));
    const stStr = Object.entries(st).filter(([, x]) => x !== 'any').map(([k, x]) => `${k}=${x}`).join(',');
    if (stStr) body.startup = stStr; else if (cfg.startup) del.push('startup');
    if (isCt) {
      const f = { ...features };
      for (const k of ['nesting', 'keyctl', 'fuse']) { if (v[k]) f[k] = '1'; else delete f[k]; }
      const fStr = Object.entries(f).map(([k, x]) => `${k}=${x}`).join(',');
      if (fStr !== String(cfg.features || '')) { if (fStr) body.features = fStr; else del.push('features'); }
    } else {
      if (v.agent !== agentOn) body.agent = v.agent ? '1' : '0';
      if (v.ostype !== (cfg.ostype || 'other')) body.ostype = v.ostype;
    }
    const tags = v.tags.split(/[,;\s]+/).map((t) => t.trim()).filter(Boolean).join(';');
    if (tags !== String(cfg.tags || '')) { if (tags) body.tags = tags; else del.push('tags'); }
    if ((v.description || '') !== (cfg.description || '')) { if (v.description) body.description = v.description; else del.push('description'); }
    if (del.length) body.delete = del.join(',');
    await ui.act(() => pve.put(`${base}/config`, body), 'Options saved');
    reload();
  };

  const rows = [
    ['Start at boot', yes(cfg.onboot)],
    ['Start and shutdown order', startup.order && startup.order !== 'any' ? `Position ${startup.order}${startup.up ? `, then wait ${startup.up}s` : ''}` : startup.up ? `Any order, then wait ${startup.up}s` : 'Any order'],
    ['Protection', Number(cfg.protection) ? 'On: cannot be deleted' : 'Off'],
    ['Operating system type', OS_WORDS[cfg.ostype] || cfg.ostype || '-'],
    ...(isCt
      ? [
          ['Features', Object.keys(features).length ? Object.entries(features).filter(([, x]) => x === '1').map(([k]) => ({ nesting: 'Nesting', keyctl: 'Keyctl', fuse: 'FUSE', mknod: 'Create device nodes' }[k] || k)).join(', ') || 'None' : 'None'],
          ['Unprivileged container', yes(cfg.unprivileged), 'Fixed when the container was created'],
          ['Architecture', cfg.arch || '-', 'Fixed'],
          ['Console mode', cfg.cmode || 'tty'],
          ['Terminals (TTY count)', cfg.tty != null ? cfg.tty : 2],
        ]
      : [
          ['QEMU guest agent', agentOn ? 'Enabled' : 'Disabled'],
          ['Boot order', cfg.boot ? String(cfg.boot).replace(/^order=/, '').replace(/;/g, ', ') : 'Default'],
          ['Firmware', cfg.bios === 'ovmf' ? 'UEFI (OVMF)' : 'BIOS (SeaBIOS)'],
          ['Machine type', cfg.machine || 'Default (i440fx)'],
          ['Disk controller', cfg.scsihw || 'Default'],
          ['Processor type', cfg.cpu || 'Default'],
        ]),
    ['Tags', cfg.tags ? String(cfg.tags).replace(/;/g, ', ') : 'None'],
    ['Notes', cfg.description || 'None'],
  ];
  return (
    <Section title="Options" hint="How Proxmox treats this machine. The grayed notes mark things that cannot be changed after creation." actions={<Btn kind="primary" onClick={edit}>Change</Btn>}>
      <Table
        rows={rows}
        rowKey={(r) => r[0]}
        cols={[
          { key: 'k', head: 'Option', cls: 'name', width: '34%', cell: (r) => r[0] },
          { key: 'v', head: 'Value', cell: (r) => (<span style={{ whiteSpace: 'pre-wrap' }}>{String(r[1])}{r[2] && <span className="sub">{r[2]}</span>}</span>) },
        ]}
      />
    </Section>
  );
}

/* ---------- Storage ---------- */

const CONTENT_WORDS = { images: 'VM disks', rootdir: 'Container disks', iso: 'Install images (ISO)', vztmpl: 'Container templates', backup: 'Backups', snippets: 'Snippets', import: 'Imports' };

export function Storage() {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const st = useLive(() => pve.get('/cluster/resources', { type: 'storage' }), [], 15000);
  const rows = (st.data || []).sort((a, b) => a.storage.localeCompare(b.storage));
  return (
    <Page scope="pve" eyebrow="Proxmox" title="Storage" lede="The places Proxmox keeps virtual disks, install images and backups. Choose one to see what is on it.">
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(s) => s.id}
          onRow={(s) => (window.location.hash = `/pve/storage/${s.node}/${s.storage}`)}
          empty="No storage found"
          cols={[
            { key: 'storage', head: 'Name', cls: 'name', cell: (s) => (<>{s.storage}<span className="sub">{s.plugintype}{s.shared ? ' · shared' : ''} · {s.node}</span></>) },
            { key: 'status', head: 'Status', cell: (s) => <Status tone={s.status === 'available' ? 'good' : 'bad'}>{s.status === 'available' ? 'Available' : 'Unavailable'}</Status> },
            { key: 'content', head: 'Holds', cell: (s) => String(s.content || '').split(',').filter(Boolean).map((c) => CONTENT_WORDS[c] || c).join(', ') },
            { key: 'use', head: 'Used', width: 240, sort: (s) => (s.maxdisk ? s.disk / s.maxdisk : null), cell: (s) => (s.maxdisk ? <Meter compact metric="disk" value={pct(s.disk, s.maxdisk)} text={`${bytes(s.disk)} / ${bytes(s.maxdisk)}`} /> : <span className="muted">-</span>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

export function StorageContent({ node, storage }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const [type, setType] = useState('all');
  const st = useLive(() => pve.get(`/nodes/${node}/storage/${storage}/content`), [node, storage], 30000);
  const all = (st.data || []).sort((a, b) => (b.ctime || 0) - (a.ctime || 0));
  const types = [...new Set(all.map((x) => x.content))];
  const rows = all.filter((x) => type === 'all' || x.content === type);
  const remove = async (v) => {
    const short = v.volid.split('/').pop();
    const ok = await ui.confirm({ title: 'Delete this file?', body: short, warning: v.content === 'images' || v.content === 'rootdir' ? 'This is a disk that may belong to a virtual machine or container.' : 'There is no undo.', typed: v.content === 'backup' || v.content === 'images' || v.content === 'rootdir' ? 'delete' : undefined, action: 'Delete', danger: true });
    if (!ok) return;
    await ui.act(async () => waitTask(node, await pve.del(`/nodes/${node}/storage/${storage}/content/${enc(v.volid)}`)), 'Deleted');
    st.reload();
  };
  return (
    <Page scope="pve" crumb={<a href="#/pve/storage">Storage</a>} eyebrow={`Storage on ${node}`} title={storage}>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Type">
          {['all', ...types].map((t) => (
            <button key={t} type="button" aria-pressed={type === t} onClick={() => setType(t)}>
              {t === 'all' ? `Everything ${all.length}` : CONTENT_WORDS[t] || t}
            </button>
          ))}
        </div>
      </div>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(v) => v.volid}
          empty="Nothing stored here"
          cols={[
            { key: 'volid', head: 'File', cls: 'name', sort: (v) => v.volid.split(/[:/]/).pop(), cell: (v) => (<>{v.volid.split(/[:/]/).pop()}<span className="sub">{CONTENT_WORDS[v.content] || v.content}{v.vmid ? ` · ID ${v.vmid}` : ''}{v.notes ? ` · ${v.notes}` : ''}</span></>) },
            { key: 'format', head: 'Format' },
            { key: 'ctime', head: 'Created', cell: (v) => (v.ctime ? when(v.ctime) : '-') },
            { key: 'size', head: 'Size', cls: 'num', right: true, cell: (v) => bytes(v.size) },
            { key: 'act', head: '', right: true, cell: (v) => (v.content === 'images' || v.content === 'rootdir' ? null : <Btn sm kind="danger" onClick={() => remove(v)}>Delete</Btn>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Backups ---------- */

// Every machine with backups that this Proxmox server can read, the deleted ones included,
// so a machine with no page of its own any more can still be brought back.
function RestoreList({ pve, pveId, readOnly }) {
  const ui = useUI();
  const status = useContext(StatusCtx);
  const me = (status.servers || []).find((x) => x.id === pveId);
  const [show, setShow] = useState(null); // 'gone' | 'all'
  const [q, setQ] = useState('');
  const st = useLive(async () => {
    const [nodes, res] = await Promise.all([pve.get('/nodes'), pve.get('/cluster/resources', { type: 'vm' })]);
    const online = nodes.filter((n) => n.status === 'online').map((n) => n.node).sort();
    const seen = new Set();
    const items = [];
    for (const node of online) {
      const stores = await pve.get(`/nodes/${node}/storage`, { content: 'backup', enabled: 1 }).catch(() => []);
      for (const x of stores) {
        if (x.active === 0) continue;
        const shared = !!Number(x.shared) || x.type === 'pbs';
        const key = shared ? x.storage : `${node}/${x.storage}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const list = await pve.get(`/nodes/${node}/storage/${encodeURIComponent(x.storage)}/content`, { content: 'backup' }).catch(() => []);
        for (const b of list) {
          if (b.vmid == null) continue;
          const kind = b.subtype || (/vzdump-lxc|\/ct\//.test(b.volid) ? 'lxc' : 'qemu');
          items.push({ volid: b.volid, time: b.ctime, size: b.size, notes: b.notes, kind, vmid: Number(b.vmid), storage: x.storage, node, shared, nodes: shared ? online : [node] });
        }
      }
    }
    const by = new Map();
    for (const b of items) {
      const k = `${b.kind}/${b.vmid}`;
      if (!by.has(k)) by.set(k, { key: k, kind: b.kind, vmid: b.vmid, backups: [] });
      by.get(k).backups.push(b);
    }
    return [...by.values()].map((g) => {
      g.backups.sort((a, b) => b.time - a.time);
      const now = res.find((r) => Number(r.vmid) === g.vmid);
      return { ...g, name: (g.backups.find((b) => b.notes) || {}).notes || `ID ${g.vmid}`, now: now ? now.name || `ID ${now.vmid}` : null, sameName: now && (g.backups[0].notes || '') === (now.name || '') };
    });
  }, [pveId], 120000);
  const rows = st.data || [];
  const gone = rows.filter((g) => !g.now);
  const mode = show || (gone.length ? 'gone' : 'all');
  const shown = (mode === 'gone' ? gone : rows).filter((g) => !q || `${g.name} ${g.vmid}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const restore = (g) => restoreMachine(ui, {
    name: g.name, kind: g.kind, vmid: g.vmid, backups: g.backups,
    targets: [{ pveId, pveName: me ? me.name : 'Proxmox', nodes: g.backups[0].nodes }],
  });
  const menu = (g) => [{ label: 'Restore…', disabled: readOnly, onClick: () => restore(g) }];
  return (
    <Section title="Restore a machine" hint="Every machine with backups this server can read, including ones that no longer exist here. A restore makes a new machine; to restore over a machine that still exists, use its own Backups tab."
      actions={<><div className="seg" role="group" aria-label="Which machines"><button type="button" aria-pressed={mode === 'gone'} onClick={() => setShow('gone')}>No longer here <span className="count">{gone.length}</span></button><button type="button" aria-pressed={mode === 'all'} onClick={() => setShow('all')}>All <span className="count">{rows.length}</span></button></div><Search value={q} onChange={setQ} placeholder="Search by name or ID" /></>}>
      <Loading state={st}>
        <Table
          rows={shown}
          rowKey={(g) => g.key}
          onContext={(g, e) => ui.menu(e, menu(g))}
          empty={mode === 'gone' ? 'Every backed-up machine still exists' : 'No backups'}
          emptyHint={mode === 'gone' ? 'Choose All to restore a copy of one that is still here.' : 'This server cannot read any backup storage.'}
          cols={[
            { key: 'kind', head: 'Kind', width: 96, sort: (g) => g.kind, cell: (g) => <KindBadge type={g.kind} /> },
            { key: 'name', head: 'Machine', cls: 'name', sort: (g) => g.name, cell: (g) => (<>{g.name}<span className="sub">ID {g.vmid}</span></>) },
            { key: 'now', head: 'On Proxmox now', sort: (g) => (g.now ? 1 : 0), cell: (g) => (!g.now ? <Status tone="off">No longer here</Status> : g.sameName ? <Status tone="good">Still here</Status> : <Status tone="warn">ID used by {g.now}</Status>) },
            { key: 'n', head: 'Backups', cls: 'num', sort: (g) => g.backups.length, cell: (g) => g.backups.length },
            { key: 'new', head: 'Newest', sort: (g) => g.backups[0].time, cell: (g) => (<>{when(g.backups[0].time)}<span className="sub">{ago(g.backups[0].time)} · {g.backups[0].storage}</span></>) },
            { key: 'size', head: 'Size', cls: 'num', right: true, sort: (g) => g.backups[0].size || 0, cell: (g) => (g.backups[0].size ? bytes(g.backups[0].size) : '-') },
            { key: 'act', head: '', right: true, cell: (g) => (readOnly ? null : <div className="row-actions"><Btn sm onClick={() => restore(g)}>Restore</Btn></div>) },
          ]}
        />
      </Loading>
    </Section>
  );
}

export function Backups() {
  const { tn, pve, docker, pveId } = useApi();
  const status = useContext(StatusCtx);
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const { node, nodes, setPicked } = usePickedNode();
  const jobs = useLive(() => pve.get('/cluster/backup'), [], 30000);
  const recent = useLive(() => (node ? pve.get(`/nodes/${node}/tasks`, { typefilter: 'vzdump', limit: 15, source: 'all' }) : Promise.resolve([])), [node], 15000);
  const toggle = async (j, on) => {
    await ui.act(() => pve.put(`/cluster/backup/${enc(j.id)}`, { enabled: on ? 1 : 0 }), on ? 'Schedule switched on' : 'Schedule switched off');
    jobs.reload();
  };
  return (
    <Page scope="pve" eyebrow="Proxmox" title="Backups" lede="Scheduled backups copy your virtual machines and containers to backup storage, so you can get them back after a mistake or a dead disk." actions={<NodePicker nodes={nodes} value={node} onChange={setPicked} />}>
      <Section title="Schedules" hint="To back up one machine right now, open it and use its Backups tab.">
        <Loading state={jobs}>
          <Table
            rows={jobs.data}
            rowKey={(j) => j.id}
            empty="No backup schedule"
            emptyHint="Nothing is being backed up automatically. Create a schedule in Proxmox under Datacenter, Backup."
            cols={[
              { key: 'what', head: 'Backs up', cls: 'name', cell: (j) => (<>{Number(j.all) ? 'Everything' : j.vmid ? `IDs ${j.vmid}` : j.pool ? `Pool ${j.pool}` : '-'}{j.exclude && <span className="sub">except {j.exclude}</span>}{j.comment && <span className="sub">{j.comment}</span>}</>) },
              { key: 'schedule', head: 'When', cell: (j) => (<>{j.schedule}<span className="sub">{j['next-run'] ? `next ${when(j['next-run'])}` : ''}</span></>) },
              { key: 'storage', head: 'To' },
              { key: 'mode', head: 'How', cell: (j) => ({ snapshot: 'While running', suspend: 'Brief pause', stop: 'Stop and start' }[j.mode] || j.mode) },
              { key: 'keep', head: 'Keeps', cell: (j) => j['prune-backups'] || <span className="muted">storage default</span> },
              { key: 'on', head: 'On', right: true, cell: (j) => <Switch label="Schedule enabled" checked={j.enabled == null || Number(j.enabled) === 1} onChange={(v) => toggle(j, v)} /> },
            ]}
          />
        </Loading>
      </Section>
      <Section title="Recent backup runs">
        <Loading state={recent}>
          <TaskTable node={node} rows={recent.data} empty="No backup has run recently" />
        </Loading>
      </Section>
      <RestoreList pve={pve} pveId={pveId} readOnly={!!status.readOnly} />
    </Page>
  );
}

/* ---------- Tasks ---------- */

const TASK_WORDS = {
  resize: 'Grow disk', qmmove: 'Move disk', move_volume: 'Move disk', vzdump: 'Backup', qmstart: 'Start VM', qmstop: 'Stop VM', qmshutdown: 'Shut down VM', qmreboot: 'Restart VM', qmsnapshot: 'Snapshot VM', qmrollback: 'Roll back VM', qmdelsnapshot: 'Delete VM snapshot', qmdestroy: 'Delete VM', qmcreate: 'Create VM', qmrestore: 'Restore VM',
  vzstart: 'Start container', vzstop: 'Stop container', vzshutdown: 'Shut down container', vzreboot: 'Restart container', vzsnapshot: 'Snapshot container', vzrollback: 'Roll back container', vzdelsnapshot: 'Delete container snapshot', vzdestroy: 'Delete container', vzcreate: 'Create container', vzrestore: 'Restore container',
  aptupdate: 'Check for updates', startall: 'Start all at boot', stopall: 'Stop all', vncproxy: 'Console opened', termproxy: 'Console opened', vncshell: 'Shell opened', srvrestart: 'Restart service', imgdel: 'Delete file', download: 'Download', garbage_collection: 'Garbage collection',
};

function taskTone(t) {
  if (!t.endtime) return 'warn';
  if (t.status === 'OK') return 'good';
  // Proxmox ends a task with "WARNINGS: n" when it finished its job but had something to say.
  return /^WARNINGS/.test(String(t.status || '')) ? 'note' : 'bad';
}

function TaskLog({ node, upid }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const st = useLive(() => pve.get(`/nodes/${node}/tasks/${enc(upid)}/log`, { limit: 2000 }), [upid], 3000);
  return <Loading state={st}><pre className="log">{(st.data || []).map((l) => l.t).join('\n') || 'No output.'}</pre></Loading>;
}

function TaskTable({ node, rows, empty }) {
  const ui = useUI();
  return (
    <Table
      rows={rows}
      rowKey={(t) => t.upid}
      onRow={(t) => ui.view({ title: `${TASK_WORDS[t.type] || t.type}${t.id ? ` · ${t.id}` : ''}`, content: <TaskLog node={t.node || node} upid={t.upid} /> })}
      empty={empty || 'Nothing has happened yet'}
      cols={[
        { key: 'type', head: 'What', cls: 'name', cell: (t) => (<>{TASK_WORDS[t.type] || t.type}{t.id && <span className="sub">ID {t.id}</span>}</>) },
        { key: 'status', head: 'Result', cell: (t) => <Status tone={taskTone(t) === 'note' ? 'warn' : taskTone(t)}>{!t.endtime ? 'Running' : taskTone(t) === 'good' ? 'Done' : taskTone(t) === 'note' ? 'Done, with warnings' : 'Failed'}</Status> },
        { key: 'detail', head: 'Detail', cell: (t) => (t.endtime && taskTone(t) === 'bad' ? t.status : t.endtime && taskTone(t) === 'note' ? <span className="muted">{String(t.status).replace(/^WARNINGS: (\d+)$/, (m, n) => `${n} warning${n === '1' ? '' : 's'}; open it to read ${n === '1' ? 'it' : 'them'}`)}</span> : <span className="muted">-</span>) },
        { key: 'user', head: 'By', cls: 'nowrap', cell: (t) => t.user },
        { key: 'start', head: 'Started', sort: (t) => t.starttime, cell: (t) => when(t.starttime) },
        { key: 'dur', head: 'Took', cls: 'num', right: true, sort: (t) => (t.endtime ? t.endtime - t.starttime : null), cell: (t) => (t.endtime ? duration(t.endtime - t.starttime) : '…') },
      ]}
    />
  );
}

export function Tasks() {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const { node, nodes, setPicked } = usePickedNode();
  const [onlyErr, setOnlyErr] = useState(false);
  const st = useLive(() => (node ? pve.get(`/nodes/${node}/tasks`, { limit: 100, source: 'all', ...(onlyErr ? { errors: 1 } : {}) }) : Promise.resolve([])), [node, onlyErr], 5000);
  return (
    <Page scope="pve" eyebrow="Proxmox" title="Activity" lede="Everything Proxmox has been asked to do, newest first. Choose a line to read its full log." actions={<NodePicker nodes={nodes} value={node} onChange={setPicked} />}>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Filter">
          <button type="button" aria-pressed={!onlyErr} onClick={() => setOnlyErr(false)}>Everything</button>
          <button type="button" aria-pressed={onlyErr} onClick={() => setOnlyErr(true)}>Failures and warnings</button>
        </div>
      </div>
      <Loading state={st}>
        <TaskTable node={node} rows={st.data} />
      </Loading>
    </Page>
  );
}

function Changelog({ node, name, version }) {
  const { tn, pve, docker } = useApi();
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const st = useLive(() => pve.get(`/nodes/${node}/apt/changelog`, { name, version }), [name], 0);
  return <Loading state={st}><pre className="log">{st.data || 'No changelog available.'}</pre></Loading>;
}

/* ---------- Node ---------- */

// The drives in a Proxmox VE or backup server host, from a list of { d, m }: d is the host's own
// disk entry (devpath, model, serial, used, size, type, wearout), m its health report in the
// shape smart.js uses. Shared by Host & updates and the backup server's Disks page.
// With shell access, each disk's report comes from smartctl itself (with the self-test history
// the API leaves out); otherwise from the API. rows: [{ d, m }] from the API.
export async function withShellReports(rows, serverId, shell) {
  if (!shell) return rows;
  const full = await hostCronAction(serverId, 'smart').catch(() => null);
  if (!Array.isArray(full)) return rows;
  return rows.map((x) => { const f = full.find((y) => y.name === x.m.name && y.ok); return f ? { ...x, m: f } : x; });
}

export function HostDisks({ state, where, testHint = true, serverId, shell }) {
  const ui = useUI();
  const runTest = async (x, kind) => {
    const ok = await ui.confirm({
      title: `Run a ${kind} self-test on ${x.m.name}?`,
      body: kind === 'short' ? 'A quick check of the drive, about two minutes. The drive stays in use.' : 'Reads the entire surface of the drive. It can take many hours on a large disk. The drive stays in use but may be a little slower.',
      action: 'Start test',
    });
    if (!ok) return;
    if (await ui.act(async () => {
      const r = await hostCronAction(serverId, 'smarttest', { disk: x.m.name, kind });
      ui.toast(r && r.minutes ? `Test started. The drive expects it to take about ${r.minutes} minutes.` : 'Test started.');
    })) state.reload();
  };
  const menuFor = (x) => [
    { label: 'Details and test history', onClick: () => open(x) },
    '-',
    { label: 'Run short test', disabled: !shell, onClick: () => runTest(x, 'short') },
    { label: 'Run long test', disabled: !shell, onClick: () => runTest(x, 'long') },
    !shell && { label: 'Self-tests need shell access (Servers page)', disabled: true },
  ];
  const open = (x) => ui.view({
    title: `Disk ${x.m.name}${where ? ` on ${where}` : ''}`,
    content: x.m.ok ? <SmartReport m={x.m} test={shell ? (kind) => runTest(x, kind) : undefined} note={shell ? undefined : `Self-tests need Tandem's shell access to ${where || 'this host'}, because Proxmox does not start them through its API. Set it up on the Servers page, or run one in the host shell: smartctl -t short ${x.d.devpath}`} /> : <div className="empty"><strong>No health report for {x.m.name}</strong>{x.m.error}</div>,
  });
  const verdict = (x) => smartVerdict(x.m);
  return (
    <Loading state={state}>
      <Table
        rows={(state.data || []).slice().sort((x, y) => ({ bad: 0, warn: 1 }[verdict(x).tone] ?? 2) - ({ bad: 0, warn: 1 }[verdict(y).tone] ?? 2))}
        rowKey={(x) => x.d.devpath}
        rowClass={(x) => diskRowClass(verdict(x))}
        onRow={open}
        onContext={(x, e) => ui.menu(e, menuFor(x))}
        empty="No disks found"
        cols={[
          { key: 'name', head: 'Disk', cls: 'name', sort: (x) => x.m.name, cell: (x) => (<>{x.m.name}<span className="sub">{x.d.model || 'Unknown model'}</span></>) },
          { key: 'serial', head: 'Serial', cls: 'mono', cell: (x) => x.d.serial || '-' },
          { key: 'used', head: 'Used for', cell: (x) => x.d.used || <span className="muted">Not in use</span> },
          { key: 'size', head: 'Size', cls: 'num', right: true, sort: (x) => x.d.size, cell: (x) => bytes(x.d.size) },
          { key: 'type', head: 'Kind', cell: (x) => ({ ssd: 'SSD', hdd: 'Hard disk', nvme: 'NVMe SSD', usb: 'USB' }[x.d.type] || x.d.type || '-') },
          { key: 'temp', head: 'Temp', cls: 'num', right: true, sort: (x) => x.m.temp, cell: (x) => (x.m.temp != null ? <span style={x.m.temp >= 50 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{x.m.temp} °C</span> : '-') },
          {
            key: 'health', head: 'Health', sort: (x) => ({ bad: 0, warn: 1, good: 2, off: 3 }[verdict(x).tone]),
            cell: (x) => { const v = verdict(x); return <span title={v.why}><Status tone={v.tone}>{v.word}</Status>{(v.tone === 'bad' || v.tone === 'warn') && <span className="sub disk-why">{diskReason(v)}</span>}</span>; },
          },
          { key: 'age', head: 'Age', cls: 'num', sort: (x) => x.m.hours, cell: (x) => (x.m.hours != null ? `${(x.m.hours / 8766).toFixed(1)} yr` : '-') },
          { key: 'wear', head: 'Life used', cls: 'num', sort: (x) => (typeof x.d.wearout === 'number' ? 100 - x.d.wearout : -1), cell: (x) => (typeof x.d.wearout === 'number' ? <span title="For SSDs: how much of its rated write life the drive has used">{100 - x.d.wearout}%</span> : <span className="muted">-</span>) },
        ]}
      />
    </Loading>
  );
}

export function Node() {
  const { tn, pve, docker, pveId } = useApi();
  const status = useContext(StatusCtx);
  const waitTask = (node, upid, ms) => waitTaskWith(pve, node, upid, ms);
  const ui = useUI();
  const { node, nodes, setPicked } = usePickedNode();
  const st = useLive(() => (node ? pve.get(`/nodes/${node}/status`) : Promise.resolve(null)), [node], 6000);
  // The host's own disks and their health reports (Proxmox runs smartctl for each one, so not too often)
  const dk = useLive(async () => {
    if (!node || (nodes.find((n) => n.node === node) || {}).status !== 'online') return null;
    const list = await pve.get(`/nodes/${node}/disks/list`);
    const reports = await Promise.all(list.map((d) => pve.get(`/nodes/${node}/disks/smart`, { disk: d.devpath }).catch(() => null)));
    const rows = list.map((d, k) => ({ d, m: fromProxmox(d, reports[k]) }));
    // the shell reaches one machine; in a cluster the API's report is used for every node
    const me = (status.servers || []).find((x) => x.id === pveId);
    const local = me && me.shell && nodes.length < 2;
    return withShellReports(rows, pveId, !!local);
  }, [node], 300000);
  const pveShell = !!((status.servers || []).find((x) => x.id === pveId) || {}).shell && nodes.length < 2;
  const upd = useLive(() => (node ? pve.get(`/nodes/${node}/apt/update`) : Promise.resolve([])), [node], 0);
  const svc = useLive(() => (node ? pve.get(`/nodes/${node}/services`) : Promise.resolve([])), [node], 20000);
  const s = st.data;
  const hist = useLive(() => (node ? pve.get(`/nodes/${node}/rrddata`, { timeframe: 'hour' }) : Promise.resolve([])), [node], 30000);
  const rr = hist.data || [];
  const rt = rr.map((x) => x.time * 1000);

  const check = async () => {
    await ui.act(async () => waitTask(node, await pve.post(`/nodes/${node}/apt/update`)), 'Update list refreshed');
    upd.reload();
  };
  const power = async (command) => {
    const word = command === 'reboot' ? 'Restart' : 'Shut down';
    const ok = await ui.confirm({
      title: `${word} the Proxmox host ${node}?`,
      body: 'Every virtual machine and container on it is shut down first.',
      warning: command === 'shutdown' ? 'You will need physical access (or remote management) to switch it back on.' : 'Everything on this host is unavailable until it is back, usually a few minutes.',
      typed: node,
      action: word,
      danger: true,
    });
    if (ok) await ui.act(() => pve.post(`/nodes/${node}/status`, { command }), `${word} requested`);
  };
  const versions = useLive(() => (node ? pve.get(`/nodes/${node}/apt/versions`).catch(() => []) : Promise.resolve([])), [node], 60000);
  // A newer kernel that is installed but not running means the last update is not finished until a restart.
  const reboot = (() => {
    const list = versions.data || [];
    const runningRaw = (list.find((x) => x.RunningKernel) || {}).RunningKernel;
    if (!runningRaw) return null;
    const running = String(runningRaw).replace(/-pve.*$/, '');
    const num = (v) => v.split(/[.-]/).map(Number);
    const cmp = (a, b) => {
      const x = num(a);
      const y = num(b);
      for (let k = 0; k < Math.max(x.length, y.length); k++) if ((x[k] || 0) !== (y[k] || 0)) return (x[k] || 0) - (y[k] || 0);
      return 0;
    };
    const installed = list.map((x) => /^proxmox-kernel-(\d+\.\d+\.\d+-\d+)-pve/.exec(x.Package)).filter(Boolean).map((m) => m[1]).sort(cmp);
    const newest = installed[installed.length - 1];
    return newest && cmp(newest, running) > 0 ? { running, newest } : null;
  })();
  const installUpdates = async () => {
    const n = (upd.data || []).length;
    const kernel = (upd.data || []).some((p) => /kernel/.test(p.Package));
    // With shell access Tandem installs them itself, the same way Health & updates does, so no
    // separate Proxmox sign-in is needed. The upgrade console is only the fallback.
    const me = (status.servers || []).find((x) => x.id === pveId);
    if (me && me.shell) {
      const yes = await ui.confirm({
        title: `Install ${n} update${n === 1 ? '' : 's'} on ${nodes.length > 1 ? 'every node of this cluster' : node}?`,
        body: `Tandem installs them over its shell access, keeping your configuration files and answering no questions. Running machines keep running.${nodes.length > 1 ? ' The nodes are updated one at a time.' : ''} Follow it on Health & updates.`,
        warning: kernel ? 'This includes a new kernel, which only takes effect after a restart. Tandem does not restart the host; it reminds you here.' : undefined,
        action: 'Install updates',
      });
      if (yes && (await ui.act(() => fleetAction('start', { servers: [{ id: pveId }], reboot: false }), 'Update started'))) window.location.hash = '/fleet';
      return;
    }
    const ok = await ui.confirm({
      title: `Install ${n} update${n === 1 ? '' : 's'} on ${node}?`,
      body: 'This opens the Proxmox upgrade console in a new tab. It only works if this browser is signed in to the Proxmox web interface: if it shows "No ticket", sign in to Proxmox in that tab and open it again. Press Y and Enter when it asks to continue. Running machines keep running while packages install. (With shell access set up on the Servers page, Tandem installs updates itself instead.)',
      warning: kernel ? 'This update includes a new kernel. It only takes effect after you restart the host; Tandem will remind you here.' : undefined,
      action: 'Open upgrade console',
    });
    if (!ok) return;
    window.open(`${status.proxmox.url}/?console=upgrade&node=${encodeURIComponent(node)}&xtermjs=1`, '_blank', 'noopener');
    ui.toast('When the console says it is finished, come back and press Check for updates.');
  };
  const restartSvc = async (x) => {
    const ok = await ui.confirm({ title: `Restart ${x.name}?`, body: x.desc, action: 'Restart service' });
    if (!ok) return;
    await ui.act(async () => waitTask(node, await pve.post(`/nodes/${node}/services/${x.service}/restart`)), `${x.name} restarted`);
    svc.reload();
  };

  const offNode = nodes.find((n) => n.node === node && n.status !== 'online');
  if (offNode) {
    return (
      <Page scope="pve" eyebrow="Proxmox" title="Host & updates" lede="The physical machine Proxmox runs on." actions={<NodePicker nodes={nodes} value={node} onChange={setPicked} />}>
        <div className="empty"><strong>{node} is offline</strong>The rest of the cluster cannot reach it, so there is nothing to show or change here until it is switched on again. Its virtual machines and containers stay listed, but cannot be started elsewhere unless you move them.</div>
      </Page>
    );
  }
  return (
    <Page
      scope="pve"
      eyebrow="Proxmox"
      title="Host & updates"
      lede="The physical machine Proxmox runs on."
      actions={<><NodePicker nodes={nodes} value={node} onChange={setPicked} />{status.shell && <Btn kind="primary" onClick={async () => { if (status.curPve && !status.curPve.shell && !status.demo && (await askShell(ui, status.curPve, `Give Tandem shell access to ${status.curPve.name} and this opens without signing in. Choose "Not now" to sign in by hand.`))) await status.refresh(); ui.view({ title: `Shell: ${node}`, content: <Term params={{ target: 'pve', kind: 'node', node }} /> }); }}>Open shell</Btn>}<Btn onClick={() => power('reboot')}>Restart host</Btn><Btn kind="danger" onClick={() => power('shutdown')}>Shut down host</Btn></>}
    >
      <Loading state={st}>
        {s && (
          <>
            <div className="panel-grid">
              <div className="panel wide">
                <div className="rings vitals three" style={{ padding: 0 }}>
                  <Ring label="Processor" value={(s.cpu || 0) * 100} size={118} aside={(
                    <>
                      <b className="vital-title" title={s.cpuinfo && s.cpuinfo.model}>{cpuName(s.cpuinfo && s.cpuinfo.model)}</b>
                      {s.cpuinfo && <span>{s.cpuinfo.cores ? `${(s.cpuinfo.cores || 0) * (s.cpuinfo.sockets || 1)} cores, ` : ''}{s.cpuinfo.cpus} threads{cpuClock(s.cpuinfo.model) ? ` · ${cpuClock(s.cpuinfo.model)}` : s.cpuinfo.mhz ? ` · ${(Number(s.cpuinfo.mhz) / 1000).toFixed(2)} GHz` : ''}</span>}
                      {(() => { const lw = loadWords(s.loadavg, s.cpuinfo && s.cpuinfo.cpus); return lw && <span title={lw.title}>{lw.text}</span>; })()}
                      {s.uptime != null && <span className="muted">Up {duration(s.uptime)}</span>}
                    </>
                  )} />
                  <Ring label="Memory" value={pct(s.memory.used, s.memory.total)} size={118} aside={(
                    <>
                      <b className="vital-title">{bytes(s.memory.total)} of memory</b>
                      <span className="num">{bytes(s.memory.used)} in use</span>
                      <span className="num">{bytes(s.memory.free != null ? s.memory.free : s.memory.total - s.memory.used)} free</span>
                      {s.swap && s.swap.total ? <span className="muted num">Swap {bytes(s.swap.used)} of {bytes(s.swap.total)}</span> : null}
                    </>
                  )} />
                  {s.rootfs && <Ring label="System disk" value={pct(s.rootfs.used, s.rootfs.total)} size={118} aside={(
                    <>
                      <b className="vital-title">{bytes(s.rootfs.total)} system disk</b>
                      <span className="num">{bytes(s.rootfs.used)} used</span>
                      <span className="num">{bytes(s.rootfs.avail != null ? s.rootfs.avail : s.rootfs.total - s.rootfs.used)} free</span>
                    </>
                  )} />}
                </div>
              </div>
              <div className="panel"><AreaChart title="Processor, last hour" times={rt} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: rr.map((x) => (x.cpu != null ? x.cpu * 100 : null)) }, { name: 'Waiting on disks', color: 'var(--m-io-w)', values: rr.map((x) => (x.iowait != null ? x.iowait * 100 : null)) }]} /></div>
              <div className="panel"><AreaChart title="Memory, last hour" times={rt} max={s.memory.total} format={bytes} series={[{ name: 'Memory', color: 'var(--m-mem)', values: rr.map((x) => x.memused) }]} /></div>
              <div className="panel"><AreaChart title="Network, last hour" times={rt} format={rate} series={[{ name: 'In', color: 'var(--m-net-in)', values: rr.map((x) => x.netin) }, { name: 'Out', color: 'var(--m-net-out)', values: rr.map((x) => x.netout) }]} /></div>
            </div>
            <Facts
              items={[
                ['Name', node],
                ['Proxmox version', String(s.pveversion || '').split('/')[1] || s.pveversion],
                ['Kernel', s['current-kernel'] && s['current-kernel'].release],
                ['Processor', s.cpuinfo && `${s.cpuinfo.model} (${s.cpuinfo.cpus} threads)`],
                ['Running for', duration(s.uptime)],
              ]}
            />
          </>
        )}
      </Loading>
      <Section
        title="Updates"
        hint={((status.servers || []).find((x) => x.id === pveId) || {}).shell ? 'Tandem installs updates over its shell access, keeping your configuration files, and tells you when a restart is needed to finish.' : 'Without shell access, updates install in Proxmox\'s own upgrade console, which needs this browser signed in to Proxmox. Set up shell access on the Servers page and Tandem installs them itself.'}
        actions={<><Btn onClick={check}>Check for updates</Btn>{upd.data && upd.data.length > 0 && <Btn kind="primary" onClick={installUpdates}>Install {upd.data.length} update{upd.data.length === 1 ? '' : 's'}</Btn>}</>}
      >
        {reboot && (
          <div className="panel panel-split" style={{ marginBottom: 16 }}>
            <Ring label="to finish" value={100} text="Restart" size={104} tone="warn" />
            <div>
              <h3 style={{ fontSize: 19 }}>A restart is needed to finish an update</h3>
              <p className="muted" style={{ margin: '4px 0 12px' }}>The host is running kernel {reboot.running}, and the newer {reboot.newest} is installed and waiting. Everything on this host is unavailable for a few minutes while it restarts.</p>
              <Btn onClick={() => power('reboot')}>Restart host now</Btn>
            </div>
          </div>
        )}
        <Loading state={upd}>
          <Table
            rows={upd.data}
            rowKey={(p) => p.Package}
            onRow={(p) => ui.view({ title: `What changed in ${p.Package}`, content: <Changelog node={node} name={p.Package} version={p.Version} /> })}
            empty="Up to date"
            emptyHint="No updates are waiting, as of the last check."
            cols={[
              { key: 'Package', head: 'Package', cls: 'name', cell: (p) => (<>{p.Package}<span className="sub">{p.Title}</span></>) },
              { key: 'OldVersion', head: 'Installed', cls: 'mono' },
              { key: 'Version', head: 'Available', cls: 'mono' },
              { key: 'kind', head: '', right: true, cell: (p) => (/kernel/.test(p.Package) ? <span className="tag">Needs a restart</span> : null) },
            ]}
          />
        </Loading>
      </Section>
      <Section title="Disks" hint="The drives in this host, with the health report each one keeps about itself (SMART). Choose a disk for every detail.">
        <HostDisks state={dk} where={node} serverId={pveId} shell={pveShell} />
      </Section>
      <Section title="Services" hint="The background programs that make Proxmox work. You should rarely need to touch these.">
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
    </Page>
  );
}
