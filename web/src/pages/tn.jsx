import React, { useContext, useState } from 'react';
import { StatusCtx } from '../ctx.js';
import { nasDependents } from '../links.js';
import { tn } from '../api.js';
import { snap, useApi } from '../scope.jsx';
import { useLive } from '../hooks.js';
import { ago, alertText, bytes, cloudFolders, duration, pct, toDate, when } from '../format.js';
import { Btn, Facts, Loading, Md, Meter, MoreBtn, Page, Search, Section, Status, Switch, Table, copyText, useUI } from '../ui.jsx';

import { AreaChart, DriveBays, Ring, SERIES, StackBar, memLegend, memParts } from '../charts.jsx';
import Term from '../Term.jsx';
import { KindBadge } from './pve.jsx';
import { ataRows, nvmeRows, smartIssues, statRows } from '../smart.js';
import { CopyDataset, CopyFolder } from './transfer.jsx';
import { ReplicationEditor } from './repl.jsx';

const rate = (v) => `${bytes(v)}/s`;

/* ---------- helpers ---------- */

const parsed = (p) => (p && typeof p === 'object' ? (p.parsed != null ? p.parsed : p.value) : p);
const val = (p) => (p && typeof p === 'object' ? p.value : p);

// Datasets TrueNAS manages for itself. Hidden so beginners do not break them.
const INTERNAL = /(^|\/)(\.system|\.ix-virt|ix-apps|ix-applications)(\/|$)/;

// a name with a long run of characters and nowhere to wrap (an image hash, a UUID) may break
// anywhere; ordinary names keep wrapping only between words
const longRun = (name) => /[^\s/_.-]{28,}/.test(String(name || ''));

// "Intel(R) Core(TM) i3-10105 CPU @ 3.70GHz" -> "Intel Core i3-10105", and its clock.
const cpuName = (m) => String(m || 'Processor').replace(/\((R|TM|tm|r)\)/g, '').replace(/\s*CPU\b/, '').replace(/\s*@.*$/, '').replace(/\s+\d+-Core Processor/i, '').replace(/\s+/g, ' ').trim();
const cpuClock = (m) => { const x = /@\s*([\d.]+)\s*GHz/i.exec(String(m || '')); return x ? `${x[1]} GHz` : ''; };

