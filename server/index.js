import fs from 'node:fs';
import { walk, writeZip } from './zip.js';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { makeServers } from './servers.js';
import { makeTransfer } from './transfer.js';
import { makeFleet } from './fleet.js';
import { makeMock } from './mock.js';
import { dockerTarget, makeDocker } from './docker.js';
import { makeVersionCheck } from './version.js';
import { attachShell, shellSessions } from './shell.js';
import { makeCommunity, makeDemoCommunity } from './community.js';
import { scriptIcon } from './icons.js';
import { makeNotify } from './notify.js';
import { makeLeftovers } from './leftovers.js';
import { makeHostCron } from './hostcron.js';
import { sshExec } from './ssh.js';
import { makeHostSmart } from './hostsmart.js';

const VERSION = '0.39.1';
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/dist');

const versionCheck = makeVersionCheck({ current: VERSION, enabled: config.updateCheck.enabled, url: config.updateCheck.url });
const community = config.demo ? makeDemoCommunity() : makeCommunity({ enabled: config.communityScripts });
const problems = { docker: null };
let docker = null;
let dockerSock = null;
let mock = null;

if (config.demo) {
  mock = makeMock();
  docker = mock.docker;
} else if (config.docker.enabled) {
  try {
    const target = dockerTarget(config.docker.host);
    if (target) {
      docker = makeDocker(target);
      dockerSock = target;
    }
  } catch (e) {
    problems.docker = 'DOCKER_HOST is not valid: ' + e.message;
  }
}
// Every Proxmox and TrueNAS that Tandem manages. Added in the web interface.
const servers = makeServers({ dataDir: config.dataDir, demo: config.demo, mock, mock2: config.demo ? makeMock({ second: true }) : null, localDocker: docker });
const transfer = makeTransfer({ servers, demo: config.demo });
// notifications (notify.js) hear when an update run ends
let notify = null;
const fleet = makeFleet({ servers, dataDir: config.dataDir, demo: config.demo, onEnd: (run) => notify && notify.updateRunEnded(run) });
notify = makeNotify({ servers, dataDir: config.dataDir, demo: config.demo, versionCheck });
const leftovers = makeLeftovers({ servers, dataDir: config.dataDir, demo: config.demo, notify });
const hostCron = makeHostCron({ servers, demo: config.demo });
const hostSmart = makeHostSmart({ servers, demo: config.demo });

// TrueNAS methods that only read. Used when READ_ONLY=true.
const TN_READ = /(^tandem\.(?!smarttest))|(\.(query|config|get_instance|list|info|status|temperatures|get_jobs|available_versions|listdir|stat|getacl|attachments)$)|(_choices$)/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(data);
}

