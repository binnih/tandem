import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { makeProxmox } from './proxmox.js';
import { makeTrueNAS } from './truenas.js';
import { makeDocker } from './docker.js';
import { newKeyPair, sshExec } from './ssh.js';

// The servers Tandem manages. They are added in the web interface and kept in
// one file in the data folder (DATA_DIR, /data in the container), readable only
// by Tandem. API keys never leave the server: the browser is only ever told a
// server's id, name, kind and address.
//
// kind 'pve' = a Proxmox VE host or cluster · kind 'tn' = a TrueNAS · kind 'pbs' = a Proxmox Backup Server

const clean = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);

function validate(input, old) {
  const kind = old ? old.kind : ['pve', 'tn', 'pbs'].includes(input.kind) ? input.kind : null;
  if (!kind) throw new Error('Choose Proxmox, TrueNAS or Proxmox Backup Server.');
  let url = clean(input.url != null ? input.url : old && old.url, 300).replace(/\/+$/, '');
  if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('That address is not valid. It should look like https://192.168.1.10' + (kind === 'pve' ? ':8006' : kind === 'pbs' ? ':8007' : ''));
  }
  if (kind === 'tn' && u.protocol !== 'https:') throw new Error('The TrueNAS address must start with https:// (TrueNAS revokes any API key it sees used over plain http).');
  if (kind === 'pve' && !u.port && u.protocol === 'https:') url = `${u.protocol}//${u.hostname}:8006`;
  else if (kind === 'pbs' && !u.port && u.protocol === 'https:') url = `${u.protocol}//${u.hostname}:8007`;
  else url = `${u.protocol}//${u.host}`;
  const s = { kind, url, name: clean(input.name != null ? input.name : old && old.name, 60) || new URL(url).hostname, verifyTls: input.verifyTls != null ? !!input.verifyTls : !!(old && old.verifyTls) };
  if (kind === 'pve') {
    s.token = clean(input.token, 300) || (old && old.token) || '';
    if (old && old.ssh) s.ssh = old.ssh;
    if (old && old.peers && old.url === url) s.peers = old.peers; // the cluster's other nodes, for when this address is down
    if (!/^[^@\s]+@[^!\s]+![^=\s]+=\S+$/.test(s.token)) throw new Error('The Proxmox API token should look like root@pam!tandem=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx (user, an exclamation mark, the token name, an equals sign, then the secret).');
  } else if (kind === 'pbs') {
    if (old && old.ssh) s.ssh = old.ssh;
    // PBS writes its tokens as user@realm!name:secret; people also paste the Proxmox VE form with "=".
    s.token = (clean(input.token, 300) || (old && old.token) || '').replace(/^([^@\s]+@[^!\s]+![^=:\s]+)=/, '$1:');
    if (!/^[^@\s]+@[^!\s]+![^:\s]+:\S+$/.test(s.token)) throw new Error('The backup server API token should look like root@pam!tandem:xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx (user, an exclamation mark, the token name, a colon, then the secret).');
  } else {
    s.apiKey = clean(input.apiKey, 300) || (old && old.apiKey) || '';
    if (!s.apiKey) throw new Error('Paste the TrueNAS API key.');
    s.username = clean(input.username != null ? input.username : old && old.username, 80);
    s.docker = input.docker != null ? !!input.docker : !!(old && old.docker);
    s.configCopies = input.configCopies != null ? !!input.configCopies : !!(old && old.configCopies);
  }
  return s;
}

function build(s) {
  if (s.kind === 'pbs') return makeProxmox({ url: s.url, auth: 'PBSAPIToken=' + s.token, verifyTls: s.verifyTls, product: 'The backup server' });
  return s.kind === 'pve' ? makeProxmox({ url: s.url, token: s.token, verifyTls: s.verifyTls, peers: s.peers }) : makeTrueNAS({ url: s.url, apiKey: s.apiKey, username: s.username, verifyTls: s.verifyTls });
}

