// Run with: npm test (in server/). Fake servers only: nothing reaches a real Proxmox or TrueNAS.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeFleet } from '../fleet.js';
import { makeLeftovers } from '../leftovers.js';
import { scrub } from '../scrub.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-test-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a failed TrueNAS update starts the machines it shut down', async () => {
  let vm = 'running';
  const posts = [];
  const pve = { request: async (m, p) => (m === 'POST' ? (posts.push(p), (vm = p.endsWith('/shutdown') ? 'stopped' : 'running'), null) : { status: vm }) };
  const answers = { 'pool.query': [], 'update.status': { status: { new_version: { version: '25.10.1' } } }, 'system.info': { version: '25.10.0' } };
  const nas = { call: async (m) => { if (m in answers) return answers[m]; throw new Error('not enough space for the update'); } };
  const servers = {
    pick: (kind, id) => (kind === 'tn' && id === 'nas' ? { spec: { id, name: id, kind }, client: nas } : kind === 'pve' && id === 'pve' ? { spec: { id, name: id, kind }, client: pve } : null),
    dockerVia: () => null,
    copyConfigNow: async () => ({ file: 'x' }),
  };
  const ended = new Promise((resolve) => {
    makeFleet({ servers, dataDir: tmp(), demo: false, onEnd: resolve })
      .start({ servers: [{ id: 'nas', guests: [{ server: 'pve', node: 'n1', type: 'qemu', vmid: 101 }] }], shutdown: true });
  });
  const run = await ended;
  assert.equal(run.steps[0].state, 'failed');
  assert.deepEqual(posts, ['/nodes/n1/qemu/101/status/shutdown', '/nodes/n1/qemu/101/status/start']);
  assert.equal(vm, 'running');
});

test('leftovers: only backups owned by a known Proxmox storage user are judged', async () => {
  const snaps = [
    { 'backup-type': 'vm', 'backup-id': '100', 'backup-time': 1, owner: 'root@pam!pve-a', comment: 'web' }, // still exists
    { 'backup-type': 'vm', 'backup-id': '200', 'backup-time': 1, owner: 'root@pam!pve-a', comment: 'old' }, // gone
    { 'backup-type': 'vm', 'backup-id': '300', 'backup-time': 1, owner: 'root@pam!pve-b', comment: 'lab' }, // another Proxmox
  ];
  const pbs = { request: async (m, p) => ({ '/nodes/localhost/certificates/info': [], '/admin/datastore': [{ store: 'main' }], '/admin/datastore/main/snapshots': snaps })[p] };
  let storage = [{ type: 'pbs', server: 'pbs.lan', datastore: 'main', username: 'root@pam!pve-a' }];
  const pveA = { request: async (m, p) => (p === '/storage' ? storage : [{ type: 'qemu', vmid: 100, name: 'web' }]) };
  const servers = {
    pick: (kind) => (kind === 'pbs' ? { spec: { id: 'b', name: 'pbs', url: 'https://pbs.lan:8007' }, client: pbs } : { spec: { id: 'a' }, client: pveA }),
    list: () => [{ id: 'a', name: 'pve-a', kind: 'pve' }],
  };
  const lo = makeLeftovers({ servers, dataDir: tmp(), demo: true });
  assert.deepEqual((await lo.status('b')).stores[0].leftovers.map((x) => x.id), ['200']);
  // storage settings that do not name a user: the datastore is not judged at all
  storage = [{ type: 'pbs', server: 'pbs.lan', datastore: 'main' }];
  const st = (await lo.status('b')).stores[0];
  assert.equal(st.decided, false);
  assert.equal(st.leftovers.length, 0);
});

test('scrub keeps keys and cloud passwords out of reads and writes', () => {
  const key = { id: 1, name: 'tandem', type: 'SSH_KEY_PAIR', attributes: { private_key: 'PRIVATE KEY' } };
  const cloud = { id: 2, name: 'b2', provider: 'B2', attributes: { key: 'CLOUD SECRET' } };
  const out = JSON.stringify([
    scrub('keychaincredential.query', [key]),
    scrub('cloudsync.credentials.query', [cloud]),
    scrub('cloudsync.query', [{ id: 9, credentials: cloud }]),
    scrub('cloudsync.update', { id: 9, credentials: cloud }),
    scrub('replication.get_instance', { id: 3, ssh_credentials: key }),
  ]);
  assert.doesNotMatch(out, /PRIVATE KEY|CLOUD SECRET/);
  assert.equal(scrub('cloudsync.query', [{ id: 9, credentials: cloud }])[0].credentials.name, 'b2');
  assert.equal('unixhash' in scrub('user.query', [{ id: 1, username: 'root', unixhash: 'x' }])[0], false);
  assert.deepEqual(scrub('pool.query', [{ a: 1 }]), [{ a: 1 }]);
});

test('malformed request addresses get a 400 and do not stop the server', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(here, '..', 'index.js')], {
    env: { ...process.env, DEMO_MODE: 'true', DATA_DIR: tmp(), PORT: String(port), UPDATE_CHECK: 'false', COMMUNITY_SCRIPTS: 'false', ENABLE_SHELL: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => /listening/.test(d) && resolve());
    child.on('exit', (code) => reject(new Error(`Tandem exited with ${code}`)));
  });
  const raw = (text) => new Promise((resolve) => {
    let got = '';
    const s = net.connect(port, '127.0.0.1', () => s.write(text));
    s.on('data', (d) => { got += d; });
    s.on('close', () => resolve(got.split('\r\n')[0]));
    s.on('error', () => resolve(''));
    setTimeout(() => s.destroy(), 2000);
  });
  assert.match(await raw('GET /%zz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'), / 400 /);
  assert.match(await raw('GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'), / 400 /);
  await raw('GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
  assert.equal(child.exitCode, null);
  assert.match(await raw(`GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`), / 200 /);
});
