import fs from 'node:fs';
import path from 'node:path';
import { sshExec } from './ssh.js';

// "Update all": bring several TrueNAS servers up to date, one after another.
//
// For each server: check its pools, save a configuration copy, optionally shut
// down the Proxmox machines that keep their disks on it, install the update,
// restart, wait for it to return on the new version, check the pools again,
// and start those machines. The first server that fails stops the run.
//
// The run is written to the data folder after every step. The server Tandem
// itself runs on goes last: when it restarts, Tandem goes down with it, and
// picks the run up again when it is back.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fatal = (msg) => Object.assign(new Error(msg), { fatal: true });

export function makeFleet({ servers, dataDir, demo, onEnd }) {
  const file = path.join(dataDir, 'update-run.json');
  let run = null;
  let working = false;
  if (!demo) {
    try {
      run = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
  }
  const save = () => {
    if (demo) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(run), { mode: 0o600 });
    } catch {}
  };
  const set = (s, patch) => { Object.assign(s, patch, { at: Date.now() }); save(); };
  const log = (s, text) => console.log(JSON.stringify({ t: new Date().toISOString(), update: s.name, step: text }));

  async function guests(s, verb) {
    for (const g of s.guests || []) {
      const hit = servers.pick('pve', g.server);
      if (!hit || !hit.client) continue;
      const base = `/nodes/${g.node}/${g.type}/${g.vmid}/status`;
      try {
        const cur = await hit.client.request('GET', `${base}/current`);
        if (verb === 'shutdown' && cur.status === 'running') { await hit.client.request('POST', `${base}/shutdown`, {}); g.stopped = true; }
        if (verb === 'start' && g.stopped && cur.status !== 'running') { await hit.client.request('POST', `${base}/start`, {}); g.stopped = false; }
      } catch (e) {
        g.problem = e.message;
      }
    }
    save();
    if (verb !== 'shutdown') return;
    // give them up to five minutes to stop
    const until = Date.now() + 300000;
    for (;;) {
      let left = 0;
      for (const g of (s.guests || []).filter((x) => x.stopped)) {
        const hit = servers.pick('pve', g.server);
        try {
          if ((await hit.client.request('GET', `/nodes/${g.node}/${g.type}/${g.vmid}/status/current`)).status === 'running') left++;
        } catch {}
      }
      if (!left || Date.now() > until) return;
      await sleep(5000);
    }
  }

  // Wait for a server that has gone down to answer again on a different version.
  async function comeBack(s, tn, wentDown) {
    const until = Date.now() + 45 * 60000;
    let down = wentDown;
    for (;;) {
      await sleep(10000);
      try {
        const i = await tn.call('system.info');
        if (i.version !== s.from) return i.version;
        if (down) throw fatal(`It restarted but is still on ${s.from}. The update did not take. Look at it in TrueNAS.`);
      } catch (e) {
        if (e.fatal) throw e;
        down = true;
      }
      if (Date.now() > until) throw fatal('It did not come back within 45 minutes. Check the server itself.');
    }
  }

  async function finish(s, tn, version) {
    set(s, { state: 'verifying', detail: `Back on ${version}. Checking its pools` });
    let pools = null;
    for (let k = 0; k < 12 && !pools; k++) {
      pools = await tn.call('pool.query').catch(() => null);
      if (!pools) await sleep(10000);
    }
    const bad = (pools || []).filter((p) => p.status !== 'ONLINE' || !p.healthy).map((p) => p.name);
    if (run.shutdown && (s.guests || []).some((g) => g.stopped)) {
      set(s, { detail: 'Starting its machines again' });
      await guests(s, 'start');
    }
    if (!pools) throw fatal(`It is on ${version}, but its pools could not be read afterwards.`);
    if (bad.length) throw fatal(`It is on ${version}, but pool ${bad.join(', ')} is not healthy. Look at it before going on.`);
    set(s, { state: 'done', to: version, detail: `Now on ${version}` });
    log(s, `done, now on ${version}`);
  }

  async function one(s) {
    const hit = servers.pick('tn', s.id);
    if (!hit || !hit.client) throw fatal('Tandem is not connected to it.');
    const tn = hit.client;
    // picking a run up after Tandem itself restarted in the middle of this server's update
    if (s.state === 'updating' || s.state === 'rebooting') {
      set(s, { state: 'rebooting', detail: 'Waiting for it to come back' });
      return finish(s, tn, await comeBack(s, tn, true));
    }
    set(s, { state: 'checking', detail: 'Checking its pools' });
    const pools = await tn.call('pool.query');
    const bad = pools.filter((p) => p.status !== 'ONLINE' || !p.healthy).map((p) => p.name);
    const busy = pools.filter((p) => p.scan && p.scan.state === 'SCANNING').map((p) => p.name);
    if (bad.length) return set(s, { state: 'skipped', detail: `Skipped: pool ${bad.join(', ')} is not healthy. Fix that first.` });
    if (busy.length) return set(s, { state: 'skipped', detail: `Skipped: pool ${busy.join(', ')} is being checked or rebuilt right now.` });
    const st = await tn.call('update.status');
    const nv = st && st.status && st.status.new_version;
    const info = await tn.call('system.info');
    if (!nv) return set(s, { state: 'done', from: info.version, to: info.version, detail: 'Already up to date' });
    set(s, { from: info.version, to: nv.version, state: 'saving', detail: 'Saving a copy of its configuration' });
    const copy = await servers.copyConfigNow(s.id, 'before-update').catch((e) => ({ problem: e.message }));
    if (copy && copy.problem) set(s, { note: `No configuration copy was saved (${copy.problem}).` });
    if (run.shutdown && (s.guests || []).length) {
      set(s, { state: 'guests', detail: `Shutting down ${s.guests.length} machine${s.guests.length === 1 ? '' : 's'} that keep their disks on it` });
      await guests(s, 'shutdown');
    }
    set(s, { state: 'updating', detail: 'Downloading and installing the update' });
    log(s, `updating ${info.version} -> ${nv.version}`);
    const r = await tn.call('update.run', [{ reboot: true }]);
    let lost = 0;
    if (r && r.tandem_job_running) {
      for (;;) {
        await sleep(5000);
        try {
          const j = (await tn.call('core.get_jobs', [[['id', '=', r.job]]]))[0];
          lost = 0;
          if (j && (j.state === 'FAILED' || j.state === 'ABORTED')) throw fatal(String(j.error || 'TrueNAS stopped the update.').trim().slice(0, 400));
          if (j && j.state === 'SUCCESS') break;
          if (j && j.progress) set(s, { detail: `${j.progress.description || 'Installing'}${j.progress.percent ? ` (${Math.round(j.progress.percent)}%)` : ''}` });
        } catch (e) {
          if (e.fatal) throw e;
          if (++lost > 2) break; // it stopped answering: it is restarting
        }
      }
    }
    set(s, { state: 'rebooting', detail: 'Restarting' });
    return finish(s, tn, await comeBack(s, tn, lost > 2));
  }

  // A Proxmox server: install pending packages over SSH with Tandem's key. Proxmox has no
  // API for this. Existing configuration files are kept and nothing is asked. A restart is
  // only done when asked for and a newer kernel is waiting.
  async function onePve(s) {
    const pbs = s.kind === 'pbs'; // a backup server is updated the same way, and never needs the restart
    const hit = servers.pick(pbs ? 'pbs' : 'pve', s.id);
    if (!hit || !hit.client) throw fatal('Tandem is not connected to it.');
    if (s.state === 'updating' || s.state === 'rebooting') throw fatal('Tandem restarted while this server was being updated. Check it under Host & updates.');
    const ssh = servers.sshTarget(s.id);
    if (!ssh) return set(s, { state: 'skipped', detail: 'Skipped: shell access is not set up for it (Servers page).' });
    // the backup server restarts its own web service while it is upgraded: give it a moment
    const version = async () => { for (let k = 0; ; k += 1) { try { const v = await hit.client.request('GET', '/version'); return pbs && v.release ? `${v.version}.${v.release}` : v.version; } catch (e) { if (k >= 12) throw e; await sleep(5000); } } };
    set(s, { state: 'checking', detail: 'Looking at what is waiting', from: await version() });
    // A cluster is several machines behind one entry: each node is updated in turn, one at a
    // time, so the others keep the cluster going. Tandem's key works on all of them because
    // Proxmox shares root's authorized keys across the cluster.
    const nodes = pbs ? [] : (await hit.client.request('GET', '/cluster/status').catch(() => [])).filter((x) => x.type === 'node').sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (nodes.length < 2) {
      const r = await pveNode(s, hit, ssh, pbs, '');
      const now = await version();
      set(s, { state: 'done', to: now, detail: `${r.count}. Now on ${now}.${r.waiting ? ` Restart it to use the new kernel ${r.waiting}.` : ''}` });
      return log(s, `done: ${r.count}`);
    }
    const notes = [];
    for (const n of nodes) {
      if (!n.online) { notes.push(`${n.name}: offline, skipped`); continue; }
      const target = n.name === ssh.node ? ssh : servers.sshNode(s.id, n.name, n.ip);
      let r;
      try {
        r = await pveNode(s, hit, target, false, n.name);
      } catch (e) {
        throw fatal(`${n.name}: ${e.message}${notes.length ? ` (before that: ${notes.join('; ')})` : ''}`);
      }
      notes.push(`${n.name}: ${r.count}${r.waiting ? `, restart it to use kernel ${r.waiting}` : ''}`);
      log(s, `${n.name} done: ${r.count}`);
    }
    const now = await version();
    set(s, { state: 'done', to: now, detail: `${notes.join('; ')}.` });
  }

  // One Proxmox machine (a standalone server, or one node of a cluster).
  async function pveNode(s, hit, ssh, pbs, label) {
    const say = (t) => (label ? `${label}: ${t}` : t);
    set(s, { state: 'updating', detail: say('Refreshing the package list') });
    log(s, say('apt dist-upgrade'));
    let last = '';
    const cmd = 'export DEBIAN_FRONTEND=noninteractive; apt-get update -q 2>&1 | tail -3; apt-get -y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold dist-upgrade 2>&1; echo "TANDEM_RC=$?"; echo "TANDEM_KERNEL=$(uname -r) $(ls /boot/vmlinuz-* 2>/dev/null | sort -V | tail -1 | sed s,/boot/vmlinuz-,,)"';
    const r = await sshExec(ssh, cmd, { timeout: 45 * 60000, onData: (t) => {
      const line = t.split(/[\r\n]+/).map((x) => x.trim()).filter((x) => x && !x.startsWith('TANDEM_')).pop();
      if (line && line !== last) { last = line; set(s, { detail: say(line).slice(0, 160) }); }
    } });
    const rc = /TANDEM_RC=(\d+)/.exec(r.out);
    if (!rc || rc[1] !== '0') throw fatal(`The upgrade stopped with an error. Last lines: ${r.out.split('\n').filter((x) => x.trim() && !x.startsWith('TANDEM_')).slice(-3).join(' | ').slice(0, 400)}`);
    const count = (/(\d+) upgraded, (\d+) newly installed/.exec(r.out) || [])[0] || 'nothing to upgrade';
    const k = /TANDEM_KERNEL=(\S+) (\S+)/.exec(r.out);
    const newKernel = k && k[1] !== k[2] ? k[2] : null;
    if (newKernel && run.reboot && !pbs) {
      const before = (await hit.client.request('GET', `/nodes/${ssh.node}/status`).catch(() => ({}))).uptime || 0;
      set(s, { state: 'rebooting', detail: say(`Restarting to use kernel ${newKernel}`) });
      await sshExec(ssh, 'systemctl reboot', { timeout: 20000 }).catch(() => {});
      const until = Date.now() + 30 * 60000;
      for (;;) {
        await sleep(10000);
        const up = (await hit.client.request('GET', `/nodes/${ssh.node}/status`).catch(() => null));
        if (up && up.uptime && (up.uptime < before || before === 0) && up.uptime < 1500) break;
        if (Date.now() > until) throw fatal('It did not come back within 30 minutes. Check the server itself.');
      }
      return { count, waiting: null };
    }
    return { count, waiting: newKernel && !pbs ? newKernel : null };
  }

  async function work() {
    if (working || !run || run.status !== 'running') return;
    working = true;
    try {
      for (const s of run.steps) {
        if (['done', 'skipped', 'failed'].includes(s.state)) continue;
        try {
          await (s.kind === 'pve' || s.kind === 'pbs' ? onePve(s) : one(s));
        } catch (e) {
          // machines shut down for this server come back up, whatever went wrong after that
          if (run.shutdown && (s.guests || []).some((g) => g.stopped)) await guests(s, 'start').catch(() => {});
          set(s, { state: 'failed', detail: e.message || 'Something went wrong' });
          log(s, `failed: ${e.message}`);
          run.status = 'stopped';
          run.steps.filter((x) => x.state === 'waiting').forEach((x) => { x.detail = 'Not started, because an earlier server failed.'; });
          save();
          if (onEnd) onEnd(run);
          return;
        }
      }
      run.status = 'done';
      run.finishedAt = Date.now();
      save();
      if (onEnd) onEnd(run);
    } finally {
      working = false;
    }
  }

  // The demo walks through the same steps in a few seconds each.
  async function pretend() {
    for (const s of run.steps) {
      for (const [state, detail, ms] of [['checking', 'Checking its pools', 1500], ['saving', 'Saving a copy of its configuration', 1500], ['updating', 'Downloading and installing the update (40%)', 2500], ['rebooting', 'Restarting', 3000], ['verifying', 'Checking its pools', 1500]]) {
        if (!run) return;
        Object.assign(s, { state, detail });
        await sleep(ms);
      }
      Object.assign(s, { state: 'done', detail: `Now on ${s.to} (in this demo nothing was really updated)` });
    }
    run.status = 'done';
  }

  if (run && run.status === 'running') setTimeout(() => work().catch(() => {}), 20000).unref();

  return {
    status: () => run,
    dismiss() {
      if (run && run.status === 'running') throw new Error('An update run is still going.');
      run = null;
      if (!demo) try { fs.unlinkSync(file); } catch {}
      return null;
    },
    start({ servers: picked, shutdown, reboot }) {
      if (run && run.status === 'running') throw new Error('An update run is already going.');
      const list = (Array.isArray(picked) ? picked : []).map((p) => {
        const hit = servers.pick('tn', String(p.id || '')) || servers.pick('pve', String(p.id || '')) || servers.pick('pbs', String(p.id || ''));
        if (!hit || !p.id) throw new Error('One of those servers is not connected.');
        const g = (Array.isArray(p.guests) ? p.guests : []).filter((x) => x && /^\d+$/.test(String(x.vmid)) && ['qemu', 'lxc'].includes(x.type) && /^[A-Za-z0-9-]+$/.test(String(x.node || '')) && x.server);
        return { id: hit.spec.id, name: hit.spec.name, kind: hit.spec.kind, local: servers.dockerVia(hit.spec.id) === 'socket', state: 'waiting', detail: '', from: p.from || null, to: p.to || null, guests: g.map((x) => ({ server: String(x.server), node: x.node, type: x.type, vmid: Number(x.vmid), name: String(x.name || x.vmid).slice(0, 80) })) };
      });
      if (!list.length) throw new Error('Choose at least one server.');
      // the server Tandem runs on goes last
      list.sort((a, b) => (a.local ? 1 : 0) - (b.local ? 1 : 0));
      run = { id: Date.now(), startedAt: Date.now(), status: 'running', shutdown: !!shutdown, reboot: !!reboot, steps: list };
      save();
      (demo ? pretend() : work()).catch(() => {});
      return run;
    },
  };
}
