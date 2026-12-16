import React, { useContext, useState } from 'react';
import { pveOf, setServer, tnOf } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { ago, alertText, bytes, duration, pct, toDate } from '../format.js';
import { Btn, EmbedCtx, Loading, Meter, MoreBtn, Page, Search, Section, Status, Table, useUI } from '../ui.jsx';
import { ApiScope, ServerScope } from '../scope.jsx';
import { MigrateGuest } from './transfer.jsx';
import { Ring } from '../charts.jsx';
import { KindBadge, guestTone, guestWord } from './pve.jsx';
import { ALERT_TONE, POOL_WORD, diskReason, diskRowClass, poolTone, scrubLine, smartVerdict, SmartDetails } from './tn.jsx';

// "All servers" pages: one list across every server of a kind, so nobody has
// to click through each server to see the whole picture. Opening anything
// here jumps to that server's own page.

// Ask every server the same question. A server that does not answer is
// reported by name instead of hiding the others.
async function fromAll(servers, ask) {
  const out = await Promise.all(servers.map((s) => ask(s).then((data) => ({ s, data }), (e) => ({ s, error: e.message }))));
  return { ok: out.filter((x) => !x.error), down: out.filter((x) => x.error) };
}
const scopeWord = (status, kind) => { const every = status.servers.filter((x) => x.kind === kind).length; const n = status.shown[kind].length; return n === every ? 'all servers' : `${n} of ${every} servers`; };
const Unreachable = ({ down }) => down.map((d) => <div className="banner bad" key={d.s.id}><strong>{d.s.name}:</strong> {d.error}</div>);
const ServerTag = ({ s, kind }) => <span className={`tag kind-${kind}`}>{s.name}</span>;

