import React, { useContext, useState } from 'react';
import { StatusCtx } from '../ctx.js';
import { hostCronAction, tn } from '../api.js';
import { snap, useApi } from '../scope.jsx';
import { useLive } from '../hooks.js';
import { bytes } from '../format.js';
import { Btn, Facts, Loading, MoreBtn, Page, Section, Status, Switch, Table, useUI } from '../ui.jsx';
import { AreaChart } from '../charts.jsx';
import { cronWords } from './tn.jsx';

/* ---------- Cron jobs ---------- */

const DAYS = [['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday'], ['4', 'Thursday'], ['5', 'Friday'], ['6', 'Saturday'], ['0', 'Sunday']];

// Work out which simple preset (if any) a cron schedule matches.
function presetOf(s) {
  const num = (x) => /^\d+$/.test(String(x));
  if (!s) return 'daily';
  if (s.dom === '*' && s.month === '*' && s.dow === '*' && s.hour === '*' && num(s.minute)) return 'hourly';
  if (s.dom === '*' && s.month === '*' && s.dow === '*' && num(s.hour) && num(s.minute)) return 'daily';
  if (s.dom === '*' && s.month === '*' && num(s.dow) && num(s.hour) && num(s.minute)) return 'weekly';
  if (num(s.dom) && s.month === '*' && s.dow === '*' && num(s.hour) && num(s.minute)) return 'monthly';
  return 'custom';
}

function buildSchedule(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v.time || '').trim());
  const hour = m ? String(Math.min(23, Number(m[1]))) : '0';
  const minute = m ? String(Math.min(59, Number(m[2]))) : '0';
  if (v.when === 'hourly') return { minute, hour: '*', dom: '*', month: '*', dow: '*' };
  if (v.when === 'daily') return { minute, hour, dom: '*', month: '*', dow: '*' };
  if (v.when === 'weekly') return { minute, hour, dom: '*', month: '*', dow: v.dow || '1' };
  if (v.when === 'monthly') return { minute, hour, dom: String(Math.max(1, Math.min(31, Number(v.dom) || 1))), month: '*', dow: '*' };
  const p = String(v.custom || '').trim().split(/\s+/);
  if (p.length !== 5) throw new Error('A custom schedule needs five parts: minute hour day month weekday (for example 0 3 * * 1).');
  return { minute: p[0], hour: p[1], dom: p[2], month: p[3], dow: p[4] };
}