export function cronWords(s) {
  if (!s) return '-';
  const { minute = '*', hour = '*', dom = '*', month = '*', dow = '*' } = s;
  const hm = /^\d+$/.test(hour) && /^\d+$/.test(minute) ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null;
  const DAYS = { 0: 'Sunday', 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday', 7: 'Sunday', sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
  if (dom === '*' && month === '*') {
    if (dow === '*' && hm) return `Every day at ${hm}`;
    if (dow === '*' && hour === '*' && /^\d+$/.test(minute)) return `Every hour at :${String(minute).padStart(2, '0')}`;
    const every = /^\*\/(\d+)$/.exec(hour);
    if (dow === '*' && every && /^\d+$/.test(minute)) return `Every ${every[1]} hours at :${String(minute).padStart(2, '0')}`;
    if (hm && DAYS[String(dow).toLowerCase()]) return `Every ${DAYS[String(dow).toLowerCase()]} at ${hm}`;
  }
  if (month === '*' && dow === '*' && /^\d+$/.test(dom) && hm) return `Day ${dom} of every month at ${hm}`;
  return `${minute} ${hour} ${dom} ${month} ${dow}`;
}

const JOB_TONE = { SUCCESS: 'good', FINISHED: 'good', RUNNING: 'warn', WAITING: 'warn', PENDING: 'off', HOLD: 'off', FAILED: 'bad', ERROR: 'bad', ABORTED: 'bad' };
const JOB_WORD = { SUCCESS: 'Succeeded', FINISHED: 'Succeeded', RUNNING: 'Running', WAITING: 'Waiting', PENDING: 'Not run yet', HOLD: 'On hold', FAILED: 'Failed', ERROR: 'Failed', ABORTED: 'Stopped' };
function JobState({ state }) {
  if (!state) return <Status tone="off">Not run yet</Status>;
  return <Status tone={JOB_TONE[state] || 'off'}>{JOB_WORD[state] || state}</Status>;
}

/* ---------- Pools & disks ---------- */

export function poolTone(p) {
  if (p.status === 'ONLINE' && p.healthy) return 'good';
  if (p.status === 'DEGRADED' || p.status === 'ONLINE') return 'warn';
  return 'bad';
}
export const POOL_WORD = { ONLINE: 'Healthy', DEGRADED: 'Degraded', FAULTED: 'Failed', OFFLINE: 'Offline', UNAVAIL: 'Unavailable', REMOVED: 'Removed' };
const VDEV_WORD = { MIRROR: 'Mirror', RAIDZ1: 'RAIDZ1 (survives 1 disk failing)', RAIDZ2: 'RAIDZ2 (survives 2 disks failing)', RAIDZ3: 'RAIDZ3 (survives 3 disks failing)', STRIPE: 'Stripe (no protection)', DISK: 'Single disk (no protection)', DRAID1: 'dRAID1', DRAID2: 'dRAID2' };

export function scrubLine(scan) {
  if (!scan || scan.function !== 'SCRUB') return 'Never checked';
  if (scan.state === 'SCANNING') return `Checking now, ${Math.min(100, scan.percentage || 0).toFixed(0)}% done`;
  if (scan.state === 'FINISHED') return `Last checked ${ago(scan.end_time)}, ${scan.errors || 0} errors`;
  return `Check ${String(scan.state).toLowerCase()}`;
}

function leafDisks(vdev) {
  if (!vdev) return [];
  if (vdev.type === 'DISK' || !vdev.children || vdev.children.length === 0) return [vdev];
  return vdev.children.flatMap(leafDisks);
}

// Turn a SMART report into one plain verdict.
export function smartVerdict(m) {
  if (!m) return { tone: 'off', word: 'Not checked', why: '' };
  if (!m.ok) return { tone: 'off', word: 'No SMART data', why: m.error || '' };
  if (m.supported === false || (m.passed == null && !(m.attrs && m.attrs.length) && !m.nvme)) return { tone: 'off', word: 'No health report', why: 'This disk does not report SMART data. That is normal for virtual disks and some USB adapters.' };
  if (m.passed === false) return { tone: 'bad', word: 'Failing', why: 'The drive itself reports that it is failing. Replace it.' };
  const issues = smartIssues(m);
  if (issues.bad.length) return { tone: 'bad', word: 'Failing', why: `Out of spec: ${issues.bad.join(', ')}. Plan to replace this drive and make sure your backups are current.` };
  const worries = [...issues.warn];
  const lastFail = (m.tests || []).find((t) => !t.passed && !/in progress|aborted|interrupted/i.test(t.status || ''));
  if (lastFail) worries.push('a self-test failed');
  if (worries.length) return { tone: 'warn', word: 'Watch', why: `${worries.join(', ').replace(/^./, (c) => c.toUpperCase())}. Not failing yet, but keep an eye on it and make sure your backups are current.` };
  return { tone: 'good', word: 'Healthy', why: m.tests ? 'No bad sectors and every recent self-test passed.' : 'No bad sectors, and the drive reports itself healthy.' };
}

// Disks that are not healthy stand out: a tinted row with the reason under the status,
// sorted to the top of the table.
export const diskRowClass = (v) => (v.tone === 'bad' ? 'row-bad' : v.tone === 'warn' ? 'row-warn' : '');
export const diskReason = (v) => String(v.why || '').split('. ')[0].replace(/\.$/, '');
const healthOrder = (v) => ({ bad: 0, warn: 1, good: 2, off: 3 }[v.tone] ?? 3);

// Add or change the snapshot schedule of one dataset. `task` is the existing schedule, if any.
// `choices` (dataset ids) lets the person pick the dataset when none was given.
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HOURS = Array.from({ length: 24 }, (_, k) => [String(k), `${k % 12 === 0 ? 12 : k % 12}:00 ${k < 12 ? 'AM' : 'PM'}`]);
export async function editSnapSchedule(ui, tn, dataset, task, choices) {
  const sch = (task && task.schedule) || {};
  const every = !task ? 'day' : sch.hour === '*' ? 'hour' : /^[0-7]$/.test(String(sch.dow)) ? 'week' : 'day';
  const v = await ui.ask({
    title: task ? `Change the snapshot schedule of ${dataset}` : dataset ? `Snapshot ${dataset} on a schedule` : 'New snapshot schedule',
    body: 'TrueNAS takes a snapshot by itself at the times you choose and deletes old ones after the time you set. Snapshots take almost no space until things change, and let you go back to how a dataset looked.',
    fields: [
      ...(!dataset && choices ? [{ name: 'dataset', label: 'Dataset', type: 'select', value: choices[0], options: choices.map((c) => [c, c]) }] : []),
      { name: 'every', label: 'How often', type: 'select', value: every, options: [['hour', 'Every hour'], ['day', 'Every day'], ['week', 'Every week']] },
      { name: 'hour', label: 'At (for daily and weekly)', type: 'select', value: /^\d+$/.test(String(sch.hour)) ? String(Number(sch.hour)) : '0', options: HOURS },
      { name: 'dow', label: 'On (for weekly)', type: 'select', value: /^[0-6]$/.test(String(sch.dow)) ? String(sch.dow) : '0', options: WEEKDAYS.map((d, k) => [String(k), d]) },
      { name: 'keepValue', label: 'Keep each snapshot for', type: 'number', value: String(task ? task.lifetime_value : 2) },
      { name: 'keepUnit', label: 'Unit', type: 'select', value: task ? task.lifetime_unit : 'WEEK', options: [['HOUR', 'hours'], ['DAY', 'days'], ['WEEK', 'weeks'], ['MONTH', 'months'], ['YEAR', 'years']] },
      { name: 'recursive', type: 'checkbox', label: 'Include the datasets inside it', value: task ? !!task.recursive : true },
    ],
    action: task ? 'Save' : 'Create schedule',
  });
  if (!v) return false;
  const body = {
    recursive: !!v.recursive,
    lifetime_value: Math.max(1, Math.min(999, Number(v.keepValue) || 2)),
    lifetime_unit: v.keepUnit,
    schedule: v.every === 'hour' ? { minute: '0', hour: '*', dom: '*', month: '*', dow: '*' } : { minute: '0', hour: String(v.hour), dom: '*', month: '*', dow: v.every === 'week' ? String(v.dow) : '*' },
  };
  return ui.act(() => (task ? tn('pool.snapshottask.update', task.id, body) : tn('pool.snapshottask.create', { ...body, dataset: dataset || v.dataset, enabled: true })), task ? 'Snapshot schedule saved' : 'Snapshot schedule created');
}

// Shown when an uploaded folder has the same name as something already in the folder.
function UploadFolderClash({ name, isFile, count, close }) {
  return (
    <>
      <div className="dlg-body">
        <h2>{isFile ? `A file named ${name} is already here` : `A folder named ${name} is already here`}</h2>
        <p className="muted" style={{ marginTop: 0 }}>You are uploading a folder named <b>{name}</b> with {count} file{count === 1 ? '' : 's'}.</p>
        {isFile ? <p>A folder cannot take the place of a file. Keep both to upload it under a new name.</p> : (
          <ul style={{ margin: '0 0 0 18px', padding: 0 }}>
            <li><b>Keep both</b>: upload it beside the existing one, under a new name.</li>
            <li><b>Add what is missing</b>: put the files into the existing folder and leave every file that is already there alone.</li>
            <li><b>Add and replace</b>: put the files into the existing folder and replace files of the same name. This cannot be undone unless the dataset has a snapshot to go back to.</li>
          </ul>
        )}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        {!isFile && <button type="button" className="btn danger" onClick={() => close('replace')}>Add and replace</button>}
        {!isFile && <button type="button" className="btn" onClick={() => close('merge')}>Add what is missing</button>}
        <button type="button" className="btn primary" onClick={() => close('both')}>Keep both</button>
      </div>
    </>
  );
}

// Shown before an upload would write over files that are already in the folder.
function UploadClash({ clash, taken, total, close }) {
  const one = clash.length === 1;
  const folders = clash.filter((f) => taken.get(f.name).type === 'DIRECTORY').length;
  return (
    <>
      <div className="dlg-body">
        <h2>{one ? `${clash[0].name} is already in this folder` : `${clash.length} of these files are already in this folder`}</h2>
        <p className="muted" style={{ marginTop: 0 }}>Replacing a file cannot be undone unless this dataset has a snapshot to go back to.</p>
        <table className="t" style={{ marginBottom: 10 }}>
          <thead><tr><th>Name</th><th className="num">In the folder now</th><th className="num">Your upload</th></tr></thead>
          <tbody>
            {clash.slice(0, 12).map((f) => {
              const o = taken.get(f.name);
              return (<tr key={f.name}><td className="name">{f.name}</td><td className="num">{o.type === 'DIRECTORY' ? 'a folder' : <>{bytes(o.size)}{o.mtime ? <span className="sub">{when(o.mtime)}</span> : null}</>}</td><td className="num">{bytes(f.size)}<span className="sub">{when(f.lastModified / 1000)}</span></td></tr>);
            })}
          </tbody>
        </table>
        {clash.length > 12 && <p className="muted">…and {clash.length - 12} more.</p>}
        {folders > 0 && <div className="banner warn">{folders === 1 ? 'One of these names belongs to a folder' : `${folders} of these names belong to folders`}. A folder is never replaced: that upload is saved under a new name instead.</div>}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        {total > clash.length && <button type="button" className="btn" onClick={() => close('skip')}>Skip {one ? 'it' : 'those'}, upload the rest</button>}
        <button type="button" className="btn primary" onClick={() => close('both')}>Keep both</button>
        <button type="button" className="btn danger" onClick={() => close('replace')}>Replace</button>
      </div>
    </>
  );
}

// Ask, then start a SMART self-test on one disk. Resolves true if it was started.
async function runSmartTest(ui, name, kind) {
  const { tn, pve, docker } = snap();
  const ok = await ui.confirm({
    title: `Run a ${kind} self-test on ${name}?`,
    body: kind === 'short' ? 'A quick check of the drive, about two minutes. The drive stays in use.' : 'Reads the entire surface of the drive. It can take many hours on a large disk. The drive stays in use but may be a little slower.',
    action: 'Start test',
  });
  if (!ok) return false;
  const started = await ui.act(async () => {
    const r = await tn('tandem.smarttest', name, kind);
    ui.toast(r && r.minutes ? `Test started. The drive expects it to take about ${r.minutes} minutes.` : 'Test started.');
  });
  await tn('tandem.smart', true).catch(() => {});
  return started;
}

// The body of a disk's health report, for any source (TrueNAS through its shell, Proxmox
// through its API). `test` runs a self-test when the source can; `note` explains when not.
export function SmartReport({ m, test, note }) {
  const v = smartVerdict(m);
  const attrs = ataRows(m);
  const nv = nvmeRows(m);
  const stats = statRows(m);
  const about = m.about || {};
  const rowTone = (r) => `${r.st.tone === 'bad' ? 'row-bad' : r.st.tone === 'warn' ? 'row-warn' : ''} ${r.key ? 'row-key' : ''}`;
  const stCell = (r) => (r.st.tone ? <Status tone={r.st.tone}>{r.st.word}</Status> : <span className="muted">-</span>);
  return (
    <>
          <div className="smart-head">
            <Status tone={v.tone}>{v.word}</Status>
            <span className="muted">{v.why}</span>
          </div>
          <Facts
            items={[
              ['Model', m.model],
              ['Serial number', m.serial],
              ['Powered on', m.hours != null ? `${m.hours.toLocaleString()} hours (${(m.hours / 8766).toFixed(1)} years)` : null],
              ['Temperature', m.temp != null ? `${m.temp} °C` : null],
              m.nvme ? ['Rated life used', `${m.nvme.used}%`] : ['Replaced sectors', m.realloc != null ? String(m.realloc) : null],
              m.nvme ? ['Spare space left', `${m.nvme.spare}%`] : ['Waiting / unreadable sectors', m.pending != null ? `${m.pending} / ${m.uncorr}` : null],
              m.testRemaining != null && m.testRemaining > 0 ? ['Self-test running', `${100 - m.testRemaining}% done`] : null,
              about.family || m.firmware ? ['Family and firmware', [about.family, m.firmware].filter(Boolean).join(' · ')] : null,
              about.form || about.rpm != null ? ['Kind', [about.form, about.rpm === 0 ? 'solid state' : about.rpm ? `${about.rpm.toLocaleString()} rpm` : null].filter(Boolean).join(' · ')] : null,
              about.speed ? ['Connection', `${[about.sata, about.speed].filter(Boolean).join(' · ')}${about.speedMax && about.speedMax !== about.speed ? ` (the drive can do ${about.speedMax})` : ''}`] : null,
              about.tempMax ? ['Temperature over its life', `${about.tempMin != null ? `${about.tempMin} to ` : 'up to '}${about.tempMax} °C${about.tempLimit ? ` · rated to ${about.tempLimit} °C` : ''}`] : null,
              m.cycles != null ? ['Times powered on', m.cycles.toLocaleString()] : null,
              m.errors != null ? ['Errors in its log', String(m.errors)] : null,
            ]}
          />
          {test && (
            <div className="page-actions" style={{ margin: '16px 0 6px' }}>
              <Btn kind="primary" onClick={() => test('short')}>Run short test</Btn>
              <Btn onClick={() => test('long')}>Run long test</Btn>
            </div>
          )}
          {note && <p className="muted small" style={{ margin: '14px 0 0' }}>{note}</p>}
          {m.tests && (<>
          <div className="panel-title" style={{ marginTop: 18 }}>Self-test history</div>
          <Table
            rows={m.tests}
            rowKey={(t, k) => `${t.hours}-${t.type}-${k}`}
            empty="No self-tests recorded"
            emptyHint="Run a short test to get a first result."
            cols={[
              { key: 'type', head: 'Test', cell: (t) => (/short/i.test(t.type || '') ? 'Short' : /extended|long/i.test(t.type || '') ? 'Long' : t.type) },
              { key: 'status', head: 'Result', cell: (t) => <Status tone={t.passed ? 'good' : /progress/i.test(t.status || '') ? 'warn' : 'bad'}>{t.status}</Status> },
              { key: 'when', head: 'When', cell: (t) => (m.hours != null && t.hours != null ? (m.hours - t.hours < 1 ? 'Within the last hour' : m.hours - t.hours < 48 ? `${m.hours - t.hours} hours ago` : `${Math.round((m.hours - t.hours) / 24)} days ago`) : '-') },
            ]}
          />
          </>)}
          {(attrs.length > 0 || nv.length > 0 || stats.length > 0) && (
            <p className="muted small smart-legend">
              Everything the drive reports is listed below. <span className="tag key">Key indicator</span> marks the counts that most often come before a failure. Anything out of spec is highlighted and listed first.
            </p>
          )}
          {attrs.length > 0 && (
            <>
              <div className="panel-title" style={{ marginTop: 14 }}>Health attributes ({attrs.length})</div>
              <Table
                rows={attrs}
                rowKey={(a) => a.id}
                rowClass={rowTone}
                cols={[
                  { key: 'label', head: 'Measure', cls: 'name', sort: (a) => a.label, cell: (a) => (<>{a.label}{a.key && <span className="tag key">Key indicator</span>}<span className="sub">#{a.id} {a.name}</span></>) },
                  { key: 'raw', head: 'Reading', cls: 'mono', sort: (a) => a.rawValue, cell: (a) => a.raw },
                  { key: 'value', head: 'Drive’s own score', sort: (a) => a.value, cell: (a) => (a.value != null ? <span title="The drive scores each attribute itself. Higher is better; at or below the limit means the maker considers it failed.">{a.value}<span className="sub">worst {a.worst} · {a.thresh > 0 ? `limit ${a.thresh}` : 'no limit set'}</span></span> : '-') },
                  { key: 'st', head: 'Status', sort: (a) => a.st.rank, cell: stCell },
                ]}
              />
            </>
          )}
          {nv.length > 0 && (
            <>
              <div className="panel-title" style={{ marginTop: 14 }}>Health log ({nv.length})</div>
              <Table
                rows={nv}
                rowKey={(a) => a.id}
                rowClass={rowTone}
                cols={[
                  { key: 'label', head: 'Measure', cls: 'name', sort: (a) => a.label, cell: (a) => (<>{a.label}{a.key && <span className="tag key">Key indicator</span>}<span className="sub">{a.id}</span></>) },
                  { key: 'shown', head: 'Reading', cls: 'mono' },
                  { key: 'st', head: 'Status', sort: (a) => a.st.rank, cell: stCell },
                ]}
              />
            </>
          )}
          {stats.length > 0 && (
            <>
              <div className="panel-title" style={{ marginTop: 18 }}>Lifetime statistics ({stats.length})</div>
              <Table
                rows={stats}
                rowKey={(a) => a.k}
                rowClass={rowTone}
                cols={[
                  { key: 'name', head: 'Measure', cls: 'name', cell: (a) => (<>{a.name}{a.key && <span className="tag key">Key indicator</span>}<span className="sub">{a.group}</span></>) },
                  { key: 'shown', head: 'Reading', cls: 'mono', sort: (a) => a.value },
                  { key: 'st', head: 'Status', sort: (a) => a.st.rank, cell: stCell },
                ]}
              />
            </>
          )}
          {(m.link || []).length > 0 && (
            <>
              <div className="panel-title" style={{ marginTop: 18 }}>Connection counters ({m.link.length})</div>
              <p className="muted small" style={{ margin: '0 0 8px' }}>Counted by the cable link, not the disk surface. Numbers that keep climbing point at a cable, port or power problem.</p>
              <Table
                rows={m.link}
                rowKey={(a) => a.id}
                cols={[
                  { key: 'name', head: 'Event', cls: 'name' },
                  { key: 'value', head: 'Count', cls: 'mono' },
                ]}
              />
            </>
          )}
          {m.text && !(m.attrs || []).length && !m.nvmeLog && (
            <>
              <div className="panel-title" style={{ marginTop: 18 }}>What the drive reports</div>
              <pre className="log" style={{ whiteSpace: 'pre-wrap' }}>{m.text}</pre>
            </>
          )}
    </>
  );
}

export function SmartDetails({ name, onDone }) {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const st = useLive(() => tn('tandem.smart'), [name], 20000);
  const m = (st.data || []).find((x) => x.name === name);
  const v = smartVerdict(m);
  const test = async (kind) => {
    if (!(await runSmartTest(ui, name, kind))) return;
    st.reload();
    onDone && onDone();
  };
  return (
    <Loading state={st}>
      {m && m.ok ? (
        <SmartReport m={m} test={test} />
      ) : (
        <div className="empty">
          <strong>No SMART data for {name}</strong>
          {m && m.error ? m.error : 'TrueNAS did not return a health report for this disk.'}
        </div>
      )}
    </Loading>
  );
}

export function Pools() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const pools = useLive(() => tn('pool.query'), [], 10000);
  const disks = useLive(async () => {
    const [list, temps] = await Promise.all([tn('disk.query', [], { extra: { pools: true } }), tn('disk.temperatures', []).catch(() => ({}))]);
    return list.map((d) => ({ ...d, temp: temps ? temps[d.name] : null })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [], 30000);
  // SMART reports come through the TrueNAS shell and take a few seconds, so they load on their own.
  const smart = useLive(() => tn('tandem.smart').catch((e) => ({ error: e.message })), [], 180000);
  const smartErr = smart.data && !Array.isArray(smart.data) ? smart.data.error : null;
  const smartMap = Object.fromEntries((Array.isArray(smart.data) ? smart.data : []).map((m) => [m.name, m]));
  const dsets = useLive(() => tn('pool.dataset.query', [], { extra: { flat: true, properties: ['used'] } }), [], 60000);
  const diskMap = Object.fromEntries((disks.data || []).map((d) => [d.name, d]));
  const details = (name) => ui.view({ title: `Disk ${name}`, content: <SmartDetails name={name} onDone={smart.reload} /> });
  const diskMenu = (name, e) => {
    ui.menu(e, [
      { label: 'Details and test history', onClick: () => details(name) },
      '-',
      { label: 'Run short test', disabled: !!smartErr, onClick: () => runSmartTest(ui, name, 'short').then((ok) => ok && smart.reload()) },
      { label: 'Run long test', disabled: !!smartErr, onClick: () => runSmartTest(ui, name, 'long').then((ok) => ok && smart.reload()) },
    ]);
  };

  const breakdown = (pool) => {
    const kids = (dsets.data || []).filter((d) => d.id.startsWith(pool.name + '/') && d.id.split('/').length === 2).map((d) => ({ label: d.id.split('/')[1], value: parsed(d.used) || 0 })).sort((a, b) => b.value - a.value);
    const shown = kids.slice(0, 6).map((k, i) => ({ ...k, color: SERIES[i] }));
    const rest = kids.slice(6).reduce((a, k) => a + k.value, 0);
    if (rest > 0) shown.push({ label: `${kids.length - 6} more`, value: rest, color: 'var(--muted)' });
    // The pool can hold more than the datasets listed add up to: TrueNAS hides its own
    // datasets (installed apps and their images, system data), and on RAIDZ the pool
    // counts parity too. Show that as its own piece so the bar agrees with the ring.
    const listed = kids.reduce((a, k) => a + k.value, 0);
    const other = (pool.allocated || 0) - listed;
    if (other > (pool.size || 0) * 0.005) shown.push({ label: 'Apps, system and parity', value: other, color: 'var(--ink-2)' });
    return shown;
  };
  const bays = (pool) =>
    ['data', 'special', 'cache', 'log', 'spare', 'dedup'].flatMap((kind) =>
      ((pool.topology && pool.topology[kind]) || []).map((v) => {
        const errs = v.stats ? v.stats.read_errors + v.stats.write_errors + v.stats.checksum_errors : 0;
        return {
          title: `${kind === 'data' ? '' : kind + ': '}${VDEV_WORD[v.type] || v.type}`,
          meta: `${POOL_WORD[v.status] || v.status} · ${errs} error${errs === 1 ? '' : 's'}`,
          disks: leafDisks(v).map((l) => {
            const name = l.disk || l.name;
            const info = diskMap[name] || {};
            const sv = smartVerdict(smartMap[name]);
            return { name, status: l.status, model: info.model, temp: info.temp, size: info.size ? bytes(info.size, 0) : '', health: sv.tone, note: smartMap[name] ? `SMART: ${sv.word.toLowerCase()}` : '' };
          }),
        };
      })
    );

  const status = useContext(StatusCtx);
  const expand = async (p) => {
    const ok = await ui.confirm({ title: `Expand ${p.name} to fill its disks?`, body: 'If you replaced the disks in this pool with bigger ones, this lets the pool use the extra room. If the disks are already fully used, nothing changes.', action: 'Expand pool' });
    if (!ok) return;
    await ui.act(() => tn('pool.expand', p.id), 'Expanding. Follow it under System, Recent jobs.');
    setTimeout(pools.reload, 3000);
  };
  const exportPool = async (p) => {
    const att = await tn('pool.attachments', p.id).catch(() => []);
    const uses = (att || []).filter((a) => a.attachments && a.attachments.length).map((a) => `${a.type}: ${a.attachments.slice(0, 6).join(', ')}${a.attachments.length > 6 ? ` and ${a.attachments.length - 6} more` : ''}`);
    let hit = [];
    if (status.proxmox.configured) {
      const deps = await nasDependents(status.truenas.url, tn).catch(() => []);
      hit = [...new Set(deps.filter((d) => String(d.source).startsWith(`/mnt/${p.name}/`) || d.source === `/mnt/${p.name}`).flatMap((d) => [d.storage, ...d.guests.map((g) => g.name)]))];
    }
    const ok = await ui.confirm({
      title: `Disconnect the pool ${p.name}?`,
      body: (
        <>
          <p>TrueNAS stops using this pool and forgets it, so the disks can be moved to another machine or pulled safely. <b>The data on the disks is kept</b>, and you can bring the pool back later with Import in TrueNAS.</p>
          {uses.length > 0 && <p style={{ marginTop: 8 }}>These use the pool and will stop working: {uses.join('; ')}.</p>}
          {hit.length > 0 && <p style={{ marginTop: 8 }}>Proxmox depends on it too: {hit.join(', ')}.</p>}
        </>
      ),
      warning: 'Everything stored on this pool becomes unavailable immediately: shares, apps, virtual machines, backups.',
      typed: p.name,
      action: 'Disconnect pool',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => tn('pool.export', p.id, { cascade: false, restart_services: true, destroy: false }), `Disconnecting ${p.name}. Follow it under System, Recent jobs.`);
    setTimeout(pools.reload, 4000);
  };
  const scrub = async (p) => {
    const running = p.scan && p.scan.state === 'SCANNING';
    const ok = await ui.confirm(
      running
        ? { title: `Stop the check on ${p.name}?`, body: 'You can start it again later. Nothing is harmed by stopping.', action: 'Stop check' }
        : { title: `Check ${p.name} for errors now?`, body: 'A scrub reads every block in the pool and repairs anything damaged. It can take hours and makes the disks busy, so things may feel slower until it finishes.', action: 'Start check' }
    );
    if (!ok) return;
    await ui.act(() => tn('pool.scrub.scrub', p.name, running ? 'STOP' : 'START'), running ? 'Check stopped' : 'Check started');
    pools.reload();
  };

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Pools & disks" lede="A pool is a group of disks working together as one big, protected space. Choose any disk to see its health report and run a self-test.">
      <Loading state={pools}>
        {(pools.data || []).map((p) => (
          <div className="panel pool-card" key={p.name}>
            <Ring label="used" value={pct(p.allocated, p.size)} sub={`${bytes(p.allocated)} / ${bytes(p.size)}`} size={116} />
            <div className="pool-main">
              <div className="pool-title">
                <h2>{p.name}</h2>
                <Status tone={poolTone(p)}>{p.status === 'ONLINE' && !p.healthy ? 'Needs attention' : POOL_WORD[p.status] || p.status}</Status>
                <span className="muted small">{scrubLine(p.scan)}</span>
                <span className="pool-btns">
                  <Btn sm onClick={() => scrub(p)}>{p.scan && p.scan.state === 'SCANNING' ? 'Stop check' : 'Check for errors'}</Btn>
                  <Btn sm onClick={() => expand(p)}>Expand</Btn>
                  <Btn sm kind="danger" onClick={() => exportPool(p)}>Export / disconnect</Btn>
                </span>
              </div>
              <StackBar segments={breakdown(p)} total={p.size} format={bytes} />
            </div>
            <DriveBays groups={bays(p)} onPick={details} onMenu={diskMenu} />
          </div>
        ))}
        {pools.data && pools.data.length === 0 && <div className="empty"><strong>No pools yet</strong>Create one in TrueNAS under Storage.</div>}
      </Loading>

      <Section title="Disks" hint="Every drive TrueNAS can see, with the health report each drive keeps about itself (SMART). Choose a disk for details and self-tests.">
        {smartErr && <div className="banner">Health reports are unavailable: {smartErr}. They need an API key whose user may open the TrueNAS shell and run smartctl.</div>}
        <Loading state={disks}>
          <Table
            rows={smart.data && disks.data ? [...disks.data].sort((x, y) => healthOrder(smartVerdict(smartMap[x.name])) - healthOrder(smartVerdict(smartMap[y.name]))) : disks.data}
            rowKey={(d) => d.identifier || d.name}
            rowClass={(d) => (smart.data ? diskRowClass(smartVerdict(smartMap[d.name])) : '')}
            onRow={(d) => details(d.name)}
            onContext={(d, e) => diskMenu(d.name, e)}
            empty="No disks found"
            cols={[
              { key: 'name', head: 'Disk', cls: 'name', cell: (d) => (<>{d.name}<span className="sub">{d.model || 'Unknown model'}</span></>) },
              { key: 'serial', head: 'Serial', cls: 'mono' },
              { key: 'pool', head: 'Pool', sort: (d) => d.pool, cell: (d) => d.pool || <span className="muted">Not in a pool</span> },
              { key: 'size', head: 'Size', cls: 'num', right: true, sort: (d) => d.size, cell: (d) => bytes(d.size) },
              { key: 'temp', head: 'Temp', cls: 'num', right: true, sort: (d) => d.temp, cell: (d) => (d.temp != null ? <span style={d.temp >= 50 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{d.temp} °C</span> : '-') },
              {
                key: 'health', head: 'Health', sort: (d) => healthOrder(smartVerdict(smartMap[d.name])),
                cell: (d) => {
                  if (smart.loading && !smart.data) return <span className="muted">Reading…</span>;
                  const v = smartVerdict(smartMap[d.name]);
                  return <span title={v.why}><Status tone={v.tone}>{v.word}</Status>{(v.tone === 'bad' || v.tone === 'warn') && <span className="sub disk-why">{diskReason(v)}</span>}</span>;
                },
              },
              {
                key: 'age', head: 'Age', cls: 'num',
                cell: (d) => { const m = smartMap[d.name]; return m && m.ok && m.hours != null ? `${(m.hours / 8766).toFixed(1)} yr` : '-'; },
              },
              {
                key: 'test', head: 'Last self-test',
                cell: (d) => {
                  const m = smartMap[d.name];
                  const t = m && m.ok && m.tests && m.tests[0];
                  if (!t) return <span className="muted">-</span>;
                  const ago = m.hours != null && t.hours != null ? m.hours - t.hours : null;
                  return (<><Status tone={t.passed ? 'good' : /progress/i.test(t.status || '') ? 'warn' : 'bad'}>{t.passed ? 'Passed' : /progress/i.test(t.status || '') ? 'Running' : 'Failed'}</Status>{ago != null && <span className="sub">{ago < 48 ? `${ago} h ago` : `${Math.round(ago / 24)} days ago`}</span>}</>);
                },
              },
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}

/* ---------- Datasets ---------- */

const DatasetIcon = () => (
  <span className="kind-icon ds" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="16" height="16"><path d="M10 2.5l7 3.5-7 3.5L3 6z" fill="currentColor" /><path d="M3 10l7 3.5 7-3.5M3 14l7 3.5 7-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" /></svg>
  </span>
);
const FolderIcon = () => (
  <span className="kind-icon dir" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="16" height="16"><path d="M2.5 5.5a1.5 1.5 0 011.5-1.5h3.6l1.8 2H16a1.5 1.5 0 011.5 1.5v7A1.5 1.5 0 0116 16H4a1.5 1.5 0 01-1.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
  </span>
);
const FileIcon = () => (
  <span className="kind-icon file" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="16" height="16"><path d="M5.5 2.5h6l3.5 3.5v10a1.5 1.5 0 01-1.5 1.5h-8A1.5 1.5 0 014 16V4a1.5 1.5 0 011.5-1.5z M11.5 2.5V6H15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
  </span>
);
const filesHref = (path) => `#/tn/files${path.split('/').map(encodeURIComponent).join('/')}`;

const octal = (stat) => (stat.mode & 0o777).toString(8).padStart(3, '0');
const modeWords = (stat) => {
  const b = stat.mode & 0o777;
  return `owner: ${PERM_WORD[(b >> 6) & 7].toLowerCase()}; group: ${PERM_WORD[(b >> 3) & 7].toLowerCase()}; everyone else: ${PERM_WORD[b & 7].toLowerCase()}`;
};

// Ask for a folder name and create it inside `parent` (an absolute path).
// A new folder always takes the owner and permissions of the folder it is made in.
// TrueNAS creates it as root with default permissions, so Tandem copies them across
// right after: with an access list on the parent the list is inherited by the
// filesystem itself and only the owner is copied; without one the mode is copied too.
async function newFolder(ui, parent) {
  const { tn, pve, docker } = snap();
  let stat = null;
  let acl = null;
  try {
    [stat, acl] = await Promise.all([tn('filesystem.stat', parent), tn('filesystem.getacl', parent, true).catch(() => null)]);
  } catch {}
  const listed = !!(acl && acl.trivial === false);
  const inherit = !stat
    ? 'Its permissions could not be read from the folder it is in, so it starts with the TrueNAS defaults.'
    : `It gets the same owner and permissions as ${parent.replace(/^\/mnt\//, '')}: owned by ${stat.user || stat.uid}, group ${stat.group || stat.gid}, ${listed ? 'with access decided by that folder\'s access list' : modeWords(stat)}.`;
  const v = await ui.ask({
    title: `New folder inside ${parent.replace(/^\/mnt\//, '')}`,
    body: `An ordinary folder. It lives inside its dataset and shares that dataset's snapshots and space. ${inherit}`,
    fields: [{ name: 'name', label: 'Folder name', required: true, placeholder: 'Holiday 2026' }],
    action: 'Create folder',
  });
  if (!v) return false;
  const name = v.name.trim();
  if (!name || name === '.' || name === '..' || /[/\0]/.test(name)) {
    ui.toast('A folder name cannot be empty or contain a slash.', 'bad');
    return false;
  }
  const path = `${parent}/${name}`;
  if (!(await ui.act(() => tn('filesystem.mkdir', { path })))) return false;
  if (!stat) {
    ui.toast(`Folder "${name}" created with default permissions.`);
    return true;
  }
  try {
    const options = { recursive: false, traverse: false };
    if (listed) await tn('filesystem.chown', { path, uid: stat.uid, gid: stat.gid, options });
    else await tn('filesystem.setperm', { path, uid: stat.uid, gid: stat.gid, mode: octal(stat), options: { ...options, stripacl: false } });
    ui.toast(`Folder "${name}" created`);
  } catch (e) {
    ui.toast(`Folder "${name}" was created, but copying the owner and permissions from its parent failed: ${e.message}`, 'bad');
  }
  return true;
}

/* ---------- permissions grid and the dialogs that use it ---------- */

// trio: [owner, group, everyone else], each 0..7 (read 4, change 2, enter folders 1).
// With `list` the result is stored as an access list, where entering folders always
// goes with reading and changing always includes reading, so the grid enforces that.
function PermGrid({ trio, onChange, list }) {
  const flip = (row, bit) => {
    let n = trio[row] ^ bit;
    if (list) {
      if (bit === 2 && n & 2) n |= 4;
      if (bit === 4 && !(n & 4)) n &= ~2;
      n = n & 4 ? n | 1 : n & ~1;
    }
    onChange(trio.map((x, k) => (k === row ? n : x)));
  };
  const cols = list ? [[4, 'Read'], [2, 'Write']] : [[4, 'Read'], [2, 'Write'], [1, 'Execute']];
  return (
    <div className={`perm-grid edit ${list ? 'two' : ''}`}>
      <span />
      {cols.map(([, l]) => <span className="h" key={l}>{l}</span>)}
      {['Owner', 'Group', 'Everyone else'].map((who, row) => (
        <React.Fragment key={who}>
          <span>{who}</span>
          {cols.map(([bit, l]) => (
            <label key={bit} className="perm-box"><input type="checkbox" checked={!!(trio[row] & bit)} onChange={() => flip(row, bit)} aria-label={`${who}: ${l}`} /></label>
          ))}
        </React.Fragment>
      ))}
    </div>
  );
}

/* What each TrueNAS dataset preset really does (read from the TrueNAS 25.10 middleware,
   plugins/pool_/dataset.py):
     Generic        nothing forced: ACL type and mode come from the parent dataset, and NO
                    access list is written, so plain owner / group / other permissions apply.
     SMB            ACL type NFSv4, ACL mode restricted, case-insensitive names. Access list:
                    the parent's inheritable entries if the parent has an NFSv4 list, otherwise
                    the NFS4_RESTRICTED template (owner full control, group modify,
                    builtin_administrators full control, builtin_users modify).
     Apps           ACL type NFSv4, ACL mode passthrough, access time off. Same access list as
                    SMB, plus user apps (568) with modify.
     Multiprotocol  ACL type NFSv4, ACL mode passthrough. Access list only if the parent has an
                    NFSv4 list (its inheritable entries); otherwise none is written. */
const PRESETS = [
  ['GENERIC', 'Generic', 'General storage: NFS, Linux, Mac, backups. Uses the classic Unix owner / group / other permissions.'],
  ['SMB', 'SMB', 'For sharing with Windows. Uses an access list (NFSv4 ACL), and file names ignore upper and lower case.'],
  ['APPS', 'Apps', 'For data that TrueNAS apps use. Uses an access list (NFSv4 ACL) in which the "apps" user may modify everything.'],
  ['MULTIPROTOCOL', 'Multiprotocol', 'For data shared over both SMB and NFS at once.'],
];
const BUILTIN_WHO = { 544: 'builtin_administrators', 545: 'builtin_users', 568: 'apps' };
const ACL_LEVELS = [['full', 'Full control'], ['modify', 'Modify (read and write)'], ['read', 'Read only']];
const LEVEL_BASIC = { full: 'FULL_CONTROL', modify: 'MODIFY', read: 'READ' };
const aceKey = (e) => (['owner@', 'group@', 'everyone@'].includes(e.tag) ? e.tag : `${e.tag}:${e.id}`);
const aceLevel = (e) => (e.type === 'ALLOW' && e.perms && e.perms.BASIC ? { FULL_CONTROL: 'full', MODIFY: 'modify', READ: 'read' }[e.perms.BASIC] || 'keep' : 'keep');
const aceInherits = (e) => !!(e.flags && (e.flags.BASIC ? e.flags.BASIC === 'INHERIT' : e.flags.FILE_INHERIT || e.flags.DIRECTORY_INHERIT));

// Predict what TrueNAS will set up for a preset under this parent.
function presetPlan(preset, parent) {
  const parentList = parent.nfs4List;
  if (preset === 'GENERIC') {
    return { mode: 'posix', note: parent.acltype === 'NFSV4' ? `The parent dataset uses the NFSv4 ACL type and this one inherits that setting, but the Generic preset writes no access list, so the simple permissions below are what apply.` : 'No access list is written. The simple permissions below are everything.' };
  }
  if (preset === 'MULTIPROTOCOL' && !parentList) {
    return { mode: 'posix', note: 'The dataset is set to the NFSv4 ACL type, ready for an access list. TrueNAS only writes one for this preset when the parent dataset has one, and it does not, so the simple permissions below apply until you add a list in TrueNAS.' };
  }
  const base = parentList
    ? parent.acl.filter(aceInherits).map((e) => ({ tag: e.tag, id: e.id, who: e.who, type: e.type, level: aceLevel(e) }))
    : [
        { tag: 'owner@', id: -1, type: 'ALLOW', level: 'full' },
        { tag: 'group@', id: -1, type: 'ALLOW', level: 'modify' },
        { tag: 'GROUP', id: 545, type: 'ALLOW', level: 'modify' },
        { tag: 'GROUP', id: 544, type: 'ALLOW', level: 'full' },
      ];
  if (preset === 'APPS' && !base.some((e) => e.tag === 'USER' && e.id === 568)) base.push({ tag: 'USER', id: 568, type: 'ALLOW', level: 'modify' });
  if (!base.some((e) => e.tag === 'everyone@')) base.push({ tag: 'everyone@', id: -1, type: 'ALLOW', level: 'none', added: true });
  return { mode: 'acl', rows: base, note: parentList ? `TrueNAS copies the entries of the parent's access list that are marked to pass down${preset === 'APPS' ? ', and adds the apps user' : ''}. Adjust them here if this dataset should differ.` : `TrueNAS starts from its restricted template${preset === 'APPS' ? ' and adds the apps user' : ''}. Adjust the entries here.` };
}
const rowWho = (r) => (r.tag === 'owner@' ? 'The owner' : r.tag === 'group@' ? 'The owning group' : r.tag === 'everyone@' ? 'Everyone else' : `${r.tag === 'GROUP' ? 'Group' : 'User'} ${r.who || BUILTIN_WHO[r.id] || r.id}`);

function NewDatasetDialog({ parentId, parent, users, groups, close }) {
  const [name, setName] = useState('');
  const [preset, setPreset] = useState('GENERIC');
  const [user, setUser] = useState('');
  const [group, setGroup] = useState('');
  const [trio, setTrio] = useState([7, 0, 0]);
  const [plan, setPlan] = useState(() => presetPlan('GENERIC', parent));
  const pickPreset = (v) => { setPreset(v); setPlan(presetPlan(v, parent)); };
  const setLevel = (k, level) => setPlan((p) => ({ ...p, rows: p.rows.map((r, i) => (i === k ? { ...r, level } : r)) }));
  const nameBad = name.trim() && /[\s/@]/.test(name.trim());
  const ready = name.trim() && !nameBad && user && group;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) close({ name: name.trim(), preset, user, group, mode: plan.mode, trio, rows: plan.rows || [] }); }}>
      <div className="dlg-body">
        <h2>New dataset inside {parentId}</h2>
        <p>A dataset is like a folder with superpowers: it can have its own snapshots, space limits and sharing. Decide who owns it and who may use it now, so nothing is left open by accident.</p>
        <div className="wiz-grid">
          <div className="field">
            <label htmlFor="nd-name">Name</label>
            <input id="nd-name" type="text" autoFocus autoComplete="off" placeholder="photos" value={name} onChange={(e) => setName(e.target.value)} />
            <div className="help">{nameBad ? 'The name cannot contain spaces, slashes or @.' : 'No spaces or slashes.'}</div>
          </div>
          <div className="field">
            <label htmlFor="nd-preset">Dataset preset</label>
            <select id="nd-preset" value={preset} onChange={(e) => pickPreset(e.target.value)}>{PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <div className="help">{PRESETS.find((x) => x[0] === preset)[2]}</div>
          </div>
          <div className="field">
            <label htmlFor="nd-user">Owner</label>
            <select id="nd-user" value={user} onChange={(e) => setUser(e.target.value)}><option value="">Choose…</option>{users.map((u) => <option key={u} value={u}>{u}</option>)}</select>
            <div className="help">Use "apps" for data that Docker apps on TrueNAS read and write.</div>
          </div>
          <div className="field">
            <label htmlFor="nd-group">Owning group</label>
            <select id="nd-group" value={group} onChange={(e) => setGroup(e.target.value)}><option value="">Choose…</option>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select>
          </div>
          <div className="field span">
            <label>Permissions <span className="tag" style={{ marginLeft: 8 }}>{plan.mode === 'acl' ? 'Access list (NFSv4 ACL)' : 'Unix permissions (POSIX)'}</span></label>
            <div className="help" style={{ margin: '0 0 8px' }}>{plan.note}</div>
            {plan.mode === 'posix' ? (
              <>
                <PermGrid trio={trio} onChange={setTrio} />
                <div className="help">Execute on a folder means being allowed to go into it, so it normally goes together with Read. On a file it means the file may be run as a program.</div>
              </>
            ) : (
              <div className="acl-rows">
                {plan.rows.map((r, k) => (
                  <div className="acl-row" key={aceKey(r)}>
                    <span>{rowWho(r)}{r.tag === 'owner@' && user ? ` (${user})` : r.tag === 'group@' && group ? ` (${group})` : ''}</span>
                    <select value={r.level} onChange={(e) => setLevel(k, e.target.value)} aria-label={`Access for ${rowWho(r)}`}>
                      {r.level === 'keep' && <option value="keep">{r.type === 'DENY' ? 'Denied (kept as in the parent)' : 'Custom (kept as in the parent)'}</option>}
                      {ACL_LEVELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      {r.tag !== 'owner@' && <option value="none">{r.added ? 'No access' : 'No entry (remove)'}</option>}
                    </select>
                  </div>
                ))}
                <div className="help">Every entry applies to this dataset and everything created inside it. Finer rules (deny entries, per-permission ticks, more users and groups) are added in TrueNAS afterwards.</div>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!ready}>Create dataset</button>
      </div>
    </form>
  );
}

function PermsDialog({ dataset, stat, trio0, hasAcl, kindId, close }) {
  const [user, setUser] = useState((stat && stat.user) || String(stat.uid));
  const [group, setGroup] = useState((stat && stat.group) || String(stat.gid));
  const [trio, setTrio] = useState(trio0);
  const [recursive, setRecursive] = useState(false);
  const ready = user.trim() && group.trim();
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ready) close({ user, group, u: String(trio[0]), g: String(trio[1]), o: String(trio[2]), recursive }); }}>
      <div className="dlg-body">
        <h2>{hasAcl ? `Owner of ${dataset}` : `Permissions for ${dataset}`}</h2>
        <p>{hasAcl ? `This dataset uses ${kindId === 'nfs4' ? 'a Windows-style access list' : 'a POSIX access list'}. Tandem only changes who owns it here, and leaves every entry of the list exactly as it is. Change the list itself in TrueNAS.` : 'Who may open and change the files in this dataset.'}</p>
        <div className="wiz-grid">
          <div className="field"><label htmlFor="pd-user">Owner (user name)</label><input id="pd-user" type="text" autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} /></div>
          <div className="field"><label htmlFor="pd-group">Owning group</label><input id="pd-group" type="text" autoComplete="off" value={group} onChange={(e) => setGroup(e.target.value)} /></div>
          {!hasAcl && (
            <div className="field span">
              <label>Who may do what</label>
              <PermGrid trio={trio} onChange={setTrio} />
              <div className="help">Execute on a folder means being allowed to go into it, so it normally goes together with Read. On a file it means the file may be run as a program.</div>
            </div>
          )}
          <div className="field check span">
            <label>
              <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
              <span>{hasAcl ? 'Also change the owner of every file and folder inside' : 'Also apply to every file and folder inside'}<span className="help" style={{ display: 'block' }}>Can take a long time on a large dataset, and overwrites any different ownership set deeper down.</span></span>
            </label>
          </div>
        </div>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!ready}>Continue</button>
      </div>
    </form>
  );
}

// Create a dataset inside the dataset `parentId`. Permissions are never left to
// defaults: the owner, the group and what each may do must be chosen. The preset
// is passed to TrueNAS as-is, so the dataset is set up exactly as TrueNAS's own
// "Add Dataset" would; Tandem then applies the owner and the chosen permissions
// to whatever TrueNAS actually wrote (it reads the result back, it does not assume).
async function newDataset(ui, parentId) {
  const { tn, pve, docker } = snap();
  let users = [];
  let groups = [];
  const parent = { acltype: null, nfs4List: false, acl: [] };
  try {
    const [u, g, p] = await Promise.all([
      tn('user.query'),
      tn('group.query'),
      tn('pool.dataset.query', [['id', '=', parentId]], { extra: { flat: true, properties: ['acltype', 'mountpoint'] } }).catch(() => []),
    ]);
    const keepU = new Set(['root', 'apps']);
    const keepG = new Set(['root', 'wheel', 'apps', 'builtin_users', 'builtin_administrators']);
    users = u.filter((x) => !x.builtin || keepU.has(x.username)).map((x) => x.username).sort();
    groups = g.map((x) => ({ name: x.group || x.name, builtin: x.builtin })).filter((x) => x.name && (!x.builtin || keepG.has(x.name))).map((x) => x.name).sort();
    const pd = (p || []).find((x) => x.id === parentId);
    if (pd) {
      parent.acltype = String(val(pd.acltype) || '').toUpperCase();
      const mount = val(pd.mountpoint) || pd.mountpoint || `/mnt/${parentId}`;
      const acl = await tn('filesystem.getacl', mount, true, true).catch(() => null);
      if (acl && acl.acltype === 'NFS4' && acl.trivial === false) {
        parent.nfs4List = true;
        parent.acl = acl.acl || [];
      }
    }
  } catch (e) {
    ui.toast(`Could not read the users and groups from TrueNAS: ${e.message}`, 'bad');
    return false;
  }
  const v = await ui.custom((close) => <NewDatasetDialog parentId={parentId} parent={parent} users={users} groups={groups} close={close} />);
  if (!v) return false;
  const id = `${parentId}/${v.name}`;
  const everyoneWrites = v.mode === 'posix' ? v.trio[2] & 2 : v.rows.some((r) => r.tag === 'everyone@' && (r.level === 'full' || r.level === 'modify'));
  if (everyoneWrites && !(await ui.confirm({ title: 'Let everyone change it?', body: `Every user and app on TrueNAS will be able to change and delete what is in ${id}.`, action: 'Yes, everyone', danger: true }))) return false;
  let made = null;
  if (!(await ui.act(async () => { made = await tn('pool.dataset.create', { name: id, share_type: v.preset }); }))) return false;
  const path = (made && (val(made.mountpoint) || made.mountpoint)) || `/mnt/${id}`;
  try {
    const options = { recursive: false, traverse: false };
    const acl = await tn('filesystem.getacl', path, true).catch(() => null);
    const listed = !!(acl && acl.trivial === false);
    if (v.mode === 'posix' && !listed) {
      await tn('filesystem.setperm', { path, user: v.user, group: v.group, mode: v.trio.join(''), options: { ...options, stripacl: false } });
      ui.toast(`Created ${id}`);
    } else if (v.mode === 'acl' && listed && acl.acltype === 'NFS4') {
      await tn('filesystem.chown', { path, user: v.user, group: v.group, options });
      const chosen = new Map(v.rows.map((r) => [aceKey(r), r]));
      const seen = new Set();
      const dacl = [];
      for (const e of acl.acl || []) {
        const r = chosen.get(aceKey(e));
        seen.add(aceKey(e));
        const plain = { tag: e.tag, id: e.id, type: e.type, perms: e.perms, flags: e.flags };
        if (!r || r.level === 'keep' || e.type !== 'ALLOW') dacl.push(plain);
        else if (r.level !== 'none') dacl.push({ ...plain, perms: { BASIC: LEVEL_BASIC[r.level] } });
      }
      for (const r of v.rows) if (!seen.has(aceKey(r)) && LEVEL_BASIC[r.level]) dacl.push({ tag: r.tag, id: r.id, type: 'ALLOW', perms: { BASIC: LEVEL_BASIC[r.level] }, flags: { BASIC: 'INHERIT' } });
      await tn('filesystem.setacl', { path, dacl });
      ui.toast(`Created ${id}`);
    } else {
      // TrueNAS did something other than expected: set the owner only, and say so.
      await tn('filesystem.chown', { path, user: v.user, group: v.group, options });
      ui.toast(`${id} was created and its owner set, but TrueNAS gave it ${listed ? 'an access list' : 'no access list'}, which is not what was expected for this preset. Open the dataset and check its permissions before using it.`, 'bad');
    }
  } catch (e) {
    ui.toast(`${id} was created, but setting its permissions failed: ${e.message} Open the dataset and set them there before using it.`, 'bad');
  }
  return true;
}

// Every share TrueNAS serves, in one list: { proto, name, path, enabled }.
async function allShares(tn) {
  const [smb, nfs, iscsi] = await Promise.all([tn('sharing.smb.query').catch(() => []), tn('sharing.nfs.query').catch(() => []), tn('iscsi.extent.query').catch(() => [])]);
  return [
    ...smb.map((x) => ({ proto: 'smb', name: x.name, path: x.path, enabled: x.enabled })),
    ...nfs.map((x) => ({ proto: 'nfs', name: x.comment || x.path, path: x.path, enabled: x.enabled })),
    ...iscsi.map((x) => ({ proto: 'iscsi', name: x.name, path: x.path && !String(x.path).startsWith('/') ? `/dev/${x.path}` : x.path, zvol: String(x.path || '').replace(/^zvol\//, ''), enabled: x.enabled !== false })),
  ];
}
const PROTO = { smb: 'SMB', nfs: 'NFS', iscsi: 'iSCSI' };
// Which shares point straight at this dataset, and which point somewhere inside it.
function sharesOf(d, shares) {
  const mount = parsed(d.mountpoint);
  const direct = shares.filter((x) => (x.proto === 'iscsi' ? x.zvol === d.id : mount && x.path === mount));
  const inside = shares.filter((x) => (x.proto === 'iscsi' ? x.zvol.startsWith(d.id + '/') : mount && String(x.path).startsWith(mount + '/')));
  return { direct, inside };
}
function ShareTags({ d, shares }) {
  const { direct, inside } = sharesOf(d, shares);
  if (!direct.length && !inside.length) return <span className="muted">-</span>;
  const protos = [...new Set(direct.map((x) => x.proto))];
  return (
    <span className="share-tags">
      {protos.map((p) => {
        const list = direct.filter((x) => x.proto === p);
        const on = list.some((x) => x.enabled);
        return <span key={p} className={`tag proto ${p} ${on ? '' : 'off'}`} title={`${PROTO[p]} share${list.length > 1 ? 's' : ''}: ${list.map((x) => x.name).join(', ')}${on ? '' : ' (switched off)'}`}>{PROTO[p]}</span>;
      })}
      {!direct.length && inside.length > 0 && <span className="tag proto inside" title={`Shared from inside it: ${inside.map((x) => `${PROTO[x.proto]} ${x.name}`).join(', ')}`}>{[...new Set(inside.map((x) => PROTO[x.proto]))].join(' + ')} inside</span>}
    </span>
  );
}

export function Datasets() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const status = useContext(StatusCtx);
  const others = (status.servers || []).filter((x) => x.kind === 'tn' && !x.problem && status.curTn && x.id !== status.curTn.id);
  const copyAway = (d, move) => ui.custom((close) => <CopyDataset dataset={d} from={status.curTn} others={others} close={close} move={!!move} />).then(() => st.reload());
  const backUpTo = (d) => ui.custom((close) => <CopyDataset dataset={d} from={status.curTn} others={others} close={close} backup />);
  const [showInternal, setShowInternal] = useState(false);
  const st = useLive(() => tn('pool.dataset.query', [], { extra: { flat: true, properties: ['used', 'available', 'compression', 'readonly', 'mountpoint'] } }), [], 20000);
  const rows = (st.data || []).filter((d) => showInternal || !INTERNAL.test(d.id)).sort((a, b) => a.id.localeCompare(b.id));
  const sh = useLive(() => allShares(tn), [], 30000);
  const snapTasks = useLive(() => tn('pool.snapshottask.query').catch(() => []), [], 60000);
  const taskOf = (id) => (snapTasks.data || []).find((t) => t.dataset === id) || null;
  const schedule = async (d) => { if (await editSnapSchedule(ui, tn, d.id, taskOf(d.id))) snapTasks.reload(); };
  // Replication tasks that already copy a dataset (itself, or through a parent copied with everything inside).
  const replTasks = useLive(() => tn('replication.query').catch(() => []), [], 60000);
  const backupsOf = (id) => (replTasks.data || []).filter((t) => (t.source_datasets || []).some((src) => src === id || (t.recursive && id.startsWith(src + '/'))));
  const changeBackup = async (t) => { if (await ui.custom((close) => <ReplicationEditor task={t} tn={tn} close={close} />)) { ui.toast('Replication task saved'); replTasks.reload(); } };
  const shares = sh.data || [];

  // Plain folders are loaded only when their parent is opened. `counts` says how
  // many sub-folders a path has, so the arrow only appears where it leads somewhere.
  const [open, setOpen] = useState(() => new Set());
  const [dirs, setDirs] = useState({});
  const [counts, setCounts] = useState({});
  const mounts = rows.map((d) => parsed(d.mountpoint)).filter(Boolean);
  const mountKey = mounts.join('|');
  React.useEffect(() => {
    if (!mounts.length) return;
    tn('tandem.dircounts', mounts).then((c) => setCounts((old) => ({ ...old, ...c })), () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountKey]);

  const started = React.useRef(false);
  React.useEffect(() => {
    if (started.current || !rows.length) return;
    started.current = true;
    setOpen(new Set(rows.filter((d) => !d.id.includes('/')).map((d) => parsed(d.mountpoint) || `ds:${d.id}`)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length]);

  // Whatever is open and has folders gets its folders read, once, however it was opened.
  const asked = React.useRef(new Set());
  React.useEffect(() => {
    for (const path of open) {
      if (path.startsWith('ds:') || dirs[path] || asked.current.has(path) || !(counts[path] > 0)) continue;
      asked.current.add(path);
      load(path);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, counts]);

  const load = async (path) => {
    try {
      const list = (await tn('filesystem.listdir', path, [['type', '=', 'DIRECTORY']], { order_by: ['name'], limit: 500 })).filter((e) => !e.is_mountpoint && !e.is_ctldir);
      setDirs((d) => ({ ...d, [path]: list }));
      setCounts((c) => ({ ...c, [path]: list.length }));
      if (list.length) tn('tandem.dircounts', list.map((e) => e.path)).then((c) => setCounts((old) => ({ ...old, ...c })), () => {});
    } catch (e) {
      ui.toast(`Could not read ${path}: ${e.message}`, 'bad');
      setDirs((d) => ({ ...d, [path]: [] }));
    }
  };
  const toggle = (path) => {
    const opening = !open.has(path);
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (opening && !dirs[path] && !path.startsWith('ds:') && !asked.current.has(path)) { asked.current.add(path); load(path); }
  };
  const addFolder = async (parent) => {
    if (await newFolder(ui, parent)) {
      await load(parent);
      setOpen((prev) => new Set(prev).add(parent));
    }
  };

  const create = async (parent) => {
    if (await newDataset(ui, parent.id)) st.reload();
  };
  const snapshot = async (d) => {
    const v = await ui.ask({
      title: `Take a snapshot of ${d.id}`,
      body: 'A snapshot freezes how this dataset looks right now. It takes no extra space until things change.',
      fields: [
        { name: 'name', label: 'Snapshot name', required: true, value: `manual-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}` },
        { name: 'recursive', type: 'checkbox', label: 'Include the datasets inside it', value: false },
      ],
      action: 'Take snapshot',
    });
    if (!v) return;
    await ui.act(() => tn('pool.snapshot.create', { dataset: d.id, name: v.name.trim(), recursive: !!v.recursive }), 'Snapshot taken');
  };
  const remove = async (d) => {
    const ok = await ui.confirm({
      title: `Delete ${d.id}?`,
      body: 'This deletes the dataset, everything stored in it, every dataset inside it, and all of their snapshots.',
      warning: 'There is no undo and no recycle bin. Shares pointing at it stop working.',
      typed: d.id,
      action: 'Delete forever',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => tn('pool.dataset.delete', d.id, { recursive: true }), `${d.id} deleted`);
    st.reload();
  };

  const tree = [];
  const addDirs = (path, depth) => {
    if (!open.has(path)) return;
    const list = dirs[path];
    if (!list) return counts[path] > 0 ? tree.push({ kind: 'note', key: `${path}/…`, depth, text: 'Looking inside…' }) : undefined;
    for (const e of list) {
      tree.push({ kind: 'dir', key: e.path, path: e.path, name: e.name, depth });
      addDirs(e.path, depth + 1);
    }
  };
  // Opening a dataset shows both the datasets and the plain folders inside it.
  const keyOf = (d) => parsed(d.mountpoint) || `ds:${d.id}`;
  const byId = new Map(rows.map((d) => [d.id, d]));
  const hasKids = new Set();
  for (const d of rows) if (d.id.includes('/')) hasKids.add(keyOf(byId.get(d.id.slice(0, d.id.lastIndexOf('/'))) || { id: '' }));
  const visible = (d) => {
    let id = d.id;
    while (id.includes('/')) {
      id = id.slice(0, id.lastIndexOf('/'));
      const up = byId.get(id);
      if (up && !open.has(keyOf(up))) return false;
    }
    return true;
  };
  for (const d of rows) {
    if (!visible(d)) continue;
    const depth = d.id.split('/').length - 1;
    const mount = parsed(d.mountpoint);
    tree.push({ kind: 'dataset', key: d.id, d, depth, mount, tkey: keyOf(d) });
    if (mount) addDirs(mount, depth + 1);
  }
  const expandAll = () => {
    setOpen(new Set(rows.map(keyOf)));
  };
  const collapseAll = () => setOpen(new Set());
  const Twist = ({ path }) =>
    counts[path] > 0 || hasKids.has(path) ? (
      <button
        type="button"
        className={`twist ${open.has(path) ? 'open' : ''}`}
        aria-label={open.has(path) ? 'Hide folders' : 'Show folders'}
        aria-expanded={open.has(path)}
        onClick={(e) => {
          e.stopPropagation();
          toggle(path);
        }}
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    ) : (
      <span className="twist-gap" />
    );
  const menuFor = (r) =>
    r.kind === 'dataset'
      ? [
          { label: 'Details, permissions and snapshots', onClick: () => (window.location.hash = `/tn/snapshots/${r.d.id}`) },
          r.mount && { label: 'Browse files', onClick: () => (window.location.href = filesHref(r.mount)) },
          '-',
          { label: 'Take snapshot', onClick: () => snapshot(r.d) },
          { label: taskOf(r.d.id) ? 'Change its snapshot schedule' : 'Snapshot on a schedule', onClick: () => schedule(r.d) },
          r.d.type !== 'VOLUME' && { label: 'New dataset inside', onClick: () => create(r.d) },
          r.mount && { label: 'New folder inside', onClick: () => addFolder(r.mount) },
          { label: 'Copy to another pool or server', onClick: () => copyAway(r.d) },
          r.d.id.includes('/') && { label: 'Move to another pool or server', onClick: () => copyAway(r.d, true) },
          ...backupsOf(r.d.id).map((t) => ({ label: `Change its backup to ${t.target_dataset}`, onClick: () => changeBackup(t) })),
          r.d.type !== 'VOLUME' && r.d.id.includes('/') && { label: backupsOf(r.d.id).length ? 'Add another backup on a schedule' : 'Back up on a schedule', onClick: () => backUpTo(r.d).then(() => replTasks.reload()) },
          r.d.id.includes('/') && '-',
          r.d.id.includes('/') && { label: 'Delete dataset', danger: true, onClick: () => remove(r.d) },
        ]
      : r.kind === 'dir'
        ? [
            { label: 'Browse files', onClick: () => (window.location.href = filesHref(r.path)) },
            { label: 'New folder inside', onClick: () => addFolder(r.path) },
          ]
        : [];

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Datasets & snapshots" lede="Datasets organize what is stored in a pool. Use an arrow to see the datasets and folders inside, choose a dataset for its details, sharing, permissions and snapshots, or right-click anything for more.">
      <div className="kind-legend">
        <div className="legend-item"><DatasetIcon /><p><b>Dataset</b> has its own snapshots, space limits, compression and sharing.</p></div>
        <div className="legend-item"><FolderIcon /><p><b>Folder</b> is an ordinary directory inside a dataset. It shares that dataset's snapshots and space.</p></div>
      </div>
      <div className="toolbar">
        <span className="muted small">{rows.length} datasets</span>
        <span className="page-actions" style={{ marginRight: 'auto', marginLeft: 12 }}>
          <Btn sm onClick={expandAll}>Expand all</Btn>
          <Btn sm onClick={collapseAll}>Collapse all</Btn>
        </span>
        <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={showInternal} onChange={(e) => setShowInternal(e.target.checked)} /> Show datasets TrueNAS manages itself
        </label>
      </div>
      <Loading state={st}>
        <Table
          sortable={false}
          rows={tree}
          rowKey={(r) => r.key}
          rowClass={(r) => `row-${r.kind}`}
          onContext={(r, e) => ui.menu(e, menuFor(r))}
          onRow={(r) => (r.kind === 'dataset' ? (window.location.hash = `/tn/snapshots/${r.d.id}`) : r.kind === 'dir' ? (window.location.href = filesHref(r.path)) : null)}
          empty="No datasets"
          cols={[
            {
              // A folder has no size, sharing or compression of its own, so its name runs across
              // those columns instead of being squeezed into the width datasets need.
              key: 'name', head: 'Name', cls: 'name', colSpan: (r) => (r.kind === 'dataset' ? 1 : 6),
              cell: (r) => (
                <span className="tree-cell" style={{ paddingLeft: r.depth * 22 }}>
                  {r.kind === 'note' ? (
                    <span className="muted small" style={{ marginLeft: 26, fontWeight: 400 }}>{r.text}</span>
                  ) : r.kind === 'dataset' ? (
                    <>
                      <Twist path={r.tkey} />
                      <DatasetIcon />
                      <span className={longRun(r.d.id.split('/').pop()) ? 'long-id' : undefined}>{r.depth === 0 ? r.d.id : r.d.id.split('/').pop()}</span>
                    </>
                  ) : (
                    <>
                      <Twist path={r.path} />
                      <FolderIcon />
                      <span className={longRun(r.name) ? 'long-id' : undefined}>{r.name}</span>
                      <i className="tag kind-dir tree-tag" title="An ordinary folder: its size is part of its dataset">Folder</i>
                    </>
                  )}
                </span>
              ),
            },
            { key: 'kind', head: 'Kind', cell: (r) => (r.kind === 'dataset' ? <span className="tag kind-ds">{r.depth === 0 ? 'Pool' : r.d.type === 'VOLUME' ? 'Volume' : 'Dataset'}</span> : r.kind === 'dir' ? <span className="tag kind-dir">Folder</span> : null) },
            { key: 'shared', head: 'Shared as', cell: (r) => (r.kind === 'dataset' ? <ShareTags d={r.d} shares={shares} /> : null) },
            { key: 'used', head: 'Used', cls: 'num', right: true, cell: (r) => (r.kind === 'dataset' ? bytes(parsed(r.d.used)) : r.kind === 'dir' ? <span className="muted" title="A folder's size is part of its dataset">part of dataset</span> : null) },
            { key: 'avail', head: 'Free', cls: 'num', right: true, cell: (r) => (r.kind === 'dataset' ? bytes(parsed(r.d.available)) : null) },
            { key: 'comp', head: 'Compression', cell: (r) => (r.kind === 'dataset' ? String(parsed(r.d.compression) || '-').toLowerCase() : null) },
            {
              key: 'act', head: '', right: true,
              cell: (r) =>
                r.kind === 'dataset' || r.kind === 'dir' ? (
                  <div className="row-actions">
                    <MoreBtn label={`Actions for ${r.kind === 'dataset' ? r.d.id : r.name}`} items={() => menuFor(r)} />
                  </div>
                ) : null,
            },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- File browser ---------- */

export function Files({ path }) {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const status = useContext(StatusCtx);
  const others = (status.servers || []).filter((x) => x.kind === 'tn' && !x.problem && status.curTn && x.id !== status.curTn.id);
  const here = '/' + String(path || '').replace(/^\/+|\/+$/g, '');
  const atRoot = here === '/' || here === '/mnt';
  const [q, setQ] = useState('');
  const st = useLive(async () => {
    if (atRoot) {
      const pools = await tn('pool.query');
      return pools.map((p) => ({ name: p.name, path: `/mnt/${p.name}`, type: 'DIRECTORY', is_mountpoint: true, size: null }));
    }
    return tn('filesystem.listdir', here, [], { order_by: ['name'], limit: 2000 });
  }, [here], 0);
  const all = (st.data || []).filter((e) => !e.is_ctldir);
  const rank = (e) => (e.type === 'DIRECTORY' ? (e.is_mountpoint ? 0 : 1) : 2);
  const rows = all.filter((e) => !q || e.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parts = here.split('/').filter(Boolean);
  const add = async () => {
    if (await newFolder(ui, here)) st.reload();
  };
  // A dataset can only live directly inside another dataset, never inside an ordinary folder.
  const dss = useLive(() => tn('pool.dataset.query', [], { extra: { flat: true, properties: ['mountpoint'] } }), [], 60000);
  const dsAt = (p) => (dss.data || []).find((d) => d.type !== 'VOLUME' && (val(d.mountpoint) || d.mountpoint) === p);
  const hereDs = dsAt(here);
  const addDs = async (d) => {
    if (await newDataset(ui, d.id)) { st.reload(); dss.reload(); }
  };
  // Files out and in. A download is handed over by the browser itself; an upload goes into
  // the folder being looked at and takes that folder's owner, so it fits in with the rest.
  const canMove = status.fileTransfer !== false && status.curTn;
  const download = (e, zip) => { window.location.href = `/api/file?server=${encodeURIComponent(status.curTn.id)}&path=${encodeURIComponent(e.path)}${zip ? '&zip=1' : ''}`; if (zip) ui.toast(`Getting ${e.name} ready. The download starts once Tandem has looked through the folder.`); };
  const picker = React.useRef(null);
  const dirPicker = React.useRef(null);
  const [sending, setSending] = useState('');
  const upload = async (picked, asFolder) => {
    // Look at the folder as it is right now, and ask before anything is written over.
    let now = all;
    try { now = await tn('filesystem.listdir', here, [], { limit: 10000 }); } catch {}
    const taken = new Map(now.map((e) => [e.name, e]));
    const freeName = (name) => {
      const dot = name.lastIndexOf('.');
      const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
      for (let k = 2; ; k += 1) { const n = `${stem} (${k})${ext}`; if (!taken.has(n)) { taken.set(n, {}); return n; } }
    };
    // what each file is saved as, in which folder below this one, and whether it may replace the one already there
    let files;
    let quietSkips = false;
    if (asFolder) {
      // The browser gives every file with its place inside the chosen folder: "Holiday/2024/a.jpg".
      const top = (picked[0].webkitRelativePath || '').split('/')[0];
      if (!top) return ui.toast('The browser did not say which folder that was.', 'bad');
      let as = top;
      let replace = false;
      const old = taken.get(top);
      if (old) {
        const how = await ui.custom((close) => <UploadFolderClash name={top} isFile={old.type !== 'DIRECTORY'} count={picked.length} close={close} />);
        if (!how) return;
        if (how === 'both') { for (let k = 2; ; k += 1) { as = `${top} (${k})`; if (!taken.has(as)) break; } }
        replace = how === 'replace';
        quietSkips = how === 'merge';
      }
      files = picked.map((f) => {
        const parts = f.webkitRelativePath.split('/');
        return { f, name: parts[parts.length - 1], sub: [as, ...parts.slice(1, -1)].join('/'), replace };
      });
    } else {
      const clash = picked.filter((f) => taken.has(f.name));
      let how = 'new';
      if (clash.length) {
        how = await ui.custom((close) => <UploadClash clash={clash} taken={taken} total={picked.length} close={close} />);
        if (!how) return;
      }
      files = picked.map((f) => {
        const old = taken.get(f.name);
        if (!old || !clash.includes(f)) return { f, name: f.name, replace: false };
        if (how === 'skip') return null;
        if (how === 'both' || old.type === 'DIRECTORY') return { f, name: freeName(f.name), replace: false };
        return { f, name: f.name, replace: true };
      }).filter(Boolean);
    }
    let done = 0;
    let replaced = 0;
    let skipped = 0;
    let failed = 0;
    for (const { f, name, sub, replace } of files) {
      setSending(`Uploading ${name} (${done + skipped + failed + 1} of ${files.length})…`);
      try {
        const r = await fetch(`/api/file?server=${encodeURIComponent(status.curTn.id)}&dir=${encodeURIComponent(here)}&name=${encodeURIComponent(name)}${sub ? `&sub=${encodeURIComponent(sub)}` : ''}${replace ? '&replace=1' : ''}`, { method: 'POST', headers: { 'x-tandem': '1', 'content-type': 'application/octet-stream' }, body: f });
        const j = await r.json().catch(() => ({}));
        if (r.status === 409 && quietSkips) { skipped += 1; continue; }
        if (!r.ok) throw new Error(j.error || 'The upload failed');
        done += 1;
        if (j.data && j.data.replaced) replaced += 1;
      } catch (err) {
        failed += 1;
        // one message per problem is enough when a whole folder goes wrong
        if (failed <= 3) ui.toast(`${sub ? `${sub}/` : ''}${name}: ${err.message}`, 'bad');
      }
    }
    setSending('');
    if (failed > 3) ui.toast(`${failed} files could not be uploaded.`, 'bad');
    if (done || skipped) ui.toast(`${done} file${done === 1 ? '' : 's'} uploaded${replaced ? `, ${replaced} of them replacing what was there` : ''}${skipped ? `, ${skipped} left alone because they were already there` : ''}. ${asFolder ? 'New folders and files' : 'New files'} have the same owner as this folder.`);
    else if (!files.length) ui.toast('Nothing was uploaded.');
    st.reload();
  };

  const menuFor = (e) =>
    e.type === 'DIRECTORY'
      ? [
          { label: 'Open', onClick: () => (window.location.href = filesHref(e.path)) },
          { label: 'New folder inside', onClick: async () => { if (await newFolder(ui, e.path)) st.reload(); } },
          canMove && !atRoot && { label: 'Download as a zip', onClick: () => download(e, true) },
          others.length > 0 && !e.is_mountpoint && { label: 'Copy to another server', onClick: () => ui.custom((close) => <CopyFolder path={e.path} from={status.curTn} others={others} close={close} />) },
          dsAt(e.path) && { label: 'New dataset inside', onClick: () => addDs(dsAt(e.path)) },
          e.is_mountpoint && { label: 'See snapshots of this dataset', onClick: () => (window.location.hash = `/tn/snapshots/${e.path.replace(/^\/mnt\//, '')}`) },
        ]
      : [
          canMove && { label: 'Download', onClick: () => download(e) },
          { label: 'Copy its path', onClick: async () => ((await copyText(e.path)) ? ui.toast('Path copied') : ui.toast('Could not copy the path.', 'bad')) },
        ];
  return (
    <Page
      scope="tn"
      eyebrow="TrueNAS"
      title="Files"
      lede="Look through what is stored on TrueNAS. Datasets and ordinary folders are marked so you can tell them apart."
      actions={!atRoot && (
        <>
          <Btn kind="primary" onClick={add}>New folder here</Btn>
          {canMove && !status.readOnly && (
            <>
              <input ref={picker} type="file" multiple style={{ display: 'none' }} onChange={(e) => { const list = [...e.target.files]; e.target.value = ''; if (list.length) upload(list); }} />
              <Btn disabled={!!sending} onClick={() => picker.current && picker.current.click()} title="Uploaded files take the owner of this folder">{sending || 'Upload files'}</Btn>
              <input ref={dirPicker} type="file" webkitdirectory="" directory="" multiple style={{ display: 'none' }} onChange={(e) => { const list = [...e.target.files]; e.target.value = ''; if (list.length) upload(list, true); else ui.toast('That folder has no files in it. Use New folder to make an empty one.'); }} />
              {!sending && <Btn onClick={() => dirPicker.current && dirPicker.current.click()} title="Uploads a folder from your computer with everything in it. The folders are made as ordinary folders with the same owner and permissions as this one.">Upload a folder</Btn>}
            </>
          )}
          {hereDs ? <Btn onClick={() => addDs(hereDs)}>New dataset here</Btn> : <button type="button" className="btn" disabled title="A dataset can only be created directly inside another dataset. This is an ordinary folder.">New dataset here</button>}
        </>
      )}
    >
      <div className="crumbs">
        <a href="#/tn/files">All pools</a>
        {parts.slice(1).map((p, i) => {
          const full = '/' + parts.slice(0, i + 2).join('/');
          const last = i === parts.length - 2;
          return (
            <React.Fragment key={full}>
              <span className="sep">/</span>
              {last ? <b>{p}</b> : <a href={filesHref(full)}>{p}</a>}
            </React.Fragment>
          );
        })}
      </div>
      <div className="toolbar">
        <span className="muted small">{all.filter((e) => e.type === 'DIRECTORY').length} folders, {all.filter((e) => e.type !== 'DIRECTORY').length} files{all.length >= 2000 ? ' (first 2000 shown)' : ''}</span>
        <Search value={q} onChange={setQ} placeholder="Filter this folder" />
      </div>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(e) => e.path}
          rowClass={(e) => (e.type === 'DIRECTORY' ? (e.is_mountpoint ? 'row-dataset' : 'row-dir') : 'row-file')}
          onRow={(e) => (e.type === 'DIRECTORY' ? (window.location.href = filesHref(e.path)) : null)}
          onContext={(e, ev) => ui.menu(ev, menuFor(e))}
          empty={q ? 'Nothing matches' : 'This folder is empty'}
          cols={[
            { key: 'name', head: 'Name', cls: 'name', cell: (e) => (<span className="tree-cell">{e.type === 'DIRECTORY' ? (e.is_mountpoint ? <DatasetIcon /> : <FolderIcon />) : <FileIcon />}<span>{e.name}</span></span>) },
            { key: 'kind', head: 'Kind', cell: (e) => (e.type === 'DIRECTORY' ? (e.is_mountpoint ? <span className="tag kind-ds">{atRoot ? 'Pool' : 'Dataset'}</span> : <span className="tag kind-dir">Folder</span>) : e.type === 'SYMLINK' ? 'Shortcut' : 'File') },
            { key: 'size', head: 'Size', cls: 'num', right: true, sort: (e) => (e.type === 'FILE' ? e.size : null), cell: (e) => (e.type === 'FILE' ? bytes(e.size) : '') },
          ]}
        />
      </Loading>
    </Page>
  );
}

// The Unix 'execute' bit on a folder means 'may go into it'. The two everyday cases (7 and 5) are named
// without it, and the unusual ones say plainly that folders cannot be entered.
const PERM_WORD = { 7: 'Read and change', 6: 'Read and change files, but not enter folders', 5: 'Read only', 4: 'Read files, but not enter folders', 3: 'Change and enter folders, but not read', 2: 'Change only', 1: 'Enter folders only', 0: 'No access' };
const ACL_WHO = { 'owner@': 'The owner', 'group@': 'The owning group', 'everyone@': 'Everyone else', USER_OBJ: 'The owner', GROUP_OBJ: 'The owning group', OTHER: 'Everyone else' };
const ACL_PERM = { FULL_CONTROL: 'Full control', MODIFY: 'Read and change', READ: 'Read only', TRAVERSE: 'Pass through only' };

// TrueNAS has two permission systems, and a dataset can be in four states.
// Getting this wrong can lock people out, so Tandem only edits what is safe in each.
function permKind(stat, acl) {
  if (!stat) return null;
  const nfs4 = acl && acl.acltype === 'NFS4';
  const extra = !!(acl && acl.trivial === false);
  if (nfs4 && extra) return { id: 'nfs4', title: 'Windows-style access list (NFSv4 ACL)', modeEdit: false, why: 'Access is decided by the list below, not by simple owner / group / everyone permissions. This is what SMB shares normally use.' };
  if (!nfs4 && extra) return { id: 'posixacl', title: 'Unix permissions plus extra entries (POSIX ACL)', modeEdit: false, why: 'The basic owner / group / everyone permissions apply, and the list below adds named users or groups on top.' };
  if (nfs4) return { id: 'nfs4-plain', title: 'Unix-style permissions (on an NFSv4 dataset)', modeEdit: true, why: 'No extra entries are set, so the simple owner / group / everyone permissions are everything.' };
  return { id: 'posix', title: 'Unix permissions (POSIX)', modeEdit: true, why: 'The simple owner / group / everyone permissions are everything. No access list is in use.' };
}
const NFS4_READ = ['READ_DATA', 'READ_ATTRIBUTES', 'READ_NAMED_ATTRS', 'READ_ACL', 'EXECUTE'];
function nfs4Perm(perms) {
  if (!perms) return 'Nothing';
  if (perms.BASIC) return ACL_PERM[perms.BASIC] || perms.BASIC;
  const on = Object.entries(perms).filter(([, v]) => v === true).map(([k]) => k);
  if (!on.length) return 'Nothing';
  const writes = on.filter((k) => /WRITE_DATA|APPEND_DATA|DELETE/.test(k));
  if (!writes.length && on.every((k) => NFS4_READ.includes(k) || k === 'SYNCHRONIZE')) return 'Custom: read only';
  return `Custom: ${on.includes('WRITE_ACL') || on.includes('WRITE_OWNER') ? 'read, change, and manage permissions' : on.includes('DELETE') ? 'read, change and delete' : 'read and change (cannot delete this folder itself)'}`;
}
function nfs4Scope(flags) {
  if (!flags) return '';
  if (flags.BASIC) return flags.BASIC === 'INHERIT' ? 'This folder and everything inside' : 'This folder only';
  const inh = flags.FILE_INHERIT || flags.DIRECTORY_INHERIT;
  if (!inh) return 'This folder only';
  if (flags.INHERIT_ONLY) return 'Only things inside (not this folder)';
  return flags.FILE_INHERIT && flags.DIRECTORY_INHERIT ? 'This folder and everything inside' : flags.DIRECTORY_INHERIT ? 'This folder and sub-folders' : 'This folder and files in it';
}
const posixPerm = (p) => (!p ? 'Nothing' : PERM_WORD[(p.READ ? 4 : 0) + (p.WRITE ? 2 : 0) + (p.EXECUTE ? 1 : 0)]);
function aclWho(e) {
  if (e.tag === 'owner@' || e.tag === 'USER_OBJ') return `The owner${e.who ? ` (${e.who})` : ''}`;
  if (e.tag === 'group@' || e.tag === 'GROUP_OBJ') return `The owning group${e.who ? ` (${e.who})` : ''}`;
  if (e.tag === 'everyone@' || e.tag === 'OTHER') return 'Everyone else';
  if (e.tag === 'MASK') return 'Limit for named users and groups (mask)';
  return `${e.tag === 'GROUP' ? 'Group' : 'User'} ${e.who || e.id}`;
}

function DatasetInfo({ dataset }) {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const st = useLive(async () => {
    const list = await tn('pool.dataset.query', [['id', '=', dataset]], { extra: { flat: true } });
    const d = list[0];
    if (!d) throw new Error('That dataset no longer exists.');
    const mount = parsed(d.mountpoint);
    const [stat, acl, shares] = await Promise.all([mount ? tn('filesystem.stat', mount).catch(() => null) : null, mount ? tn('filesystem.getacl', mount, true, true).catch(() => null) : null, allShares(tn)]);
    return { d, mount, stat, acl, shares };
  }, [dataset], 30000);
  const x = st.data;
  if (!x) return <Loading state={st}><span /></Loading>;
  const { d, mount, stat, acl } = x;
  const { direct, inside } = sharesOf(d, x.shares);
  const kind = permKind(stat, acl);
  const hasAcl = !!(kind && !kind.modeEdit);
  const bits = stat ? stat.mode & 0o777 : 0;
  const trio = [(bits >> 6) & 7, (bits >> 3) & 7, bits & 7];
  const status = useContext(StatusCtx);

  const editPerms = async () => {
    const v = await ui.custom((close) => <PermsDialog dataset={dataset} stat={stat} trio0={trio} hasAcl={hasAcl} kindId={kind.id} close={close} />);
    if (!v) return;
    const changes = [];
    if (v.user.trim() !== (stat.user || String(stat.uid))) changes.push(`owner ${stat.user || stat.uid} -> ${v.user.trim()}`);
    if (v.group.trim() !== (stat.group || String(stat.gid))) changes.push(`group ${stat.group || stat.gid} -> ${v.group.trim()}`);
    const mode = hasAcl ? null : `${v.u}${v.g}${v.o}`;
    if (mode && mode !== trio.join('')) changes.push(`permissions ${trio.join('')} -> ${mode}`);
    if (!changes.length && !v.recursive) return ui.toast('Nothing was changed.');
    const ok = await ui.confirm({
      title: `Apply to ${dataset}?`,
      body: `${changes.length ? changes.join(', ') : 'Same owner and permissions'}${v.recursive ? ', applied to everything inside as well' : ', on the dataset folder itself only'}.`,
      warning: v.recursive ? 'Apps and shares that rely on their own file ownership inside this dataset can stop working. There is no undo.' : hasAcl && kind.id === 'nfs4' ? 'The owner@ and group@ entries of the access list will now mean the new owner and group.' : undefined,
      action: 'Apply',
      danger: !!v.recursive,
    });
    if (!ok) return;
    const options = { recursive: !!v.recursive, traverse: false };
    await ui.act(
      // An access list is never stripped or rewritten: with one in place only ownership is changed.
      () => (hasAcl ? tn('filesystem.chown', { path: mount, user: v.user.trim(), group: v.group.trim(), options }) : tn('filesystem.setperm', { path: mount, user: v.user.trim(), group: v.group.trim(), mode, options: { ...options, stripacl: false } })),
      v.recursive ? 'Being applied. Follow it under System, Recent jobs.' : 'Saved'
    );
    setTimeout(st.reload, 1200);
  };
  const entries = (acl && acl.acl) || [];
  const live = entries.filter((e) => !e.default);
  const defaults = entries.filter((e) => e.default);

  return (
    <>
      <div className="panel-grid top">
        <div className="panel wide">
          <div className="panel-title">Details</div>
          <dl className="guest-facts">
            {[
              ['Used', bytes(parsed(d.used))],
              ['Free', bytes(parsed(d.available))],
              ['Compression', `${String(val(d.compression) || '-').toLowerCase()}${val(d.compressratio) ? ` (saves ${val(d.compressratio)})` : ''}`],
              ['Space limit', parsed(d.quota) ? bytes(parsed(d.quota)) : 'None'],
              ['Read-only', val(d.readonly) === 'ON' ? 'Yes' : 'No'],
              ['Encrypted', d.encrypted ? 'Yes' : 'No'],
              ['Safe writes (sync)', String(val(d.sync) || '-').toLowerCase()],
              ['Duplicate removal', String(val(d.deduplication) || 'off').toLowerCase()],
              ['Upper/lower case', val(d.casesensitivity) === 'INSENSITIVE' ? 'Ignored (good for Windows)' : 'Matters'],
              ['Folder', mount || 'None (a volume)'],
            ].map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
        </div>
        <div className="panel">
          <div className="section-head" style={{ marginBottom: 6 }}>
            <div className="panel-title" style={{ margin: 0 }}>Sharing</div>
            <a className="btn sm" href="#/tn/shares">Manage shares</a>
          </div>
          {direct.length + inside.length === 0 ? (
            <p className="muted small">Not shared. Other computers cannot reach this dataset over the network.</p>
          ) : (
            <ul className="list">
              {[...direct, ...inside].map((sh, k) => (
                <li key={k}>
                  <span className={`tag proto ${sh.proto} ${sh.enabled ? '' : 'off'}`}>{PROTO[sh.proto]}</span>
                  <span className="grow">{sh.name}<span className="sub mono" style={{ display: 'block', fontSize: 12, color: 'var(--muted)' }}>{sh.path}{direct.includes(sh) ? '' : ' (a folder or dataset inside this one)'}</span></span>
                  <Status tone={sh.enabled ? 'good' : 'off'}>{sh.enabled ? 'On' : 'Off'}</Status>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="panel perm-panel">
          <div className="section-head" style={{ marginBottom: 6 }}>
            <div className="panel-title" style={{ margin: 0 }}>Permissions</div>
            {stat && <Btn sm onClick={editPerms}>{hasAcl ? 'Change owner' : 'Edit'}</Btn>}
          </div>
          {!stat ? (
            <p className="muted small">{mount ? 'Could not read the permissions.' : 'A volume has no file permissions.'}</p>
          ) : (
            <>
              <p><span className="tag">{kind.title}</span></p>
              <p className="muted small" style={{ margin: '8px 0 10px' }}>{kind.why}</p>
              <p style={{ marginBottom: 10 }}>Owned by <b>{stat.user || stat.uid}</b>, group <b>{stat.group || stat.gid}</b></p>
              {kind.id === 'nfs4' && (
                <Table
                  rows={entries}
                  rowKey={(e, k) => k}
                  cols={[
                    { key: 'who', head: 'Who', cell: (e) => aclWho(e) },
                    { key: 'perm', head: 'May', cell: (e) => <span className={e.type === 'DENY' ? 'perm-no' : 'perm-yes'}>{e.type === 'DENY' ? 'DENIED: ' : ''}{nfs4Perm(e.perms)}</span> },
                    { key: 'scope', head: 'Applies to', cell: (e) => nfs4Scope(e.flags) },
                  ]}
                />
              )}
              {kind.id === 'posixacl' && (
                <>
                  <Table
                    rows={live}
                    rowKey={(e, k) => k}
                    cols={[
                      { key: 'who', head: 'Who', cell: (e) => aclWho(e) },
                      { key: 'perm', head: 'May', cell: (e) => <span className={posixPerm(e.perms) === 'No access' ? 'perm-no' : 'perm-yes'}>{posixPerm(e.perms)}</span> },
                    ]}
                  />
                  {defaults.length > 0 && (
                    <>
                      <p className="muted small" style={{ margin: '12px 0 6px' }}>New files and folders created inside start with:</p>
                      <Table rows={defaults} rowKey={(e, k) => k} cols={[{ key: 'who', head: 'Who', cell: (e) => aclWho(e) }, { key: 'perm', head: 'May', cell: (e) => posixPerm(e.perms) }]} />
                    </>
                  )}
                </>
              )}
              {kind.modeEdit && (
                <div className="perm-grid">
                  <span /><span className="h">Read</span><span className="h">Write</span><span className="h">Execute</span>
                  {[['Owner', trio[0]], ['Group', trio[1]], ['Everyone else', trio[2]]].map(([who, n]) => (
                    <React.Fragment key={who}>
                      <span>{who}</span>
                      {[4, 2, 1].map((bb) => <span key={bb} className={n & bb ? 'perm-yes' : 'perm-no'}>{n & bb ? 'Yes' : 'No'}</span>)}
                    </React.Fragment>
                  ))}
                </div>
              )}
              {kind.modeEdit && <p className="muted small" style={{ marginTop: 8 }}>Execute on a folder means being allowed to go into it: without it the folder cannot be opened even when Read is Yes. On a file it means the file may be run as a program.</p>}
              <p className="muted small" style={{ marginTop: 12 }}>
                {hasAcl ? 'Tandem can change the owner and group here. It never edits, replaces or removes the access list; ' : 'Tandem never adds or removes an access list; '}
                <a href={`${status.truenas.url}/ui/datasets/${encodeURIComponent(dataset)}`} target="_blank" rel="noreferrer noopener">open this dataset in TrueNAS</a> for the full permissions editor.
                {val(d.acltype) && ` Dataset setting: ACL type ${String(val(d.acltype)).toLowerCase()}${val(d.aclmode) ? `, ACL mode ${String(val(d.aclmode)).toLowerCase()}` : ''}.`}
              </p>
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function Snapshots({ dataset }) {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const st = useLive(() => tn('pool.snapshot.query', [['dataset', '=', dataset]], { order_by: ['-createtxg'], extra: { properties: ['creation', 'used', 'referenced'] } }), [dataset], 20000);
  const created = (s) => (s.properties && s.properties.creation ? parsed(s.properties.creation) : null);
  const rollback = async (s) => {
    const ok = await ui.confirm({
      title: `Roll ${dataset} back to "${s.snapshot_name}"?`,
      body: 'The dataset returns to exactly how it was when this snapshot was taken.',
      warning: 'Everything changed since then is lost, and any newer snapshots of this dataset are destroyed.',
      typed: s.snapshot_name,
      action: 'Roll back',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => tn('pool.snapshot.rollback', s.id, { recursive: true }), 'Rolled back');
    st.reload();
  };
  const remove = async (s) => {
    const ok = await ui.confirm({ title: `Delete snapshot "${s.snapshot_name}"?`, body: 'Only the save point is removed. Your current files are not touched.', action: 'Delete snapshot', danger: true });
    if (!ok) return;
    await ui.act(() => tn('pool.snapshot.delete', s.id), 'Snapshot deleted');
    st.reload();
  };
  const create = async () => {
    const v = await ui.ask({ title: `Take a snapshot of ${dataset}`, fields: [{ name: 'name', label: 'Snapshot name', required: true, value: `manual-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}` }], action: 'Take snapshot' });
    if (!v) return;
    await ui.act(() => tn('pool.snapshot.create', { dataset, name: v.name.trim() }), 'Snapshot taken');
    st.reload();
  };
  return (
    <Page scope="tn" crumb={<a href="#/tn/datasets">Datasets & snapshots</a>} eyebrow="Dataset" title={dataset} actions={<Btn kind="primary" onClick={create}>Take snapshot</Btn>}>
      <DatasetInfo dataset={dataset} />
      <div className="section-head" style={{ marginTop: 22 }}><h2>Snapshots</h2></div>
      <Loading state={st}>
        <Table
          rows={st.data}
          rowKey={(s) => s.id}
          empty="No snapshots of this dataset"
          emptyHint="Take one by hand, or set up a schedule under Data protection in TrueNAS."
          cols={[
            { key: 'name', head: 'Snapshot', cls: 'name', cell: (s) => s.snapshot_name || s.name },
            { key: 'created', head: 'Taken', sort: (s) => { const c = created(s); return c == null ? null : typeof c === 'object' ? c.$date : c; }, cell: (s) => (created(s) ? (<>{when(created(s))}<span className="sub">{ago(created(s))}</span></>) : '-') },
            { key: 'used', head: 'Space it holds', cls: 'num', right: true, sort: (s) => (s.properties && s.properties.used ? parsed(s.properties.used) : null), cell: (s) => (s.properties && s.properties.used ? bytes(parsed(s.properties.used)) : '-') },
            { key: 'act', head: '', right: true, cell: (s) => (<div className="row-actions"><Btn sm onClick={() => rollback(s)}>Roll back</Btn><Btn sm kind="danger" onClick={() => remove(s)}>Delete</Btn></div>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Shares ---------- */

export function Shares() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const smb = useLive(() => tn('sharing.smb.query'), [], 20000);
  const nfs = useLive(() => tn('sharing.nfs.query'), [], 20000);

  const toggle = async (kind, s, on) => {
    await ui.act(() => tn(`sharing.${kind}.update`, s.id, { enabled: on }), on ? 'Share switched on' : 'Share switched off');
    (kind === 'smb' ? smb : nfs).reload();
  };
  const remove = async (kind, s) => {
    const ok = await ui.confirm({ title: `Stop sharing ${s.name || s.path}?`, body: 'The share is removed. The files themselves stay exactly where they are.', action: 'Remove share', danger: true });
    if (!ok) return;
    await ui.act(() => tn(`sharing.${kind}.delete`, s.id), 'Share removed');
    (kind === 'smb' ? smb : nfs).reload();
  };
  const pickPath = async () => {
    const ds = await tn('pool.dataset.query', [], { extra: { flat: true, properties: ['mountpoint'] } });
    return ds.filter((d) => d.type === 'FILESYSTEM' && !INTERNAL.test(d.id) && parsed(d.mountpoint)).map((d) => [parsed(d.mountpoint), d.id]);
  };
  const addSmb = async () => {
    const paths = await pickPath().catch(() => []);
    if (!paths.length) return ui.toast('Create a dataset first, then share it.', 'bad');
    const v = await ui.ask({
      title: 'Share a dataset with Windows and Mac',
      body: 'SMB is the kind of share Windows, macOS and most phones understand.',
      fields: [
        { name: 'path', label: 'Dataset to share', type: 'select', value: paths[0][0], options: paths },
        { name: 'name', label: 'Share name', required: true, placeholder: 'photos', help: 'What people see when they browse to the server.' },
        { name: 'readonly', type: 'checkbox', label: 'Read-only (people can open files but not change them)', value: false },
      ],
      action: 'Create share',
    });
    if (!v) return;
    await ui.act(() => tn('sharing.smb.create', { path: v.path, name: v.name.trim(), readonly: !!v.readonly }), 'Share created. Make sure the SMB service is running under Services.');
    smb.reload();
  };
  const addNfs = async () => {
    const paths = await pickPath().catch(() => []);
    if (!paths.length) return ui.toast('Create a dataset first, then share it.', 'bad');
    const v = await ui.ask({
      title: 'Share a dataset with Linux machines',
      body: 'NFS is the kind of share Linux servers and hypervisors use.',
      fields: [
        { name: 'path', label: 'Dataset to share', type: 'select', value: paths[0][0], options: paths },
        { name: 'networks', label: 'Allowed network (optional)', placeholder: '192.168.1.0/24', help: 'Leave empty to allow any machine that can reach TrueNAS.' },
        { name: 'ro', type: 'checkbox', label: 'Read-only', value: false },
      ],
      action: 'Create share',
    });
    if (!v) return;
    const data = { path: v.path, ro: !!v.ro };
    if (v.networks && v.networks.trim()) data.networks = [v.networks.trim()];
    await ui.act(() => tn('sharing.nfs.create', data), 'Share created. Make sure the NFS service is running under Services.');
    nfs.reload();
  };

  const actions = (kind) => ({ key: 'act', head: '', right: true, cell: (s) => (<div className="row-actions" style={{ alignItems: 'center' }}><Switch label="Share enabled" checked={s.enabled} onChange={(v) => toggle(kind, s, v)} /><Btn sm kind="danger" onClick={() => remove(kind, s)}>Remove</Btn></div>) });

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Shares" lede="Shares make a dataset reachable from other computers on your network.">
      <Section title="Windows and Mac shares (SMB)" actions={<Btn kind="primary" onClick={addSmb}>Add SMB share</Btn>}>
        <Loading state={smb}>
          <Table
            rows={smb.data}
            rowKey={(s) => s.id}
            empty="No SMB shares"
            cols={[
              { key: 'name', head: 'Name', cls: 'name', cell: (s) => (<>{s.name}{s.comment && <span className="sub">{s.comment}</span>}</>) },
              { key: 'path', head: 'Folder', cls: 'mono' },
              { key: 'ro', head: 'Access', cell: (s) => (s.readonly || s.ro ? 'Read-only' : 'Read and write') },
              actions('smb'),
            ]}
          />
        </Loading>
      </Section>
      <Section title="Linux shares (NFS)" actions={<Btn kind="primary" onClick={addNfs}>Add NFS share</Btn>}>
        <Loading state={nfs}>
          <Table
            rows={nfs.data}
            rowKey={(s) => s.id}
            empty="No NFS shares"
            cols={[
              { key: 'path', head: 'Folder', cls: 'name mono', cell: (s) => (<>{s.path}{s.comment && <span className="sub">{s.comment}</span>}</>) },
              { key: 'who', head: 'Allowed', cell: (s) => [...(s.networks || []), ...(s.hosts || [])].join(', ') || 'Any machine' },
              { key: 'ro', head: 'Access', cell: (s) => (s.ro ? 'Read-only' : 'Read and write') },
              actions('nfs'),
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}

/* ---------- Data protection ---------- */

export function Protection() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const snap = useLive(() => tn('pool.snapshottask.query'), [], 20000);
  const repl = useLive(() => tn('replication.query'), [], 20000);
  const cloud = useLive(() => tn('cloudsync.query'), [], 20000);
  const scrub = useLive(() => tn('pool.scrub.query'), [], 60000);
  const status = useContext(StatusCtx);
  const others = (status.servers || []).filter((x) => x.kind === 'tn' && !x.problem && status.curTn && x.id !== status.curTn.id);
  // "Set up a backup" (to another pool or another TrueNAS): pick a dataset, a server and a schedule; Tandem makes the tasks.
  const backUp = async () => {
    let list = [];
    try {
      list = (await tn('pool.dataset.query', [], { extra: { flat: true, properties: ['used'] } })).filter((d) => d.type === 'FILESYSTEM' && d.id.includes('/') && !INTERNAL.test(d.id)).sort((a, b) => a.id.localeCompare(b.id));
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    if (!list.length) return ui.toast('There are no datasets to back up yet.', 'bad');
    await ui.custom((close) => <CopyDataset datasets={list} from={status.curTn} others={others} close={close} backup />);
    snap.reload();
    repl.reload();
  };

  const run = async (method, id, label, st, ...extra) => {
    const ok = await ui.confirm({ title: `Run "${label}" now?`, body: 'It runs once, right away, in addition to its normal schedule.', action: 'Run now' });
    if (!ok) return;
    await ui.act(() => tn(method, id, ...extra), 'Started. Follow it under System, Recent jobs.');
    setTimeout(st.reload, 1500);
  };
  const toggle = async (method, t, on, st) => {
    await ui.act(() => tn(method, t.id, { enabled: on }), on ? 'Switched on' : 'Switched off');
    st.reload();
  };
  const newSnap = async () => {
    let ids = [];
    try {
      ids = (await tn('pool.dataset.query', [], { extra: { flat: true, properties: [] } })).filter((d) => !INTERNAL.test(d.id)).map((d) => d.id).sort();
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    if (await editSnapSchedule(ui, tn, null, null, ids)) snap.reload();
  };
  const removeSnap = async (t) => {
    const ok = await ui.confirm({ title: `Stop snapshotting ${t.dataset} on a schedule?`, body: 'No new snapshots are taken automatically. The snapshots that already exist stay until you delete them.', action: 'Remove schedule', danger: true });
    if (!ok) return;
    await ui.act(() => tn('pool.snapshottask.delete', t.id), 'Schedule removed');
    snap.reload();
  };
  // Add or change a scheduled scrub. A scrub is offered on a day and time, and only
  // actually runs if the last one was longer ago than the number of days given.
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const editScrub = async (t) => {
    let pools = [];
    if (!t) {
      try {
        const taken = new Set((scrub.data || []).map((x) => x.pool));
        pools = (await tn('pool.query')).filter((p) => !taken.has(p.id));
      } catch (e) {
        return ui.toast(e.message, 'bad');
      }
      if (!pools.length) return ui.toast('Every pool already has a scheduled scrub. Change the one it has.', 'bad');
    }
    const sch = (t && t.schedule) || {};
    const v = await ui.ask({
      title: t ? `Change the scrub of ${t.pool_name}` : 'Schedule a scrub',
      body: 'TrueNAS looks at the chosen day and time and starts a scrub only if the last one is older than the number of days below. Weekly or every few weeks is normal.',
      fields: [
        ...(t ? [] : [{ name: 'pool', label: 'Pool', type: 'select', value: String(pools[0].id), options: pools.map((p) => [String(p.id), p.name]) }]),
        { name: 'dow', label: 'Day', type: 'select', value: /^[0-6]$/.test(String(sch.dow)) ? String(sch.dow) : sch.dow === '7' ? '0' : '*', options: [['*', 'Every day'], ...DAYS.map((d, k) => [String(k), d])] },
        { name: 'hour', label: 'Time', type: 'select', value: /^\d+$/.test(String(sch.hour)) ? String(Number(sch.hour)) : '0', options: Array.from({ length: 24 }, (_, k) => [String(k), `${k % 12 === 0 ? 12 : k % 12}:00 ${k < 12 ? 'AM' : 'PM'}`]) },
        { name: 'threshold', label: 'Run at most every (days)', type: 'number', value: String(t ? t.threshold : 35), help: '7 means about weekly, 35 about monthly.' },
        { name: 'description', label: 'Note', value: (t && t.description) || '', placeholder: 'Optional' },
      ],
      action: t ? 'Save' : 'Schedule it',
    });
    if (!v) return;
    const body = { threshold: Math.max(1, Math.min(365, Number(v.threshold) || 35)), description: v.description || '', schedule: { minute: '00', hour: String(v.hour), dom: '*', month: '*', dow: v.dow } };
    await ui.act(() => (t ? tn('pool.scrub.update', t.id, body) : tn('pool.scrub.create', { ...body, pool: Number(v.pool), enabled: true })), t ? 'Scrub schedule saved' : 'Scrub scheduled');
    scrub.reload();
  };
  // Run (or stop) a scrub of this pool right now, outside its schedule.
  const scrubNow = async (t) => {
    const p = (await tn('pool.query', [['name', '=', t.pool_name]]).catch(() => []))[0];
    const running = p && p.scan && p.scan.function === 'SCRUB' && p.scan.state === 'SCANNING';
    const ok = await ui.confirm(
      running
        ? { title: `Stop the check on ${t.pool_name}?`, body: 'A scrub of this pool is running now. You can start it again later; nothing is harmed by stopping.', action: 'Stop check' }
        : { title: `Check ${t.pool_name} for errors now?`, body: 'A scrub reads every block in the pool and repairs anything damaged. It can take hours and makes the disks busy, so things may feel slower until it finishes. The schedule carries on as before.', action: 'Start check' }
    );
    if (!ok) return;
    await ui.act(() => tn('pool.scrub.scrub', t.pool_name, running ? 'STOP' : 'START'), running ? 'Check stopped' : 'Check started. Follow it on Pools & disks.');
  };
  const scrubMenu = (t) => [
    { label: 'Scrub now', onClick: () => scrubNow(t) },
    { label: 'Change', onClick: () => editScrub(t) },
    '-',
    { label: 'Remove schedule', danger: true, onClick: () => removeScrub(t) },
  ];
  const removeScrub = async (t) => {
    const ok = await ui.confirm({ title: `Stop scrubbing ${t.pool_name} on a schedule?`, body: 'The pool is no longer checked automatically. You can still run a check by hand from Pools & disks, or schedule one again.', action: 'Remove schedule', danger: true });
    if (!ok) return;
    await ui.act(() => tn('pool.scrub.delete', t.id), 'Schedule removed');
    scrub.reload();
  };
  const changeRepl = async (t) => { if (await ui.custom((close) => <ReplicationEditor task={t} tn={tn} close={close} />)) { ui.toast('Replication task saved'); repl.reload(); } };
  const removeRepl = async (t) => {
    const ok = await ui.confirm({ title: `Remove "${t.name}"?`, body: `${t.target_dataset} stops being refreshed. The copy that is already there stays, and so does the original. A snapshot schedule that feeds this task is kept too.`, action: 'Remove', danger: true });
    if (!ok) return;
    await ui.act(() => tn('replication.delete', t.id), 'Replication task removed');
    repl.reload();
  };
  const sw = (method, st) => ({ key: 'on', head: 'On', right: true, cell: (t) => <Switch label="Enabled" checked={t.enabled} onChange={(v) => toggle(method, t, v, st)} /> });

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Data protection" lede="The automatic jobs that keep your data safe: save points, copies to other disks, and copies to the cloud. A healthy setup has all three." actions={<Btn kind="primary" onClick={backUp}>Set up a backup</Btn>}>
      <Section title="Snapshot schedules" hint="Automatic save points of a dataset, kept for a set time." actions={<Btn onClick={newSnap}>New snapshot schedule</Btn>}>
        <Loading state={snap}>
          <Table
            rows={snap.data}
            rowKey={(t) => t.id}
            empty="No snapshot schedules"
            emptyHint="Nothing is being snapshotted automatically."
            cols={[
              { key: 'dataset', head: 'Dataset', cls: 'name', cell: (t) => (<>{t.dataset}{t.recursive && <span className="sub">and everything inside it</span>}</>) },
              { key: 'schedule', head: 'When', cell: (t) => cronWords(t.schedule) },
              { key: 'keep', head: 'Kept for', cell: (t) => `${t.lifetime_value} ${String(t.lifetime_unit).toLowerCase()}${t.lifetime_value === 1 ? '' : 's'}` },
              { key: 'state', head: 'Last run', cell: (t) => <JobState state={t.state && t.state.state} /> },
              { key: 'run', head: '', right: true, cell: (t) => (<div className="row-actions"><Btn sm onClick={() => run('pool.snapshottask.run', t.id, t.dataset, snap)}>Run now</Btn><Btn sm onClick={async () => { if (await editSnapSchedule(ui, tn, t.dataset, t)) snap.reload(); }}>Change</Btn><Btn sm kind="danger" onClick={() => removeSnap(t)}>Remove</Btn></div>) },
              sw('pool.snapshottask.update', snap),
            ]}
          />
        </Loading>
      </Section>

      <Section title="Replication" hint="Copies snapshots to another pool or another TrueNAS, so a dead pool does not take your data with it.">
        <Loading state={repl}>
          <Table
            rows={repl.data}
            rowKey={(t) => t.id}
            empty="No replication"
            emptyHint="Your snapshots only exist on the pool they protect."
            cols={[
              { key: 'name', head: 'Name', cls: 'name', cell: (t) => (<>{t.name}<span className="sub">{(t.source_datasets || []).join(', ')} → {t.target_dataset}</span></>) },
              { key: 'where', head: 'To', cell: (t) => (t.transport === 'LOCAL' ? 'This TrueNAS' : 'Another system') },
              { key: 'state', head: 'Last run', cell: (t) => (<><JobState state={t.state && t.state.state} />{t.state && t.state.datetime && <span className="sub">{ago(t.state.datetime)}</span>}{t.state && t.state.error && <span className="sub" style={{ color: 'var(--bad)' }}>{t.state.error}</span>}</>) },
              { key: 'run', head: '', right: true, cell: (t) => (<div className="row-actions"><Btn sm onClick={() => changeRepl(t)}>Change</Btn><Btn sm onClick={() => run('replication.run', t.id, t.name, repl)}>Run now</Btn></div>) },
              sw('replication.update', repl),
            ]}
            onContext={(t, e) => ui.menu(e, [
              { label: 'Run now', onClick: () => run('replication.run', t.id, t.name, repl) },
              { label: 'Change', onClick: () => changeRepl(t) },
              { label: t.enabled ? 'Switch off' : 'Switch on', onClick: () => toggle('replication.update', t, !t.enabled, repl) },
              '-',
              { label: 'Remove', danger: true, onClick: () => removeRepl(t) },
            ])}
          />
        </Loading>
      </Section>

      <Section title="Cloud sync" hint="Copies a folder to or from a cloud provider. This is your off-site copy.">
        <Loading state={cloud}>
          <Table
            rows={cloud.data}
            rowKey={(t) => t.id}
            empty="No cloud sync"
            emptyHint="Nothing is copied off-site by TrueNAS."
            cols={[
              { key: 'desc', head: 'Name', cls: 'name', cell: (t) => (<>{t.description || `Task ${t.id}`}<span className="sub" title={t.include && t.include.length ? `${t.path}, only: ${t.include.join(', ')}` : undefined}>{cloudFolders(t).join(', ')}</span></>) },
              { key: 'dir', head: 'Direction', cell: (t) => `${t.direction === 'PUSH' ? 'Upload to' : 'Download from'} ${(t.credentials && t.credentials.name) || 'cloud'}` },
              { key: 'schedule', head: 'When', cell: (t) => cronWords(t.schedule) },
              { key: 'state', head: 'Last run', cell: (t) => (<><JobState state={t.job && t.job.state} />{t.job && t.job.time_finished && <span className="sub">{ago(t.job.time_finished)}</span>}</>) },
              { key: 'run', head: '', right: true, cell: (t) => <Btn sm onClick={() => run('cloudsync.sync', t.id, t.description || `Task ${t.id}`, cloud)}>Run now</Btn> },
              sw('cloudsync.update', cloud),
            ]}
          />
        </Loading>
      </Section>

      <Section title="Scheduled error checks (scrubs)" hint="Regularly reads every block of a pool to catch and repair silent damage." actions={<Btn onClick={() => editScrub(null)}>Schedule a scrub</Btn>}>
        <Loading state={scrub}>
          <Table
            rows={scrub.data}
            rowKey={(t) => t.id}
            onRow={(t) => editScrub(t)}
            onContext={(t, e) => ui.menu(e, scrubMenu(t))}
            empty="No scheduled scrubs"
            cols={[
              { key: 'pool', head: 'Pool', cls: 'name', cell: (t) => t.pool_name },
              { key: 'schedule', head: 'Checks whether one is due', cell: (t) => cronWords(t.schedule) },
              { key: 'th', head: 'Runs at most every', sort: (t) => t.threshold, cell: (t) => `${t.threshold} days` },
              { key: 'act', head: '', right: true, cell: (t) => (<div className="row-actions"><Btn sm onClick={() => editScrub(t)}>Change</Btn><Btn sm kind="danger" onClick={() => removeScrub(t)}>Remove</Btn></div>) },
              sw('pool.scrub.update', scrub),
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}

/* ---------- Apps ---------- */

const APP_TONE = { RUNNING: 'good', ACTIVE: 'good', DEPLOYING: 'warn', STOPPING: 'warn', STOPPED: 'off', CRASHED: 'bad' };

export function Apps() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const st = useLive(() => tn('app.query'), [], 8000);
  const power = async (a, start) => {
    await ui.act(() => tn(start ? 'app.start' : 'app.stop', a.name), `${a.name} ${start ? 'starting' : 'stopping'}`);
    setTimeout(st.reload, 1500);
  };
  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Catalog apps" lede="Apps installed from the TrueNAS catalog. Containers you run yourself (Dockge, compose, Portainer) are under Docker apps.">
      <Loading state={st}>
        <Table
          rows={st.data}
          rowKey={(a) => a.name}
          empty="No apps installed"
          emptyHint="Apps you install from the TrueNAS catalog show up here. Containers you run yourself with Docker Compose are not TrueNAS apps and are not listed."
          cols={[
            { key: 'name', head: 'App', cls: 'name', cell: (a) => (<>{(a.metadata && a.metadata.title) || a.name}<span className="sub">{a.name}</span></>) },
            { key: 'state', head: 'Status', cell: (a) => <Status tone={APP_TONE[a.state] || 'off'}>{String(a.state || '').charAt(0) + String(a.state || '').slice(1).toLowerCase()}</Status> },
            { key: 'ver', head: 'Version', cls: 'mono', cell: (a) => a.human_version || a.version || '-' },
            { key: 'upd', head: 'Update', cell: (a) => (a.upgrade_available ? <span className="tag">Update available</span> : <span className="muted">Up to date</span>) },
            { key: 'act', head: '', right: true, cell: (a) => (a.state === 'STOPPED' || a.state === 'CRASHED' ? <Btn sm kind="primary" onClick={() => power(a, true)}>Start</Btn> : <Btn sm onClick={() => power(a, false)}>Stop</Btn>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Virtual machines & containers on TrueNAS ----------
   TrueNAS has changed how it does this between versions, so Tandem asks for
   all three kinds and shows whatever this version answers:
     vm.*             classic virtual machines (every version)
     virt.instance.*  "Instances" containers and VMs (25.04 and 25.10)
     container.*      LXC containers (27 and newer) */

const tryList = (tn, method) => tn(method).then((x) => (Array.isArray(x) ? x : []), () => null);

export function Machines() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const [kind, setKind] = useState('all');
  const st = useLive(async () => {
    const [vms, virt, cts] = await Promise.all([tryList(tn, 'vm.query'), tryList(tn, 'virt.instance.query'), tryList(tn, 'container.query')]);
    const rows = [];
    for (const v of vms || []) {
      const state = (v.status && v.status.state) || 'STOPPED';
      rows.push({ stat: `vm:${v.id}`, raw: v, key: `vm-${v.id}`, src: 'vm', id: v.id, type: 'qemu', name: v.name, note: v.description, running: state === 'RUNNING', state, cpus: (v.vcpus || 1) * (v.cores || 1) * (v.threads || 1), mem: v.memory ? v.memory * 1024 * 1024 : null, autostart: v.autostart });
    }
    for (const v of virt || []) {
      const addr = (v.aliases || []).filter((a) => a.type === 'INET').map((a) => a.address).join(', ');
      rows.push({ raw: v, key: `virt-${v.id}`, src: 'virt', id: v.id, type: v.type === 'VM' ? 'qemu' : 'lxc', name: v.name, note: v.image ? [v.image.os, v.image.release].filter(Boolean).join(' ') : '', running: v.status === 'RUNNING', state: v.status, cpus: v.cpu || null, mem: v.memory || null, autostart: v.autostart, addr });
    }
    for (const v of cts || []) {
      const state = (v.status && v.status.state) || v.status || 'STOPPED';
      rows.push({ stat: `uuid:${v.uuid}`, dataset: v.dataset, key: `ct-${v.id}`, src: 'container', id: v.id, type: 'lxc', name: v.name, note: v.description, running: state === 'RUNNING', state, cpus: v.vcpus || v.cpu || null, mem: v.memory ? (v.memory < 1e7 ? v.memory * 1024 * 1024 : v.memory) : null, autostart: v.autostart });
    }
    rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    // What each one is using right now, and how much disk a container's own dataset holds.
    const live = rows.some((r) => r.stat) ? await tn('tandem.machines').catch(() => null) : null;
    const sets = rows.filter((r) => r.dataset).map((r) => r.dataset);
    const used = sets.length ? await tn('pool.dataset.query', [['id', 'in', sets]], { extra: { properties: ['used'] } }).catch(() => []) : [];
    for (const r of rows) {
      const u = live && live.ok && r.stat ? live.items[r.stat] : null;
      if (u) { r.cpuNow = u.cpu; r.memNow = u.mem; if (!r.addr && u.ip && u.ip.length) r.addr = u.ip.join(', '); }
      const d = r.dataset && used.find((x) => x.id === r.dataset);
      if (d && d.used) r.disk = d.used.parsed;
      else if (r.dataset && live && live.disks && live.disks[r.dataset]) r.disk = live.disks[r.dataset];
    }
    return { rows, hostCpus: live && live.ok ? live.cpus : null, liveProblem: live && !live.ok ? live.reason : null, supported: { vm: vms !== null, virt: virt !== null, container: cts !== null } };
  }, [], 6000);
  const all = (st.data && st.data.rows) || [];
  const hostCpus = st.data && st.data.hostCpus;
  const liveProblem = st.data && st.data.liveProblem;
  const rows = all.filter((r) => kind === 'all' || r.type === kind);

  const power = async (r, op) => {
    const what = r.type === 'qemu' ? 'virtual machine' : 'container';
    if (op !== 'start') {
      const ok = await ui.confirm({
        title: `${op === 'stop' ? 'Shut down' : 'Restart'} ${r.name}?`,
        body: op === 'stop' ? `The ${what} is asked to shut down cleanly. Anything it provides is unavailable until you start it again.` : `The ${what} will be unavailable for a moment.`,
        action: op === 'stop' ? 'Shut down' : 'Restart',
        danger: op === 'stop',
      });
      if (!ok) return;
    }
    const call = {
      vm: { start: () => tn('vm.start', r.id, { overcommit: false }), stop: () => tn('vm.stop', r.id, { force: false, force_after_timeout: true }), restart: () => tn('vm.restart', r.id) },
      virt: { start: () => tn('virt.instance.start', r.id), stop: () => tn('virt.instance.stop', r.id, { timeout: 30, force: false }), restart: () => tn('virt.instance.restart', r.id, { timeout: 30, force: false }) },
      container: { start: () => tn('container.start', r.id), stop: () => tn('container.stop', r.id, { force: false, force_after_timeout: true }), restart: async () => { await tn('container.stop', r.id, { force: false, force_after_timeout: true }); await tn('container.start', r.id); } },
    }[r.src][op];
    await ui.act(call, `${r.name}: ${op === 'start' ? 'starting' : op === 'stop' ? 'shutting down' : 'restarting'}`);
    setTimeout(st.reload, 1500);
    setTimeout(st.reload, 6000);
  };
  const status = useContext(StatusCtx);
  const canShell = (r) => status.shell && r.running && r.src !== 'container';
  const shell = (r) =>
    ui.view({
      title: `${r.type === 'qemu' ? 'Serial console' : 'Shell'}: ${r.name}`,
      content: (
        <>
          <Term params={r.src === 'vm' ? { target: 'tn', vm: r.id } : { target: 'tn', virt: r.id }} />
          {r.type === 'qemu' && <p className="muted small" style={{ marginTop: 8 }}>This is the virtual machine's serial console. It only shows something if the system inside it uses a serial console; press Enter once to wake it.</p>}
        </>
      ),
    });
  const edit = async (r) => {
    if (r.src === 'vm') {
      const v = await ui.ask({
        title: `Settings for ${r.name}`,
        body: 'Processor and memory changes take effect the next time the virtual machine is shut down and started.',
        fields: [
          { name: 'name', label: 'Name', required: true, value: r.raw.name, help: 'Letters, numbers and underscores.' },
          { name: 'description', label: 'Description', value: r.raw.description || '' },
          { name: 'cores', label: 'Processor cores', type: 'number', min: 1, required: true, value: r.raw.cores || 1, help: r.raw.threads > 1 || r.raw.vcpus > 1 ? `This machine has ${r.raw.vcpus} virtual processor(s) with ${r.raw.threads} thread(s) per core, so it sees ${r.raw.vcpus} x cores x ${r.raw.threads} in total.` : undefined },
          { name: 'memory', label: 'Memory (MB)', type: 'number', min: 256, required: true, value: r.raw.memory, help: '1024 MB is 1 GB.' },
          { name: 'autostart', type: 'checkbox', label: 'Start automatically with TrueNAS', value: !!r.raw.autostart },
        ],
      });
      if (!v) return;
      if (!/^[a-zA-Z0-9_]+$/.test(v.name.trim())) return ui.toast('The name can only contain letters, numbers and underscores.', 'bad');
      await ui.act(() => tn('vm.update', r.id, { name: v.name.trim(), description: v.description || '', cores: Number(v.cores), memory: Number(v.memory), autostart: !!v.autostart }), 'Settings saved');
    } else if (r.src === 'virt') {
      const v = await ui.ask({
        title: `Settings for ${r.name}`,
        body: 'Limits how much of the server this container may use. Leave a box empty for no limit.',
        fields: [
          { name: 'cpu', label: 'Processor cores it may use', type: 'number', min: 1, value: r.raw.cpu || '', placeholder: 'No limit' },
          { name: 'memory', label: 'Memory it may use (MB)', type: 'number', min: 32, value: r.raw.memory ? Math.round(r.raw.memory / 1048576) : '', placeholder: 'No limit', help: '1024 MB is 1 GB.' },
          { name: 'autostart', type: 'checkbox', label: 'Start automatically with TrueNAS', value: !!r.raw.autostart },
        ],
      });
      if (!v) return;
      await ui.act(() => tn('virt.instance.update', r.id, { cpu: v.cpu === '' ? null : String(v.cpu), memory: v.memory === '' ? null : Number(v.memory) * 1048576, autostart: !!v.autostart }), 'Settings saved');
    } else {
      return ui.toast('Editing containers on this TrueNAS version is not in Tandem yet. Use TrueNAS for now.', 'bad');
    }
    setTimeout(st.reload, 800);
  };
  const menuFor = (r) => [
    r.src !== 'container' && { label: 'Edit settings', onClick: () => edit(r) },
    canShell(r) && { label: r.type === 'qemu' ? 'Open serial console' : 'Open a shell inside it', onClick: () => shell(r) },
    '-',
    !r.running && { label: 'Start', onClick: () => power(r, 'start') },
    r.running && { label: 'Restart', onClick: () => power(r, 'restart') },
    r.running && { label: 'Shut down', danger: true, onClick: () => power(r, 'stop') },
  ];
  const running = all.filter((r) => r.running).length;

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Virtual machines & containers" lede="Machines that TrueNAS itself runs: full virtual machines and lightweight LXC containers. Change their settings, open a shell, and start or stop them here. Creating new ones is done in TrueNAS for now.">
      <Loading state={st}>
        {all.length > 0 && (
          <div className="toolbar">
            <div className="seg" role="group" aria-label="Kind">
              {[
                ['all', `All ${all.length}`],
                ['qemu', `Virtual machines ${all.filter((r) => r.type === 'qemu').length}`],
                ['lxc', `LXC containers ${all.filter((r) => r.type === 'lxc').length}`],
              ].map(([id, label]) => (
                <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>
                  {label}
                </button>
              ))}
            </div>
            <span className="muted small">{running} of {all.length} running</span>
          </div>
        )}
        <Table
          rows={rows}
          rowKey={(r) => r.key}
          onContext={(r, e) => ui.menu(e, menuFor(r))}
          onRow={(r) => (r.src !== 'container' ? edit(r) : null)}
          empty={all.length ? 'Nothing of that kind' : 'No virtual machines or containers on this TrueNAS'}
          emptyHint={all.length ? undefined : 'Create one in TrueNAS and it will appear here.'}
          cols={[
            { key: 'kind', head: 'Kind', width: 96, cell: (r) => <KindBadge type={r.type} /> },
            { key: 'name', head: 'Name', cls: 'name', cell: (r) => (<>{r.name}{r.note && <span className="sub">{r.note}</span>}</>) },
            { key: 'state', head: 'Status', cell: (r) => <Status tone={r.running ? 'good' : r.state === 'STOPPED' ? 'off' : 'warn'}>{r.running ? 'Running' : r.state === 'STOPPED' ? 'Stopped' : String(r.state || '').charAt(0) + String(r.state || '').slice(1).toLowerCase()}</Status> },
            { key: 'cpu', head: 'Processor', width: 150, sort: (r) => (r.cpuNow != null ? r.cpuNow : null), cell: (r) => (r.running && r.cpuNow != null ? <Meter compact metric="cpu" value={r.cpus && hostCpus ? Math.min(100, (r.cpuNow * hostCpus) / r.cpus) : r.cpuNow} text={`${(r.cpus && hostCpus ? Math.min(100, (r.cpuNow * hostCpus) / r.cpus) : r.cpuNow).toFixed(0)}% of ${r.cpus || hostCpus || 'all'}`} /> : r.cpus ? <span className="num">{r.cpus} core{String(r.cpus) === '1' ? '' : 's'}</span> : <span className="muted" title="No limit set: it can use all of them">all</span>) },
            { key: 'mem', head: 'Memory', width: 150, sort: (r) => r.memNow || r.mem || null, cell: (r) => (r.running && r.memNow ? (r.mem ? <Meter compact metric="mem" value={pct(r.memNow, r.mem)} text={`${bytes(r.memNow)} / ${bytes(r.mem)}`} /> : <span className="num" title="What it holds right now, including files it keeps cached. No limit is set.">{bytes(r.memNow)}</span>) : r.mem ? <span className="num">{bytes(r.mem)}</span> : <span className="muted" title="No limit set">no limit</span>) },
            { key: 'disk', head: 'Disk', cls: 'num', sort: (r) => r.disk || null, cell: (r) => (r.disk ? <span title="What its own dataset holds. Folders shared into it from elsewhere are not counted.">{bytes(r.disk)}</span> : <span className="muted">-</span>) },
            { key: 'addr', head: 'Address', cls: 'mono nowrap', cell: (r) => r.addr || <span className="muted">-</span> },
            { key: 'auto', head: 'Starts with TrueNAS', wrapHead: true, center: true, hideBelow: 1400, cls: 'c', cell: (r) => (r.autostart ? 'Yes' : 'No') },
            {
              key: 'act', head: '', right: true,
              cell: (r) => (
                <div className="row-actions">
                  {!r.running && <Btn sm kind="primary" onClick={() => power(r, 'start')}>Start</Btn>}
                  <MoreBtn label={`Actions for ${r.name}`} items={() => menuFor(r)} />
                </div>
              ),
            },
          ]}
        />
        {liveProblem && all.some((r) => r.running) && <p className="muted small" style={{ margin: '10px 2px 0' }}>Live processor and memory use are not shown: {liveProblem}</p>}
      </Loading>
    </Page>
  );
}

/* ---------- Services ---------- */

const SERVICE_WORDS = {
  cifs: ['SMB', 'File sharing for Windows, Mac and phones'],
  nfs: ['NFS', 'File sharing for Linux machines'],
  ssh: ['SSH', 'Remote command line access'],
  iscsitarget: ['iSCSI', 'Block storage for other servers'],
  ftp: ['FTP', 'Old-style file transfer'],
  snmp: ['SNMP', 'Monitoring by network tools'],
  ups: ['UPS', 'Talks to a battery backup'],
  smartd: ['S.M.A.R.T.', 'Disk health monitoring'],
  nvmet: ['NVMe-oF', 'NVMe storage for other servers'],
};

export function Services() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const st = useLive(() => tn('service.query'), [], 10000);
  const rows = (st.data || []).sort((a, b) => a.service.localeCompare(b.service));
  const name = (s) => (SERVICE_WORDS[s.service] ? SERVICE_WORDS[s.service][0] : s.service);
  const power = async (s, start) => {
    if (!start) {
      const ok = await ui.confirm({ title: `Stop ${name(s)}?`, body: 'Anything using it is cut off until you start it again.', action: 'Stop service', danger: true });
      if (!ok) return;
    }
    await ui.act(() => tn('service.control', start ? 'START' : 'STOP', s.service, {}), `${name(s)} ${start ? 'started' : 'stopped'}`);
    st.reload();
  };
  const auto = async (s, on) => {
    await ui.act(() => tn('service.update', s.id, { enable: on }), on ? `${name(s)} will start with TrueNAS` : `${name(s)} will not start with TrueNAS`);
    st.reload();
  };
  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Services" lede="The ways TrueNAS talks to the rest of your network. Only run what you use.">
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(s) => s.id}
          cols={[
            { key: 'service', head: 'Service', cls: 'name', cell: (s) => (<>{name(s)}<span className="sub">{SERVICE_WORDS[s.service] ? SERVICE_WORDS[s.service][1] : ''}</span></>) },
            { key: 'state', head: 'Status', cell: (s) => <Status tone={s.state === 'RUNNING' ? 'good' : 'off'}>{s.state === 'RUNNING' ? 'Running' : 'Stopped'}</Status> },
            { key: 'auto', head: 'Start with TrueNAS', cell: (s) => <Switch label="Start automatically" checked={s.enable} onChange={(v) => auto(s, v)} /> },
            { key: 'act', head: '', right: true, cell: (s) => (s.state === 'RUNNING' ? <Btn sm onClick={() => power(s, false)}>Stop</Btn> : <Btn sm kind="primary" onClick={() => power(s, true)}>Start</Btn>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Alerts ---------- */

export const ALERT_TONE = { INFO: 'off', NOTICE: 'off', WARNING: 'warn', ERROR: 'bad', CRITICAL: 'bad', ALERT: 'bad', EMERGENCY: 'bad' };

export function Alerts() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const st = useLive(() => tn('alert.list'), [], 15000);
  const rows = (st.data || []).sort((a, b) => (toDate(b.datetime) || 0) - (toDate(a.datetime) || 0));
  const active = rows.filter((a) => !a.dismissed);
  const dismissed = rows.filter((a) => a.dismissed);
  const set = async (a, dismiss) => {
    await ui.act(() => tn(dismiss ? 'alert.dismiss' : 'alert.restore', a.uuid), dismiss ? 'Alert dismissed' : 'Alert restored');
    st.reload();
  };
  const setAll = async (list, dismiss) => {
    const serious = list.filter((a) => !/^(INFO|NOTICE)$/.test(String(a.level)));
    if (dismiss && serious.length) {
      const ok = await ui.confirm({
        title: `Dismiss all ${list.length} alerts?`,
        body: `${serious.length} of them ${serious.length === 1 ? 'is a warning or an error' : 'are warnings or errors'}, not just notices. Dismissing hides them; it does not fix what caused them.`,
        action: 'Dismiss all',
      });
      if (!ok) return;
    }
    let failed = 0;
    for (const a of list) {
      try {
        await tn(dismiss ? 'alert.dismiss' : 'alert.restore', a.uuid);
      } catch {
        failed += 1;
      }
    }
    if (failed) ui.toast(`${list.length - failed} of ${list.length} ${dismiss ? 'dismissed' : 'restored'}; ${failed} could not be changed.`, 'bad');
    else ui.toast(`${list.length} alert${list.length === 1 ? '' : 's'} ${dismiss ? 'dismissed' : 'restored'}`);
    st.reload();
  };
  const cols = (dismiss) => [
    { key: 'level', head: 'Level', width: 120, cell: (a) => <Status tone={ALERT_TONE[a.level] || 'off'}>{String(a.level).charAt(0) + String(a.level).slice(1).toLowerCase()}</Status> },
    { key: 'text', head: 'What TrueNAS says', cell: (a) => <span style={{ whiteSpace: 'pre-wrap' }}>{alertText(a)}</span> },
    { key: 'when', head: 'Since', sort: (a) => { const d = a.datetime; return d && typeof d === 'object' ? d.$date : d; }, cell: (a) => ago(a.datetime) },
    { key: 'act', head: '', right: true, cell: (a) => <Btn sm onClick={() => set(a, dismiss)}>{dismiss ? 'Dismiss' : 'Restore'}</Btn> },
  ];
  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Alerts" lede="Things TrueNAS wants you to know about. Dismissing an alert hides it; it does not fix the cause." actions={active.length > 1 ? <Btn onClick={() => setAll(active, true)}>Dismiss all {active.length}</Btn> : null}>
      <Loading state={st}>
        <Table rows={active} rowKey={(a) => a.uuid} empty="All clear" emptyHint="TrueNAS has nothing to report." cols={cols(true)} />
        {dismissed.length > 0 && (
          <Section title="Dismissed" actions={dismissed.length > 1 ? <Btn sm onClick={() => setAll(dismissed, false)}>Restore all {dismissed.length}</Btn> : null}>
            <Table rows={dismissed} rowKey={(a) => a.uuid} cols={cols(false)} />
          </Section>
        )}
      </Loading>
    </Page>
  );
}

/* ---------- System ---------- */

export function System() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const info = useLive(() => tn('system.info'), [], 15000);
  const upd = useLive(() => tn('update.status').catch(() => null), [], 0);
  const jobs = useLive(() => tn('core.get_jobs', [], { order_by: ['-id'], limit: 30 }), [], 5000);
  const hist = useLive(() => tn('tandem.history'), [], 4000);
  const h = hist.data || [];
  const ht = h.map((x) => x.t);
  const lastH = h[h.length - 1] || {};
  // The settings file to restore this TrueNAS from. It is fetched now and saved by the browser.
  const [savingConfig, setSavingConfig] = useState(false);
  const saveConfig = async () => {
    const ok = await ui.confirm({
      title: `Download the configuration of ${i ? i.hostname : 'this TrueNAS'}?`,
      body: 'You get one .tar file with every setting. Upload it to a freshly installed TrueNAS (System, General settings, Manage configuration) to get this server back as it is now. Your data is not in it.',
      warning: 'The file contains this server\'s passwords and keys. Keep it somewhere private.',
      action: 'Download',
    });
    if (!ok) return;
    setSavingConfig(true);
    try {
      const r = await fetch(`/api/config?server=${encodeURIComponent(status.curTn.id)}`, { headers: { 'x-tandem': '1' } });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not fetch the configuration');
      const name = (/filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '') || [])[1] || 'truenas-config.tar';
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      ui.toast(`Saved as ${name}`);
    } catch (e) {
      ui.toast(e.message, 'bad');
    }
    setSavingConfig(false);
  };
  const sysMem = lastH.memTotal && lastH.mem != null ? memParts(lastH.memTotal, lastH.memTotal - lastH.mem, lastH.arc) : null;
  const i = info.data;
  const newV = upd.data && upd.data.status && upd.data.status.new_version;
  // "Check again" asks TrueNAS to look at the update server right now, and says what it found.
  const [checking, setChecking] = useState(false);
  const checkNow = async () => {
    setChecking(true);
    const r = await tn('update.status').catch((e) => ({ code: 'ERROR', error: { reason: e.message } }));
    await upd.reload();
    setChecking(false);
    const found = r && r.status && r.status.new_version;
    if (!r || r.code === 'ERROR') ui.toast(`TrueNAS could not check for updates${r && r.error && r.error.reason ? `: ${r.error.reason}` : ''}`, 'bad');
    else if (found) ui.toast(`Checked just now: version ${found.version} is available.`);
    else ui.toast('Checked just now: you are up to date.');
  };

  const status = useContext(StatusCtx);
  const prof = useLive(async () => {
    const [choices, cfg] = await Promise.all([tn('update.profile_choices'), tn('update.config')]);
    return { choices, cfg };
  }, [], 0);
  const setProfile = async (id, p) => {
    if (prof.data && prof.data.cfg.profile === id) return;
    const ok = await ui.confirm({
      title: `Switch to the ${p.name} update profile?`,
      body: p.description,
      warning: id !== 'GENERAL' ? 'This profile offers newer, less tested versions. You cannot easily go back down to an older version once you have installed one.' : undefined,
      action: 'Use this profile',
    });
    if (!ok) return;
    await ui.act(() => tn('update.update', { profile: id }), `Update profile is now ${p.name}`);
    prof.reload();
    upd.reload();
  };
  // TrueNAS writes its notes in Markdown with its own highlight marks (==text== and ===text===),
  // and its separate "release_notes_url" has pointed at pages that do not exist. The notes
  // themselves carry the working link, so that one is preferred.
  const notesText = (v) => String(v.release_notes || '').replace(/<[^>]+>/g, '').replace(/={2,3}/g, '').replace(/\*\*(\[[^\]]+\]\([^)]+\))\*\*/g, '$1').replace(/\s\|\s/g, ' · ');
  const notesLink = (v) => {
    const m = /\[Full Release Notes\]\((https:\/\/[^)\s]+)\)/i.exec(String(v.release_notes || ''));
    return m ? m[1] : v.release_notes_url || null;
  };
  const showNotes = (v) =>
    ui.view({
      title: `What is new in ${v.version}`,
      content: (
        <>
          {v.release_notes ? <div className="notes"><Md text={notesText(v)} /></div> : <p className="muted" style={{ marginTop: 8 }}>TrueNAS did not include the notes for this version, but they are published online.</p>}
          {notesLink(v) && <p style={{ marginTop: 14 }}><a className="btn" href={notesLink(v)} target="_blank" rel="noreferrer noopener">Open the full release notes</a></p>}
        </>
      ),
    });
  const updJob = (jobs.data || []).find((j) => (j.method === 'update.run' || j.method === 'update.download') && (j.state === 'RUNNING' || j.state === 'WAITING'));
  const install = async (v) => {
    let hit = [];
    if (status.proxmox.configured) {
      const deps = await nasDependents(status.truenas.url, tn).catch(() => []);
      hit = [...new Set(deps.flatMap((d) => d.guests.filter((g) => g.running).map((g) => g.name)))];
    }
    const ok = await ui.confirm({
      title: `Install TrueNAS ${v.version}?`,
      body: 'TrueNAS downloads the update, installs it and then restarts. Expect 10 to 20 minutes during which shares and apps are unavailable.',
      warning: `${hit.length ? `These running Proxmox machines keep their disks on this TrueNAS and will freeze during the restart: ${hit.join(', ')}. ` : ''}Do not switch the machine off while it updates.`,
      typed: i ? i.hostname : undefined,
      action: 'Install and restart',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => tn('update.run', { reboot: true }), 'Update started');
    jobs.reload();
  };
  const power = async (method, word) => {
    let hit = [];
    if (status.proxmox.configured) {
      const deps = await nasDependents(status.truenas.url, tn).catch(() => []);
      hit = [...new Set(deps.flatMap((d) => d.guests.filter((g) => g.running).map((g) => g.name)))];
    }
    const warnings = [];
    if (hit.length) warnings.push(`These running Proxmox machines keep their disks on this TrueNAS and will freeze until it is back: ${hit.join(', ')}.`);
    if (method === 'system.shutdown') warnings.push('You will need physical access (or remote management) to switch it back on.');
    const ok = await ui.confirm({
      title: `${word} TrueNAS${i ? ` (${i.hostname})` : ''}?`,
      body: 'Shares, apps and anything stored here are unavailable while it is down.',
      warning: warnings.join(' ') || undefined,
      typed: i ? i.hostname : undefined,
      action: word,
      danger: true,
    });
    if (ok) await ui.act(() => tn(method, 'Requested from Tandem'), `${word} requested`);
  };

  return (
    <Page
      scope="tn"
      eyebrow="TrueNAS"
      title="Host & updates"
      lede="The TrueNAS machine itself."
      actions={<>{status.shell && <Btn kind="primary" onClick={() => ui.view({ title: `Shell: ${i ? i.hostname : 'TrueNAS'}`, content: <Term params={{ target: 'tn' }} /> })}>Open shell</Btn>}{!status.demo && !status.readOnly && status.curTn && <Btn onClick={saveConfig} disabled={savingConfig}>{savingConfig ? 'Fetching…' : 'Download configuration'}</Btn>}<Btn onClick={() => power('system.reboot', 'Restart')}>Restart</Btn><Btn kind="danger" onClick={() => power('system.shutdown', 'Shut down')}>Shut down</Btn></>}
    >
      <div className="panel-grid">
        <div className="panel wide">
          <div className="rings vitals" style={{ padding: 0 }}>
            <Ring label="Processor" value={lastH.cpu || 0} size={118} aside={i ? (
              <>
                <b className="vital-title" title={i.model}>{cpuName(i.model)}</b>
                <span>{i.physical_cores ? `${i.physical_cores} cores, ` : ''}{i.cores} threads{cpuClock(i.model) ? ` · ${cpuClock(i.model)}` : ''}</span>
                {i.loadavg && <span className="num" title="Average number of tasks waiting for the processor over the last 1, 5 and 15 minutes. Below the thread count means it keeps up.">Load {i.loadavg.map((x) => x.toFixed(2)).join(' · ')}</span>}
                {i.uptime_seconds != null && <span className="muted">Up {duration(i.uptime_seconds)}</span>}
              </>
            ) : <span className="muted">…</span>} />
            {sysMem ? <Ring label="Memory" value={pct(sysMem.used, sysMem.total)} extra={pct(sysMem.cache, sysMem.total)} legend={memLegend(sysMem, bytes)} hint={`Memory: ${bytes(sysMem.used)} in use by apps and the system, ${bytes(sysMem.cache)} ZFS cache (given back when something needs it), ${bytes(sysMem.free)} free, ${bytes(sysMem.total)} in all`} size={118} aside={<><b className="vital-title">{bytes(sysMem.total)} of memory</b><span className="muted">The ZFS cache is given back the moment something needs it.</span></>} /> : <Ring label="Memory" value={0} size={118} />}
          </div>
        </div>
        <div className="panel"><AreaChart title="Processor, live" times={ht} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: h.map((x) => x.cpu) }]} /></div>
        <div className="panel"><AreaChart title="Network, live" times={ht} format={rate} series={[{ name: 'In', color: 'var(--m-net-in)', values: h.map((x) => x.rx) }, { name: 'Out', color: 'var(--m-net-out)', values: h.map((x) => x.tx) }]} /></div>
        <div className="panel"><AreaChart title="Disk activity, live" times={ht} format={rate} series={[{ name: 'Read', color: 'var(--m-io-r)', values: h.map((x) => x.dr) }, { name: 'Write', color: 'var(--m-io-w)', values: h.map((x) => x.dw) }]} /></div>
        <div className="panel"><AreaChart title="Memory, live" times={ht} max={lastH.memTotal || undefined} format={bytes} series={[{ name: 'In use', color: 'var(--m-mem)', values: h.map((x) => (x.mem == null ? null : Math.max(0, x.mem - (x.arc || 0)))) }, { name: 'ZFS cache', color: 'var(--m-cache)', values: h.map((x) => x.arc) }]} /></div>
      </div>
      <Loading state={info}>
        {i && (
          <Facts
            items={[
              ['Name', i.hostname],
              ['Version', i.version],
              ['Hardware', [i.system_manufacturer, i.system_product].filter(Boolean).join(' ')],
              ['Processor', i.model && `${i.model} (${i.cores} threads)`],
              ['Memory', bytes(i.physmem)],
              ['Error-correcting memory', i.ecc_memory == null ? null : i.ecc_memory ? 'Yes' : 'No'],
              ['Running for', duration(i.uptime_seconds)],
              ['Time zone', i.timezone],
            ]}
          />
        )}
      </Loading>
      <Section title="Updates" hint="Installing an update downloads it, applies it and restarts TrueNAS. Your data and settings are kept, and the previous version stays available as a boot environment you can go back to." actions={<Btn onClick={checkNow} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</Btn>}>
        <Loading state={upd}>
          {updJob ? (
            <div className="panel">
              <div className="panel-title">Installing the update</div>
              <Meter progress label={(updJob.progress && updJob.progress.description) || 'Working'} value={(updJob.progress && updJob.progress.percent) || 0} />
              <p className="muted small" style={{ marginTop: 10 }}>Leave this running. TrueNAS restarts by itself when it is done, and this page reconnects a few minutes later.</p>
            </div>
          ) : upd.data == null ? (
            <div className="empty"><strong>Could not check</strong>This TrueNAS version reports updates in a way Tandem does not understand yet.</div>
          ) : upd.data.code === 'ERROR' ? (
            <div className="empty"><strong>TrueNAS could not check for updates</strong>{upd.data.error ? String(upd.data.error.reason || upd.data.error.errname || JSON.stringify(upd.data.error)) : 'Check its internet connection.'}</div>
          ) : newV ? (
            <div className="panel panel-split">
              <Ring label="available" value={100} text="New" size={104} tone="warn" />
              <div>
                <h3 style={{ fontSize: 20 }}>Version {newV.version} is available</h3>
                <p className="muted" style={{ margin: '4px 0 14px' }}>You are on {i ? i.version : 'the current version'}.{newV.release_notes_url ? ' Read what changed before you install.' : ''}</p>
                <div className="page-actions">
                  <Btn kind="primary" onClick={() => install(newV)}>Download and install</Btn>
                  <Btn onClick={() => showNotes(newV)}>Read the release notes</Btn>
                </div>
              </div>
            </div>
          ) : (
            <div className="empty"><strong>Up to date</strong>{i ? `Version ${i.version} is the newest on your update profile.` : 'No newer version on your update profile.'}</div>
          )}
        </Loading>
        {prof.data && (
          <div className="panel" style={{ marginTop: 16 }}>
            <div className="panel-title">Update profile</div>
            <p className="muted small">How adventurous TrueNAS is about the versions it offers you. Most people should stay on General.</p>
            <div className="profile-list" role="radiogroup" aria-label="Update profile">
              {Object.entries(prof.data.choices).filter(([, p]) => p.available !== false).reverse().map(([id, p]) => (
                <label key={id} className={`profile ${prof.data.cfg.profile === id ? 'on' : ''}`}>
                  <input type="radio" name="profile" checked={prof.data.cfg.profile === id} onChange={() => setProfile(id, p)} />
                  <span>
                    <b>{p.name} {p.footnote && <span className="muted" style={{ fontWeight: 400 }}>{p.footnote}</span>}</b>
                    <span>{p.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}
      </Section>
      <Section title="Recent jobs" hint="Longer-running work TrueNAS has done or is doing, newest first.">
        <Loading state={jobs}>
          <Table
            rows={jobs.data}
            rowKey={(j) => j.id}
            empty="No jobs yet"
            cols={[
              { key: 'method', head: 'Job', cls: 'name mono', cell: (j) => (<>{j.method}{j.progress && j.progress.description && j.state === 'RUNNING' && <span className="sub">{j.progress.description}</span>}{j.error && <span className="sub" style={{ color: 'var(--bad)' }}>{String(j.error).slice(0, 200)}</span>}</>) },
              { key: 'state', head: 'Result', cell: (j) => (j.state === 'RUNNING' && j.progress && j.progress.percent != null ? <Meter compact value={j.progress.percent} /> : <JobState state={j.state} />) },
              { key: 'start', head: 'Started', sort: (j) => { const d = j.time_started; return d && typeof d === 'object' ? d.$date : d; }, cell: (j) => when(j.time_started) },
              { key: 'dur', head: 'Took', cls: 'num', right: true, cell: (j) => (j.time_finished && j.time_started ? duration((toDate(j.time_finished) - toDate(j.time_started)) / 1000) : '…') },
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}
