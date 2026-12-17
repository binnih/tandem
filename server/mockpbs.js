// Sample Proxmox Backup Server for the demo: one datastore that is doing fine, with one
// verify failure and one aborted clean-up, so the page has something to point at.
const GB = 1024 ** 3;
const now = () => Math.floor(Date.now() / 1000);

// second: the demo's other backup server, an off-site copy with fewer machines and no problems.
export function makeMockPbs({ second = false } = {}) {
  const store = second ? 'offsite' : 'backups';
  const guests = [['vm', '100', 'home-assistant'], ['vm', '101', 'windows-11'], ['vm', '102', 'docker-host'], ['ct', '110', 'pihole'], ['ct', '111', 'nginx-proxy'], ['ct', '112', 'jellyfin'], ['ct', '113', 'paperless'], ['ct', '114', 'old-wiki']];
  if (second) guests.splice(3);
  const snaps = [];
  guests.forEach(([type, id, name], g) => {
    for (let d = 6; d >= 0; d--) {
      const t = now() - d * 86400 - 3600 * 5 - g * 300;
      const state = d === 0 ? null : !second && id === '113' && d === 2 ? 'failed' : 'ok';
      snaps.push({ 'backup-type': type, 'backup-id': id, 'backup-time': t, comment: name, owner: 'pve@pbs', protected: id === '100' && d === 6, size: (type === 'vm' ? 32 : 6) * GB * (1 + g / 10), ...(state ? { verification: { state, upid: 'UPID:pbs:demo' } } : {}) });
    }
  });
  // a machine deleted from Proxmox a month ago whose backups were left behind
  if (!second) {
    for (let d = 6; d >= 0; d--) snaps.push({ 'backup-type': 'vm', 'backup-id': '105', 'backup-time': now() - (34 + d) * 86400 - 3600 * 5, comment: 'nextcloud-trial', owner: 'pve@pbs', size: 24 * GB, verification: { state: 'ok', upid: 'UPID:pbs:demo' } });
  }
  const upid = (type, id) => `UPID:pbs:0000:0000:0000:${now().toString(16)}:${type}:${id}:root@pam:`;
  const gc = { 'disk-bytes': 410 * GB, 'index-data-bytes': 3900 * GB, 'disk-chunks': 181000, 'index-file-count': 168, 'pending-bytes': 7.4 * GB, 'pending-chunks': 4100, 'removed-bytes': 12.6 * GB, 'removed-chunks': 6900, 'removed-bad': 0, 'still-bad': 0, schedule: 'daily', store, duration: 240, 'last-run-endtime': now() - 3600 * 9, 'last-run-state': 'OK', 'next-run': now() + 3600 * 15, upid: upid('garbage_collection', store) };
  const usage = { store, total: 2000 * GB, used: 428 * GB, avail: 1572 * GB, 'backend-type': 'filesystem', 'estimated-full-date': now() + 86400 * 610, history: Array.from({ length: 1440 }, (_, k) => 0.19 + k * 0.000017 + (k % 48 === 0 ? 0.0006 : 0)), 'history-delta': 1800, 'history-start': now() - 1439 * 1800, 'gc-status': gc };
  const tasks = [
    { upid: upid('verificationjob', `${store}:v-weekly`), worker_type: 'verificationjob', worker_id: `${store}:v-weekly`, user: 'root@pam', starttime: now() - 3600 * 30, endtime: now() - 3600 * 29, status: second ? 'OK' : 'verification failed - please check the log for details', node: 'localhost' },
    { upid: upid('backup', 'backups:ct-113'), worker_type: 'backup', worker_id: 'backups:ct/113', user: 'pve@pbs', starttime: now() - 3600 * 5, endtime: now() - 3600 * 5 + 90, status: 'OK', node: 'localhost' },
    { upid: upid('prunejob', store), worker_type: 'prunejob', worker_id: store, user: 'root@pam', starttime: now() - 3600 * 9, endtime: now() - 3600 * 9 + 20, status: 'OK', node: 'localhost' },
    { upid: upid('garbage_collection', store), worker_type: 'garbage_collection', worker_id: store, user: 'root@pam', starttime: now() - 3600 * 9, endtime: now() - 3600 * 9 + 240, status: 'OK', node: 'localhost' },
  ];
  const routes = {
    '/version': () => ({ version: '4.2', release: '15', repoid: 'demo' }),
    '/nodes/localhost/certificates/info': () => [{ filename: 'proxy.pem', fingerprint: second ? '22:aa:00' : '11:bb:00' }],
    '/admin/datastore': () => [{ store, comment: 'On the backup NAS', 'backend-type': 'filesystem', 'mount-status': 'nonremovable' }],
    '/status/datastore-usage': () => [usage],
    [`/admin/datastore/${store}/status`]: () => ({ total: usage.total, used: usage.used, avail: usage.avail, 'backend-type': 'filesystem' }),
    [`/admin/datastore/${store}/gc`]: () => gc,
    [`/config/datastore/${store}`]: () => ({ name: store, path: '/mnt/datastore/backups', 'gc-schedule': 'daily', comment: 'On the backup NAS' }),
    [`/admin/datastore/${store}/snapshots`]: () => snaps,
    [`/admin/datastore/${store}/groups`]: () => guests.map(([type, id]) => ({ 'backup-type': type, 'backup-id': id, 'backup-count': 7, 'last-backup': now() - 3600 * 5, owner: 'pve@pbs' })),
    '/admin/verify': () => [{ id: 'v-weekly', store, schedule: 'sat 05:00', 'ignore-verified': true, 'outdated-after': 30, 'last-run-endtime': now() - 3600 * 29, 'last-run-state': second ? 'OK' : 'verification failed - please check the log for details', 'next-run': now() + 86400 * 5 }],
    '/admin/prune': () => [{ id: 'daily-prune', store, schedule: 'daily', 'keep-daily': 7, 'keep-weekly': 4, 'keep-monthly': 6, 'last-run-endtime': now() - 3600 * 9, 'last-run-state': 'OK', 'next-run': now() + 3600 * 15 }],
    '/admin/sync': () => [],
    '/admin/gc': () => [gc],
    '/nodes/localhost/status': () => ({ cpu: 0.03, uptime: 86400 * 41, memory: { total: 8 * GB, used: 1.4 * GB, free: 6.6 * GB }, root: { total: 32 * GB, used: 5 * GB, avail: 27 * GB }, kversion: 'Linux 6.17.2-1-pve', cpuinfo: { cpus: 4, model: 'Intel(R) N100' } }),
    '/nodes/localhost/apt/update': () => [{ Package: 'proxmox-backup-server', Version: '4.2.1-1', OldVersion: '4.2.0-1' }, { Package: 'libssl3t64', Version: '3.5.5', OldVersion: '3.5.4' }],
    '/nodes/localhost/tasks': (q) => (q && Number(q.running) ? [] : q && Number(q.errors) ? tasks.filter((t) => t.status !== 'OK') : tasks),
  };
  const verifyJobs = routes['/admin/verify']();
  const pruneJobs = routes['/admin/prune']();
  routes['/admin/verify'] = () => verifyJobs;
  routes['/admin/prune'] = () => pruneJobs;
  routes['/config/verify'] = () => verifyJobs;
  routes['/config/prune'] = () => pruneJobs;
  routes['/access/permissions'] = () => ({ '/': { 'Datastore.Audit': true, 'Datastore.Modify': true, 'Datastore.Verify': true, 'Datastore.Prune': true }, '/datastore': { 'Datastore.Audit': true, 'Datastore.Modify': true, 'Datastore.Verify': true, 'Datastore.Prune': true } });
  // the host's disks: a boot SSD and four data disks, one of them wearing
  // the off-site one runs as a container on a TrueNAS: TrueNAS's kernel, processor and (no limit) memory
  routes['/nodes/localhost/status'] = second
    ? () => ({ cpu: 0.11 + Math.random() * 0.04, uptime: 86400 * 19, loadavg: [1.1, 1.3, 1.2], memory: { total: 64 * GB, used: 0.18 * GB, free: 63.8 * GB }, root: { total: 630 * GB, used: 4.6 * GB, avail: 625 * GB }, swap: { total: 0, used: 0, free: 0 }, kversion: 'Linux 6.18.67-production+truenas', 'current-kernel': { release: '6.18.67-production+truenas' }, cpuinfo: { cpus: 12, model: 'Intel(R) Xeon(R) E-2236 CPU @ 3.40GHz', sockets: 1 } })
    : () => ({ cpu: 0.03 + Math.random() * 0.02, uptime: 86400 * 41, loadavg: [0.12, 0.18, 0.15], memory: { total: 8 * GB, used: 1.4 * GB, free: 6.6 * GB }, root: { total: 32 * GB, used: 5 * GB, avail: 27 * GB }, kversion: 'Linux 6.17.2-1-pve', 'current-kernel': { release: '6.17.2-1-pve' }, cpuinfo: { cpus: 4, model: 'Intel(R) N100' } });
  routes['/nodes/localhost/rrd'] = () => Array.from({ length: 70 }, (_, k) => ({ time: now() - (69 - k) * 60, cpu: 0.02 + 0.03 * Math.abs(Math.sin(k / 7)), memused: 1.3 * GB + 0.2 * GB * Math.abs(Math.sin(k / 11)), memtotal: 8 * GB, netin: 20000 + 900000 * (k % 23 === 0 ? 1 : 0.02), netout: 8000 + 15000 * Math.abs(Math.sin(k / 5)) }));
  routes['/nodes/localhost/services'] = () => [
    ['proxmox-backup', 'Proxmox Backup API Server'], ['proxmox-backup-proxy', 'Proxmox Backup API Proxy Server'], ['chrony', 'chrony, an NTP client/server'], ['cron', 'Regular background program processing daemon'], ['postfix', 'Postfix Mail Transport Agent'], ['sshd', 'OpenBSD Secure Shell server'], ['syslog', 'System Logging Service'], ['systemd-journald', 'Journal Service'],
  ].map(([service, desc]) => ({ service, name: service, desc, state: 'running', 'unit-state': 'enabled' }));
  routes['/nodes/localhost/disks/list'] = () => [
    { name: 'sda', devpath: '/dev/sda', 'disk-type': 'ssd', model: 'Samsung SSD 870 EVO 250GB', serial: second ? 'S6PENL0T112233' : 'S6PENL0R998877', size: 250059350016, status: 'passed', wearout: 96, used: 'partitions', rpm: null, gpt: true },
    ...['sdb', 'sdc', 'sdd', 'sde'].map((n, k) => ({ name: n, devpath: `/dev/${n}`, 'disk-type': 'hdd', model: 'WDC WUH721414ALE6L4', serial: `${second ? '9JG' : '8HK'}${k}XQ2V`, size: 14000519643136, status: 'passed', wearout: null, used: 'zfs', rpm: 7200, gpt: true })),
  ];
  routes['/nodes/localhost/disks/smart'] = (q) => {
    const disk = String((q && q.disk) || '');
    if (disk === 'sda') return { status: 'passed', wearout: 96, attributes: [
      { id: '9', name: 'Power_On_Hours', value: '99', normalized: 99, worst: 99, threshold: 0, raw: second ? '15220' : '8410', flags: '-O--CK', fail: '-' },
      { id: '5', name: 'Reallocated_Sector_Ct', value: '100', normalized: 100, worst: 100, threshold: 10, raw: '0', flags: 'PO--CK', fail: '-' },
      { id: '177', name: 'Wear_Leveling_Count', value: '96', normalized: 96, worst: 96, threshold: 0, raw: '41', flags: 'PO--C-', fail: '-' },
      { id: '194', name: 'Temperature_Celsius', value: '67', normalized: 67, worst: 52, threshold: 0, raw: '33', flags: '-O---K', fail: '-' },
    ] };
    const wearing = !second && disk === 'sdd';
    return { status: 'passed', attributes: [
      { id: '5', name: 'Reallocated_Sector_Ct', value: '100', normalized: 100, worst: 100, threshold: 5, raw: wearing ? '16' : '0', flags: 'PO--CK', fail: '-' },
      { id: '9', name: 'Power_On_Hours', value: '96', normalized: 96, worst: 96, threshold: 0, raw: second ? '31877' : '26554', flags: '-O--C-', fail: '-' },
      { id: '194', name: 'Temperature_Celsius', value: '55', normalized: 55, worst: 41, threshold: 0, raw: '38', flags: '-O----', fail: '-' },
      { id: '197', name: 'Current_Pending_Sector', value: '100', normalized: 100, worst: 100, threshold: 0, raw: '0', flags: '-O--C-', fail: '-' },
      { id: '198', name: 'Offline_Uncorrectable', value: '100', normalized: 100, worst: 100, threshold: 0, raw: '0', flags: '-O--CK', fail: '-' },
    ] };
  };
  routes['/nodes/localhost/time'] = () => ({ timezone: 'America/New_York', time: now(), localtime: now() - 18000 });
  const ran = (type, id, status = 'OK') => {
    const t = { upid: upid(type, id + ':' + Math.random().toString(16).slice(2, 8)), worker_type: type, worker_id: id, user: 'root@pam!tandem', starttime: now(), endtime: now() + 4, status, node: 'localhost' };
    tasks.unshift(t);
    return t.upid;
  };
  const apply = (job, body) => {
    for (const k of [].concat((body && body.delete) || [])) delete job[k];
    for (const [k, v] of Object.entries(body || {})) if (k !== 'delete' && k !== 'id') job[k] = v;
    job['next-run'] = now() + 3600 * 12;
  };
  const write = (method, path, body) => {
    let m;
    if ((m = /^\/admin\/(verify|prune|sync)\/([^/]+)\/run$/.exec(path))) {
      const job = (m[1] === 'verify' ? verifyJobs : pruneJobs).find((j) => j.id === decodeURIComponent(m[2]));
      if (job) { job['last-run-state'] = 'OK'; job['last-run-endtime'] = now(); }
      if (m[1] === 'verify') snaps.forEach((s) => { if (!s.verification) s.verification = { state: 'ok', upid: 'UPID:pbs:demo' }; });
      return ran(m[1] === 'verify' ? 'verificationjob' : 'prunejob', `${store}:${decodeURIComponent(m[2])}`);
    }
    if (/^\/admin\/datastore\/[^/]+\/gc$/.test(path)) { gc['last-run-state'] = 'OK'; gc['last-run-endtime'] = now(); gc['pending-bytes'] = 0; return ran('garbage_collection', store); }
    if (/^\/admin\/datastore\/[^/]+\/verify$/.test(path)) {
      const hit = snaps.find((s) => s['backup-type'] === body['backup-type'] && s['backup-id'] === String(body['backup-id']) && s['backup-time'] === Number(body['backup-time']));
      if (hit) hit.verification = { state: 'ok', upid: 'UPID:pbs:demo' };
      return ran('verify_snapshot', `${store}:${body['backup-type']}/${body['backup-id']}`);
    }
    if (/^\/admin\/datastore\/[^/]+\/groups$/.test(path) && method === 'DELETE') {
      for (let i = snaps.length - 1; i >= 0; i--) if (snaps[i]['backup-type'] === body['backup-type'] && snaps[i]['backup-id'] === String(body['backup-id'])) snaps.splice(i, 1);
      return null;
    }
    if ((m = /^\/admin\/datastore\/[^/]+\/(protected|notes)$/.exec(path))) {
      const hit = snaps.find((s) => s['backup-type'] === body['backup-type'] && s['backup-id'] === String(body['backup-id']) && s['backup-time'] === Number(body['backup-time']));
      if (hit) { if (m[1] === 'protected') hit.protected = !!body.protected; else hit.comment = body.notes; }
      return null;
    }
    if ((m = /^\/config\/(verify|prune)$/.exec(path)) && method === 'POST') { const job = { id: body.id, store: body.store }; apply(job, body); (m[1] === 'verify' ? verifyJobs : pruneJobs).push(job); return null; }
    if ((m = /^\/config\/(verify|prune)\/([^/]+)$/.exec(path))) {
      const list = m[1] === 'verify' ? verifyJobs : pruneJobs;
      const i = list.findIndex((j) => j.id === decodeURIComponent(m[2]));
      if (i < 0) throw Object.assign(new Error('demo: no such job'), { status: 404 });
      if (method === 'DELETE') list.splice(i, 1); else apply(list[i], body);
      return null;
    }
    if (/^\/config\/datastore\/[^/]+$/.test(path)) { if (body && body['gc-schedule']) gc.schedule = body['gc-schedule']; if (body && [].concat(body.delete || []).includes('gc-schedule')) delete gc.schedule; return null; }
    if (path === '/nodes/localhost/apt/update' && method === 'POST') return ran('aptupdate', '');
    if (/^\/nodes\/localhost\/services\/[^/]+\/restart$/.test(path)) return ran('srvrestart', path.split('/')[4]);
    throw Object.assign(new Error(`demo: ${method} ${path} is not simulated`), { status: 501 });
  };
  return {
    request: async (method, path, query) => {
      if (method !== 'GET') return write(method, path, query || {});
      let m;
      if ((m = /^\/nodes\/localhost\/tasks\/(.+)\/(status|log)$/.exec(path))) {
        const t = tasks.find((x) => x.upid === decodeURIComponent(m[1])) || tasks[0];
        return m[2] === 'status' ? { status: 'stopped', exitstatus: t.status, type: t.worker_type, upid: t.upid, starttime: t.starttime, endtime: t.endtime } : [{ n: 1, t: `${new Date(t.starttime * 1000).toISOString()}: starting ${t.worker_type}` }, { n: 2, t: 'this is the demo, so there is no real log behind this run' }, { n: 3, t: `TASK ${t.status}` }];
      }
      if (!routes[path]) throw Object.assign(new Error(`demo: ${method} ${path} is not simulated`), { status: 501 });
      return routes[path](query);
    },
  };
}
