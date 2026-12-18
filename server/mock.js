import { makeMockPbs } from './mockpbs.js';
// Demo mode: an in-memory fake Proxmox and TrueNAS, shaped like the real API
// answers. Actions change this fake state only.

const GB = 1024 ** 3;
const TB = 1024 ** 4;
const now = () => Math.floor(Date.now() / 1000);
const ms = (secAgo) => ({ $date: Date.now() - secAgo * 1000 });
const wobble = (base, spread) => Math.max(0.005, base + (Math.random() - 0.5) * spread);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// second: a differently named pair, so the demo can show two of each server.
export function makeMock({ second = false } = {}) {
  const boot = now() - (second ? 47 : 19) * 86400;
  const NODE = second ? 'pve2' : 'pve';
  const NAS_IP = second ? '192.168.1.30' : '192.168.1.20';

  /* ---------------- Proxmox ---------------- */
  const guest = (type, vmid, name, status, cores, memGb, diskGb, cpu, memUse, extra = {}) => ({
    type, vmid, name, status, cores, maxmem: memGb * GB, maxdisk: diskGb * GB, cpuBase: cpu, memUse, onboot: status === 'running' ? 1 : 0,
    started: boot + 120 + vmid, snapshots: [], ...extra,
  });
  const guests = [
    guest('qemu', 100, 'home-assistant', 'running', 2, 4, 32, 0.06, 0.52, { ostype: 'l26', snapshots: [{ name: 'before-2026-12-update', description: 'Before the December core update', snaptime: now() - 5 * 86400, vmstate: 0 }] }),
    guest('qemu', 101, 'windows-11', 'stopped', 4, 8, 120, 0, 0, { ostype: 'win11' }),
    guest('qemu', 102, 'docker-host', 'running', 4, 8, 64, 0.18, 0.71, { ostype: 'l26', description: 'Runs the media stack' }),
    guest('lxc', 110, 'pihole', 'running', 1, 0.5, 8, 0.01, 0.31, { ostype: 'debian' }),
    guest('lxc', 111, 'nginx-proxy', 'running', 1, 1, 8, 0.02, 0.24, { ostype: 'debian', snapshots: [{ name: 'working-config', description: '', snaptime: now() - 21 * 86400 }] }),
    guest('lxc', 112, 'jellyfin', 'running', 4, 4, 16, 0.22, 0.63, { ostype: 'ubuntu' }),
    guest('lxc', 113, 'paperless', 'running', 2, 2, 20, 0.03, 0.47, { ostype: 'debian' }),
    guest('lxc', 114, 'test-box', 'stopped', 1, 1, 8, 0, 0, { ostype: 'ubuntu' }),
  ];
  if (second) {
    const names = ['opnsense', 'ubuntu-desktop', 'gitea', 'unifi', 'uptime-kuma', 'minecraft', 'vaultwarden', 'scratch'];
    guests.forEach((g, k) => { g.name = names[k] || g.name; delete g.description; });
  }
  const storages = [
    { storage: 'local', plugintype: 'dir', content: 'iso,vztmpl,backup', disk: 31 * GB, maxdisk: 94 * GB, shared: 0 },
    { storage: 'local-lvm', plugintype: 'lvmthin', content: 'images,rootdir', disk: 212 * GB, maxdisk: 320 * GB, shared: 0 },
    { storage: 'nas-vmdisks', plugintype: 'nfs', content: 'images,rootdir', disk: 0.12 * TB, maxdisk: 0.9 * TB, shared: 1 },
    { storage: 'nas-backups', plugintype: 'nfs', content: 'backup', disk: 1.9 * TB, maxdisk: 2.2 * TB, shared: 1 },
  ];
  const content = {
    local: [
      { volid: 'local:iso/ubuntu-26.04-live-server-amd64.iso', content: 'iso', format: 'iso', size: 3.1 * GB, ctime: now() - 90 * 86400 },
      { volid: 'local:iso/debian-13.2.0-amd64-netinst.iso', content: 'iso', format: 'iso', size: 0.7 * GB, ctime: now() - 40 * 86400 },
      { volid: 'local:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst', content: 'vztmpl', format: 'tzst', size: 0.13 * GB, ctime: now() - 60 * 86400 },
    ],
    'local-lvm': guests.map((g) => ({ volid: `local-lvm:vm-${g.vmid}-disk-0`, content: g.type === 'qemu' ? 'images' : 'rootdir', format: 'raw', size: g.maxdisk, vmid: g.vmid })),
    'nas-backups': [],
    'nas-vmdisks': [],
  };
  for (const id of [102, 113]) {
    const i = content['local-lvm'].findIndex((v) => v.vmid === id);
    const [v] = content['local-lvm'].splice(i, 1);
    content['nas-vmdisks'].push({ ...v, volid: v.volid.replace('local-lvm', 'nas-vmdisks') });
  }
  for (const g of guests) {
    for (let d = 0; d < 3; d++) {
      const t = new Date((now() - d * 86400) * 1000);
      t.setHours(1, 0, 0, 0);
      const stamp = t.toISOString().slice(0, 19).replace(/[-:]/g, '_').replace('T', '-');
      content['nas-backups'].push({
        volid: `nas-backups:backup/vzdump-${g.type}-${g.vmid}-${stamp}.${g.type === 'qemu' ? 'vma' : 'tar'}.zst`, content: 'backup', format: g.type === 'qemu' ? 'vma.zst' : 'tar.zst',
        size: g.maxdisk * 0.22, ctime: Math.floor(t / 1000), vmid: g.vmid, notes: g.name,
      });
    }
  }
  const backupJobs = [{ id: 'backup-nightly', all: 1, schedule: '01:00', storage: 'nas-backups', mode: 'snapshot', compress: 'zstd', enabled: 1, 'prune-backups': 'keep-daily=7,keep-weekly=4', comment: 'Nightly, everything' }];
  let updates = [
    { Package: 'pve-manager', Title: 'Proxmox VE virtualization management suite', OldVersion: '9.3.1', Version: '9.3.2' },
    { Package: 'proxmox-kernel-7.0', Title: 'Latest Proxmox kernel image', OldVersion: '7.0.14-30', Version: '7.0.14-32' },
    { Package: 'openssl', Title: 'Secure Sockets Layer toolkit', OldVersion: '3.5.4-1', Version: '3.5.4-2' },
  ];
  const services = ['pveproxy:API proxy and web interface', 'pvedaemon:API daemon', 'pvestatd:Status collector', 'pvescheduler:Scheduler for backups and replication', 'pve-cluster:Configuration filesystem', 'cron:Scheduled commands', 'sshd:Remote shell', 'chrony:Time synchronization', 'corosync:Cluster engine'].map((s) => {
    const [name, desc] = s.split(':');
    return { service: name, name, desc, state: name === 'corosync' ? 'dead' : 'running', 'unit-state': name === 'corosync' ? 'disabled' : 'enabled', 'active-state': name === 'corosync' ? 'inactive' : 'active' };
  });

  if (second) {
    // A smaller, older box running a different mix: mostly network and utility services.
    const shape = [
      ['running', 2, 2, 0.04, 0.38], ['stopped', 4, 8, 0, 0], ['running', 2, 4, 0.09, 0.44], ['stopped', 1, 2, 0, 0],
      ['running', 1, 0.5, 0.01, 0.52], ['running', 6, 12, 0.41, 0.81], ['running', 1, 0.25, 0.01, 0.6], ['stopped', 1, 0.5, 0, 0],
    ];
    guests.forEach((g, k) => {
      const [status, cores, memGb, cpu, memUse] = shape[k] || shape[0];
      Object.assign(g, { status, cores, maxmem: memGb * GB, cpuBase: cpu, memUse, onboot: status === 'running' ? 1 : 0, snapshots: k === 5 ? [{ name: 'before-modpack', description: 'Before adding the new modpack', snaptime: now() - 2 * 86400 }] : [] });
    });
    storages.forEach((st) => { st.maxdisk = Math.round(st.maxdisk * (st.plugintype === 'nfs' ? 0.5 : 0.48)); st.disk = Math.round(st.maxdisk * ({ local: 0.71, 'local-lvm': 0.34, 'nas-vmdisks': 0.22, 'nas-backups': 0.57 }[st.storage] || 0.4)); });
    updates.push(
      { Package: 'qemu-server', Title: 'Qemu Server Tools', OldVersion: '9.1.2', Version: '9.1.4' },
      { Package: 'pve-container', Title: 'Proxmox VE Container management tool', OldVersion: '6.0.17', Version: '6.0.18' },
      { Package: 'libpve-storage-perl', Title: 'Proxmox VE storage management library', OldVersion: '9.1.0', Version: '9.1.1' },
      { Package: 'zfsutils-linux', Title: 'command-line tools to manage OpenZFS filesystems', OldVersion: '2.3.4-pve1', Version: '2.3.5-pve1' },
    );
  }
  const tasks = [];
  let pidSeq = 4000;
  function addTask(type, id, { status = 'OK', dur = 2, startAgo = 0, user = 'root@pam!tandem', log } = {}) {
    const starttime = now() - startAgo;
    const hex = (n) => n.toString(16).toUpperCase().padStart(8, '0');
    const pid = pidSeq++;
    const upid = `UPID:${NODE}:${hex(pid)}:${hex(pid * 7)}:${hex(starttime)}:${type}:${id || ''}:${user}:`;
    const t = { upid, node: NODE, type, id: id ? String(id) : '', user, starttime, endtime: starttime + dur, status, pid, log: log || [`starting ${type} ${id || ''}`.trim(), 'TASK ' + (status === 'OK' ? 'OK' : 'ERROR: ' + status)] };
    tasks.unshift(t);
    tasks.sort((a, b) => b.starttime - a.starttime);
    return upid;
  }
  // some history
  for (let d = 0; d < 4; d++) {
    const t = new Date((now() - d * 86400) * 1000);
    t.setHours(1, 0, 0, 0);
    const ago = now() - Math.floor(t / 1000);
    if (ago > 0) addTask('vzdump', '', { user: 'root@pam', dur: 1420 + d * 31, startAgo: ago, log: ['INFO: starting new backup job: vzdump --all 1 --storage nas-backups --mode snapshot', ...guests.map((g) => `INFO: Finished Backup of VM ${g.vmid} (00:0${1 + (g.vmid % 5)}:1${g.vmid % 9})`), 'INFO: Backup job finished successfully', 'TASK OK'] });
  }
  addTask('vzstart', 114, { status: 'startup for container \'114\' failed', startAgo: 7 * 3600, dur: 3, user: 'root@pam', log: ["run_buffer: 571 Script exited with status 2", "lxc_init: 845 Failed to run lxc.hook.pre-start for container \"114\"", "TASK ERROR: startup for container '114' failed"] });
  addTask('aptupdate', '', { startAgo: 9 * 3600, dur: 6, user: 'root@pam' });
  addTask('qmshutdown', 101, { startAgo: 2 * 86400, dur: 14, user: 'root@pam' });

  const find = (type, vmid) => {
    const g = guests.find((x) => x.type === type && String(x.vmid) === String(vmid));
    if (!g) throw fail(`Configuration file 'nodes/${NODE}/${type}/${vmid}.conf' does not exist`, 500);
    return g;
  };
  const live = (g) => {
    const run = g.status === 'running';
    return { vmid: g.vmid, name: g.name, status: g.status, cpus: g.cores, maxcpu: g.cores, cpu: run ? wobble(g.cpuBase, 0.04) : 0, mem: run ? g.maxmem * wobble(g.memUse, 0.02) : 0, maxmem: g.maxmem, disk: g.type === 'lxc' ? g.maxdisk * 0.41 : 0, maxdisk: g.maxdisk, uptime: run ? now() - g.started : 0 };
  };
  const nodeLive = () => {
    const run = guests.filter((g) => g.status === 'running');
    const threads = second ? 8 : 16;
    return { cpu: wobble(0.08 + run.reduce((a, g) => a + g.cpuBase * g.cores, 0) / threads, 0.03), maxcpu: threads, mem: (second ? 3 : 5) * GB + run.reduce((a, g) => a + g.maxmem * g.memUse, 0), maxmem: (second ? 32 : 64) * GB, uptime: now() - boot };
  };

  // Smooth fake history: a slow wave plus noise, stable between calls.
  const wave = (t, base, amp, period, phase = 0) => Math.max(0, base + amp * Math.sin(t / period + phase) + amp * 0.35 * Math.sin(t / (period / 3.7) + phase * 2) + (Math.sin(t * 12.9898 + phase) * 43758.5453 % 1) * amp * 0.12);
  const rrd = (seed, kind, timeframe = 'hour', cf = 'AVERAGE') => {
    const out = [];
    const step = { hour: 60, day: 1800, week: 10800, month: 43200, year: 604800 }[timeframe] || 60;
    const n = { hour: 60, day: 48, week: 56, month: 60, year: 52 }[timeframe] || 60;
    const end = Math.floor(now() / step) * step;
    const k = cf === 'MAX' ? 1.5 : 1;
    const P = step / 60; // stretch the waves so longer ranges still look like history
    for (let i = n - 1; i >= 0; i--) {
      const t = end - i * step;
      if (kind === 'node') out.push({ time: t, cpu: k * wave(t, 0.17, 0.07, 900 * P, seed), maxcpu: 16, memused: (17 + wave(t, 0, 1.2, 1500 * P, seed)) * GB, memtotal: 64 * GB, arcsize: (6.5 + wave(t, 0, 0.4, 1100 * P, seed + 3)) * GB, netin: k * wave(t, 2.2e6, 1.6e6, 700 * P, seed), netout: k * wave(t, 0.9e6, 0.7e6, 500 * P, seed + 1), iowait: wave(t, 0.012, 0.01, 800 * P, seed + 2) });
      else {
        const mem = seed.maxmem * (seed.memUse + wave(t, 0, 0.03, 1300 * P, seed.vmid) - 0.015);
        out.push({ time: t, cpu: Math.min(1, k * wave(t, seed.cpuBase, seed.cpuBase * 0.6, 800 * P, seed.vmid)), maxcpu: seed.cores, mem, maxmem: seed.maxmem, ...(seed.type === 'qemu' ? { memhost: mem * 1.12 } : {}), netin: k * wave(t, 3e5, 2.5e5, 600 * P, seed.vmid), netout: k * wave(t, 1.2e5, 1e5, 450 * P, seed.vmid + 3), diskread: k * wave(t, 2e5, 2e5, 900 * P, seed.vmid + 5), diskwrite: k * wave(t, 4e5, 3e5, 700 * P, seed.vmid + 7), pressurecpusome: Math.max(0, wave(t, 0.2, 0.4, 500 * P, seed.vmid + 9) - 0.3), pressureiosome: Math.max(0, wave(t, 0.4, 1.2, 300 * P, seed.vmid + 11) - 0.8), pressureiofull: Math.max(0, wave(t, 0.2, 0.8, 300 * P, seed.vmid + 11) - 0.7), pressurememorysome: 0, pressurememoryfull: 0 });
      }
    }
    return out;
  };

  function pveRequest(method, path, body) {
    body = body || {};
    const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
    const key = `${method} /${seg.join('/')}`;
    const n = nodeLive();

    if (key === 'GET /version') return second ? { version: '9.2.4', release: '9.2' } : { version: '9.3.1', release: '9.3' };
    if (key === 'GET /nodes') return [{ node: NODE, status: 'online', ...n }];
    if (key === 'GET /cluster/resources') {
      const all = [
        { id: `node/${NODE}`, type: 'node', node: NODE, status: 'online', ...n },
        ...guests.map((g) => ({ id: `${g.type}/${g.vmid}`, type: g.type, node: NODE, template: 0, ...live(g) })),
        ...storages.map((s) => ({ id: `storage/${NODE}/${s.storage}`, type: 'storage', node: NODE, status: 'available', ...s })),
      ];
      if (body.type === 'vm') return all.filter((r) => r.type === 'qemu' || r.type === 'lxc');
      if (body.type) return all.filter((r) => r.type === body.type);
      return all;
    }
    if (key === 'GET /storage') {
      return [...storages.map((s) => ({ storage: s.storage, type: s.plugintype, content: s.content, ...(s.plugintype === 'nfs' ? { server: NAS_IP, export: s.storage === 'nas-backups' ? '/mnt/tank/backups/proxmox' : '/mnt/fast/vm-nfs' } : {}) })),
        // the backup server's entry (configuration only: not shown as a storage elsewhere)
        { storage: 'pbs', type: 'pbs', content: 'backup', server: 'pbs.demo', datastore: 'backups', username: 'pve@pbs', fingerprint: '11:bb:00' }];
    }
    if (key === 'GET /cluster/nextid') return Math.max(...guests.map((g) => g.vmid)) + 1;
    if (key === 'GET /cluster/tasks') return tasks.slice(0, 60).map(({ log, ...t }) => t);
    if (key === 'GET /cluster/backup') return backupJobs.map((j) => ({ ...j, 'next-run': Math.floor(new Date().setHours(25, 0, 0, 0) / 1000) }));
    if (seg[0] === 'cluster' && seg[1] === 'backup' && seg[2] && method === 'PUT') {
      const j = backupJobs.find((x) => x.id === seg[2]);
      if (!j) throw fail('no such job', 404);
      if (body.enabled != null) j.enabled = Number(body.enabled);
      return null;
    }
    if (seg[0] !== 'nodes' || seg[1] !== NODE) throw fail(`demo: unknown path ${path}`, 501);
    const rest = seg.slice(2);
    const r = rest.join('/');

    if (r === 'status' && method === 'GET') {
      return { cpu: n.cpu, uptime: n.uptime, pveversion: 'pve-manager/9.3.1/4cbab754a7da645d', 'current-kernel': { release: '7.0.14-30-pve', sysname: 'Linux' }, loadavg: ['0.84', '0.71', '0.66'], memory: { used: n.mem, total: n.maxmem, free: n.maxmem - n.mem }, rootfs: { used: 31 * GB, total: 94 * GB }, cpuinfo: { model: 'AMD Ryzen 7 5700G', cpus: 16, cores: 8, sockets: 1 } };
    }
    if (r === 'storage' && method === 'GET') return storages.filter((x) => !body.content || x.content.split(',').includes(body.content)).map((x) => ({ storage: x.storage, type: x.plugintype, content: x.content, active: 1, enabled: 1, avail: x.maxdisk - x.disk, total: x.maxdisk, used: x.disk }));
    if (r === 'network' && method === 'GET') return [{ iface: 'vmbr0', type: 'bridge', active: 1 }];
    if ((r === 'lxc' || r === 'qemu') && method === 'POST') {
      const src = body.archive || (body.restore && body.ostemplate) ? guests.find((x) => String(body.archive || body.ostemplate).includes(`-${x.vmid}-`)) : null;
      const nm = body.hostname || body.name || (src ? `${src.name}-restored` : `restored-${body.vmid}`);
      if (guests.some((g) => String(g.vmid) === String(body.vmid))) {
        if (Number(body.force) && (body.archive || body.restore)) return addTask(r === 'lxc' ? 'vzrestore' : 'qmrestore', body.vmid, { dur: 30 });
        throw fail(`VM ${body.vmid} already exists`, 500);
      }
      const disk = String(body.rootfs || body.scsi0 || body.sata0 || ':8').split(':')[1];
      const g = guest(r, Number(body.vmid), nm, Number(body.start) ? 'running' : 'stopped', Number(body.cores) || 1, (Number(body.memory) || 512) / 1024, parseInt(disk, 10) || 8, 0.03, 0.2, { ostype: r === 'lxc' ? 'debian' : body.ostype });
      g.onboot = Number(body.onboot) ? 1 : 0;
      g.started = now();
      guests.push(g);
      content['local-lvm'].push({ volid: `local-lvm:vm-${g.vmid}-disk-0`, content: r === 'qemu' ? 'images' : 'rootdir', format: 'raw', size: g.maxdisk, vmid: g.vmid });
      return addTask(r === 'lxc' ? 'vzcreate' : 'qmcreate', g.vmid, { dur: 9 });
    }
    if (r === 'rrddata') return rrd(1, 'node', body.timeframe, body.cf);
    if (r === 'status' && method === 'POST') return null;
    if (r === 'tasks' && method === 'GET') {
      let list = tasks;
      if (body.typefilter) list = list.filter((t) => t.type === body.typefilter);
      if (Number(body.errors)) list = list.filter((t) => t.status !== 'OK');
      return list.slice(0, Number(body.limit) || 50).map(({ log, ...t }) => t);
    }
    if (rest[0] === 'tasks' && rest[2] === 'status') {
      const t = tasks.find((x) => x.upid === rest[1]);
      if (!t) throw fail('no such task', 404);
      return { upid: t.upid, node: NODE, type: t.type, id: t.id, user: t.user, starttime: t.starttime, status: 'stopped', exitstatus: t.status };
    }
    if (rest[0] === 'tasks' && rest[2] === 'log') {
      const t = tasks.find((x) => x.upid === rest[1]);
      if (!t) throw fail('no such task', 404);
      return t.log.map((line, i) => ({ n: i + 1, t: line }));
    }
    // the host's own disks: an NVMe boot drive, and two SATA disks (one of them wearing)
    if (r === 'disks/list') return [
      { devpath: '/dev/nvme0n1', model: 'Samsung SSD 980 PRO 1TB', serial: second ? 'S5GXNF0T812345' : 'S5GXNF0R401234', size: 1000204886016, type: 'nvme', health: 'PASSED', wearout: second ? 91 : 97, used: 'LVM', rpm: 0, gpt: 1 },
      { devpath: '/dev/sda', model: 'ST4000NM0035-1V4107', serial: second ? 'ZC1AB7XQ' : 'ZC1AB2KD', size: 4000787030016, type: 'hdd', health: 'PASSED', wearout: 'N/A', used: 'ZFS', rpm: 7200, gpt: 1 },
      { devpath: '/dev/sdb', model: 'ST4000NM0035-1V4107', serial: second ? 'ZC1AB9MM' : 'ZC1AB3PL', size: 4000787030016, type: 'hdd', health: 'PASSED', wearout: 'N/A', used: 'ZFS', rpm: 7200, gpt: 1 },
    ];
    if (r === 'disks/smart') {
      const disk = String(body.disk || '');
      if (/nvme/.test(disk)) return { type: 'text', health: 'PASSED', text: `Critical Warning:                   0x00\nTemperature:                        41 Celsius\nAvailable Spare:                    100%\nAvailable Spare Threshold:          10%\nPercentage Used:                    ${second ? 9 : 3}%\nData Units Read:                    48,212,004 [24.6 TB]\nData Units Written:                 61,330,118 [31.4 TB]\nPower Cycles:                       71\nPower On Hours:                     ${second ? 21480 : 9120}\nUnsafe Shutdowns:                   12\nMedia and Data Integrity Errors:    0\nError Information Log Entries:      0` };
      const wearing = !second && /sdb/.test(disk);
      const A = (id, name, value, worst, thr, raw, flags = 'PO--CK') => ({ id: String(id).padStart(3, ' '), name, value, normalized: value, worst, threshold: thr, raw: String(raw), flags, fail: '-' });
      return { type: 'ata', health: 'PASSED', attributes: [
        A(1, 'Raw_Read_Error_Rate', 82, 64, 44, 152883210), A(5, 'Reallocated_Sector_Ct', 100, 100, 10, wearing ? 24 : 0), A(9, 'Power_On_Hours', 52, 52, 0, second ? 43110 : 41870, '-O--CK'),
        A(12, 'Power_Cycle_Count', 100, 100, 20, 38, '-O--CK'), A(187, 'Reported_Uncorrect', 100, 100, 0, 0, '-O--CK'), A(194, 'Temperature_Celsius', 36, 48, 0, '36 (0 18 0 0 0)', '-O---K'),
        A(197, 'Current_Pending_Sector', 100, 100, 0, 0, '-O--C-'), A(198, 'Offline_Uncorrectable', 100, 100, 0, 0, '----C-'), A(199, 'UDMA_CRC_Error_Count', 200, 200, 0, 0, '-OSRCK'),
      ] };
    }
    if (r === 'apt/update' && method === 'GET') return updates;
    if (r === 'apt/versions') return [{ Package: 'proxmox-ve', Version: '9.3.0', OldVersion: '9.3.0', CurrentState: 'Installed', RunningKernel: '7.0.14-30-pve' }, { Package: 'proxmox-kernel-7.0.14-31-pve-signed', Version: '7.0.14-31', CurrentState: 'Installed' }, { Package: 'proxmox-kernel-7.0.14-30-pve-signed', Version: '7.0.14-30', CurrentState: 'Installed' }];
    if (r === 'apt/changelog') return `${body.name} (${body.version || 'new'}) trixie; urgency=medium\n\n  * fix a display problem in the task viewer\n  * update translations\n  * security: tighten permission check on a rarely used API path\n\n -- Proxmox Support Team  ${new Date().toDateString()}\n`;
    if (r === 'apt/update' && method === 'POST') return addTask('aptupdate', '', { dur: 4 });
    if (r === 'services') return services;
    if (rest[0] === 'services' && rest[2] === 'restart') return addTask('srvrestart', rest[1], { dur: 1 });
    if (r === 'vzdump/extractconfig') return 'boot: order=scsi0\ncores: 2\nmemory: 4096\nname: demo\nnet0: virtio=BC:24:11:00:00:01,bridge=vmbr0\nostype: l26\nscsi0: local-lvm:vm-100-disk-0,size=32G\n#qmdump#map:scsi0:drive-scsi0:local-lvm:raw:\n';
    if (r === 'vzdump' && method === 'POST') {
      const g = guests.find((x) => String(x.vmid) === String(body.vmid));
      if (!g) throw fail('no such guest', 400);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '_').replace('T', '-');
      (content[body.storage] || content['nas-backups']).unshift({ volid: `${body.storage}:backup/vzdump-${g.type}-${g.vmid}-${stamp}.${g.type === 'qemu' ? 'vma' : 'tar'}.zst`, content: 'backup', format: 'zst', size: g.maxdisk * 0.22, ctime: now(), vmid: g.vmid, notes: g.name });
      return addTask('vzdump', g.vmid, { dur: 95, log: [`INFO: starting new backup job: vzdump ${g.vmid} --storage ${body.storage} --mode ${body.mode}`, `INFO: Starting Backup of VM ${g.vmid} (${g.type})`, 'INFO: creating vzdump archive', `INFO: Finished Backup of VM ${g.vmid} (00:01:35)`, 'INFO: Backup job finished successfully', 'TASK OK'] });
    }
    if (rest[0] === 'storage' && rest[2] === 'content') {
      const list = content[rest[1]];
      if (!list) throw fail(`storage '${rest[1]}' does not exist`, 500);
      if (method === 'GET' && rest.length === 3) return list.filter((v) => (!body.content || v.content === body.content) && (!body.vmid || String(v.vmid) === String(body.vmid)));
      if (method === 'PUT' && rest[3]) {
        const vv = list.find((x) => x.volid === rest[3]);
        if (!vv) throw fail('no such volume', 404);
        if (body.notes !== undefined) vv.notes = body.notes;
        if (body.protected !== undefined) vv.protected = Number(body.protected) ? 1 : 0;
        return null;
      }
      if (method === 'DELETE' && rest[3]) {
        const i = list.findIndex((v) => v.volid === rest[3]);
        if (i < 0) throw fail('no such volume', 404);
        list.splice(i, 1);
        return addTask('imgdel', '', { dur: 1 });
      }
    }
    if (rest[0] === 'qemu' || rest[0] === 'lxc') {
      const type = rest[0];
      const g = find(type, rest[1]);
      const sub = rest.slice(2).join('/');
      const p = type === 'qemu' ? 'qm' : 'vz';
      if (sub === '' && method === 'DELETE') {
        if (g.status === 'running') throw fail(`unable to destroy ${type === 'qemu' ? 'VM' : 'CT'} ${g.vmid} - it is running`, 500);
        guests.splice(guests.indexOf(g), 1);
        return addTask(`${p}destroy`, g.vmid, { dur: 2 });
      }
      if (sub === 'rrddata') return g.status === 'running' || (body.timeframe && body.timeframe !== 'hour') ? rrd(g, 'guest', body.timeframe, body.cf) : [];
      if (sub === 'interfaces') return [{ name: 'lo', inet: '127.0.0.1/8' }, { name: 'eth0', inet: `192.168.1.${g.vmid}/24`, hwaddr: 'BC:24:11:00:00:01' }];
      if (sub === 'resize' && method === 'PUT') {
        const addGb = parseInt(String(body.size).replace('+', ''), 10) || 0;
        const e = (g.extra || []).find((x) => x.slot === body.disk);
        if (e) e.size += addGb;
        else if (body.disk === 'scsi0' || body.disk === 'rootfs') g.maxdisk += addGb * GB;
        else throw fail(`disk '${body.disk}' does not exist`, 500);
        return addTask('resize', g.vmid, { dur: 1 });
      }
      if ((sub === 'move_disk' || sub === 'move_volume') && method === 'POST') {
        const slot = body.disk || body.volume;
        const e = (g.extra || []).find((x) => x.slot === slot);
        if (e) e.storage = body.storage;
        else g.diskStore = body.storage;
        return addTask(type === 'qemu' ? 'qmmove' : 'move_volume', g.vmid, { dur: 40 });
      }
      if (sub === 'status/current') return live(g);
      if (sub === 'config' && method === 'GET') {
        const common = { cores: g.cores, onboot: g.onboot, ostype: g.ostype, description: g.description, net0: type === 'qemu' ? `virtio=BC:24:11:${String(g.vmid).padStart(6, '0').match(/../g).join(':')},bridge=vmbr0` : `name=eth0,bridge=vmbr0,ip=dhcp,hwaddr=BC:24:11:${String(g.vmid).padStart(6, '0').match(/../g).join(':')}` };
        const st = g.diskStore || (content['nas-vmdisks'].some((v) => v.vmid === g.vmid) ? 'nas-vmdisks' : 'local-lvm');
        const extra = Object.fromEntries((g.extra || []).map((e) => [e.slot, `${e.storage}:vm-${g.vmid}-disk-${e.n},size=${e.size}G${e.mp ? `,mp=${e.mp}` : ''}`]));
        if (g.cpulimit) common.cpulimit = g.cpulimit;
        for (const k of ['startup', 'protection', 'tags', 'features', 'agent']) if (g[k] != null && g[k] !== '') common[k] = g[k];
        if (type === 'lxc') Object.assign(common, { arch: 'amd64', unprivileged: 1, cmode: 'tty', tty: 2, features: g.features != null ? g.features : 'nesting=1' });
        else Object.assign(common, { boot: 'order=scsi0;ide2;net0', scsihw: 'virtio-scsi-single', cpu: 'x86-64-v2-AES' });
        if (common.features === '') delete common.features;
        for (const k of ['sockets', 'cpu', 'bios', 'vga', 'machine', 'scsihw', 'nameserver', 'searchdomain']) if (g[k]) common[k] = g[k];
        if (type === 'qemu' && !(g.devs && 'ide2' in g.devs)) common.ide2 = g.vmid === 101 ? 'local:iso/ubuntu-26.04-live-server-amd64.iso,media=cdrom' : 'none,media=cdrom';
        for (const [k, v] of Object.entries(g.devs || {})) { if (v == null) delete common[k]; else common[k] = v; }
        return type === 'qemu'
          ? { name: g.name, sockets: 1, memory: String(g.maxmem / 1024 ** 2), ...(g.balloon ? { balloon: g.balloon } : {}), scsi0: `${st}:vm-${g.vmid}-disk-0,iothread=1,size=${Math.round(g.maxdisk / GB)}G`, ...extra, ...common }
          : { hostname: g.name, memory: g.maxmem / 1024 ** 2, swap: g.swap ?? 512, rootfs: `${st}:vm-${g.vmid}-disk-0,size=${Math.round(g.maxdisk / GB)}G`, ...extra, ...common };
      }
      if (sub === 'config' && (method === 'PUT' || method === 'POST')) {
        if (body.name) g.name = body.name;
        if (body.hostname) g.name = body.hostname;
        if (body.cores) g.cores = Number(body.cores);
        if (body.memory) g.maxmem = Number(body.memory) * 1024 ** 2;
        if (body.onboot != null) g.onboot = Number(body.onboot);
        if (body.cpulimit != null) g.cpulimit = Number(body.cpulimit);
        if (body.balloon != null) g.balloon = Number(body.balloon);
        if (body.swap != null) g.swap = Number(body.swap);
        for (const k of ['startup', 'protection', 'tags', 'features', 'agent', 'ostype', 'description']) if (body[k] != null) g[k] = body[k];
        for (const k of String(body.delete || '').split(',').filter(Boolean)) {
          if (k === 'features') g.features = '';
          else if (/^(net|ide)\d+$/.test(k)) g.devs = { ...(g.devs || {}), [k]: null };
          else if (/^(scsi|mp)\d+$/.test(k)) g.extra = (g.extra || []).filter((e) => e.slot !== k);
          else delete g[k];
        }
        for (const k of ['sockets', 'cpu', 'bios', 'vga', 'machine', 'scsihw', 'nameserver', 'searchdomain']) if (body[k] != null) g[k] = body[k];
        for (const [k, v] of Object.entries(body)) if (/^(net|ide)\d+$/.test(k)) g.devs = { ...(g.devs || {}), [k]: v };
        for (const [k, v] of Object.entries(body)) {
          if (/^(scsi|mp)\d+$/.test(k)) {
            const [stor, rest] = String(v).split(':');
            const mp = /mp=([^,]+)/.exec(rest || '');
            g.extra = [...(g.extra || []), { slot: k, storage: stor, size: parseInt(rest, 10) || 8, mp: mp ? mp[1] : '', n: (g.extra || []).length + 1 }];
          }
        }
        return null;
      }
      if (rest[2] === 'status' && method === 'POST') {
        const verb = rest[3];
        if (verb === 'start') {
          if (g.status === 'running') throw fail(`${type === 'qemu' ? 'VM' : 'CT'} ${g.vmid} already running`, 500);
          if (g.vmid === 114) return addTask('vzstart', 114, { status: "startup for container '114' failed", dur: 2, log: ['run_buffer: 571 Script exited with status 2', "TASK ERROR: startup for container '114' failed"] });
          g.status = 'running';
          g.started = now();
          g.cpuBase = g.cpuBase || 0.04;
          g.memUse = g.memUse || 0.35;
          return addTask(`${p}start`, g.vmid);
        }
        if (verb === 'shutdown' || verb === 'stop') {
          g.status = 'stopped';
          return addTask(`${p}${verb}`, g.vmid);
        }
        if (verb === 'reboot') {
          g.started = now();
          return addTask(`${p}reboot`, g.vmid);
        }
      }
      if (sub === 'snapshot' && method === 'GET') return [...g.snapshots, { name: 'current', description: 'You are here!' }];
      if (sub === 'snapshot' && method === 'POST') {
        if (!/^[a-z][a-z0-9_-]+$/i.test(body.snapname || '')) throw fail('Parameter verification failed: snapname: invalid format - invalid configuration ID', 400);
        if (g.snapshots.some((s) => s.name === body.snapname)) throw fail('snapshot name already used', 500);
        g.snapshots.push({ name: body.snapname, description: body.description || '', snaptime: now(), vmstate: body.vmstate ? 1 : 0 });
        return addTask(`${p}snapshot`, g.vmid);
      }
      if (rest[2] === 'snapshot' && rest[3]) {
        const i = g.snapshots.findIndex((s) => s.name === rest[3]);
        if (i < 0) throw fail(`snapshot '${rest[3]}' does not exist`, 500);
        if (rest[4] === 'rollback' && method === 'POST') return addTask(`${p}rollback`, g.vmid);
        if (method === 'DELETE') {
          g.snapshots.splice(i, 1);
          return addTask(`${p}delsnapshot`, g.vmid);
        }
      }
    }
    throw fail(`demo: ${method} ${path} is not simulated`, 501);
  }

  /* ---------------- TrueNAS ---------------- */
  const disk = (name, model, serial, size, type, pool, temp) => ({ identifier: `{serial}${serial}`, name, model, serial, size, type, pool, temp });
  const disks = [
    disk('sda', 'ST8000VN004-3CP101', 'WWZ1A2B3', 8 * TB, 'HDD', 'tank', 36),
    disk('sdb', 'ST8000VN004-3CP101', 'WWZ1C4D5', 8 * TB, 'HDD', 'tank', 37),
    disk('sdc', 'ST8000VN004-3CP101', 'WWZ1E6F7', 8 * TB, 'HDD', 'tank', 41),
    disk('sdd', 'ST8000VN004-3CP101', 'WWZ1G8H9', 8 * TB, 'HDD', 'tank', 36),
    disk('sde', 'Samsung SSD 870 EVO 1TB', 'S6PTNX0T501', 1 * TB, 'SSD', 'fast', 31),
    disk('sdf', 'Samsung SSD 870 EVO 1TB', 'S6PTNX0T502', 1 * TB, 'SSD', 'fast', 30),
    disk('sdg', 'WDC WD40EFAX-68JH4N1', 'WD-WX12D80', 4 * TB, 'HDD', null, 33),
    disk('nvme0n1', 'CT250P3SSD8', '2309E6B1', 250 * GB, 'SSD', 'boot-pool', 39),
  ];
  const vdev = (type, names) => ({ type, name: `${type.toLowerCase()}-0`, guid: type + names.join(''), status: 'ONLINE', stats: { read_errors: 0, write_errors: 0, checksum_errors: 0 }, children: names.map((d) => ({ type: 'DISK', disk: d, name: d, status: 'ONLINE', children: [] })) });
  const pools = [
    { id: 1, name: 'tank', status: 'ONLINE', healthy: true, status_detail: null, size: 29 * TB, allocated: 24.1 * TB, free: 4.9 * TB, topology: { data: [vdev('RAIDZ1', ['sda', 'sdb', 'sdc', 'sdd'])], cache: [], log: [], spare: [], special: [], dedup: [] }, scan: { function: 'SCRUB', state: 'FINISHED', end_time: ms(3 * 86400), errors: 0, percentage: 100 } },
    { id: 2, name: 'fast', status: 'ONLINE', healthy: true, status_detail: null, size: 0.9 * TB, allocated: 0.38 * TB, free: 0.52 * TB, topology: { data: [vdev('MIRROR', ['sde', 'sdf'])], cache: [], log: [], spare: [], special: [], dedup: [] }, scan: { function: 'SCRUB', state: 'FINISHED', end_time: ms(6 * 86400), errors: 0, percentage: 100 } },
  ];
  const ds = (id, used, avail, type = 'FILESYSTEM') => ({ id, name: id, pool: id.split('/')[0], type, used: { parsed: used }, available: { parsed: avail }, compression: { value: 'LZ4', parsed: 'lz4' }, compressratio: { value: '1.38x' }, sync: { value: 'STANDARD' }, atime: { value: 'OFF' }, deduplication: { value: 'OFF' }, casesensitivity: { value: id.includes('photos') || id.includes('documents') ? 'INSENSITIVE' : 'SENSITIVE' }, quota: { parsed: id === 'tank/documents' ? 500 * GB : null }, encrypted: false, acltype: { value: id.includes('photos') || id === 'tank/backups' ? 'NFSV4' : 'POSIX' }, aclmode: { value: id.includes('photos') ? 'RESTRICTED' : id === 'tank/backups' ? 'PASSTHROUGH' : 'DISCARD' }, readonly: { parsed: false, value: 'OFF' }, mountpoint: type === 'FILESYSTEM' ? '/mnt/' + id : null });
  let datasets = [
    ds('tank', 24.1 * TB, 4.9 * TB), ds('tank/media', 17.2 * TB, 4.9 * TB), ds('tank/media/movies', 11.0 * TB, 4.9 * TB), ds('tank/media/tv', 6.2 * TB, 4.9 * TB),
    ds('tank/photos', 2.4 * TB, 4.9 * TB), ds('tank/documents', 0.3 * TB, 4.9 * TB), ds('tank/backups', 4.2 * TB, 4.9 * TB), ds('tank/backups/proxmox', 1.9 * TB, 4.9 * TB),
    ds('fast', 0.38 * TB, 0.52 * TB), ds('fast/apps', 0.21 * TB, 0.52 * TB), ds('fast/ix-apps', 0.05 * TB, 0.52 * TB), ds('fast/vm-disk', 0.12 * TB, 0.52 * TB, 'VOLUME'),
  ];
  const tnVms = [
    { id: 1, name: 'windows-backup-vm', description: 'Runs the Windows-only backup agent', vcpus: 1, cores: 2, threads: 2, memory: 8192, autostart: true, status: { state: 'RUNNING' } },
    { id: 2, name: 'lab-ubuntu', description: 'Test machine', vcpus: 1, cores: 2, threads: 1, memory: 4096, autostart: false, status: { state: 'STOPPED' } },
  ];
  const tnVirt = [
    { id: 'pbs', name: 'pbs', type: 'CONTAINER', status: 'RUNNING', cpu: null, memory: null, autostart: true, image: { os: 'Debian', release: 'bookworm' }, aliases: [{ type: 'INET', address: '192.168.1.53', netmask: 24 }] },
    { id: 'adguard', name: 'adguard', type: 'CONTAINER', status: 'RUNNING', cpu: '2', memory: 1073741824, autostart: true, image: { os: 'Alpine', release: '3.21' }, aliases: [{ type: 'INET', address: '192.168.1.54', netmask: 24 }] },
    { id: 'scratch', name: 'scratch', type: 'CONTAINER', status: 'STOPPED', cpu: '1', memory: 536870912, autostart: false, image: { os: 'Ubuntu', release: 'noble' }, aliases: [] },
  ];
  const crons = [
    { id: 1, description: 'S.M.A.R.T. short test', command: "midclt call disk.smart_test SHORT '[\"*\"]'", user: 'root', schedule: { minute: '00', hour: '1', dom: '*', month: '*', dow: '*' }, enabled: true, stdout: true, stderr: true },
    { id: 2, description: 'Sync photos to the family laptop share', command: '/mnt/tank/scripts/sync-photos.sh', user: 'root', schedule: { minute: '30', hour: '4', dom: '*', month: '*', dow: '0' }, enabled: true, stdout: true, stderr: true },
    { id: 3, description: 'Old cleanup script', command: '/mnt/tank/scripts/cleanup-old.sh', user: 'root', schedule: { minute: '0', hour: '*/6', dom: '*', month: '*', dow: '*' }, enabled: false, stdout: true, stderr: true },
  ];
  const netCfg = { id: 1, hostname: 'truenas', domain: 'local', ipv4gateway: '192.168.1.1', nameserver1: '1.1.1.1', nameserver2: '9.9.9.9', nameserver3: '8.8.8.8' };
  const perms = {};
  const newAcl = new Set();
  const smartRunning = {};
  const updateCfg = { id: 1, autocheck: true, profile: 'GENERAL' };
  const plainDirs = { '/mnt/tank/media/movies': ['4K', 'Kids', 'Documentaries'], '/mnt/tank/media/tv': ['Comedy', 'Drama'], '/mnt/tank/photos': ['2023', '2024', '2025', '2026', 'Scans'], '/mnt/tank/photos/2026': ['01 January', '02 February', 'Holiday'], '/mnt/tank/documents': ['Taxes', 'House', 'Manuals'], '/mnt/tank/documents/Taxes': ['2024', '2025'], '/mnt/fast/apps': ['plex', 'immich', 'nextcloud'] };
  const plainFiles = { '/mnt/tank/photos/2026/Holiday': [['IMG_4101.jpg', 4.2e6], ['IMG_4102.jpg', 3.9e6], ['IMG_4103.heic', 2.1e6], ['clip.mp4', 3.1e8]], '/mnt/tank/documents': [['README.txt', 812]], '/mnt/tank/documents/Taxes/2025': [['return-2025.pdf', 1.4e6], ['receipts.zip', 2.2e7]], '/mnt/tank/media/movies/Kids': [['Big Buck Bunny (2008).mkv', 6.9e8]] };
  let snaps = [];
  let txg = 1000;
  const addSnap = (dataset, name, secAgo, used = 0) => snaps.push({ id: `${dataset}@${name}`, name: `${dataset}@${name}`, snapshot_name: name, dataset, createtxg: String(txg++), properties: { creation: { parsed: ms(secAgo) }, used: { parsed: used } } });
  for (const d of ['tank/photos', 'tank/documents']) for (let i = 13; i >= 0; i--) addSnap(d, `auto-${new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)}_00-00`, i * 86400 + 3600, i * 0.2 * GB);
  addSnap('tank/media', 'before-reorganize', 30 * 86400, 41 * GB);

  let seq = 10;
  const smb = [
    { id: 1, name: 'media', path: '/mnt/tank/media', enabled: true, readonly: true, comment: 'Movies and TV' },
    { id: 2, name: 'photos', path: '/mnt/tank/photos', enabled: true, readonly: false, comment: '' },
    { id: 3, name: 'documents', path: '/mnt/tank/documents', enabled: false, readonly: false, comment: 'Switched off while travelling' },
  ];
  const nfs = [{ id: 1, path: '/mnt/tank/backups/proxmox', enabled: true, ro: false, networks: ['192.168.1.0/24'], hosts: [], comment: 'Proxmox backup storage' }];
  const daily = (hour, minute = '0') => ({ minute: String(minute), hour: String(hour), dom: '*', month: '*', dow: '*' });
  const snapTasks = [
    { id: 1, dataset: 'tank/photos', naming_schema: 'auto-%Y-%m-%d_%H-%M', recursive: false, lifetime_value: 2, lifetime_unit: 'WEEK', schedule: daily(0), enabled: true, state: { state: 'FINISHED' } },
    { id: 2, dataset: 'tank/documents', naming_schema: 'auto-%Y-%m-%d_%H-%M', recursive: true, lifetime_value: 3, lifetime_unit: 'MONTH', schedule: daily(0), enabled: true, state: { state: 'FINISHED' } },
  ];
  const repl = [
    { id: 1, name: 'photos to backup disk', source_datasets: ['tank/photos'], target_dataset: 'backup/photos', transport: 'LOCAL', enabled: true, state: { state: 'FINISHED', datetime: ms(9 * 3600) } },
    { id: 2, name: 'documents to offsite NAS', source_datasets: ['tank/documents'], target_dataset: 'vault/documents', transport: 'SSH', enabled: true, state: { state: 'ERROR', datetime: ms(8 * 3600), error: 'Connection to offsite-nas timed out' } },
  ];
  const cloud = [{ id: 1, description: 'Photos to Backblaze', path: '/mnt/tank/photos', direction: 'PUSH', credentials: { name: 'Backblaze B2' }, schedule: daily(3), enabled: true, job: { state: 'SUCCESS', time_finished: ms(6 * 3600) } }];
  const scrubs = [
    { id: 1, pool: 1, pool_name: 'tank', threshold: 35, schedule: { minute: '0', hour: '0', dom: '*', month: '*', dow: '7' }, enabled: true },
    { id: 2, pool: 2, pool_name: 'fast', threshold: 35, schedule: { minute: '0', hour: '0', dom: '*', month: '*', dow: '7' }, enabled: true },
  ];
  const svc = ['cifs:RUNNING:1', 'nfs:RUNNING:1', 'ssh:STOPPED:0', 'iscsitarget:STOPPED:0', 'ftp:STOPPED:0', 'snmp:STOPPED:0', 'ups:RUNNING:1'].map((s, i) => {
    const [service, state, enable] = s.split(':');
    return { id: i + 1, service, state, enable: enable === '1' };
  });
  const alerts = [
    { uuid: 'a1', level: 'WARNING', formatted: 'Space usage for pool "tank" is 83%. Optimal pool performance requires used space remain below 80%.', datetime: ms(4 * 86400), dismissed: false },
    { uuid: 'a2', level: 'CRITICAL', formatted: 'Replication "documents to offsite NAS" failed: Connection to offsite-nas timed out.', datetime: ms(8 * 3600), dismissed: false },
    { uuid: 'a3', level: 'INFO', formatted: 'A new TrueNAS version is available.', datetime: ms(2 * 86400), dismissed: true },
  ];
  const apps = [
    { name: 'plex', state: 'RUNNING', version: '1.3.4', human_version: '1.41.2_1.3.4', upgrade_available: false, metadata: { title: 'Plex' } },
    { name: 'tailscale', state: 'RUNNING', version: '1.2.0', latest_version: '1.2.4', human_version: '1.80.3_1.2.0', upgrade_available: true, metadata: { title: 'Tailscale' } },
    { name: 'syncthing', state: 'STOPPED', version: '1.2.9', human_version: '1.29.0_1.2.9', upgrade_available: false, metadata: { title: 'Syncthing' } },
  ];

  const jobs = [];
  let jobId = 500;
  const addJob = (method, { state = 'SUCCESS', secAgo = 0, dur = 3, error = null, percent = null, args = [] } = {}) => {
    const j = { id: jobId++, method, arguments: args, state, error, progress: { percent, description: percent != null ? 'Working' : '' }, time_started: ms(secAgo), time_finished: state === 'RUNNING' ? null : ms(Math.max(0, secAgo - dur)) };
    jobs.unshift(j);
    return j;
  };
  addJob('pool.scrub.scrub', { secAgo: 3 * 86400 + 9000, dur: 9000 });
  addJob('replication.run', { secAgo: 9 * 3600, dur: 140, args: [1] });
  addJob('replication.run', { secAgo: 8 * 3600, dur: 30, state: 'FAILED', error: 'Connection to offsite-nas timed out', args: [1] });
  // a scheduled task that keeps failing (its script was moved)
  for (const h of [30, 22, 6]) addJob('cronjob.run', { secAgo: h * 3600, dur: 1, state: 'FAILED', args: [2, true], error: '[EFAULT] CronTask "/mnt/tank/scripts/sync-photos.sh" exited with 127 (non-zero) exit status.' });
  addJob('cloudsync.sync', { secAgo: 6 * 3600 + 800, dur: 800 });

  const byId = (list, id, what) => {
    const x = list.find((i) => String(i.id) === String(id));
    if (!x) throw fail(`${what} ${id} does not exist`);
    return x;
  };
  const crud = (list, what) => ({
    query: () => list,
    create: (data) => {
      const item = { id: seq++, enabled: true, comment: '', ...data };
      list.push(item);
      return item;
    },
    update: (id, data) => Object.assign(byId(list, id, what), data),
    delete: (id) => {
      list.splice(list.indexOf(byId(list, id, what)), 1);
      return true;
    },
  });
  const smbApi = crud(smb, 'SMB share');
  const nfsApi = crud(nfs, 'NFS share');

  if (second) {
    // A backup NAS: two mirrored pairs instead of RAIDZ, mostly empty, few shares, no cloud sync.
    disks.splice(0, disks.length,
      disk('sda', 'TOSHIBA MG08ACA16TE', '71Q0A0XJFVGG', 16 * TB, 'HDD', 'tank', 34),
      disk('sdb', 'TOSHIBA MG08ACA16TE', '71Q0A0Y2FVGG', 16 * TB, 'HDD', 'tank', 35),
      disk('sdc', 'WDC WD60EFPX-68C5ZN0', 'WD-CA2K91PL', 6 * TB, 'HDD', 'tank', 39),
      disk('sdd', 'WDC WD60EFPX-68C5ZN0', 'WD-CA2K93TT', 6 * TB, 'HDD', 'tank', 46),
      disk('sde', 'CT500MX500SSD1', '2214E61A77C0', 500 * GB, 'SSD', 'fast', 33),
      disk('sdf', 'CT500MX500SSD1', '2214E61A77D9', 500 * GB, 'SSD', 'fast', 32),
      disk('nvme0n1', 'KINGSTON SNV2S250G', '50026B7785A1', 250 * GB, 'SSD', 'boot-pool', 41));
    const second0 = vdev('MIRROR', ['sdc', 'sdd']);
    second0.name = 'mirror-1';
    Object.assign(pools[0], { size: 20 * TB, allocated: 7.4 * TB, free: 12.6 * TB });
    pools[0].topology.data = [vdev('MIRROR', ['sda', 'sdb']), second0];
    Object.assign(pools[1], { size: 0.45 * TB, allocated: 0.09 * TB, free: 0.36 * TB });
    pools[1].topology.data = [vdev('MIRROR', ['sde', 'sdf'])];
    datasets.forEach((d) => { const big = d.pool === 'tank'; d.used.parsed = Math.round(d.used.parsed * (big ? 0.307 : 0.24)); d.available.parsed = Math.round((big ? 12.6 : 0.36) * TB); });
    smb.splice(0, smb.length, { id: 1, name: 'archive', path: '/mnt/tank/documents', enabled: true, readonly: true, comment: 'Read-only copy of the main NAS' });
    alerts.splice(0, alerts.length,
      { uuid: 'b1', level: 'WARNING', formatted: 'Device /dev/sdd temperature is 46 degrees Celsius, above the 45 degree warning level.', datetime: ms(3 * 3600), dismissed: false },
      { uuid: 'b2', level: 'NOTICE', formatted: 'Scrub of pool "tank" finished with 0 errors.', datetime: ms(2 * 86400), dismissed: false },
      { uuid: 'b3', level: 'INFO', formatted: 'TrueNAS 25.10.8 is available.', datetime: ms(6 * 86400), dismissed: true });
    apps.splice(0, apps.length,
      { name: 'minio', state: 'RUNNING', version: '1.3.1', human_version: '2025-09-07_1.3.1', upgrade_available: false, metadata: { title: 'MinIO' } },
      { name: 'scrutiny', state: 'RUNNING', version: '1.2.6', latest_version: '1.3.1', human_version: '0.8.1_1.2.6', upgrade_available: true, metadata: { title: 'Scrutiny' } });
    tnVms.splice(0, tnVms.length);
    tnVirt.splice(1, tnVirt.length);
    crons.splice(1, crons.length);
    cloud.splice(0, cloud.length);
  }
  const T = {
    'system.info': () => ({ hostname: 'truenas', ...(second ? { version: '25.04.2.6', system_manufacturer: 'ASRock Rack', system_product: 'E3C246D4U', model: 'Intel(R) Core(TM) i3-9100 CPU @ 3.60GHz', cores: 4, physical_cores: 4, physmem: 32 * GB } : { version: '25.10.8', system_manufacturer: 'Supermicro', system_product: 'X11SCL-F', model: 'Intel(R) Xeon(R) E-2236 CPU @ 3.40GHz', cores: 12, physical_cores: 6, physmem: 64 * GB }), ecc_memory: true, uptime_seconds: now() - boot + 4000, timezone: 'America/New_York', loadavg: [wobble(1.1, 0.4), 0.9, 0.8] }),
    'tandem.realtime': () => ({ cpu: { cpu: { usage: wobble(14, 8) } }, memory: { physical_memory_total: 64 * GB, physical_memory_available: 64 * GB * wobble(0.38, 0.02), arc_size: 28 * GB } }),
    'interface.query': () => [
      { id: 'eno1', name: 'eno1', type: 'PHYSICAL', description: 'Onboard 10 GbE', mtu: null, ipv4_dhcp: false, aliases: [], bridge_members: null, lag_ports: null, state: { link_state: 'LINK_STATE_UP', active_media_subtype: '10000Mb/s Twisted Pair', mtu: 1500, aliases: [], link_address: '3c:ec:ef:12:34:56' } },
      { id: 'eno2', name: 'eno2', type: 'PHYSICAL', description: '', mtu: null, ipv4_dhcp: true, aliases: [], bridge_members: null, lag_ports: null, state: { link_state: 'LINK_STATE_DOWN', active_media_subtype: '', mtu: 1500, aliases: [], link_address: '3c:ec:ef:12:34:57' } },
      { id: 'br0', name: 'br0', type: 'BRIDGE', description: 'Shared with apps and virtual machines', mtu: 1500, ipv4_dhcp: false, aliases: [{ type: 'INET', address: '192.168.1.20', netmask: 24 }], bridge_members: ['eno1'], lag_ports: null, state: { link_state: 'LINK_STATE_UP', active_media_subtype: '10000Mb/s Other', mtu: 1500, aliases: [{ type: 'INET', address: '192.168.1.20', netmask: 24 }], link_address: '2e:b2:7e:d1:5b:d0' } },
      { id: 'veth3a1c9f0', name: 'veth3a1c9f0', type: 'PHYSICAL', description: '', mtu: null, ipv4_dhcp: false, aliases: [], bridge_members: null, lag_ports: null, state: { link_state: 'LINK_STATE_UP', active_media_subtype: '', mtu: 1500, aliases: [], link_address: '' } },
    ],
    'tandem.history': () => {
      const out = [];
      const end = Date.now();
      for (let i = 149; i >= 0; i--) {
        const t = (end - i * 2000) / 1000;
        out.push({ t: t * 1000, cpu: wave(t, 14, 9, 40, 2), mem: (39 + wave(t, 0, 0.8, 90, 4)) * GB, memTotal: 64 * GB, arc: 28 * GB, rx: wave(t, 4e6, 3.5e6, 30, 6), tx: wave(t, 9e6, 8e6, 45, 8), dr: wave(t, 2.5e7, 2e7, 35, 10), dw: wave(t, 8e6, 7e6, 25, 12) });
      }
      return out;
    },
    'pool.query': () => pools,
    'pool.scrub.scrub': (name, action) => {
      const p = pools.find((x) => x.name === name);
      if (!p) throw fail(`Pool ${name} not found`);
      if (action === 'START') {
        p.scan = { function: 'SCRUB', state: 'SCANNING', percentage: 3, errors: 0 };
        addJob('pool.scrub.scrub', { state: 'RUNNING', percent: 3 });
      } else p.scan = { function: 'SCRUB', state: 'CANCELED', errors: 0 };
      return { tandem_job_running: true };
    },
    'pool.scrub.query': () => scrubs,
    'pool.scrub.update': (id, data) => Object.assign(byId(scrubs, id, 'Scrub task'), data),
    'disk.query': () => disks.map(({ temp, ...d }) => d),
    'disk.temperatures': () => Object.fromEntries(disks.map((d) => [d.name, d.temp])),
    'filesystem.listdir': (path, filters = [], options = {}) => {
      const kids = datasets.filter((d) => d.mountpoint && d.mountpoint.startsWith(path + '/') && d.mountpoint.slice(path.length + 1).indexOf('/') < 0);
      let out = [
        ...kids.map((d) => ({ name: d.mountpoint.split('/').pop(), path: d.mountpoint, type: 'DIRECTORY', size: 9, is_mountpoint: true, is_ctldir: false })),
        ...(plainDirs[path] || []).map((n) => ({ name: n, path: `${path}/${n}`, type: 'DIRECTORY', size: 4, is_mountpoint: false, is_ctldir: false })),
        ...(plainFiles[path] || []).map(([n, size]) => ({ name: n, path: `${path}/${n}`, type: 'FILE', size, is_mountpoint: false, is_ctldir: false })),
      ];
      for (const [k, op, v] of filters) if (op === '=') out = out.filter((e) => e[k] === v);
      out.sort((a, b) => a.name.localeCompare(b.name));
      return options.count ? out.length : out;
    },
    'filesystem.mkdir': (data) => {
      const parent = data.path.split('/').slice(0, -1).join('/');
      const nm = data.path.split('/').pop();
      if ((plainDirs[parent] || []).includes(nm)) throw fail(`[EEXIST] ${data.path}: path already exists`);
      (plainDirs[parent] = plainDirs[parent] || []).push(nm);
      return { name: nm, path: data.path, type: 'DIRECTORY' };
    },
    'tandem.smart': () => disks.map((d, k) => {
      const hours = [41384, 38828, 16708, 41384, 12405, 12404, 40136, 9120][k] || 20000;
      const realloc = d.name === 'sdb' ? 8 : 0;
      const testing = smartRunning[d.name];
      return {
        name: d.name, ok: true, supported: true, passed: true, model: d.model, serial: d.serial, firmware: 'SC60', hours, cycles: 41 + k, temp: d.temp,
        realloc: d.type === 'SSD' && d.name.startsWith('nvme') ? null : realloc, pending: d.name.startsWith('nvme') ? null : 0, uncorr: d.name.startsWith('nvme') ? null : 0, crc: 0,
        nvme: d.name.startsWith('nvme') ? { used: 7, spare: 100, mediaErrors: 0, warning: 0 } : null,
        testRemaining: testing ? 60 : null,
        tests: [
          ...(testing ? [{ type: testing === 'long' ? 'Extended offline' : 'Short offline', status: 'Self-test routine in progress', passed: false, hours }] : []),
          { type: 'Short offline', status: 'Completed without error', passed: true, hours: hours - 13 },
          { type: 'Short offline', status: 'Completed without error', passed: true, hours: hours - 37 },
          { type: 'Extended offline', status: 'Completed without error', passed: true, hours: hours - 410 },
        ],
        attrs: d.name.startsWith('nvme') ? [] : [
          [1, 'Raw_Read_Error_Rate', 78, 64, 44, 34349016 + k], [3, 'Spin_Up_Time', 93, 92, 0, 0], [4, 'Start_Stop_Count', 100, 100, 20, 52 + k],
          [5, 'Reallocated_Sector_Ct', 100, 100, 10, realloc], [7, 'Seek_Error_Rate', 88, 60, 45, 703341925], [9, 'Power_On_Hours', 53, 53, 0, hours],
          [10, 'Spin_Retry_Count', 100, 100, 97, 0], [12, 'Power_Cycle_Count', 100, 100, 20, 41 + k], [184, 'End-to-End_Error', 100, 100, 99, 0],
          [187, 'Reported_Uncorrect', 100, 100, 0, 0], [188, 'Command_Timeout', 100, 100, 0, 0], [189, 'High_Fly_Writes', 100, 100, 0, 0],
          [190, 'Airflow_Temperature_Cel', 100 - d.temp, 51, 40, d.temp], [191, 'G-Sense_Error_Rate', 100, 100, 0, 0], [192, 'Power-Off_Retract_Count', 100, 100, 0, 612],
          [193, 'Load_Cycle_Count', 99, 99, 0, 3310], [194, 'Temperature_Celsius', d.temp, 49, 0, d.temp], [197, 'Current_Pending_Sector', 100, 100, 0, 0],
          [198, 'Offline_Uncorrectable', 100, 100, 0, 0], [199, 'UDMA_CRC_Error_Count', 200, 200, 0, d.name === 'sdb' ? 1 : 0],
          [240, 'Head_Flying_Hours', 100, 253, 0, hours - 300], [241, 'Total_LBAs_Written', 100, 253, 0, 98123456789], [242, 'Total_LBAs_Read', 100, 253, 0, 612345678901],
        ].map(([id, name, value, worst, thresh, rawValue]) => ({ id, name, value, worst, thresh, raw: String(rawValue), rawValue, prefail: [1, 3, 5, 7, 10].includes(id), failed: null })),
        stats: d.name.startsWith('nvme') ? [] : [
          ['General Statistics', 'Lifetime Power-On Resets', 41 + k], ['General Statistics', 'Power-on Hours', hours], ['General Statistics', 'Logical Sectors Written', 98123456789],
          ['General Statistics', 'Logical Sectors Read', 612345678901], ['Rotating Media Statistics', 'Spindle Motor Power-on Hours', hours - 20],
          ['Rotating Media Statistics', 'Head Flying Hours', hours - 300], ['Rotating Media Statistics', 'Head Load Events', 3310],
          ['Rotating Media Statistics', 'Number of Reallocated Logical Sectors', realloc], ['Rotating Media Statistics', 'Read Recovery Attempts', 12],
          ['Rotating Media Statistics', 'Number of Mechanical Start Failures', 0], ['Rotating Media Statistics', 'Number of Reallocation Candidate Logical Sectors', 0],
          ['General Errors Statistics', 'Number of Reported Uncorrectable Errors', 0], ['General Errors Statistics', 'Resets Between Cmd Acceptance and Completion', 0],
          ['Temperature Statistics', 'Current Temperature', d.temp], ['Temperature Statistics', 'Highest Temperature', 51], ['Temperature Statistics', 'Lowest Temperature', 18],
          ['Temperature Statistics', 'Time in Over-Temperature', 0], ['Temperature Statistics', 'Specified Maximum Operating Temperature', 70],
          ['Transport Statistics', 'Number of Hardware Resets', 96], ['Transport Statistics', 'Number of ASR Events', 0], ['Transport Statistics', 'Number of Interface CRC Errors', d.name === 'sdb' ? 1 : 0],
        ].map(([group, name, value]) => ({ group, name, value, normalized: false, alarm: false })),
        link: d.name.startsWith('nvme') ? [] : [
          { id: 10, name: 'Device-to-host register FISes sent due to a COMRESET', value: 16 }, { id: 1, name: 'Command failed due to ICRC error', value: d.name === 'sdb' ? 1 : 0 },
          { id: 3, name: 'R_ERR response for device-to-host data FIS', value: 0 }, { id: 4, name: 'R_ERR response for host-to-device data FIS', value: 0 },
        ],
        nvmeLog: d.name.startsWith('nvme') ? { critical_warning: 0, temperature: d.temp, available_spare: 100, available_spare_threshold: 10, percentage_used: 7, data_units_read: 18234567, data_units_written: 9123456, host_reads: 412345678, host_writes: 298765432, controller_busy_time: 1420, power_cycles: 41 + k, power_on_hours: hours, unsafe_shutdowns: 6, media_errors: 0, num_err_log_entries: 0, warning_temp_time: 0, critical_comp_time: 0 } : null,
        errors: d.name.startsWith('nvme') ? null : 0,
        about: d.name.startsWith('nvme')
          ? { family: null, form: 'M.2', rpm: 0, speed: null, speedMax: null, sata: null, sector: '512 / 512', tempMin: null, tempMax: null, tempLimit: null }
          : { family: d.type === 'SSD' ? 'SATA SSD' : 'NAS hard drive', form: d.type === 'SSD' ? '2.5 inches' : '3.5 inches', rpm: d.type === 'SSD' ? 0 : 7200, speed: '6.0 Gb/s', speedMax: '6.0 Gb/s', sata: 'SATA 3.3', sector: '512 / 4096', tempMin: 18, tempMax: 51, tempLimit: 70 },
      };
    }),
    'tandem.smarttest': (disk, kind) => {
      smartRunning[disk] = kind;
      setTimeout(() => delete smartRunning[disk], 40000);
      return { started: true, minutes: kind === 'long' ? 720 : 2 };
    },
    'tandem.dircounts': (paths) => Object.fromEntries((paths || []).map((p) => [p, (plainDirs[p] || []).length])),
    'update.profile_choices': () => ({ DEVELOPER: { name: 'Developer', footnote: '', description: 'Developer software with new features and bugs alike. Allows users to contribute directly to the development process.', available: true }, EARLY_ADOPTER: { name: 'Early Adopter', footnote: '', description: 'Pre-release access to new features and functionality of TrueNAS software. Some issues may need workarounds, bug reports or patience.', available: true }, GENERAL: { name: 'General', footnote: '(Default)', description: 'Field tested software with mature features. Few issues are expected.', available: true } }),
    'update.config': () => updateCfg,
    'update.update': (data) => Object.assign(updateCfg, data),
    'pool.dataset.query': (filters = []) => { const f = filters.find((x) => x[0] === 'id'); return f ? datasets.filter((d) => d.id === f[2]) : datasets; },
    'pool.dataset.create': (data) => {
      if (datasets.some((d) => d.id === data.name)) throw fail(`[EEXIST] pool_dataset_create.name: Path ${data.name} already exists`);
      const parent = datasets.find((d) => d.id === data.name.split('/').slice(0, -1).join('/'));
      if (!parent) throw fail('Parent dataset does not exist');
      const d = ds(data.name, 96 * 1024, parent.available.parsed);
      datasets.push(d);
      if (data.share_type === 'SMB' || data.share_type === 'APPS') newAcl.add(`/mnt/${data.name}`);
      return d;
    },
    'pool.dataset.delete': (id) => {
      datasets = datasets.filter((d) => d.id !== id && !d.id.startsWith(id + '/'));
      snaps = snaps.filter((s) => s.dataset !== id && !s.dataset.startsWith(id + '/'));
      return true;
    },
    'pool.snapshot.query': (filters = []) => {
      const f = filters.find((x) => x[0] === 'dataset');
      return snaps.filter((s) => !f || s.dataset === f[2]).sort((a, b) => Number(b.createtxg) - Number(a.createtxg));
    },
    'pool.snapshot.create': (data) => {
      if (!/^[\w.:-]+$/.test(data.name || '')) throw fail('Snapshot name contains characters that are not allowed');
      if (snaps.some((s) => s.id === `${data.dataset}@${data.name}`)) throw fail('[EEXIST] snapshot already exists');
      addSnap(data.dataset, data.name, 0);
      return snaps[snaps.length - 1];
    },
    'pool.snapshot.delete': (id) => {
      snaps = snaps.filter((s) => s.id !== id);
      return true;
    },
    'pool.snapshot.rollback': (id) => {
      const s = byId(snaps, id, 'Snapshot');
      snaps = snaps.filter((x) => x.dataset !== s.dataset || Number(x.createtxg) <= Number(s.createtxg));
      return null;
    },
    'sharing.smb.query': smbApi.query, 'sharing.smb.create': smbApi.create, 'sharing.smb.update': smbApi.update, 'sharing.smb.delete': smbApi.delete,
    'sharing.nfs.query': nfsApi.query, 'sharing.nfs.create': nfsApi.create, 'sharing.nfs.update': nfsApi.update, 'sharing.nfs.delete': nfsApi.delete,
    'pool.snapshottask.query': () => snapTasks,
    'pool.snapshottask.create': (d) => { const t = { id: Math.max(0, ...snapTasks.map((x) => x.id)) + 1, dataset: d.dataset, naming_schema: d.naming_schema || 'auto-%Y-%m-%d_%H-%M', recursive: !!d.recursive, lifetime_value: d.lifetime_value || 2, lifetime_unit: d.lifetime_unit || 'WEEK', schedule: { minute: '0', hour: '0', dom: '*', month: '*', dow: '*', ...(d.schedule || {}) }, enabled: true, state: { state: 'FINISHED' } }; snapTasks.push(t); return t; },
    'pool.snapshottask.update': (id, data) => Object.assign(byId(snapTasks, id, 'Snapshot task'), data),
    'pool.snapshottask.run': (id) => {
      const t = byId(snapTasks, id, 'Snapshot task');
      addSnap(t.dataset, `auto-${new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-')}`, 0);
      return null;
    },
    'app.upgrade': (name) => { const a = apps.find((x) => x.name === name); if (!a) throw fail('No such app', 404); a.upgrade_available = false; if (a.latest_version) { a.version = a.latest_version; a.human_version = `${String(a.human_version).split('_')[0]}_${a.latest_version}`; } return a; },
    'pool.scrub.update': (id, d) => { const t = scrubs.find((x) => x.id === id); if (!t) throw fail('No such task', 404); Object.assign(t, d, d.schedule ? { schedule: { ...t.schedule, ...d.schedule } } : {}); return t; },
    'pool.scrub.create': (d) => { const p = pools.find((x) => x.id === d.pool); const t = { id: Math.max(0, ...scrubs.map((x) => x.id)) + 1, pool: d.pool, pool_name: p ? p.name : String(d.pool), threshold: d.threshold, description: d.description || '', schedule: { minute: '00', hour: '00', dom: '*', month: '*', dow: '7', ...d.schedule }, enabled: true }; scrubs.push(t); return t; },
    'pool.scrub.delete': (id) => { const i = scrubs.findIndex((x) => x.id === id); if (i >= 0) scrubs.splice(i, 1); return true; },
    'pool.snapshottask.update': (id, d) => { const t = snapTasks.find((x) => x.id === id); if (!t) throw fail('No such task', 404); Object.assign(t, d, d.schedule ? { schedule: { ...t.schedule, ...d.schedule } } : {}); return t; },
    'pool.snapshottask.delete': (id) => { const i = snapTasks.findIndex((x) => x.id === id); if (i >= 0) snapTasks.splice(i, 1); return true; },
    'replication.query': () => repl,
    'replication.create': (d) => { const t = { id: Math.max(0, ...repl.map((x) => x.id)) + 1, name: d.name, source_datasets: d.source_datasets, target_dataset: d.target_dataset, transport: d.transport || 'SSH', enabled: true, state: { state: 'FINISHED', datetime: ms(5) } }; repl.push(t); return t; },
    'replication.update': (id, data) => Object.assign(byId(repl, id, 'Replication'), data),
    'replication.delete': (id) => { const i = repl.findIndex((x) => x.id === id); if (i >= 0) repl.splice(i, 1); return true; },
    'replication.run': (id) => {
      const t = byId(repl, id, 'Replication');
      if (t.transport === 'SSH') {
        addJob('replication.run', { state: 'FAILED', dur: 0, error: 'Connection to offsite-nas timed out' });
        throw fail('Connection to offsite-nas timed out');
      }
      t.state = { state: 'FINISHED', datetime: ms(0) };
      addJob('replication.run');
      return null;
    },
    'cloudsync.query': () => cloud,
    'cloudsync.update': (id, data) => Object.assign(byId(cloud, id, 'Cloud sync'), data),
    'cloudsync.sync': (id) => {
      byId(cloud, id, 'Cloud sync').job = { state: 'RUNNING' };
      addJob('cloudsync.sync', { state: 'RUNNING', percent: 12 });
      return { tandem_job_running: true };
    },
    'vm.query': () => tnVms,
    // what each sample machine is "using" right now
    'tandem.machines': () => ({ ok: true, cpus: 12, items: Object.fromEntries(tnVms.filter((v) => (v.status && v.status.state) === 'RUNNING').map((v, k) => [`vm:${v.id}`, { cpu: wobble(1.5 + k, 1), mem: (v.memory || 2048) * 1024 * 1024 * wobble(0.6, 0.05), ip: [] }])) }),
    'vm.start': (id) => void (byId(tnVms, id, 'VM').status = { state: 'RUNNING' }),
    'vm.stop': (id) => void (byId(tnVms, id, 'VM').status = { state: 'STOPPED' }),
    'vm.restart': (id) => void (byId(tnVms, id, 'VM').status = { state: 'RUNNING' }),
    'vm.update': (id, data) => Object.assign(byId(tnVms, id, 'VM'), data),
    'virt.instance.update': (id, data) => Object.assign(byId(tnVirt, id, 'Instance'), data),
    'virt.instance.query': () => tnVirt,
    'virt.instance.start': (id) => void (byId(tnVirt, id, 'Instance').status = 'RUNNING'),
    'virt.instance.stop': (id) => void (byId(tnVirt, id, 'Instance').status = 'STOPPED'),
    'virt.instance.restart': (id) => void (byId(tnVirt, id, 'Instance').status = 'RUNNING'),
    'iscsi.extent.query': () => [{ id: 1, name: 'vm-disk', path: 'zvol/fast/vm-disk', enabled: true }],
    'filesystem.stat': (path) => {
      const pm = perms[path] || (perms[path] = { user: path.includes('media') ? 'apps' : 'root', group: path.includes('media') ? 'apps' : 'root', mode: path.includes('documents') ? 0o770 : 0o755 });
      return { user: pm.user, group: pm.group, uid: pm.user === 'root' ? 0 : 568, gid: pm.group === 'root' ? 0 : 568, mode: 0o40000 | pm.mode, acl: path === '/mnt/tank/photos' || path === '/mnt/tank/media', type: 'DIRECTORY', is_mountpoint: true };
    },
    'filesystem.getacl': (path) => {
      if (newAcl.has(path)) return { acltype: 'NFS4', trivial: false, uid: 0, gid: 0, acl: [
        { tag: 'owner@', type: 'ALLOW', perms: { BASIC: 'FULL_CONTROL' }, flags: { BASIC: 'INHERIT' }, id: -1, who: null },
        { tag: 'group@', type: 'ALLOW', perms: { BASIC: 'MODIFY' }, flags: { BASIC: 'INHERIT' }, id: -1, who: null },
        { tag: 'GROUP', type: 'ALLOW', perms: { BASIC: 'MODIFY' }, flags: { BASIC: 'INHERIT' }, id: 545, who: 'builtin_users' },
        { tag: 'GROUP', type: 'ALLOW', perms: { BASIC: 'FULL_CONTROL' }, flags: { BASIC: 'INHERIT' }, id: 544, who: 'builtin_administrators' },
      ] };
      if (path === '/mnt/tank/photos') return { acltype: 'NFS4', trivial: false, uid: 0, gid: 0, acl: [
        { tag: 'owner@', type: 'ALLOW', perms: { BASIC: 'FULL_CONTROL' }, flags: { BASIC: 'INHERIT' }, id: -1, who: 'root' },
        { tag: 'group@', type: 'ALLOW', perms: { BASIC: 'MODIFY' }, flags: { BASIC: 'INHERIT' }, id: -1, who: 'root' },
        { tag: 'GROUP', type: 'ALLOW', perms: { BASIC: 'MODIFY' }, flags: { BASIC: 'INHERIT' }, id: 545, who: 'builtin_users' },
        { tag: 'GROUP', type: 'ALLOW', perms: { BASIC: 'READ' }, flags: { FILE_INHERIT: true, DIRECTORY_INHERIT: true, INHERIT_ONLY: true }, id: 3000, who: 'family' },
        { tag: 'USER', type: 'ALLOW', perms: { READ_DATA: true, WRITE_DATA: true, APPEND_DATA: true, EXECUTE: true, DELETE: false, DELETE_CHILD: true, READ_ATTRIBUTES: true, READ_ACL: true, SYNCHRONIZE: true }, flags: { BASIC: 'INHERIT' }, id: 3001, who: 'evan' },
      ] };
      if (path === '/mnt/tank/media') return { acltype: 'POSIX1E', trivial: false, uid: 568, gid: 568, acl: [
        { tag: 'USER_OBJ', perms: { READ: true, WRITE: true, EXECUTE: true }, default: false, id: -1, who: 'apps' },
        { tag: 'USER', perms: { READ: true, WRITE: true, EXECUTE: true }, default: false, id: 3001, who: 'evan' },
        { tag: 'GROUP_OBJ', perms: { READ: true, WRITE: false, EXECUTE: true }, default: false, id: -1, who: 'apps' },
        { tag: 'MASK', perms: { READ: true, WRITE: true, EXECUTE: true }, default: false, id: -1, who: null },
        { tag: 'OTHER', perms: { READ: false, WRITE: false, EXECUTE: false }, default: false, id: -1, who: null },
        { tag: 'USER_OBJ', perms: { READ: true, WRITE: true, EXECUTE: true }, default: true, id: -1, who: 'apps' },
        { tag: 'GROUP_OBJ', perms: { READ: true, WRITE: false, EXECUTE: true }, default: true, id: -1, who: 'apps' },
        { tag: 'OTHER', perms: { READ: false, WRITE: false, EXECUTE: false }, default: true, id: -1, who: null },
      ] };
      return { acltype: path === '/mnt/tank/backups' ? 'NFS4' : 'POSIX1E', trivial: true, acl: [] };
    },
    'filesystem.setperm': (data) => { const pm = perms[data.path] || (perms[data.path] = {}); Object.assign(pm, { user: data.user || (data.uid === 568 ? 'apps' : data.uid === 0 ? 'root' : null) || pm.user || 'root', group: data.group || (data.gid === 568 ? 'apps' : data.gid === 0 ? 'root' : null) || pm.group || 'root', mode: data.mode ? parseInt(data.mode, 8) : pm.mode }); return null; },
    'filesystem.setacl': () => null,
    'user.query': () => [{ username: 'root', builtin: true }, { username: 'apps', builtin: true }, { username: 'daemon', builtin: true }, { username: 'evan', builtin: false }, { username: 'kristina', builtin: false }],
    'group.query': () => [{ group: 'root', builtin: true }, { group: 'apps', builtin: true }, { group: 'builtin_users', builtin: true }, { group: 'builtin_administrators', builtin: true }, { group: 'daemon', builtin: true }, { group: 'family', builtin: false }, { group: 'evan', builtin: false }],
    'filesystem.chown': (data) => { const pm = perms[data.path] || (perms[data.path] = { mode: 0o770 }); Object.assign(pm, { user: data.user || pm.user, group: data.group || pm.group }); return null; },
    'pool.attachments': (id) => (id === 1 ? [{ type: 'SMB Share', service: 'cifs', attachments: ['media', 'photos', 'documents'] }, { type: 'NFS Share', service: 'nfs', attachments: ['/mnt/tank/backups/proxmox'] }, { type: 'Snapshot Task', service: null, attachments: ['tank/photos', 'tank/documents'] }] : [{ type: 'Apps', service: 'docker', attachments: ['plex', 'tailscale'] }]),
    'pool.expand': (id) => { byId(pools, id, 'Pool'); addJob('pool.expand'); return null; },
    'pool.export': (id) => { const pl = byId(pools, id, 'Pool'); pools.splice(pools.indexOf(pl), 1); datasets = datasets.filter((d) => d.pool !== pl.name); addJob('pool.export'); return null; },
    'cronjob.query': () => crons,
    'cronjob.create': (data) => { const j = { id: seq++, stdout: true, stderr: true, enabled: true, ...data }; crons.push(j); return j; },
    'cronjob.update': (id, data) => Object.assign(byId(crons, id, 'Cron job'), data),
    'cronjob.delete': (id) => { crons.splice(crons.indexOf(byId(crons, id, 'Cron job')), 1); return true; },
    'cronjob.run': (id) => { byId(crons, id, 'Cron job'); addJob('cronjob.run'); return null; },
    'network.configuration.config': () => ({ ...netCfg, state: { ipv4gateway: netCfg.ipv4gateway, nameserver1: netCfg.nameserver1, nameserver2: netCfg.nameserver2, nameserver3: netCfg.nameserver3 } }),
    'network.configuration.update': (data) => Object.assign(netCfg, data),
    'staticroute.query': () => [{ id: 1, destination: '10.8.0.0/24', gateway: '192.168.1.2', description: 'VPN clients' }],
    'service.query': () => svc,
    'service.control': (verb, name) => {
      const s = svc.find((x) => x.service === name);
      if (!s) throw fail(`Service ${name} not found`);
      s.state = verb === 'STOP' ? 'STOPPED' : 'RUNNING';
      return true;
    },
    'service.update': (id, data) => {
      Object.assign(byId(svc, id, 'Service'), data);
      return Number(id);
    },
    'alert.list': () => alerts,
    'alert.dismiss': (uuid) => void (alerts.find((a) => a.uuid === uuid).dismissed = true),
    'alert.restore': (uuid) => void (alerts.find((a) => a.uuid === uuid).dismissed = false),
    'app.query': () => apps,
    'app.start': (name) => {
      apps.find((a) => a.name === name).state = 'RUNNING';
      for (const c of dk) if (c.project === `ix-${name}`) { c.State = 'running'; c.started = now(); }
    },
    'app.stop': (name) => {
      apps.find((a) => a.name === name).state = 'STOPPED';
      for (const c of dk) if (c.project === `ix-${name}`) { c.State = 'exited'; c.exit = 0; c.started = now(); }
    },
    'update.status': () => ({ code: 'NORMAL', error: null, status: { current_version: { train: 'TrueNAS-SCALE-Goldeye', profile: 'GENERAL', matches_profile: true }, new_version: { version: '27.0.0', manifest: {}, release_notes: 'TrueNAS 27.0.0\n\nHighlights\n- Containers are now managed with a new, faster engine.\n- NVMe-oF sharing is easier to set up.\n- Faster pool expansion.\n\nBefore you upgrade\n- The old REST API is removed. Tools that use it must be updated.\n- Take a look at the full notes for hardware and app changes.', release_notes_url: 'https://www.truenas.com/docs/scale/27/gettingstarted/versionnotes/' } }, update_download_progress: null }),
    'update.run': () => {
      const j = addJob('update.run', { state: 'RUNNING', percent: 4 });
      j.progress.description = 'Downloading update';
      const steps = [[18, 'Downloading update'], [41, 'Downloading update'], [63, 'Verifying'], [82, 'Installing'], [96, 'Installing']];
      steps.forEach(([pc, d], k) => setTimeout(() => { j.progress = { percent: pc, description: d }; }, (k + 1) * 4000));
      setTimeout(() => { j.state = 'SUCCESS'; j.time_finished = ms(0); T['update.status'] = () => ({ code: 'NORMAL', error: null, status: { current_version: { train: 'TrueNAS-27', profile: 'GENERAL', matches_profile: true }, new_version: null }, update_download_progress: null }); }, 26000);
      return { tandem_job_running: true };
    },
    'core.get_jobs': (filters, options = {}) => jobs.slice(0, options.limit || 50),
    'system.reboot': () => ({ tandem_job_running: true }),
    'system.shutdown': () => ({ tandem_job_running: true }),
  };

  /* ---------------- Docker ---------------- */
  const dk = [];
  const dkAdd = (project, name, image, state, { ports = [], cpu = 1, mem = 200, health = '', exit = 0, ago = 6 * 86400 } = {}) => {
    const id = ((dk.length + 161).toString(16) + 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90').slice(0, 64);
    dk.push({ Id: id, name, project, Image: image, State: state, health, exit, started: now() - ago, Created: now() - ago - 40, ports, cpuBase: cpu, memMb: mem });
  };
  dkAdd('media', 'radarr', 'lscr.io/linuxserver/radarr:latest', 'running', { ports: [7878], cpu: 1.2, mem: 310 });
  dkAdd('media', 'sonarr', 'lscr.io/linuxserver/sonarr:latest', 'running', { ports: [8989], cpu: 0.9, mem: 290 });
  dkAdd('media', 'prowlarr', 'lscr.io/linuxserver/prowlarr:latest', 'running', { ports: [9696], cpu: 0.3, mem: 180 });
  dkAdd('media', 'qbittorrent', 'ghcr.io/hotio/qbittorrent:latest', 'running', { ports: [8080], cpu: 6.5, mem: 720, health: 'healthy' });
  dkAdd('media', 'jellyseerr', 'fallenbagel/jellyseerr:latest', 'exited', { ports: [5055], exit: 1, ago: 5 * 3600 });
  dkAdd('immich', 'immich-server', 'ghcr.io/immich-app/immich-server:release', 'running', { ports: [2283], cpu: 4.1, mem: 980, health: 'healthy' });
  dkAdd('immich', 'immich-machine-learning', 'ghcr.io/immich-app/immich-machine-learning:release', 'running', { cpu: 11.8, mem: 2300, health: 'healthy' });
  dkAdd('immich', 'immich-postgres', 'ghcr.io/immich-app/postgres:14-vectorchord0.4.3', 'running', { cpu: 1.6, mem: 640, health: 'healthy' });
  dkAdd('immich', 'immich-redis', 'valkey/valkey:8', 'running', { cpu: 0.2, mem: 28, health: 'healthy' });
  dkAdd('nextcloud', 'nextcloud', 'nextcloud:31', 'running', { ports: [8443], cpu: 2.2, mem: 510 });
  dkAdd('nextcloud', 'nextcloud-db', 'mariadb:11', 'running', { cpu: 0.8, mem: 420, health: 'unhealthy' });
  dkAdd('dockge', 'dockge', 'louislam/dockge:1', 'running', { ports: [5001], cpu: 0.4, mem: 150, health: 'healthy' });
  dkAdd('ix-plex', 'ix-plex-plex-1', 'plexinc/pms-docker:1.41.2', 'running', { ports: [32400], cpu: 3.4, mem: 860, health: 'healthy' });
  dkAdd('ix-tailscale', 'ix-tailscale-tailscale-1', 'tailscale/tailscale:v1.80.3', 'running', { cpu: 0.3, mem: 64 });
  dkAdd('', 'watchtower', 'nickfedor/watchtower:latest', 'running', { cpu: 0.1, mem: 22 });
  dkAdd('', 'speedtest-once', 'openspeedtest/latest', 'exited', { exit: 0, ago: 3 * 86400 });
  const dkFind = (id) => {
    const c = dk.find((x) => x.Id === id || x.Id.startsWith(id) || x.name === id);
    if (!c) throw fail(`No such container: ${id}`, 404);
    return c;
  };
  const dkStatus = (c) => (c.State === 'running' ? `Up ${Math.max(1, Math.round((now() - c.started) / 3600))} hours${c.health ? ` (${c.health})` : ''}` : `Exited (${c.exit}) ${Math.max(1, Math.round((now() - c.started) / 3600))} hours ago`);
  const dockerOps = {
    info: () => ({ name: 'truenas', version: '28.3.1', containers: dk.length, running: dk.filter((c) => c.State === 'running').length, images: 31, cpus: 12, memory: 64 * GB, os: 'TrueNAS' }),
    list: () => dk.map((c) => ({
      Id: c.Id, Names: ['/' + c.name], Image: c.Image, State: c.State, Status: dkStatus(c), Created: c.Created,
      Ports: c.ports.map((p) => ({ IP: '0.0.0.0', PrivatePort: p, PublicPort: p, Type: 'tcp' })),
      Labels: c.project ? { 'com.docker.compose.project': c.project, 'com.docker.compose.service': c.name, 'com.docker.compose.project.working_dir': `/mnt/tank/stacks/${c.project}` } : {},
    })),
    stats: () => {
      const out = {};
      const t = now();
      for (const c of dk.filter((x) => x.State === 'running')) {
        const hist = [];
        for (let i = 39; i >= 0; i--) hist.push({ t: (t - i * 8) * 1000, cpu: wave(t - i * 8, c.cpuBase, c.cpuBase * 0.7, 45, c.memMb), mem: c.memMb * 1024 * 1024 * (1 + wave(t - i * 8, 0, 0.04, 120, c.memMb)) });
        const last = hist[hist.length - 1];
        out[c.Id] = { cpu: last.cpu, cpus: 12, mem: last.mem, limit: 64 * GB, rx: wave(t, 4e4, 4e4, 30, c.memMb), tx: wave(t, 2e4, 2e4, 20, c.memMb), hist };
      }
      return out;
    },
    inspect: ({ id }) => {
      const c = dkFind(id);
      return {
        Id: c.Id, Name: '/' + c.name, Created: new Date(c.Created * 1000).toISOString(), RestartCount: c.health === 'unhealthy' ? 3 : 0,
        State: { Status: c.State, Running: c.State === 'running', ExitCode: c.exit, StartedAt: new Date(c.started * 1000).toISOString(), Health: c.health ? { Status: c.health } : undefined },
        Config: { Image: c.Image, Env: ['TZ', 'PUID', 'PGID', 'DB_PASSWORD'], Labels: c.project ? { 'com.docker.compose.project': c.project, 'com.docker.compose.project.working_dir': `/mnt/tank/stacks/${c.project}`, 'com.docker.compose.project.config_files': `/mnt/tank/stacks/${c.project}/compose.yaml` } : {} },
        HostConfig: { RestartPolicy: { Name: c.name === 'speedtest-once' ? 'no' : 'unless-stopped' }, NetworkMode: c.project ? `${c.project}_default` : 'bridge' },
        Mounts: [{ Type: 'bind', Source: `/mnt/tank/configs/${c.name}`, Destination: '/config', RW: true }],
        NetworkSettings: { Networks: { [c.project ? `${c.project}_default` : 'bridge']: { IPAddress: c.State === 'running' ? `172.18.0.${2 + dk.indexOf(c)}` : '' } } },
      };
    },
    logs: ({ id }) => {
      const c = dkFind(id);
      const t = new Date().toISOString().slice(0, 19);
      if (c.name === 'jellyseerr') return `${t} [info]: Starting Overseerr version 2.5.1\n${t} [error]: Failed to connect to database: SQLITE_CANTOPEN: unable to open database file\n${t} [error]: Exiting.\n`.replace(/\\n/g, '\n');
      return Array.from({ length: 24 }, (_, i) => `${t} [info] ${c.name}: ${['request handled in 12ms', 'health check ok', 'scheduled task finished', 'cache refreshed'][i % 4]}`).join('\n') + '\n';
    },
    start: ({ id }) => {
      const c = dkFind(id);
      if (c.name === 'jellyseerr') { c.started = now(); throw fail('container exited immediately with code 1; check its logs', 500); }
      c.State = 'running'; c.started = now(); c.cpuBase = c.cpuBase || 0.5; c.memMb = c.memMb || 120;
      return null;
    },
    stop: ({ id }) => { const c = dkFind(id); c.State = 'exited'; c.exit = 0; c.started = now(); return null; },
    restart: ({ id }) => { const c = dkFind(id); c.State = 'running'; c.started = now(); return null; },
    remove: ({ id }) => {
      const c = dkFind(id);
      if (c.State === 'running') throw fail('cannot remove a running container; stop it first', 409);
      dk.splice(dk.indexOf(c), 1);
      return null;
    },
  };

  const delay = (v) => new Promise((r) => setTimeout(() => r(v), 60 + Math.random() * 120));
  return {
    pbs: makeMockPbs({ second }),
    pve: { request: async (method, path, body) => delay(pveRequest(method, path, body)) },
    docker: { readOps: new Set(['info', 'list', 'stats', 'inspect', 'logs']), ops: Object.fromEntries(Object.entries(dockerOps).map(([k, f]) => [k, async (a) => delay(f(a || {}))])) },
    tn: {
      call: async (method, params = []) => {
        if (!T[method]) throw fail(`demo: ${method} is not simulated`, 501);
        // The second sample NAS has its own name, address and pool names (vault and ssd,
        // where the first has tank and fast). Names are swapped on the way in and out.
        if (second) params = JSON.parse(JSON.stringify(params).replace(/\bvault\b/g, 'tank').replace(/\bssd\b/g, 'fast'));
        let out = T[method](...params);
        if (second && out && typeof out === 'object') out = JSON.parse(JSON.stringify(out).replaceAll('192.168.1.20', NAS_IP).replaceAll('"truenas"', '"truenas-backup"').replace(/\btank\b/g, 'vault').replace(/\bfast\b/g, 'ssd'));
        return delay(out === undefined ? null : out);
      },
    },
  };
}