// Connect once and ask the server who it is. Throws a readable reason on failure.
async function probe(s) {
  const c = build(s);
  try {
    if (s.kind === 'pve') {
      const v = await c.request('GET', '/version');
      const nodes = await c.request('GET', '/nodes').catch(() => []);
      // every node of a cluster answers for the whole cluster, so one entry is enough
      const cl = (await c.request('GET', '/cluster/status').catch(() => [])).find((x) => x.type === 'cluster');
      return { version: v && v.version, cluster: cl ? { id: cl['cluster-id'] || cl.name, name: cl.name } : null, detail: cl ? `Cluster ${cl.name}, ${nodes.length} node${nodes.length === 1 ? '' : 's'}` : nodes.length > 1 ? `Cluster of ${nodes.length} nodes` : nodes[0] ? `Node ${nodes[0].node}` : '' };
    }
    if (s.kind === 'pbs') {
      const v = await c.request('GET', '/version');
      // A token with no permissions still signs in, but the backup server shows it nothing at all.
      const perms = await c.request('GET', '/access/permissions').catch(() => null);
      if (perms && Object.keys(perms).length === 0) throw new Error('The token signed in, but it has no permissions yet, so the backup server would show Tandem nothing. On the backup server go to Configuration, Access Control, Permissions, click Add, then API Token Permission, and give this token the role Datastore Admin on path / (leave Propagate ticked). Then try again.');
      const stores = await c.request('GET', '/admin/datastore');
      return { version: v && v.version, detail: `${stores.length} datastore${stores.length === 1 ? '' : 's'}` };
    }
    const i = await c.call('system.info');
    return { version: i && i.version, detail: i && i.hostname ? `Host name ${i.hostname}` : '' };
  } finally {
    if (c.close) c.close();
  }
}