// Tandem has no login, so the browser is the only gate. Two cheap guards:
// 1. Host check: by default only IP addresses and localhost are accepted as
//    the Host header. That stops DNS-rebinding attacks, which need a name.
//    Reverse-proxy users list their hostname in ALLOWED_HOSTS.
// 2. API calls need a custom header and a same-origin Origin, which a
//    cross-site page cannot produce (stops CSRF from other websites).
function hostName(req) {
  const h = String(req.headers.host || '').toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  return h.replace(/:\d+$/, '');
}
function hostAllowed(req) {
  const name = hostName(req);
  if (!name) return false;
  if (net.isIP(name) || name === 'localhost') return true;
  return config.allowedHosts.includes('*') || config.allowedHosts.includes(name);
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase();
  } catch {
    return false;
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) {
        reject(new Error('Request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

// One line per attempted change, to stdout (docker logs). Parameters are
// deliberately left out so secrets and passwords can never end up here.
function audit(req, target, what, outcome) {
  console.log(JSON.stringify({ t: new Date().toISOString(), audit: target, action: what, outcome, from: req.socket.remoteAddress }));
}

// Secrets in TrueNAS answers never reach a browser: only the harmless fields are passed on.
const bare = (c) => (c && typeof c === 'object' ? { id: c.id, name: c.name, type: c.type, provider: c.provider } : c);
function scrub(method, data) {
  // Saved credentials hold private keys and cloud passwords in `attributes`: the page only needs id and name.
  if (/^(keychaincredential|cloudsync\.credentials)\.(query|get_instance)$/.test(method)) {
    return Array.isArray(data) ? data.map(bare) : bare(data);
  }
  // ...and tasks carry a full copy of the credential they use.
  if (/^(cloudsync|replication|rsynctask)\.(query|get_instance)$/.test(method)) {
    const task = (t) => (t && typeof t === 'object' ? { ...t, ...(t.credentials ? { credentials: bare(t.credentials) } : {}), ...(t.ssh_credentials ? { ssh_credentials: bare(t.ssh_credentials) } : {}) } : t);
    return Array.isArray(data) ? data.map(task) : task(data);
  }
  // users come with password hashes, SSH keys and API key ids
  if (!/^user\.(query|get_instance)$/.test(method)) return data;
  const safe = (u) => (u && typeof u === 'object' ? { id: u.id, uid: u.uid, username: u.username, full_name: u.full_name, builtin: u.builtin, local: u.local, locked: u.locked, smb: u.smb, home: u.home, shell: u.shell, group: u.group && { id: u.group.id, bsdgrp_gid: u.group.bsdgrp_gid, bsdgrp_group: u.group.bsdgrp_group }, groups: u.groups } : u);
  return Array.isArray(data) ? data.map(safe) : safe(data);
}

const PBS_WRITES = [
  ['POST', /^\/admin\/(verify|prune|sync)\/[^/]+\/run$/],
  ['POST', /^\/admin\/datastore\/[^/]+\/(gc|verify)$/],
  ['PUT', /^\/admin\/datastore\/[^/]+\/(protected|notes)$/],
  ['POST', /^\/config\/(verify|prune)$/],
  ['PUT', /^\/config\/(verify|prune)\/[^/]+$/],
  ['DELETE', /^\/config\/(verify|prune)\/[^/]+$/],
  ['PUT', /^\/config\/datastore\/[^/]+$/],
];

async function handleCall(req, res) {
  if (req.headers['x-tandem'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '') || !sameOrigin(req)) {
    return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  }
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  try {
    if (body.target === 'pbs') {
      // Proxmox Backup Server. Reading is open; changes are limited to a short list:
      // start a job, change or add a job's schedule and retention, protect or annotate a
      // backup, verify one. Nothing here can delete a backup or a datastore.
      const hit = servers.pick('pbs', body.server);
      if (!hit || !hit.client || !body.server) return send(res, 503, { error: (hit && hit.problem) || 'That backup server is not connected. Add it under Servers.' });
      const p = String(body.path || '');
      const method = String(body.method || 'GET').toUpperCase();
      if (!p.startsWith('/') || /[?#\s]/.test(p) || p.split('/').includes('..')) return send(res, 400, { error: 'Bad path' });
      const args = body.body && typeof body.body === 'object' ? body.body : undefined;
      if (method !== 'GET') {
        if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
        const allowed = PBS_WRITES.some(([m, re]) => m === method && re.test(p));
        if (!allowed) return send(res, 403, { error: 'Tandem does not make that change on a backup server.' });
        // a datastore's settings: only its clean-up schedule
        if (/^\/config\/datastore\//.test(p) && Object.keys(args || {}).some((k) => k !== 'gc-schedule' && k !== 'delete')) return send(res, 403, { error: 'Tandem only changes a datastore\'s clean-up schedule.' });
        const data = await hit.client.request(method, p, args);
        audit(req, `pbs ${hit.spec.name}`, `${method} ${p}`, 'ok');
        return send(res, 200, { data });
      }
      return send(res, 200, { data: await hit.client.request('GET', p, args) });
    }
    if (body.target === 'pve') {
      const hit = servers.pick('pve', body.server);
      if (!hit || !hit.client) return send(res, 503, { error: (hit && hit.problem) || 'That Proxmox server is not connected. Add it under Servers.' });
      const pve = hit.client;
      const where = `proxmox ${hit.spec.name}`;
      const method = String(body.method || 'GET').toUpperCase();
      const p = String(body.path || '');
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return send(res, 400, { error: 'Bad method' });
      if (!p.startsWith('/') || /[?#\s]/.test(p) || p.split('/').includes('..')) return send(res, 400, { error: 'Bad path' });
      if (config.readOnly && method !== 'GET') return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
      if (method === 'GET') return send(res, 200, { data: await pve.request(method, p, body.body || null) });
      try {
        const data = await pve.request(method, p, body.body || null);
        audit(req, where, `${method} ${p}`, 'ok');
        return send(res, 200, { data });
      } catch (e) {
        audit(req, where, `${method} ${p}`, 'failed: ' + e.message);
        throw e;
      }
    }
    if (body.target === 'tn') {
      const hit = servers.pick('tn', body.server);
      if (!hit || !hit.client) return send(res, 503, { error: (hit && hit.problem) || 'That TrueNAS is not connected. Add it under Servers.' });
      const tn = hit.client;
      const where = `truenas ${hit.spec.name}`;
      const method = String(body.method || '');
      if (!/^[a-z0-9_.]+$/i.test(method)) return send(res, 400, { error: 'Bad method' });
      if (/^auth\.|^api_key\.|^core\.resize_shell/.test(method)) return send(res, 403, { error: 'That method is not available through Tandem.' });
      if (config.readOnly && !TN_READ.test(method)) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
      const params = Array.isArray(body.params) ? body.params : [];
      if (TN_READ.test(method)) return send(res, 200, { data: scrub(method, await tn.call(method, params)) });
      try {
        const data = await tn.call(method, params);
        audit(req, where, method, 'ok');
        return send(res, 200, { data });
      } catch (e) {
        audit(req, where, method, 'failed: ' + e.message);
        throw e;
      }
    }
    if (body.target === 'catalog') {
      const op = String(body.op || '');
      if (!Object.prototype.hasOwnProperty.call(community.ops, op)) return send(res, 400, { error: 'Unknown catalog operation' });
      return send(res, 200, { data: await community.ops[op]() });
    }
    if (body.target === 'docker') {
      const docker = servers.docker(body.server ? String(body.server) : '');
      if (!docker) return send(res, 503, { error: problems.docker || 'Docker is not connected for this server.' });
      const op = String(body.op || '');
      if (!Object.prototype.hasOwnProperty.call(docker.ops, op)) return send(res, 400, { error: 'Unknown Docker operation' });
      const args = body.args && typeof body.args === 'object' ? body.args : {};
      if (docker.readOps.has(op)) return send(res, 200, { data: await docker.ops[op](args) });
      if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
      try {
        const data = await docker.ops[op](args);
        audit(req, 'docker', `${op} ${args.id || ''}`.trim(), 'ok');
        return send(res, 200, { data });
      } catch (e) {
        audit(req, 'docker', `${op} ${args.id || ''}`.trim(), 'failed: ' + e.message);
        throw e;
      }
    }
    return send(res, 400, { error: 'Unknown target' });
  } catch (e) {
    return send(res, e.status && e.status >= 400 && e.status < 500 ? e.status : 502, { error: e.message || 'Request failed' });
  }
}

// Files in and out of a TrueNAS, for the file browser.
const FILE_PATH = /^\/mnt\/[^\0]{1,1000}$/;
async function handleFileGet(req, res, q) {
  if (!config.fileTransfer) return send(res, 403, 'File download is switched off (FILE_TRANSFER=false).');
  const hit = servers.pick('tn', q.get('server') || '');
  const p = q.get('path') || '';
  if (!hit || !hit.client || !q.get('server')) return send(res, 404, 'That TrueNAS is not connected.');
  if (!FILE_PATH.test(p) || p.split('/').includes('..')) return send(res, 400, 'Bad path');
  if (config.demo) return send(res, 200, 'This is the demo: there is no real file behind this name.\n', { 'Content-Disposition': 'attachment; filename="demo.txt"' });
  if (q.get('zip') === '1') {
    // A whole folder, as one zip made on the fly.
    const top = (p.replace(/\/+$/, '').split('/').pop() || 'folder').replace(/[\r\n"]/g, '_');
    let found;
    try {
      const st = await hit.client.call('filesystem.stat', [p]);
      if (!st || st.type !== 'DIRECTORY') return send(res, 400, 'That is not a folder.');
      // TrueNAS hands out at most 10,000 names per call, so a big folder is read in pages.
      const list = async (dir) => {
        const all = [];
        for (let offset = 0; ; offset += 10000) {
          const page = await hit.client.call('filesystem.listdir', [dir, [], { limit: 10000, offset, order_by: ['name'] }]);
          all.push(...page);
          if (page.length < 10000 || all.length > 60000) return all;
        }
      };
      found = await walk(list, p.replace(/\/+$/, ''));
    } catch (e) {
      return send(res, 502, e.message || 'Could not read that folder');
    }
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(top)}.zip"; filename*=UTF-8''${encodeURIComponent(top)}.zip`,
      'X-Content-Type-Options': 'nosniff',
    });
    try {
      const done = await writeZip({ entries: found.entries, top, open: (f) => hit.client.fileOut(f), out: res });
      res.end();
      audit(req, `truenas ${hit.spec.name}`, `download ${p} as a zip (${done.files} files)`, 'ok');
    } catch (e) {
      // The headers have gone out already, so the only honest signal left is a broken download.
      audit(req, `truenas ${hit.spec.name}`, `download ${p} as a zip`, 'failed: ' + e.message);
      res.destroy();
    }
    return;
  }
  try {
    const up = await hit.client.fileOut(p);
    const name = p.split('/').pop().replace(/[\r\n"]/g, '_');
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      ...(up.headers['content-length'] ? { 'Content-Length': up.headers['content-length'] } : {}),
      'X-Content-Type-Options': 'nosniff',
    });
    audit(req, `truenas ${hit.spec.name}`, `download ${p}`, 'ok');
    up.pipe(res);
    up.on('error', () => res.destroy());
  } catch (e) {
    send(res, 502, e.message || 'Could not fetch that file');
  }
}
// One file or folder out of a backup on a Proxmox Backup Server, fetched by Proxmox VE's
// own file-restore and passed straight to the browser. A folder arrives as a zip.
async function handleRestoreFile(req, res, q) {
  if (!config.fileTransfer) return send(res, 403, 'File download is switched off (FILE_TRANSFER=false).');
  if (config.demo) return send(res, 200, 'This is the demo: there is no real backup behind this file.\n', { 'Content-Disposition': 'attachment; filename="demo.txt"' });
  const hit = servers.pick('pve', q.get('server') || '');
  if (!hit || !hit.client || !q.get('server')) return send(res, 404, 'That Proxmox server is not connected.');
  const node = q.get('node') || '';
  const storage = q.get('storage') || '';
  const volume = q.get('volume') || '';
  const filepath = q.get('filepath') || '';
  const name = (q.get('name') || 'file').replace(/[\r\n"/\\]/g, '_').slice(0, 200) || 'file';
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,60}$/.test(node) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/.test(storage) || !/^[A-Za-z0-9_.:/-]{3,300}$/.test(volume) || volume.includes('..') || !/^[A-Za-z0-9+/=_-]{1,6000}$/.test(filepath)) return send(res, 400, 'Bad request');
  try {
    const up = await hit.client.stream(`/nodes/${node}/storage/${storage}/file-restore/download`, { volume, filepath });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    audit(req, `proxmox ${hit.spec.name}`, `restore file ${name} from ${volume}`, 'ok');
    up.pipe(res);
    up.on('error', () => res.destroy());
  } catch (e) {
    send(res, 502, e.message || 'Could not fetch that from the backup');
  }
}

// A TrueNAS configuration file, fetched from the server right now and handed to the browser.
// It holds that server's secrets, so the page has to ask with Tandem's own header (a plain
// link from another site cannot), and it is off in read-only and demo mode.
async function handleConfigGet(req, res, q) {
  if (req.headers['x-tandem'] !== '1' || !sameOrigin(req)) return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  if (config.demo) return send(res, 403, { error: 'This is the demo: there is no real server to take a configuration from.' });
  if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
  const hit = servers.pick('tn', q.get('server') || '');
  if (!hit || !hit.client || !q.get('server')) return send(res, 404, { error: 'That TrueNAS is not connected.' });
  try {
    const buf = await hit.client.download('config.save', [{ secretseed: true }], 'tandem-config.tar');
    const name = `${hit.spec.name.replace(/[^A-Za-z0-9._-]+/g, '-') || 'truenas'}-config-${new Date().toISOString().slice(0, 10)}.tar`;
    audit(req, `truenas ${hit.spec.name}`, 'download configuration file', 'ok');
    res.writeHead(200, { 'Content-Type': 'application/x-tar', 'Content-Disposition': `attachment; filename="${name}"`, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch (e) {
    audit(req, `truenas ${hit.spec.name}`, 'download configuration file', 'failed: ' + e.message);
    send(res, 502, { error: e.message || 'Could not fetch the configuration' });
  }
}
async function handleFilePut(req, res, q) {
  if (req.headers['x-tandem'] !== '1' || !sameOrigin(req)) return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  if (!config.fileTransfer) return send(res, 403, { error: 'File upload is switched off (FILE_TRANSFER=false).' });
  if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
  const hit = servers.pick('tn', q.get('server') || '');
  const dir = q.get('dir') || '';
  const name = q.get('name') || '';
  if (!hit || !hit.client || !q.get('server')) return send(res, 404, { error: 'That TrueNAS is not connected.' });
  if (!FILE_PATH.test(dir) || dir.split('/').includes('..') || !name || name === '.' || name === '..' || /[/\0]/.test(name) || name.length > 255) return send(res, 400, { error: 'Bad file or folder name' });
  // An uploaded folder: `sub` is the path inside it that this file belongs in.
  const rel = q.get('sub') || '';
  const parts = rel ? rel.split('/') : [];
  if (parts.length > 40 || parts.some((x) => !x || x === '.' || x === '..' || /\0/.test(x) || x.length > 255)) return send(res, 400, { error: 'Bad folder name' });
  if (config.demo) { req.resume(); return req.on('end', () => send(res, 200, { data: { path: `${dir}/${name}`, demo: true } })); }
  try {
    const into = rel ? await hit.client.mkdirs(dir, rel) : dir;
    const data = await hit.client.fileIn(into, name, req, { replace: q.get('replace') === '1' });
    audit(req, `truenas ${hit.spec.name}`, `upload ${into}/${name}${data.replaced ? ' (replaced the file that was there)' : ''}`, 'ok');
    send(res, 200, { data });
  } catch (e) {
    audit(req, `truenas ${hit.spec.name}`, `upload ${dir}/${rel ? rel + '/' : ''}${name}`, 'failed: ' + e.message);
    req.resume();
    send(res, e.exists ? 409 : 502, { error: e.message || 'The upload failed' });
  }
}

// Update several servers in a row (see fleet.js).
async function handleFleet(req, res) {
  if (req.headers['x-tandem'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '') || !sameOrigin(req)) {
    return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  }
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  const what = String(body.action || 'status');
  if (what === 'status') return send(res, 200, { data: fleet.status() });
  if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
  try {
    if (what === 'start') {
      const data = fleet.start(body);
      audit(req, 'fleet', `update ${data.steps.map((x) => x.name).join(', ')}${data.shutdown ? ' (shutting down dependent machines)' : ''}`, 'started');
      return send(res, 200, { data });
    }
    if (what === 'dismiss') return send(res, 200, { data: fleet.dismiss() });
    return send(res, 400, { error: 'Unknown action' });
  } catch (e) {
    return send(res, 422, { error: e.message || 'That did not work' });
  }
}

// Scheduled tasks (cron) on a Proxmox VE or backup server host, over Tandem's SSH key (see hostcron.js).
async function handleHostCron(req, res) {
  if (req.headers['x-tandem'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '') || !sameOrigin(req)) {
    return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  }
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  const what = String(body.action || 'list');
  const sid = String(body.server || '');
  const hit = servers.pick('pve', sid) || servers.pick('pbs', sid);
  if (!hit) return send(res, 404, { error: 'That server is not in Tandem.' });
  try {
    if (what === 'list') return send(res, 200, { data: await hostCron.list(sid) });
    // disk health over the same SSH key
    if (what === 'smart') return send(res, 200, { data: await hostSmart.list(sid, !!body.force) });
    // the ZFS cache size, for the memory ring (read-only)
    if (what === 'arc') return send(res, 200, { data: await hostSmart.arc(sid) });
    // refreshing the update list and restarting a service on a backup server need more than
    // its API token is given, so with shell access they go over SSH instead
    if (what === 'aptupdate' || what === 'restartsvc') {
      if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
      if (config.demo) return send(res, 200, { data: { done: true, demo: true } });
      const t = servers.sshTarget(sid);
      if (!t) return send(res, 422, { error: 'This needs shell access to the server. Set it up on the Servers page.' });
      let cmd;
      if (what === 'aptupdate') cmd = 'DEBIAN_FRONTEND=noninteractive apt-get update -q 2>&1 | tail -3; echo "TANDEM_RC=${PIPESTATUS[0]}"';
      else {
        const svc = String(body.service || '');
        if (!/^[A-Za-z0-9_.@-]{1,80}$/.test(svc)) return send(res, 400, { error: 'Bad service name' });
        cmd = `systemctl restart ${svc} 2>&1; echo "TANDEM_RC=$?"`;
      }
      const r = await sshExec(t, `bash -c ${JSON.stringify(cmd).replace(/\$/g, '\\$').replace(/`/g, '\\`')}`, { timeout: 180000 });
      const rc = /TANDEM_RC=(\d+)/.exec(r.out);
      audit(req, `host ${hit.spec.name}`, what === 'aptupdate' ? 'refresh update list' : `restart ${body.service}`, rc && rc[1] === '0' ? 'ok' : 'failed');
      if (!rc || rc[1] !== '0') return send(res, 422, { error: `The server said: ${r.out.replace(/TANDEM_RC=\d+/, '').trim().split('\n').slice(-2).join(' ').slice(0, 240) || 'it did not work'}` });
      return send(res, 200, { data: { done: true } });
    }
    if (what === 'smarttest') {
      if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
      const data = await hostSmart.test(sid, String(body.disk || ''), String(body.kind || 'short'));
      audit(req, `disk ${hit.spec.name}`, `self-test ${body.kind} ${body.disk}`, 'ok');
      return send(res, 200, { data });
    }
    if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
    let data;
    if (what === 'create') data = await hostCron.create(sid, body.job || {});
    else if (what === 'update') data = await hostCron.update(sid, String(body.id || ''), body.job || {});
    else if (what === 'remove') data = await hostCron.remove(sid, String(body.id || ''));
    else if (what === 'run') data = await hostCron.run(sid, String(body.key || ''));
    else return send(res, 400, { error: 'Unknown action' });
    // the command is left out: it may carry a password
    audit(req, `cron ${hit.spec.name}`, `${what} ${body.id || body.key || ''}`.trim(), 'ok');
    return send(res, 200, { data });
  } catch (e) {
    if (what !== 'list') audit(req, `cron ${hit.spec.name}`, what, 'failed: ' + e.message);
    return send(res, 422, { error: e.message || 'That did not work' });
  }
}

// Notifications through Apprise (see notify.js).
async function handleNotify(req, res) {
  if (req.headers['x-tandem'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '') || !sameOrigin(req)) {
    return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  }
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  const what = String(body.action || 'status');
  if (what === 'status') return send(res, 200, { data: notify.status() });
  if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
  try {
    let data;
    if (what === 'add') data = await notify.add({ name: body.name, url: body.url });
    else if (what === 'remove') data = notify.remove(String(body.id || ''));
    else if (what === 'update') data = notify.update({ id: String(body.id || ''), name: body.name, on: body.on });
    else if (what === 'events') data = notify.events(body.events || {});
    else if (what === 'test') data = await notify.test(body.id ? String(body.id) : null);
    else if (what === 'check') data = notify.checkNow();
    else return send(res, 400, { error: 'Unknown action' });
    // never the URL itself: it usually holds a token
    if (what !== 'events' && what !== 'check') audit(req, 'notify', `${what} ${body.name || body.id || ''}`.trim(), 'ok');
    return send(res, 200, { data });
  } catch (e) {
    if (what !== 'events') audit(req, 'notify', what, 'failed: ' + e.message);
    return send(res, 422, { error: e.message || 'That did not work' });
  }
}

// Leftover backups on a backup server: machines gone from Proxmox (see leftovers.js).
async function handleLeftovers(req, res) {
  if (req.headers['x-tandem'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '') || !sameOrigin(req)) {
    return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  }
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  const what = String(body.action || 'status');
  const sid = String(body.server || '');
  const hit = servers.pick('pbs', sid);
  if (!sid || !hit) return send(res, 404, { error: 'That backup server no longer exists.' });
  const where = `pbs ${hit.spec.name}`;
  try {
    if (what === 'status') return send(res, 200, { data: await leftovers.status(sid) });
    if (what === 'targets') return send(res, 200, { data: await leftovers.targets(sid, String(body.store || '')) });
    if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
    let data;
    if (what === 'remove') {
      data = await leftovers.remove(sid, String(body.store || ''), String(body.type || ''), String(body.id || ''));
      audit(req, where, `remove leftover backups ${body.store} ${body.type}/${body.id} (${data.name}, ${data.count})`, 'ok');
    } else if (what === 'auto') {
      data = leftovers.setAuto(sid, { on: !!body.on, days: body.days, tz: body.tz });
      audit(req, where, `leftover clean-up ${data.on ? `on, after ${data.days} days` : 'off'}`, 'ok');
    } else return send(res, 400, { error: 'Unknown action' });
    return send(res, 200, { data });
  } catch (e) {
    if (what !== 'status') audit(req, where, `leftovers ${what}`, 'failed: ' + e.message);
    return send(res, 422, { error: e.message || 'That did not work' });
  }
}

// Copy things from one server to another (see transfer.js).
async function handleTransfer(req, res) {
  if (req.headers['x-tandem'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '') || !sameOrigin(req)) {
    return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  }
  if (config.readOnly) return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  const what = String(body.action || '');
  if (!Object.prototype.hasOwnProperty.call(transfer, what)) return send(res, 400, { error: 'Unknown action' });
  const label = what === 'compose' ? `update compose stack of ${String(body.id || '').slice(0, 12)} on ${body.server || ''}` : what === 'folder' ? `folder ${body.path || ''} -> ${body.target || ''}` : what === 'guest' ? `migrate ${body.kind} ${body.vmid} -> ${body.to || body.targetNode || ''}` : `${what} ${body.dataset || ''} -> ${body.target || ''}`;
  try {
    const data = await transfer[what](body);
    audit(req, 'transfer', label, 'ok');
    return send(res, 200, { data });
  } catch (e) {
    audit(req, 'transfer', label, 'failed: ' + e.message);
    return send(res, 422, { error: e.message || 'That did not work' });
  }
}

// Add, test, change and remove servers. Secrets go in and never come back out.
async function handleServers(req, res) {
  if (req.headers['x-tandem'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '') || !sameOrigin(req)) {
    return send(res, 403, { error: 'Request blocked (cross-site or malformed).' });
  }
  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
  const action = String(body.action || '');
  if (!['test', 'add', 'update', 'remove', 'shell-on', 'shell-off', 'shell-key', 'shell-check'].includes(action)) return send(res, 400, { error: 'Unknown action' });
  if (config.readOnly && action !== 'test') return send(res, 403, { error: 'Tandem is in read-only mode (READ_ONLY=true).' });
  const input = body.server && typeof body.server === 'object' ? body.server : {};
  try {
    const data = action === 'remove' ? servers.remove(String(body.id || ''))
      : action === 'shell-on' ? await servers.enableShell(String(body.id || ''), String(body.password || ''), body.port)
      : action === 'shell-off' ? await servers.disableShell(String(body.id || ''))
      : action === 'shell-key' ? servers.shellKey(String(body.id || ''))
      : action === 'shell-check' ? await servers.shellCheck(String(body.id || ''), body.port)
      : await servers[action](input);
    if (action !== 'test') audit(req, 'servers', `${action} ${input.name || input.url || body.id || ''}`.trim(), 'ok');
    return send(res, 200, { data });
  } catch (e) {
    if (action !== 'test') audit(req, 'servers', action, 'failed: ' + e.message);
    return send(res, 422, { error: e.message || 'That did not work' });
  }
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, 'Bad path');
  }
  if (rel.endsWith('/')) rel += 'index.html';
  let file = path.join(DIST, rel);
  if (!file.startsWith(DIST)) return send(res, 403, 'Forbidden');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 500, 'The web interface has not been built (web/dist is missing).');
    const ext = path.extname(file);
    send(res, 200, data, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Content-Security-Policy':
        "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
  });
}

// A public demo collects whatever visitors create. Exiting lets the container's restart
// policy bring it back with fresh sample data; it takes a second or two.
let demoResetAt = null;
if (config.demo && config.demoResetMinutes > 0) {
  demoResetAt = Date.now() + config.demoResetMinutes * 60000;
  setTimeout(() => {
    console.log('Demo reset: starting over with fresh sample data');
    process.exit(0);
  }, config.demoResetMinutes * 60000).unref();
}

// Requests that change something and have not answered yet. Reported in /api/status so that
// whoever restarts Tandem can wait for them instead of cutting one off halfway.
let working = 0;

const server = (config.tls ? (fn) => https.createServer(config.tls, fn) : (fn) => http.createServer(fn))((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (req.method === 'POST' && pathname.startsWith('/api/')) { working += 1; res.on('close', () => { working -= 1; }); }
  if (pathname === '/api/health') return send(res, 200, { ok: true });
  if (!hostAllowed(req)) {
    return send(
      res,
      403,
      `Tandem blocked this request because it arrived for the hostname "${hostName(req)}".\n\n` +
        'Open Tandem by IP address, or add this hostname to the ALLOWED_HOSTS environment variable\n' +
        '(comma separated) and restart the container. This check protects the root-level API keys\n' +
        'Tandem holds from DNS-rebinding attacks.\n'
    );
  }
  if (pathname === '/api/status' && req.method === 'GET') {
    return send(res, 200, {
      version: VERSION,
      update: versionCheck.state,
      demo: config.demo,
      demoResetAt,
      readOnly: config.readOnly,
      fileTransfer: config.fileTransfer,
      sessions: shellSessions(),
      // actions still in progress (minus this very request when it is a POST), and an update run under way
      busy: Math.max(0, working - (req.method === 'POST' ? 1 : 0)) + (fleet.status() && fleet.status().status === 'running' ? 1 : 0),
      shell: (config.shell || config.demo) && !config.readOnly,
      servers: servers.list(),
      docker: { configured: !!docker, problem: problems.docker },
    });
  }
  if (pathname === '/api/icon' && req.method === 'GET') {
    // Read-only and public artwork, so no custom header is needed (an <img> cannot send one).
    if (!config.communityScripts || !config.scriptIcons) return send(res, 404, { error: 'Icons are switched off' });
    const q = new URL(req.url, 'http://x').searchParams;
    return scriptIcon(q.get('slug'), q.get('name'), q.get('icon'))
      .then((buf) => (buf ? send(res, 200, buf, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' }) : send(res, 404, { error: 'No icon' }, { 'Cache-Control': 'public, max-age=21600' })))
      .catch(() => send(res, 404, { error: 'No icon' }));
  }
  if (pathname === '/api/call' && req.method === 'POST') return handleCall(req, res);
  if (pathname === '/api/servers' && req.method === 'POST') return handleServers(req, res);
  if (pathname === '/api/transfer' && req.method === 'POST') return handleTransfer(req, res);
  if (pathname === '/api/fleet' && req.method === 'POST') return handleFleet(req, res);
  if (pathname === '/api/notify' && req.method === 'POST') return handleNotify(req, res);
  if (pathname === '/api/leftovers' && req.method === 'POST') return handleLeftovers(req, res);
  if (pathname === '/api/hostcron' && req.method === 'POST') return handleHostCron(req, res);
  if (pathname === '/api/restore-file' && req.method === 'GET') return handleRestoreFile(req, res, new URL(req.url, 'http://x').searchParams);
  if (pathname === '/api/config' && req.method === 'GET') return handleConfigGet(req, res, new URL(req.url, 'http://x').searchParams);
  if (pathname === '/api/file' && req.method === 'GET') return handleFileGet(req, res, new URL(req.url, 'http://x').searchParams);
  if (pathname === '/api/file' && req.method === 'POST') return handleFilePut(req, res, new URL(req.url, 'http://x').searchParams);
  if (pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  serveStatic(req, res, pathname);
});

attachShell(server, { config: { ...config, shell: config.shell || config.demo }, servers, dockerTarget: dockerSock, hostAllowed, audit, community });

server.listen(config.port, () => {
  console.log(`Tandem ${VERSION} listening on ${config.tls ? 'https' : 'http'} :${config.port}${config.demo ? ' (DEMO MODE, fake data)' : ''}${config.readOnly ? ' (read-only)' : ''}${config.shell && !config.readOnly ? ' (shells ENABLED)' : ''}`);
  if (!config.demo) {
    const all = servers.list();
    console.log(all.length ? `  Servers: ${all.map((x) => `${x.name} (${x.kind === 'pve' ? 'Proxmox' : 'TrueNAS'}, ${x.url})`).join(', ')}` : '  No servers yet: open Tandem in a browser to add your first one.');
    console.log(`  Docker:  ${docker ? config.docker.host || '/var/run/docker.sock' : problems.docker || 'not connected (no socket mounted)'}`);
  }
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