/* ---------- Proxmox: every VM and container ---------- */
export function AllGuests() {
  const status = useContext(StatusCtx);
  const ui = useUI();
  const servers = status.shown.pve;
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState(() => { const f = sessionStorage.getItem('tandem-guest-filter'); sessionStorage.removeItem('tandem-guest-filter'); return ['running', 'stopped'].includes(f) ? f : 'all'; });
  const [kind, setKind] = useState('all');
  const st = useLive(() => fromAll(servers, (s) => pveOf(s.id).get('/cluster/resources', { type: 'vm' })), [], 6000);
  const all = st.data ? st.data.ok.flatMap((x) => x.data.filter((g) => !g.template).map((g) => ({ ...g, server: x.s }))).sort((a, b) => a.server.name.localeCompare(b.server.name) || a.vmid - b.vmid) : [];
  const rows = all.filter(
    (g) =>
      (filter === 'all' || (filter === 'running' ? g.status === 'running' : g.status !== 'running')) &&
      (kind === 'all' || g.type === kind) &&
      (!q || `${g.name} ${g.vmid} ${g.server.name}`.toLowerCase().includes(q.toLowerCase()))
  );
  const running = all.filter((g) => g.status === 'running').length;
  const open = (g) => { status.select('pve', g.server.id, true); window.location.hash = `/pve/guest/${g.node}/${g.type}/${g.vmid}`; };
  // Tick several machines, on any servers, and start or shut them all down.
  const [picked, setPicked] = useState(() => new Set());
  const keyOf = (g) => `${g.server.id}/${g.id}`;
  const flip = (g) => setPicked((old) => { const n = new Set(old); if (n.has(keyOf(g))) n.delete(keyOf(g)); else n.add(keyOf(g)); return n; });
  const chosen = all.filter((g) => picked.has(keyOf(g)));
  const bulk = async (verb) => {
    const todo = chosen.filter((g) => (verb === 'start' ? g.status !== 'running' : g.status === 'running'));
    if (!todo.length) return ui.toast(verb === 'start' ? 'They are all running already.' : 'None of them is running.', 'bad');
    const ok = await ui.confirm({
      title: `${verb === 'start' ? 'Start' : 'Shut down'} ${todo.length} machine${todo.length === 1 ? '' : 's'}?`,
      body: todo.map((g) => `${g.name || `ID ${g.vmid}`} (${g.server.name})`).join(', '),
      action: verb === 'start' ? 'Start them' : 'Shut them down',
      danger: verb !== 'start',
    });
    if (!ok) return;
    const res = await Promise.allSettled(todo.map((g) => pveOf(g.server.id).post(`/nodes/${g.node}/${g.type}/${g.vmid}/status/${verb}`, verb === 'shutdown' ? { timeout: 300 } : undefined)));
    const failed = res.filter((r) => r.status === 'rejected').length;
    ui.toast(failed ? `${todo.length - failed} of ${todo.length} ${verb === 'start' ? 'starting' : 'shutting down'}; ${failed} refused.` : `${todo.length} machine${todo.length === 1 ? '' : 's'} ${verb === 'start' ? 'starting' : 'shutting down'}.`, failed ? 'bad' : 'good');
    setPicked(new Set());
    setTimeout(st.reload, 2500);
    setTimeout(st.reload, 9000);
  };
  const power = (g, verb, done) => async () => {
    const name = g.name || `ID ${g.vmid}`;
    if (verb === 'stop') {
      const ok = await ui.confirm({ title: `Force stop ${name} on ${g.server.name}?`, body: 'This is like pulling the power cord. Anything not saved inside it is lost. Use Shut down when you can.', action: 'Force stop', danger: true });
      if (!ok) return;
    }
    // shutdown and restart get five minutes: TrueNAS, Windows and the like need more than Proxmox's default one
    await ui.act(() => pveOf(g.server.id).post(`/nodes/${g.node}/${g.type}/${g.vmid}/status/${verb}`, verb === 'shutdown' || verb === 'reboot' ? { timeout: 300 } : undefined).catch((e) => { throw new Error(/can't lock file/.test(String(e.message)) ? `Proxmox is still busy with an earlier action on ${name}. Wait for it to finish, then try again.` : e.message); }), `${name} on ${g.server.name}: ${done}`);
    setTimeout(st.reload, 2500);
    setTimeout(st.reload, 8000);
  };
  // one list for the row's right-click and its "more" button
  const guestMenu = (g) => [
            { label: `Open on ${g.server.name}`, onClick: () => open(g) },
            { label: 'Move to another node', onClick: () => ui.custom((close) => <MigrateGuest guest={g} from={g.server} servers={status.servers.filter((x) => x.kind === 'pve')} close={close} />).then((ok) => ok && st.reload()) },
            '-',
            g.status !== 'running' && { label: 'Start', onClick: power(g, 'start', 'starting') },
            g.status === 'running' && { label: 'Restart', onClick: power(g, 'reboot', 'restarting') },
            g.status === 'running' && { label: 'Shut down', onClick: power(g, 'shutdown', 'shutting down') },
            g.status === 'running' && { label: 'Force stop', danger: true, onClick: power(g, 'stop', 'force stopped') },
  ];
  return (
    <Page scope="pve" eyebrow={`Proxmox · ${scopeWord(status, 'pve')}`} title="Virtual machines & containers" lede={`Everything running on your ${servers.length} Proxmox servers, in one list. Choose a machine to open it on its own server.`}>
      {st.data && <Unreachable down={st.data.down} />}
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Filter">
          {[['all', `All ${all.length}`], ['running', `Running ${running}`], ['stopped', `Stopped ${all.length - running}`]].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Kind">
          {[['all', 'Both kinds'], ['qemu', `Virtual machines ${all.filter((g) => g.type === 'qemu').length}`], ['lxc', `LXC containers ${all.filter((g) => g.type === 'lxc').length}`]].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>
          ))}
        </div>
        <Search value={q} onChange={setQ} placeholder="Search by name, ID or server" />
      </div>
      {chosen.length > 0 && (
        <div className="bulk-bar">
          <b>{chosen.length} selected</b>
          <Btn sm kind="primary" onClick={() => bulk('start')}>Start</Btn>
          <Btn sm onClick={() => bulk('shutdown')}>Shut down</Btn>
          <Btn sm onClick={() => setPicked(new Set())}>Clear</Btn>
        </div>
      )}
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(g) => `${g.server.id}/${g.id}`}
          onRow={open}
          onContext={(g, e) => ui.menu(e, guestMenu(g))}
          empty="No virtual machines or containers match"
          cols={[
            { key: 'pick', head: '', width: 34, sort: (g) => (picked.has(keyOf(g)) ? 0 : 1), cell: (g) => <input type="checkbox" aria-label={`Select ${g.name || g.vmid}`} checked={picked.has(keyOf(g))} onClick={(e) => e.stopPropagation()} onChange={() => flip(g)} /> },
            { key: 'kind', head: 'Kind', width: 96, sort: (g) => g.type, cell: (g) => <KindBadge type={g.type} /> },
            { key: 'name', head: 'Name', cls: 'name', sort: (g) => g.name, cell: (g) => (<>{g.name || '(unnamed)'}<span className="sub">ID {g.vmid}{g.node ? ` · on ${g.node}` : ''}</span></>) },
            { key: 'server', head: 'Server', sort: (g) => g.server.name, cell: (g) => <ServerTag s={g.server} kind="pve" /> },
            { key: 'status', head: 'Status', sort: (g) => guestWord(g), cell: (g) => <Status tone={guestTone(g)}>{guestWord(g)}</Status> },
            { key: 'cpu', head: 'Processor', width: 130, sort: (g) => (g.status === 'running' ? g.cpu || 0 : null), cell: (g) => (g.status === 'running' ? <Meter compact metric="cpu" value={(g.cpu || 0) * 100} text={`${((g.cpu || 0) * 100).toFixed(0)}%`} /> : '-') },
            { key: 'mem', head: 'Memory', width: 140, sort: (g) => (g.status === 'running' ? g.mem || 0 : null), cell: (g) => (g.status === 'running' ? <Meter compact metric="mem" value={pct(g.mem, g.maxmem)} text={`${bytes(g.mem)} / ${bytes(g.maxmem)}`} /> : '-') },
            { key: 'disk', head: 'Disk', width: 140, cls: 'hide-below-1340', hideBelow: 1340, sort: (g) => (g.type === 'lxc' && g.status === 'running' && g.maxdisk ? g.disk / g.maxdisk : null), cell: (g) => (g.type === 'lxc' && g.status === 'running' && g.maxdisk ? <Meter compact metric="disk" value={pct(g.disk, g.maxdisk)} text={`${bytes(g.disk)} / ${bytes(g.maxdisk)}`} /> : g.maxdisk ? <span className="muted num" title={g.type === 'qemu' ? 'Proxmox knows how big a virtual machine\'s disk is, but not how full it is inside.' : 'Its size. How full it is shows while it runs.'}>{bytes(g.maxdisk)}</span> : '-') },
            { key: 'up', head: 'Running for', cls: 'num hide-below-1560', hideBelow: 1560, sort: (g) => (g.status === 'running' ? g.uptime || 0 : null), cell: (g) => (g.status === 'running' ? duration(g.uptime) : '-') },
            {
              key: 'act', head: '', right: true,
              cell: (g) => (
                <div className="row-actions">
                  {g.status !== 'running' && <Btn sm kind="primary" onClick={power(g, 'start', 'starting')}>Start</Btn>}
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

/* ---------- TrueNAS: every pool and every disk ---------- */
export function AllPools() {
  const status = useContext(StatusCtx);
  const servers = status.shown.tn;
  const st = useLive(() => fromAll(servers, async (s) => {
    const tn = tnOf(s.id);
    const [pools, disks, temps] = await Promise.all([tn('pool.query'), tn('disk.query', [], { extra: { pools: true } }), tn('disk.temperatures', []).catch(() => ({}))]);
    return { pools, disks: disks.map((d) => ({ ...d, temp: temps ? temps[d.name] : null })) };
  }), [], 30000);
  // Health reports go through each server's shell and take a few seconds, so they load on their own.
  const smart = useLive(() => fromAll(servers, (s) => tnOf(s.id)('tandem.smart').then((r) => (Array.isArray(r) ? r : []))), [], 180000);
  const smartOf = (sid, name) => { const hit = smart.data && smart.data.ok.find((x) => x.s.id === sid); return hit ? hit.data.find((m) => m.name === name) : null; };
  // Pools and disks are managed on this same page for one server, so opening one switches the view to that server.
  const go = (s, path) => { status.select('tn', s.id); window.location.hash = path; };
  // A disk opens its health report here, talking to the server it belongs to.
  const ui = useUI();
  const disk = (d) => {
    setServer('tn', d.server.id); // the self-test buttons inside start from the current server
    ui.view({ title: `Disk ${d.name} on ${d.server.name}`, content: <ApiScope tn={d.server}><SmartDetails name={d.name} onDone={smart.reload} /></ApiScope> });
  };
  const pools = st.data ? st.data.ok.flatMap((x) => x.data.pools.map((p) => ({ ...p, server: x.s }))) : [];
  const disks = st.data ? st.data.ok.flatMap((x) => x.data.disks.map((d) => ({ ...d, server: x.s }))).sort((a, b) => a.server.name.localeCompare(b.server.name) || a.name.localeCompare(b.name, undefined, { numeric: true })) : [];
  const size = pools.reduce((a, p) => a + (p.size || 0), 0);
  const used = pools.reduce((a, p) => a + (p.allocated || 0), 0);
  return (
    <Page scope="tn" eyebrow={`TrueNAS · ${scopeWord(status, 'tn')}`} title="Pools & disks" lede={`Every pool and disk on your ${servers.length} TrueNAS servers${size ? `: ${bytes(used)} used of ${bytes(size)}` : ''}. Choose one to manage it on its own server.`}>
      {st.data && <Unreachable down={st.data.down} />}
      <Loading state={st}>
        {pools.map((p) => (
          <div className="panel pool-card click" key={`${p.server.id}/${p.name}`} role="link" tabIndex={0} data-ctx-open={`Open on ${p.server.name}`} onClick={(e) => { if (!e.target.closest('button, a')) go(p.server, '/tn/storage'); }}>
            <Ring label="used" value={pct(p.allocated, p.size)} sub={`${bytes(p.allocated)} / ${bytes(p.size)}`} size={104} />
            <div className="pool-main">
              <div className="pool-title" style={{ marginBottom: 6 }}>
                <h2>{p.name}</h2>
                <ServerTag s={p.server} kind="tn" />
                <Status tone={poolTone(p)}>{p.status === 'ONLINE' && !p.healthy ? 'Needs attention' : POOL_WORD[p.status] || p.status}</Status>
              </div>
              <span className="muted small">{scrubLine(p.scan)} · {bytes((p.size || 0) - (p.allocated || 0))} free</span>
            </div>
            <Btn sm onClick={() => go(p.server, '/tn/storage')}>Manage</Btn>
          </div>
        ))}
        {st.data && pools.length === 0 && <div className="empty"><strong>No pools found</strong></div>}
        <Section title="Disks" hint="Every drive on every server. Health comes from the report each drive keeps about itself (SMART).">
          <Table
            rows={smart.data ? [...disks].sort((x, y) => ({ bad: 0, warn: 1 }[smartVerdict(smartOf(x.server.id, x.name)).tone] ?? 2) - ({ bad: 0, warn: 1 }[smartVerdict(smartOf(y.server.id, y.name)).tone] ?? 2)) : disks}
            rowKey={(d) => `${d.server.id}/${d.identifier || d.name}`}
            rowClass={(d) => (smart.data ? diskRowClass(smartVerdict(smartOf(d.server.id, d.name))) : '')}
            onRow={disk}
            empty="No disks found"
            cols={[
              { key: 'name', head: 'Disk', cls: 'name', cell: (d) => (<>{d.name}<span className="sub">{d.model || 'Unknown model'}</span></>) },
              { key: 'server', head: 'Server', sort: (d) => d.server.name, cell: (d) => <ServerTag s={d.server} kind="tn" /> },
              { key: 'serial', head: 'Serial', cls: 'mono' },
              { key: 'pool', head: 'Pool', sort: (d) => d.pool, cell: (d) => d.pool || <span className="muted">Not in a pool</span> },
              { key: 'size', head: 'Size', cls: 'num', right: true, sort: (d) => d.size, cell: (d) => bytes(d.size) },
              { key: 'temp', head: 'Temp', cls: 'num', right: true, sort: (d) => d.temp, cell: (d) => (d.temp != null ? <span style={d.temp >= 50 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{d.temp} °C</span> : '-') },
              {
                key: 'health', head: 'Health', sort: (d) => ({ bad: 0, warn: 1, good: 2, off: 3 }[smartVerdict(smartOf(d.server.id, d.name)).tone]),
                cell: (d) => {
                  if (smart.loading && !smart.data) return <span className="muted">Reading…</span>;
                  const v = smartVerdict(smartOf(d.server.id, d.name));
                  return <span title={v.why}><Status tone={v.tone}>{v.word}</Status>{(v.tone === 'bad' || v.tone === 'warn') && <span className="sub disk-why">{diskReason(v)}</span>}</span>;
                },
              },
            ]}
          />
        </Section>
      </Loading>
    </Page>
  );
}

/* ---------- TrueNAS: every alert ---------- */
export function AllAlerts() {
  const status = useContext(StatusCtx);
  const ui = useUI();
  const servers = status.shown.tn;
  const st = useLive(() => fromAll(servers, (s) => tnOf(s.id)('alert.list')), [], 15000);
  const rows = st.data ? st.data.ok.flatMap((x) => x.data.map((a) => ({ ...a, server: x.s }))).sort((a, b) => (toDate(b.datetime) || 0) - (toDate(a.datetime) || 0)) : [];
  const active = rows.filter((a) => !a.dismissed);
  const dismissed = rows.filter((a) => a.dismissed);
  const set = async (a, dismiss) => {
    await ui.act(() => tnOf(a.server.id)(dismiss ? 'alert.dismiss' : 'alert.restore', a.uuid), dismiss ? 'Alert dismissed' : 'Alert restored');
    st.reload();
  };
  const setAll = async (list, dismiss) => {
    const serious = list.filter((a) => !/^(INFO|NOTICE)$/.test(String(a.level)));
    if (dismiss && serious.length) {
      const ok = await ui.confirm({
        title: `Dismiss all ${list.length} alerts on every server?`,
        body: `${serious.length} of them ${serious.length === 1 ? 'is a warning or an error' : 'are warnings or errors'}, not just notices. Dismissing hides them; it does not fix what caused them.`,
        action: 'Dismiss all',
      });
      if (!ok) return;
    }
    let failed = 0;
    for (const a of list) {
      try {
        await tnOf(a.server.id)(dismiss ? 'alert.dismiss' : 'alert.restore', a.uuid);
      } catch {
        failed += 1;
      }
    }
    if (failed) ui.toast(`${list.length - failed} of ${list.length} ${dismiss ? 'dismissed' : 'restored'}; ${failed} could not be changed.`, 'bad');
    else ui.toast(`${list.length} alert${list.length === 1 ? '' : 's'} ${dismiss ? 'dismissed' : 'restored'}`);
    st.reload();
  };
  const cols = (dismiss) => [
    { key: 'level', head: 'Level', width: 120, sort: (a) => a.level, cell: (a) => <Status tone={ALERT_TONE[a.level] || 'off'}>{String(a.level).charAt(0) + String(a.level).slice(1).toLowerCase()}</Status> },
    { key: 'server', head: 'Server', sort: (a) => a.server.name, cell: (a) => <ServerTag s={a.server} kind="tn" /> },
    { key: 'text', head: 'What TrueNAS says', cell: (a) => <span style={{ whiteSpace: 'pre-wrap' }}>{alertText(a)}</span> },
    { key: 'when', head: 'Since', sort: (a) => { const d = a.datetime; return d && typeof d === 'object' ? d.$date : d; }, cell: (a) => ago(a.datetime) },
    { key: 'act', head: '', right: true, cell: (a) => <Btn sm onClick={() => set(a, dismiss)}>{dismiss ? 'Dismiss' : 'Restore'}</Btn> },
  ];
  return (
    <Page scope="tn" eyebrow={`TrueNAS · ${scopeWord(status, 'tn')}`} title="Alerts" lede={`What your ${servers.length} TrueNAS servers want you to know about. Dismissing an alert hides it; it does not fix the cause.`} actions={active.length > 1 ? <Btn onClick={() => setAll(active, true)}>Dismiss all {active.length}</Btn> : null}>
      {st.data && <Unreachable down={st.data.down} />}
      <Loading state={st}>
        <Table rows={active} rowKey={(a) => `${a.server.id}/${a.uuid}`} empty="All clear" emptyHint="None of your servers has anything to report." cols={cols(true)} />
        {dismissed.length > 0 && (
          <Section title="Dismissed" actions={dismissed.length > 1 ? <Btn sm onClick={() => setAll(dismissed, false)}>Restore all {dismissed.length}</Btn> : null}>
            <Table rows={dismissed} rowKey={(a) => `${a.server.id}/${a.uuid}`} cols={cols(false)} />
          </Section>
        )}
      </Loading>
    </Page>
  );
}

/* ---------- any page, once per server, on one screen ---------- */
// For pages where a merged table would lose too much (trees, forms, cards):
// each server's own page, complete and working, one under the other.
export function Stacked({ kind, title, lede, render }) {
  const status = useContext(StatusCtx);
  const servers = status.shown[kind];
  const word = kind === 'pve' ? 'Proxmox' : 'TrueNAS';
  return (
    <Page scope={kind} eyebrow={`${word} · ${scopeWord(status, kind)}`} title={title} lede={lede}>
      {servers.map((s) => (
        <ServerScope key={s.id} pve={kind === 'pve' ? s : status.curPve} tn={kind === 'tn' ? s : status.curTn}>
          <EmbedCtx.Provider value={true}>
            <section className="stack-server">
              {s.problem ? <div className="banner bad"><strong>{s.name}:</strong> {s.problem}</div> : render()}
            </section>
          </EmbedCtx.Provider>
        </ServerScope>
      ))}
    </Page>
  );
}