// localDocker: the Docker client for the machine Tandem itself runs on (a mounted socket), if any.
export function makeServers({ dataDir, demo, mock, mock2, localDocker }) {
  const file = path.join(dataDir, 'servers.json');
  let list = [];
  const clients = new Map(); // id -> { client } or { problem }

  if (demo) {
    list = [
      { id: 'demo-pve', kind: 'pve', name: 'pve', url: 'https://pve.demo:8006' },
      { id: 'demo-pve2', kind: 'pve', name: 'pve2', url: 'https://pve2.demo:8006' },
      { id: 'demo-nas', kind: 'tn', name: 'truenas', url: 'https://nas.demo', docker: true },
      { id: 'demo-nas2', kind: 'tn', name: 'truenas-backup', url: 'https://nas2.demo' },
      { id: 'demo-pbs', kind: 'pbs', name: 'pbs', url: 'https://pbs.demo:8007' },
      { id: 'demo-pbs2', kind: 'pbs', name: 'pbs-offsite', url: 'https://pbs2.demo:8007' },
    ];
    clients.set('demo-pbs', { client: mock.pbs });
    clients.set('demo-pbs2', { client: mock2.pbs });
    clients.set('demo-pve', { client: mock.pve });
    clients.set('demo-nas', { client: mock.tn });
    clients.set('demo-pve2', { client: mock2.pve });
    clients.set('demo-nas2', { client: mock2.tn });
  } else {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) list = saved.filter((s) => s && s.id && ['pve', 'tn', 'pbs'].includes(s.kind));
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`Could not read ${file}: ${e.message}`);
    }
    list.forEach(open);
  }

  function open(s) {
    try {
      const client = build(s);
      // Every TrueNAS can show its Docker containers: through its shell, unless it is the one Tandem runs on.
      clients.set(s.id, { client, docker: s.kind === 'tn' ? makeDocker(null, client.docker) : null });
      if (s.kind === 'pve' && !demo) learnPeers(s.id).catch(() => {});
    } catch (e) {
      clients.set(s.id, { problem: e.message });
    }
  }
  // Remember the addresses of a cluster's other nodes, so the cluster stays reachable when
  // the node whose address was typed is switched off.
  async function learnPeers(id) {
    const s = list.find((x) => x.id === id && x.kind === 'pve');
    const c = s && (clients.get(id) || {}).client;
    if (!c || !c.setPeers) return;
    const nodes = (await c.request('GET', '/cluster/status')).filter((x) => x.type === 'node' && x.ip);
    if (nodes.length < 2) return; // not a cluster (or it could not say): keep whatever is known
    const own = new URL(s.url).hostname;
    const peers = nodes.map((x) => String(x.ip)).filter((ip) => ip !== own).sort();
    c.setPeers(peers);
    if (JSON.stringify(peers) !== JSON.stringify(s.peers || [])) { s.peers = peers; save(); }
  }
  if (!demo) setInterval(() => list.filter((x) => x.kind === 'pve').forEach((x) => learnPeers(x.id).catch(() => {})), 10 * 60000).unref();

  function shut(id) {
    const c = clients.get(id);
    if (c && c.client && c.client.close) c.client.close();
    clients.delete(id);
  }
  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      throw new Error(`Tandem could not save to ${dataDir} (${e.code || e.message}). Mount a writable volume there so your servers are remembered.`);
    }
  }
  // How this TrueNAS's Docker containers are reached: 'socket' (Tandem runs on it), 'shell' (it does not), or null.
  const isLocal = (s) => !!localDocker && s.kind === 'tn' && (s.docker || (!list.some((x) => x.docker) && list.filter((x) => x.kind === 'tn').length === 1));
  const dockerVia = (s) => (s.kind !== 'tn' ? null : demo ? (s.docker ? 'socket' : null) : isLocal(s) ? 'socket' : (clients.get(s.id) || {}).docker ? 'shell' : null);
  // ---- daily copies of each TrueNAS's configuration ----
  // Kept in the data folder, one folder per server, newest 14. The file holds that
  // server's settings and its secret seed, so it is only ever written to disk here:
  // Tandem has no login and never serves these files to a browser.
  const copyDir = (s) => path.join(dataDir, 'config-copies', `${String(s.name).replace(/[^A-Za-z0-9_.-]/g, '_')}-${s.id}`);
  const copiesOf = (s) => {
    try {
      return fs.readdirSync(copyDir(s)).filter((f) => f.endsWith('.tar')).sort();
    } catch {
      return [];
    }
  };
  const lastCopy = (s) => { const all = copiesOf(s); return all.length ? { file: all[all.length - 1], count: all.length, folder: copyDir(s) } : null; };
  const copyProblems = new Map();
  async function copyConfigs() {
    const today = new Date().toISOString().slice(0, 10);
    for (const s of list.filter((x) => x.kind === 'tn' && x.configCopies)) {
      const c = clients.get(s.id);
      if (!c || !c.client || copiesOf(s).some((f) => f.startsWith(today))) continue;
      try {
        const buf = await c.client.download('config.save', [{ secretseed: true }], 'tandem-config.tar');
        fs.mkdirSync(copyDir(s), { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(copyDir(s), `${today}.tar`), buf, { mode: 0o600 });
        for (const old of copiesOf(s).slice(0, -14)) fs.unlinkSync(path.join(copyDir(s), old));
        copyProblems.delete(s.id);
        console.log(`Saved a configuration copy of ${s.name} (${buf.length} bytes)`);
      } catch (e) {
        copyProblems.set(s.id, e.message);
        console.error(`Could not save a configuration copy of ${s.name}: ${e.message}`);
      }
    }
  }
  if (!demo) {
    setTimeout(() => copyConfigs().catch(() => {}), 20000).unref();
    setInterval(() => copyConfigs().catch(() => {}), 3600000).unref();
  }

  const pub = (s) => ({ id: s.id, kind: s.kind, name: s.name, url: s.url, via: ((c) => (c && c.fellBack && c.fellBack() ? c.liveUrl() : null))((clients.get(s.id) || {}).client), verifyTls: !!s.verifyTls, username: s.username || '', docker: !!s.docker, dockerVia: dockerVia(s), shell: s.kind === 'pve' || s.kind === 'pbs' ? !!(demo || (s.ssh && s.ssh.key)) : undefined, configCopies: !!s.configCopies, configCopy: s.kind === 'tn' ? lastCopy(s) : null, configCopyProblem: copyProblems.get(s.id) || null, problem: (clients.get(s.id) || {}).problem || null });
  const guard = () => {
    if (demo) throw new Error('This is the demo: its sample servers cannot be changed. Install Tandem to add your own.');
  };

  // Every node of a cluster answers for the whole cluster, so a second entry for the same
  // cluster would only show every machine twice.
  async function notTwice(s, found, exceptId) {
    if (s.kind !== 'pve' || !found.cluster) return;
    for (const x of list.filter((y) => y.kind === 'pve' && y.id !== exceptId)) {
      const c = (clients.get(x.id) || {}).client;
      const cl = c && (await c.request('GET', '/cluster/status').catch(() => [])).find((y) => y.type === 'cluster');
      if (cl && (cl['cluster-id'] || cl.name) === found.cluster.id) throw new Error(`This is another node of the cluster "${found.cluster.name}", which Tandem already reaches through "${x.name}". One entry covers every node of a cluster, so there is nothing to add.`);
    }
  }

  return {
    list: () => list.map(pub),
    // The Docker client for a TrueNAS (or for the machine Tandem runs on when no server is named).
    docker(id) {
      const s = id ? list.find((x) => x.id === id && x.kind === 'tn') : null;
      if (!s) return localDocker || null;
      const via = dockerVia(s);
      if (via === 'socket') return localDocker;
      return via === 'shell' ? clients.get(s.id).docker : null;
    },
    dockerVia: (id) => { const s = list.find((x) => x.id === id); return s ? dockerVia(s) : null; },
    // Where and how to reach a Proxmox host over SSH with Tandem's own key (null if not set up).
    sshTarget(id) {
      const s = list.find((x) => x.id === id && (x.kind === 'pve' || x.kind === 'pbs'));
      if (!s || !s.ssh || !s.ssh.key) return null;
      return { host: new URL(s.url).hostname, port: s.ssh.port || 22, privateKey: s.ssh.key, hostHash: s.ssh.hostHash, node: s.ssh.node };
    },
    // Another node of the same cluster. Proxmox shares root's authorized keys between nodes,
    // so the same key opens it. Its host key is remembered the first time and checked after.
    sshNode(id, node, ip) {
      const s = list.find((x) => x.id === id && x.kind === 'pve');
      if (!s || !s.ssh || !s.ssh.key) return null;
      const known = (s.ssh.nodes || {})[node];
      return { host: ip, port: s.ssh.port || 22, privateKey: s.ssh.key, node, hostHash: known || undefined, onHostHash: known ? undefined : (h) => { s.ssh.nodes = { ...(s.ssh.nodes || {}), [node]: h }; save(); } };
    },
    // Use the root password once to add Tandem's key to the host. The password is not kept.
    async enableShell(id, password, port) {
      guard();
      const i = list.findIndex((x) => x.id === id && (x.kind === 'pve' || x.kind === 'pbs'));
      if (i < 0) throw new Error('That server no longer exists.');
      if (!password) throw new Error('Type the root password of that server.');
      const s = list[i];
      const host = new URL(s.url).hostname;
      const p = Math.max(1, Math.min(65535, Number(port) || 22));
      const mark = `tandem-${s.id}`;
      const pair = newKeyPair(mark);
      let hostHash = null;
      // drop any older Tandem key for this server, then add the new one
      const cmd = `mkdir -p /root/.ssh && touch /root/.ssh/authorized_keys && sed -i '/ ${mark}$/d' /root/.ssh/authorized_keys && echo '${pair.public}' >> /root/.ssh/authorized_keys && hostname`;
      const r = await sshExec({ host, port: p, password, onHostHash: (h) => { hostHash = h; } }, cmd, { timeout: 30000 });
      if (r.code !== 0) throw new Error(`The server would not save the key: ${r.out.trim().slice(-200) || 'unknown reason'}`);
      const node = r.out.trim().split('\n').pop().trim();
      // prove the key works before relying on it
      const check = await sshExec({ host, port: p, privateKey: pair.private, hostHash }, 'id -u', { timeout: 20000 });
      if (check.code !== 0 || check.out.trim() !== '0') throw new Error('The key was saved, but signing in with it did not work.');
      list[i] = { ...s, ssh: { key: pair.private, pub: pair.public, hostHash, port: p, node } };
      save();
      return { server: pub(list[i]) };
    },
    // The other way in, with no password: Tandem makes its key first and hands back one line
    // for the owner to paste into that server's own shell. shellCheck then proves it works.
    shellKey(id) {
      guard();
      const i = list.findIndex((x) => x.id === id && (x.kind === 'pve' || x.kind === 'pbs'));
      if (i < 0) throw new Error('That server no longer exists.');
      const s = list[i];
      if (!s.sshPending) {
        const mark = `tandem-${s.id}`;
        const pair = newKeyPair(mark);
        list[i] = { ...s, sshPending: { key: pair.private, pub: pair.public } };
        save();
      }
      const pub = list[i].sshPending.pub;
      return { line: `mkdir -p /root/.ssh && chmod 700 /root/.ssh && echo '${pub}' >> /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys && echo Tandem key added` };
    },
    async shellCheck(id, port) {
      guard();
      const i = list.findIndex((x) => x.id === id && (x.kind === 'pve' || x.kind === 'pbs'));
      if (i < 0) throw new Error('That server no longer exists.');
      const s = list[i];
      if (!s.sshPending) throw new Error('Get the line to paste first.');
      const host = new URL(s.url).hostname;
      const p = Math.max(1, Math.min(65535, Number(port) || 22));
      let hostHash = null;
      let r;
      try {
        r = await sshExec({ host, port: p, privateKey: s.sshPending.key, onHostHash: (h) => { hostHash = h; } }, 'id -u; hostname', { timeout: 20000 });
      } catch (e) {
        throw new Error(/key/i.test(e.message) ? 'The server does not accept Tandem\'s key yet. Paste the line into its shell exactly as shown (it prints "Tandem key added"), then check again.' : e.message);
      }
      const out = r.out.trim().split('\n').map((x) => x.trim());
      if (r.code !== 0 || out[0] !== '0') throw new Error('Tandem signed in, but not as root.');
      const { sshPending, ...rest } = s;
      list[i] = { ...rest, ssh: { key: sshPending.key, pub: sshPending.pub, hostHash, port: p, node: out[1] || '' } };
      save();
      return { server: pub(list[i]) };
    },
    async disableShell(id) {
      guard();
      const i = list.findIndex((x) => x.id === id && (x.kind === 'pve' || x.kind === 'pbs'));
      if (i < 0) throw new Error('That server no longer exists.');
      const s = list[i];
      if (s.ssh && s.ssh.key) {
        // take the key off the host too, if it can still be reached
        await sshExec({ host: new URL(s.url).hostname, port: s.ssh.port || 22, privateKey: s.ssh.key, hostHash: s.ssh.hostHash }, `sed -i '/ tandem-${s.id}$/d' /root/.ssh/authorized_keys`, { timeout: 20000 }).catch(() => {});
      }
      const { ssh, ...rest } = s;
      list[i] = rest;
      save();
      return { server: pub(list[i]) };
    },
    // Save a configuration copy of one TrueNAS right now (before an update, say).
    async copyConfigNow(id, tag) {
      const s = list.find((x) => x.id === id && x.kind === 'tn');
      const c = s && clients.get(s.id);
      if (!c || !c.client) throw new Error('not connected');
      const buf = await c.client.download('config.save', [{ secretseed: true }], 'tandem-config.tar');
      fs.mkdirSync(copyDir(s), { recursive: true, mode: 0o700 });
      const name = `${new Date().toISOString().slice(0, 10)}-${String(tag || 'manual').replace(/[^a-z0-9-]/gi, '')}.tar`;
      fs.writeFileSync(path.join(copyDir(s), name), buf, { mode: 0o600 });
      return { file: name };
    },
    // The server of this kind with this id, or the first of that kind when no id is given.
    pick(kind, id) {
      const s = id ? list.find((x) => x.id === id && x.kind === kind) : list.find((x) => x.kind === kind);
      if (!s) return null;
      const c = clients.get(s.id) || {};
      return { spec: s, client: c.client || null, problem: c.problem || null };
    },
    async test(input) {
      guard();
      const old = input.id ? list.find((x) => x.id === input.id) : null;
      const s = validate(input, old);
      const found = await probe(s);
      await notTwice(s, found, old ? old.id : null);
      return found;
    },
    async add(input) {
      guard();
      const s = validate(input, null);
      if (list.some((x) => x.kind === s.kind && x.url === s.url)) throw new Error('That server has already been added.');
      const found = await probe(s);
      await notTwice(s, found, null);
      s.id = crypto.randomBytes(5).toString('hex');
      if (s.docker) list.forEach((x) => { x.docker = false; });
      list.push(s);
      save();
      open(s);
      if (s.configCopies) setTimeout(() => copyConfigs().catch(() => {}), 3000).unref();
      let shellProblem = null;
      if (s.kind === 'pve' && input.rootPassword) {
        try {
          await this.enableShell(s.id, String(input.rootPassword));
        } catch (e) {
          shellProblem = e.message;
        }
      }
      return { server: pub(list.find((x) => x.id === s.id)), found, shellProblem };
    },
    async update(input) {
      guard();
      const i = list.findIndex((x) => x.id === input.id);
      if (i < 0) throw new Error('That server no longer exists.');
      const old = list[i];
      const s = { ...validate(input, old), id: old.id };
      // Only a change to how Tandem connects needs the server to answer. Options (daily config
      // copy, Docker on this host) can be changed while it is offline.
      const reconnect = ['url', 'verifyTls', 'token', 'apiKey', 'username'].some((k) => (s[k] || '') !== (old[k] || ''));
      const found = reconnect ? await probe(s) : null;
      if (s.docker) list.forEach((x) => { x.docker = false; });
      list[i] = s;
      save();
      if (reconnect || s.docker !== !!old.docker) {
        shut(s.id);
        open(s);
      }
      if (!s.configCopies) copyProblems.delete(s.id);
      if (s.configCopies) setTimeout(() => copyConfigs().catch(() => {}), 3000).unref();
      return { server: pub(s), found };
    },
    remove(id) {
      guard();
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) throw new Error('That server no longer exists.');
      list.splice(i, 1);
      save();
      shut(id);
      return { removed: true };
    },
  };
}