export function Cron() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const st = useLive(() => tn('cronjob.query'), [], 20000);
  const rows = (st.data || []).sort((a, b) => a.id - b.id);

  const form = async (job) => {
    const s = job ? job.schedule : null;
    const v = await ui.ask({
      title: job ? 'Edit scheduled task' : 'New scheduled task',
      body: 'TrueNAS runs the command on the schedule you pick. Commands run with full power on the server, so only add ones you understand.',
      fields: [
        { name: 'description', label: 'What it is for', required: true, value: job ? job.description : '', placeholder: 'Nightly cleanup' },
        { name: 'command', label: 'Command', required: true, value: job ? job.command : '', placeholder: '/mnt/tank/scripts/cleanup.sh' },
        { name: 'user', label: 'Run as user', required: true, value: job ? job.user : 'root' },
        { name: 'when', label: 'How often', type: 'select', value: presetOf(s), options: [['hourly', 'Every hour'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['custom', 'Custom (cron format)']] },
        { name: 'time', show: (f) => f.when !== 'custom', label: (f) => (f.when === 'hourly' ? 'Minutes past the hour (as 00:MM)' : 'At what time (24-hour, HH:MM)'), value: s && /^\d+$/.test(s.minute) ? `${/^\d+$/.test(s.hour) ? String(s.hour).padStart(2, '0') : '00'}:${String(s.minute).padStart(2, '0')}` : '03:00', help: (f) => (f.when === 'hourly' ? 'Only the minutes are used: 00:15 runs at a quarter past every hour.' : undefined) },
        { name: 'dow', show: (f) => f.when === 'weekly', label: 'Day of the week', type: 'select', value: s && /^\d+$/.test(s.dow) ? String(Number(s.dow) % 7) : '1', options: DAYS },
        {
          name: 'dom', show: (f) => f.when === 'monthly', label: 'Day of the month', type: 'select',
          value: s && /^\d+$/.test(s.dom) ? String(Math.min(31, Number(s.dom))) : '1',
          options: Array.from({ length: 31 }, (_, k) => [String(k + 1), k + 1 === 29 ? '29 (skips February, except in leap years)' : k + 1 === 30 ? '30 (skips February)' : k + 1 === 31 ? '31 (only the 7 months that have a 31st)' : String(k + 1)]),
          help: (f) => (Number(f.dom) > 28 ? 'A month without this day is skipped: the task does not run that month. To run at the end of every month whatever its length, pick the 1st instead (it runs just after each month ends).' : 'Days 1 to 28 exist in every month, so the task runs every month.'),
        },
        { name: 'custom', show: (f) => f.when === 'custom', required: true, label: 'Custom schedule (cron format)', value: s ? `${s.minute} ${s.hour} ${s.dom} ${s.month} ${s.dow}` : '', placeholder: '0 3 * * 1', help: 'minute hour day month weekday' },
        { name: 'enabled', type: 'checkbox', label: 'Switched on', value: job ? job.enabled : true },
      ],
      action: job ? 'Save' : 'Create task',
    });
    if (!v) return;
    let schedule;
    try {
      schedule = buildSchedule(v);
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const data = { description: v.description.trim(), command: v.command.trim(), user: v.user.trim(), schedule, enabled: !!v.enabled };
    await ui.act(() => (job ? tn('cronjob.update', job.id, data) : tn('cronjob.create', data)), job ? 'Task saved' : 'Task created');
    st.reload();
  };
  const run = async (job) => {
    const ok = await ui.confirm({ title: `Run "${job.description || job.command}" now?`, body: 'It runs once, right away, in addition to its normal schedule.', action: 'Run now' });
    if (!ok) return;
    await ui.act(() => tn('cronjob.run', job.id, false), 'Started. Follow it under System, Recent jobs.');
  };
  const remove = async (job) => {
    const ok = await ui.confirm({ title: `Delete "${job.description || job.command}"?`, body: 'The task is removed and will not run again. The script or program it ran is not deleted.', action: 'Delete task', danger: true });
    if (!ok) return;
    await ui.act(() => tn('cronjob.delete', job.id), 'Task deleted');
    st.reload();
  };
  const toggle = async (job, on) => {
    await ui.act(() => tn('cronjob.update', job.id, { enabled: on }), on ? 'Switched on' : 'Switched off');
    st.reload();
  };
  const menuFor = (j) => [
    { label: 'Edit', onClick: () => form(j) },
    { label: 'Run now', onClick: () => run(j) },
    { label: j.enabled ? 'Switch off' : 'Switch on', onClick: () => toggle(j, !j.enabled) },
    '-',
    { label: 'Delete', danger: true, onClick: () => remove(j) },
  ];

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Scheduled tasks" lede="Commands TrueNAS runs by itself on a schedule (cron jobs)." actions={<Btn kind="primary" onClick={() => form(null)}>New task</Btn>}>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(j) => j.id}
          onRow={(j) => form(j)}
          onContext={(j, e) => ui.menu(e, menuFor(j))}
          empty="No scheduled tasks"
          emptyHint="Add one to run a script or command automatically."
          cols={[
            { key: 'desc', head: 'Task', cls: 'name', cell: (j) => (<>{j.description || 'Unnamed task'}<span className="sub mono">{j.command}</span></>) },
            { key: 'when', head: 'When', cell: (j) => cronWords(j.schedule) },
            { key: 'user', head: 'Runs as', cell: (j) => j.user },
            { key: 'act', head: '', right: true, cell: (j) => (<div className="row-actions" style={{ alignItems: 'center' }}><Switch label="Switched on" checked={j.enabled} onChange={(v) => toggle(j, v)} /><MoreBtn label={`Actions for ${j.description || j.command}`} items={() => menuFor(j)} /></div>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Scheduled tasks on a Proxmox VE or backup server host ---------- */
// Read and changed over Tandem's SSH key (server/hostcron.js). Tasks made in Tandem and the
// jobs in root's own crontab can be changed; files that come from installed packages are
// shown and can be run, but are not changed.
const specOf = (sch) => `${sch.minute} ${sch.hour} ${sch.dom} ${sch.month} ${sch.dow}`;
export function HostCron({ server, noun = 'host' }) {
  const ui = useUI();
  const st = useLive(() => hostCronAction(server.id, 'list'), [server.id], 30000);
  const rows = st.data || [];
  const form = async (job) => {
    const s = job ? job.schedule : null;
    const inRoot = job && job.source === 'root crontab';
    const v = await ui.ask({
      title: job ? 'Change scheduled task' : 'New scheduled task',
      body: `The ${noun} runs the command on the schedule you pick, as root unless you say otherwise. Only add commands you understand.${inRoot ? " This task lives in root's own crontab; Tandem keeps a copy of the crontab before saving." : ''}`,
      fields: [
        ...(job && !job.managed ? [] : [{ name: 'description', label: 'What it is for', required: true, value: job ? job.description : '', placeholder: 'Nightly cleanup' }]),
        { name: 'command', label: 'Command', required: true, value: job ? job.command : '', placeholder: '/root/scripts/cleanup.sh' },
        ...(inRoot ? [] : [{ name: 'user', label: 'Run as user', required: true, value: job ? job.user : 'root' }]),
        { name: 'when', label: 'How often', type: 'select', value: s ? presetOf(s) : job ? 'custom' : 'daily', options: [['hourly', 'Every hour'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['custom', 'Custom (cron format)']] },
        { name: 'time', show: (f) => f.when !== 'custom', label: (f) => (f.when === 'hourly' ? 'Minutes past the hour (as 00:MM)' : 'At what time (24-hour, HH:MM)'), value: s && /^\d+$/.test(s.minute) ? `${/^\d+$/.test(s.hour) ? String(s.hour).padStart(2, '0') : '00'}:${String(s.minute).padStart(2, '0')}` : '03:00' },
        { name: 'dow', show: (f) => f.when === 'weekly', label: 'Day of the week', type: 'select', value: s && /^\d+$/.test(s.dow) ? String(Number(s.dow) % 7) : '1', options: DAYS },
        { name: 'dom', show: (f) => f.when === 'monthly', label: 'Day of the month', type: 'select', value: s && /^\d+$/.test(s.dom) ? String(Math.min(31, Number(s.dom))) : '1', options: Array.from({ length: 31 }, (_, k) => [String(k + 1), String(k + 1)]) },
        { name: 'custom', show: (f) => f.when === 'custom', required: true, label: 'Custom schedule (cron format)', value: job ? (s ? specOf(s) : job.spec) : '', placeholder: '0 3 * * 1', help: 'minute hour day-of-month month day-of-week, or @reboot' },
        { name: 'enabled', type: 'checkbox', label: 'Switched on', value: job ? job.enabled : true },
      ],
      action: job ? 'Save' : 'Create task',
    });
    if (!v) return;
    let spec;
    try {
      spec = v.when === 'custom' && /^@\w+$/.test(String(v.custom).trim()) ? String(v.custom).trim() : specOf(buildSchedule(v));
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const data = { description: v.description != null ? v.description.trim() : '', command: v.command.trim(), user: (v.user || 'root').trim(), spec, enabled: !!v.enabled };
    await ui.act(() => (job ? hostCronAction(server.id, 'update', { id: job.managed ? job.id : job.key, job: data }) : hostCronAction(server.id, 'create', { job: data })), job ? 'Task saved' : 'Task created');
    st.reload();
  };
  const run = async (job) => {
    const ok = await ui.confirm({ title: 'Run this task now?', body: `${job.command}\n\nIt runs once, right away, in the background on the ${noun}, in addition to its normal schedule. Its output goes to /tmp/tandem-run-${job.key}.log there.`, action: 'Run now' });
    if (ok) await ui.act(() => hostCronAction(server.id, 'run', { key: job.key }), 'Started');
  };
  const remove = async (job) => {
    const ok = await ui.confirm({ title: 'Delete this task?', body: `${job.command}\n\nIt will not run again. The script or program it ran is not deleted.${job.source === 'root crontab' ? ' A copy of the crontab is kept in /root first.' : ''}`, action: 'Delete task', danger: true });
    if (ok && (await ui.act(() => hostCronAction(server.id, 'remove', { id: job.managed ? job.id : job.key }), 'Task deleted'))) st.reload();
  };
  const toggle = async (job, on) => {
    await ui.act(() => hostCronAction(server.id, 'update', { id: job.managed ? job.id : job.key, job: { enabled: on } }), on ? 'Switched on' : 'Switched off');
    st.reload();
  };
  const canChange = (j) => j.managed || j.editable;
  const menuFor = (j) => [
    canChange(j) && { label: 'Change', onClick: () => form(j) },
    { label: 'Run now', onClick: () => run(j) },
    canChange(j) && { label: j.enabled ? 'Switch off' : 'Switch on', onClick: () => toggle(j, !j.enabled) },
    canChange(j) && '-',
    canChange(j) && { label: 'Delete', danger: true, onClick: () => remove(j) },
  ];
  const where = (j) => (j.managed ? 'Made in Tandem' : j.source === 'root crontab' ? "Root's crontab" : j.source);
  return (
    <>
      <div className="page-actions" style={{ margin: '0 0 12px' }}><Btn kind="primary" onClick={() => form(null)}>New task</Btn></div>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(j) => j.key}
          rowClass={(j) => (j.enabled ? '' : 'row-off')}
          onRow={(j) => (canChange(j) ? form(j) : run(j))}
          onContext={(j, e) => ui.menu(e, menuFor(j))}
          empty="No scheduled tasks"
          emptyHint="Add one to run a script or command automatically."
          cols={[
            { key: 'desc', head: 'Task', cls: 'name', cell: (j) => (<>{j.description || <span className="mono" style={{ fontSize: 13 }}>{j.command.length > 90 ? `${j.command.slice(0, 90)}…` : j.command}</span>}{j.description && <span className="sub mono">{j.command}</span>}{!j.enabled && <span className="sub">Switched off</span>}</>) },
            { key: 'when', head: 'When', cell: (j) => (j.schedule && j.schedule.reboot ? 'When the host starts' : j.schedule ? cronWords(j.schedule) : j.spec) },
            { key: 'user', head: 'Runs as', cell: (j) => j.user },
            { key: 'src', head: 'Where it lives', cell: (j) => <span title={canChange(j) ? 'Can be changed here' : 'Comes from an installed package or a file Tandem does not manage: shown and runnable, not changed'}>{where(j)}{!canChange(j) && <span className="sub">View only</span>}</span> },
            { key: 'act', head: '', right: true, cell: (j) => <div className="row-actions"><MoreBtn label={`Actions for ${j.description || j.command}`} items={() => menuFor(j)} /></div> },
          ]}
        />
      </Loading>
    </>
  );
}

export function PveCron() {
  const status = useContext(StatusCtx);
  const s = status.curPve;
  return (
    <Page scope="pve" eyebrow="Proxmox" title="Scheduled tasks" lede="Commands the host runs by itself on a schedule (cron jobs). Proxmox's own backup jobs are under Backups.">
      {!s ? <div className="banner">No Proxmox server has been added yet.</div> : s.shell ? <HostCron server={s} noun="host" /> : <div className="banner">Tandem needs shell access to {s.name} to read its scheduled tasks, because Proxmox has no API for them. Set it up on the Servers page.</div>}
    </Page>
  );
}

/* ---------- Network ---------- */

const IF_KIND = { PHYSICAL: 'Network port', BRIDGE: 'Bridge', LINK_AGGREGATION: 'Bond (several ports as one)', VLAN: 'VLAN' };
const NOISE = /^(veth|br-[0-9a-f]{12}$|docker\d|incusbr|vnet|tap|macvtap|kube|virbr)/;
const rate = (v) => `${bytes(v)}/s`;

export function Network() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const [showAll, setShowAll] = useState(false);
  const cfg = useLive(() => tn('network.configuration.config'), [], 30000);
  const ifs = useLive(() => tn('interface.query'), [], 15000);
  const routes = useLive(() => tn('staticroute.query').catch(() => []), [], 60000);
  const hist = useLive(() => tn('tandem.history').catch(() => []), [], 4000);
  const c = cfg.data;
  const h = hist.data || [];
  const all = ifs.data || [];
  const rows = all.filter((i) => showAll || !NOISE.test(i.name));
  const addrs = (i) => [...new Set([...((i.state && i.state.aliases) || []), ...(i.aliases || [])].filter((a) => a.type === 'INET' || a.type === 'INET6').filter((a) => !/^fe80:/i.test(a.address)).map((a) => `${a.address}/${a.netmask}`))];

  const edit = async () => {
    const v = await ui.ask({
      title: 'Network settings',
      body: 'These apply to the whole TrueNAS. A wrong gateway or DNS server stops TrueNAS reaching the internet (updates, apps, cloud backups), so double-check before saving.',
      fields: [
        { name: 'hostname', label: 'Name of this TrueNAS on the network', required: true, value: c.hostname },
        { name: 'ipv4gateway', label: 'Gateway (your router)', value: c.ipv4gateway || '', placeholder: '192.168.1.1' },
        { name: 'nameserver1', label: 'DNS server 1', value: c.nameserver1 || '', placeholder: '1.1.1.1' },
        { name: 'nameserver2', label: 'DNS server 2', value: c.nameserver2 || '', placeholder: '9.9.9.9' },
        { name: 'nameserver3', label: 'DNS server 3', value: c.nameserver3 || '', help: 'Use servers from different providers so one outage does not take out all three.' },
      ],
    });
    if (!v) return;
    const ip = (x) => x === '' || /^(\d{1,3}\.){3}\d{1,3}$/.test(x) || /^[0-9a-f:]+$/i.test(x);
    for (const k of ['ipv4gateway', 'nameserver1', 'nameserver2', 'nameserver3']) if (!ip(String(v[k]).trim())) return ui.toast(`"${v[k]}" is not a valid address.`, 'bad');
    if (!/^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(v.hostname.trim())) return ui.toast('The name can only contain letters, numbers and dashes.', 'bad');
    const data = { hostname: v.hostname.trim(), ipv4gateway: v.ipv4gateway.trim(), nameserver1: v.nameserver1.trim(), nameserver2: v.nameserver2.trim(), nameserver3: v.nameserver3.trim() };
    const changed = Object.fromEntries(Object.entries(data).filter(([k, val]) => (c[k] || '') !== val));
    if (!Object.keys(changed).length) return;
    const ok = await ui.confirm({ title: 'Save these network settings?', body: Object.entries(changed).map(([k, val]) => `${k}: ${c[k] || '(empty)'} -> ${val || '(empty)'}`).join('   '), warning: 'They take effect immediately.', action: 'Save', danger: true });
    if (!ok) return;
    await ui.act(() => tn('network.configuration.update', changed), 'Network settings saved');
    cfg.reload();
  };

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Network" lede="How TrueNAS is connected: its name, router and DNS servers, and each network port with its addresses.">
      <div className="panel-grid">
        <div className="panel">
          <div className="section-head" style={{ marginBottom: 6 }}>
            <div className="panel-title" style={{ margin: 0 }}>Settings</div>
            {c && <Btn sm onClick={edit}>Edit</Btn>}
          </div>
          <Loading state={cfg}>
            {c && (
              <dl className="guest-facts">
                {[['Name', c.hostname], ['Gateway', (c.state && c.state.ipv4gateway) || c.ipv4gateway || '-'], ['DNS 1', (c.state && c.state.nameserver1) || c.nameserver1 || '-'], ['DNS 2', (c.state && c.state.nameserver2) || c.nameserver2 || '-'], ['DNS 3', (c.state && c.state.nameserver3) || c.nameserver3 || '-']].map(([k, v]) => (
                  <div key={k}><dt>{k}</dt><dd className="mono">{v}</dd></div>
                ))}
              </dl>
            )}
          </Loading>
        </div>
        <div className="panel">
          <AreaChart title="Traffic, live" times={h.map((x) => x.t)} format={rate} height={96} series={[{ name: 'In', color: 'var(--m-net-in)', values: h.map((x) => x.rx) }, { name: 'Out', color: 'var(--m-net-out)', values: h.map((x) => x.tx) }]} />
        </div>
      </div>

      <Section title="Network ports and addresses" hint="Changing addresses, bridges or bonds is left to TrueNAS itself: it tests the change and puts things back automatically if you lose contact, which Tandem cannot do safely from outside.">
        <div className="toolbar">
          <span className="muted small">{rows.length} shown{all.length > rows.length ? `, ${all.length - rows.length} internal ones hidden` : ''}</span>
          <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show the ones Docker and virtual machines create
          </label>
        </div>
        <Loading state={ifs}>
          <Table
            rows={rows}
            rowKey={(i) => i.id}
            empty="No network ports found"
            cols={[
              { key: 'name', head: 'Name', cls: 'name', cell: (i) => (<>{i.name}{i.description && <span className="sub">{i.description}</span>}</>) },
              { key: 'kind', head: 'Kind', cell: (i) => (<>{IF_KIND[i.type] || i.type}{(i.bridge_members || i.lag_ports) && <span className="sub">uses {(i.bridge_members || i.lag_ports).join(', ')}</span>}</>) },
              { key: 'link', head: 'Link', cell: (i) => { const up = i.state && i.state.link_state === 'LINK_STATE_UP'; const down = i.state && i.state.link_state === 'LINK_STATE_DOWN'; return (<><Status tone={up ? 'good' : down ? 'bad' : 'off'}>{up ? 'Connected' : down ? 'No link' : 'Unknown'}</Status>{i.state && i.state.active_media_subtype && <span className="sub">{i.state.active_media_subtype.replace('Mb/s', ' Mb/s').replace(/^10000 Mb\/s/, '10 Gb/s').replace(/^1000 Mb\/s/, '1 Gb/s').replace(/^2500 Mb\/s/, '2.5 Gb/s')}</span>}</>); } },
              { key: 'addr', head: 'Addresses', cls: 'mono', cell: (i) => { const a = addrs(i); return a.length ? a.map((x) => <div key={x}>{x}</div>) : <span className="muted">none</span>; } },
              { key: 'how', head: 'Gets its address', cell: (i) => (i.ipv4_dhcp ? 'Automatically (DHCP)' : addrs(i).length ? 'Set by hand' : '-') },
              { key: 'mac', head: 'Hardware address', cls: 'mono', cell: (i) => (i.state && i.state.link_address) || '-' },
              { key: 'mtu', head: 'MTU', cls: 'num', right: true, cell: (i) => (i.state && i.state.mtu) || i.mtu || '-' },
            ]}
          />
        </Loading>
      </Section>

      {routes.data && routes.data.length > 0 && (
        <Section title="Extra routes" hint="Networks TrueNAS reaches through something other than the main gateway.">
          <Table rows={routes.data} rowKey={(r) => r.id} cols={[{ key: 'destination', head: 'Network', cls: 'name mono' }, { key: 'gateway', head: 'Through', cls: 'mono' }, { key: 'description', head: 'Note' }]} />
        </Section>
      )}
    </Page>
  );
}
