import http from 'node:http';
import https from 'node:https';
import WebSocket, { WebSocketServer } from 'ws';
import { sshShell } from './ssh.js';

// In-browser terminals. The browser opens a websocket to Tandem
// (/api/shell?...), and Tandem bridges it to one of:
//   - a TrueNAS host shell      (TrueNAS /websocket/shell)
//   - a Docker container shell  (Docker exec over the engine socket)
//   - a Proxmox host shell or container console (Proxmox termproxy)
//
// Browser -> Tandem: binary frames are keystrokes, text frames are JSON
// control messages ({ type: 'resize', cols, rows }).
// Tandem -> browser: binary frames are terminal output, text frames are JSON
// ({ type: 'ready' | 'error' | 'closed', message }).
//
// A shell is the most powerful thing Tandem can hand out, so it is OFF unless
// ENABLE_SHELL=true, and never available in read-only mode.

const say = (ws, type, message) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, message }));
};

/* ---------- TrueNAS host shell ---------- */
// run: a command typed for the user once the shell is open (Tandem's own, never the browser's).
async function truenasShell(ws, { tn, config, options, run, title }) {
  const token = await tn.call('auth.generate_token', [120, {}, true, true]);
  const base = new URL(config.truenas.url);
  const up = new WebSocket(`wss://${base.host}/websocket/shell`, { rejectUnauthorized: config.truenas.verifyTls, handshakeTimeout: 15000 });
  let id = null;
  up.on('open', () => up.send(JSON.stringify(options ? { token, options } : { token })));
  up.on('message', (data, isBinary) => {
    if (!isBinary && id === null) {
      let m = {};
      try {
        m = JSON.parse(data.toString());
      } catch {}
      if (m.msg === 'connected') {
        id = m.id;
        if (run) setTimeout(() => up.readyState === WebSocket.OPEN && up.send(Buffer.from(run + '\n'), { binary: true }), 600);
        return say(ws, 'ready', title || (options ? (options.vm_id ? 'serial console' : 'container shell') : 'TrueNAS shell'));
      }
      say(ws, 'error', (m.error && m.error.reason) || 'TrueNAS refused the shell');
      return up.close();
    }
    if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: true });
  });
  up.on('close', () => { say(ws, 'closed', 'The shell ended'); ws.close(); });
  up.on('error', (e) => { say(ws, 'error', 'Cannot reach TrueNAS: ' + e.message); ws.close(); });
  return {
    write: (d) => up.readyState === WebSocket.OPEN && id !== null && up.send(d, { binary: true }),
    resize: (cols, rows) => id !== null && tn.call('core.resize_shell', [id, cols, rows]).catch(() => {}),
    close: () => up.close(),
  };
}

/* ---------- Docker container shell ---------- */
function dockerJson(target, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({ ...target, method, path, headers: { Host: 'docker', 'Content-Type': 'application/json', ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}) }, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try {
          j = JSON.parse(text);
        } catch {}
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(j);
        reject(new Error((j && j.message) || `Docker answered ${res.statusCode}`));
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Docker did not answer in time')));
    if (payload) req.write(payload);
    req.end();
  });
}

async function dockerShell(ws, { target, id }) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id || '')) throw new Error('Bad container id');
  const exec = await dockerJson(target, 'POST', `/containers/${encodeURIComponent(id)}/exec`, {
    AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true,
    Env: ['TERM=xterm-256color'],
    Cmd: ['/bin/sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'],
  });
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ Detach: false, Tty: true });
    const req = http.request({ ...target, method: 'POST', path: `/exec/${exec.Id}/start`, headers: { Host: 'docker', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Connection: 'Upgrade', Upgrade: 'tcp' } });
    req.on('upgrade', (res, sock, head) => {
      say(ws, 'ready', 'Container shell');
      if (head && head.length) ws.send(head, { binary: true });
      sock.on('data', (d) => ws.readyState === WebSocket.OPEN && ws.send(d, { binary: true }));
      sock.on('close', () => { say(ws, 'closed', 'The shell ended'); ws.close(); });
      sock.on('error', () => ws.close());
      resolve({
        write: (d) => sock.write(d),
        resize: (cols, rows) => dockerJson(target, 'POST', `/exec/${exec.Id}/resize?h=${rows}&w=${cols}`).catch(() => {}),
        close: () => sock.destroy(),
      });
    });
    req.on('response', (res) => {
      res.resume();
      reject(new Error(`Docker would not start a shell (${res.statusCode}). The container may have no shell program.`));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

/* ---------- Proxmox host shell / container console ----------
   Proxmox's terminal protocol (the one its own xterm.js console speaks):
   after connecting, send "user:ticket\n"; the server answers "OK". Then
   keystrokes go as "0:<bytes>:<data>", a resize as "1:<cols>:<rows>:", and a
   keep-alive "2" every 30 s. Output arrives as plain data. */
// The Proxmox host's shell over SSH with Tandem's own key: no login prompt, so a script
// can start straight away. Used when shell access was set up for that server.
async function sshHostShell(ws, target, run) {
  let ended = false;
  const sh = await sshShell(target, {
    onData: (d) => ws.readyState === WebSocket.OPEN && ws.send(d, { binary: true }),
    onEnd: () => { if (!ended) { ended = true; say(ws, 'closed', 'The shell ended'); ws.close(); } },
  });
  say(ws, 'ready', 'Proxmox shell');
  if (run) {
    setTimeout(() => sh.write(run + '\n'), 700);
    say(ws, 'note', 'The installer is starting. Answer its questions below.');
  }
  return sh;
}

async function proxmoxShell(ws, { pve, config, node, kind, vmid, run }) {
  if (!/^[a-zA-Z0-9-]+$/.test(node || '')) throw new Error('Bad node name');
  if (kind !== 'node' && !/^\d+$/.test(String(vmid || ''))) throw new Error('Bad ID');
  const basePath = kind === 'node' ? `/nodes/${node}` : `/nodes/${node}/${kind}/${vmid}`;
  const t = await pve.request('POST', `${basePath}/termproxy`, {});
  const base = new URL(config.proxmox.url);
  const url = `wss://${base.host}/api2/json${basePath}/vncwebsocket?port=${encodeURIComponent(t.port)}&vncticket=${encodeURIComponent(t.ticket)}`;
  const up = new WebSocket(url, ['binary'], { rejectUnauthorized: config.proxmox.verifyTls, handshakeTimeout: 15000, headers: { Authorization: 'PVEAPIToken=' + config.proxmox.token } });
  let authed = false;
  let ping = null;
  // Proxmox only gives an automatic root shell to a root@pam *login*. An API token, even
  // root's own, gets the ordinary "login:" prompt (PVE::API2::Nodes get_shell_command). So
  // the script command is typed only once a real shell prompt is on screen, never into a
  // login or password prompt.
  let pending = run || null;
  let tail = '';
  let told = false;
  const watch = (buf) => {
    if (!pending && told) return;
    tail = (tail + buf.toString('latin1')).replace(/\x1b\][^\x07]*\x07/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-400);
    if (!told && /(^|\n)[^\n]*login: ?$/.test(tail)) {
      told = true;
      say(ws, 'note', kind === 'node' ? `Proxmox is asking you to log in: an API token does not get an automatic root shell. Log in as root with the host's password${pending ? ', and Tandem starts the installer as soon as you are in' : ''}.` : 'This console asks for a login. Use the user and password set inside the machine.');
    }
    if (pending && /[#$] $/.test(tail) && !/(login|password): ?$/i.test(tail)) {
      const d = Buffer.from(pending + '\n');
      pending = null;
      if (up.readyState === WebSocket.OPEN) up.send(Buffer.concat([Buffer.from(`0:${d.length}:`), d]));
      say(ws, 'note', 'The installer is starting. Answer its questions below.');
    }
  };
  up.on('open', () => {
    up.send(`${t.user}:${t.ticket}\n`);
    ping = setInterval(() => up.readyState === WebSocket.OPEN && up.send('2'), 30000);
  });
  up.on('message', (data) => {
    let buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (!authed) {
      if (buf.subarray(0, 2).toString() !== 'OK') {
        say(ws, 'error', 'Proxmox refused the console login. API tokens are not always allowed to open consoles; see the README.');
        return up.close();
      }
      authed = true;
      say(ws, 'ready', kind === 'node' ? 'Proxmox host shell' : 'Console');
      buf = buf.subarray(2);
      if (!buf.length) return;
    }
    watch(buf);
    if (ws.readyState === WebSocket.OPEN) ws.send(buf, { binary: true });
  });
  up.on('close', () => { clearInterval(ping); say(ws, 'closed', 'The console ended'); ws.close(); });
  up.on('error', (e) => { clearInterval(ping); say(ws, 'error', 'Proxmox would not open the console: ' + e.message); ws.close(); });
  return {
    write: (d) => authed && up.readyState === WebSocket.OPEN && up.send(Buffer.concat([Buffer.from(`0:${d.length}:`), d])),
    resize: (cols, rows) => authed && up.readyState === WebSocket.OPEN && up.send(`1:${cols}:${rows}:`),
    close: () => up.close(),
  };
}

/* ---------- Demo shell ---------- */
function demoShell(ws, what, run) {
  say(ws, 'ready', what);
  const prompt = `\r\n\x1b[38;5;208mdemo@${what.replace(/\s+/g, '-').toLowerCase()}\x1b[0m:~$ `;
  let line = '';
  ws.send(Buffer.from(`\x1b[2mThis is the demo. Nothing you type reaches a real machine.\x1b[0m${prompt}`), { binary: true });
  if (run) {
    const lines = [run, '', '\x1b[1;36m  Community Scripts installer (demo)\x1b[0m', '  This is where the real installer shows its menus:', '    1) Default settings', '    2) Advanced settings', '', '  \x1b[32m✓\x1b[0m Using default settings', '  \x1b[32m✓\x1b[0m Container ID: 115', '  \x1b[32m✓\x1b[0m Downloading template', '  \x1b[32m✓\x1b[0m Creating LXC container', '  \x1b[32m✓\x1b[0m Installing', '', '  \x1b[1;32mCompleted (demo): nothing was actually created.\x1b[0m'];
    lines.forEach((l, k) => setTimeout(() => ws.readyState === WebSocket.OPEN && ws.send(Buffer.from((k ? '\r\n' : '') + l + (k === lines.length - 1 ? prompt : '')), { binary: true }), 500 + k * 450));
  }
  const answers = { ls: 'bin  data  etc  home  var', whoami: 'demo', uptime: ' 19 days,  2:41,  load average: 0.84, 0.71, 0.66', help: 'Try: ls, whoami, uptime, date, exit' };
  return {
    write: (d) => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\r') {
          const cmd = line.trim();
          line = '';
          if (cmd === 'exit') { say(ws, 'closed', 'The shell ended'); return ws.close(); }
          const out = cmd === '' ? '' : cmd === 'date' ? new Date().toString() : answers[cmd] || `${cmd.split(' ')[0]}: this is only a demo (try "help")`;
          ws.send(Buffer.from((out ? `\r\n${out}` : '') + prompt), { binary: true });
        } else if (ch === '\x7f') {
          if (line) { line = line.slice(0, -1); ws.send(Buffer.from('\b \b'), { binary: true }); }
        } else if (ch >= ' ') {
          line += ch;
          ws.send(Buffer.from(ch), { binary: true });
        }
      }
    },
    resize: () => {},
    close: () => {},
  };
}

// How many terminals are open right now. Restarting Tandem cuts them off (and with them
// whatever is running in them, such as an installer), so anything that restarts it can ask first.
let openShells = 0;
export const shellSessions = () => openShells;

export function attachShell(server, { config: baseConfig, servers, dockerTarget, hostAllowed, audit, community }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    let u;
    try {
      u = new URL(req.url, 'http://x');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    // Which server this terminal or screen is for. The rest of this handler
    // sees it the way it always has: one Proxmox, one TrueNAS.
    const sid = u.searchParams.get('server') || '';
    const pveHit = servers.pick('pve', u.searchParams.get('target') === 'pve' || u.pathname === '/api/vnc' ? sid : '');
    const tnHit = servers.pick('tn', u.searchParams.get('target') === 'tn' ? sid : '');
    const pve = pveHit && pveHit.client;
    const tn = tnHit && tnHit.client;
    const config = { ...baseConfig, proxmox: pveHit ? { ...pveHit.spec, url: pveHit.client && pveHit.client.liveUrl ? pveHit.client.liveUrl() : pveHit.spec.url } : {}, truenas: tnHit ? tnHit.spec : {} };
    const refuse = (code, text) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (u.pathname !== '/api/shell' && u.pathname !== '/api/vnc') return refuse(404, 'Not Found');
    if (!hostAllowed(req)) return refuse(403, 'Forbidden');
    // Browsers always send Origin on websockets; it must be this same site.
    let originOk = false;
    try {
      originOk = new URL(req.headers.origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase();
    } catch {}
    if (!originOk) return refuse(403, 'Forbidden');
    if (!config.shell || config.readOnly) return refuse(403, 'Forbidden');
    if (u.pathname === '/api/vnc') {
      // The screen of a Proxmox guest: a plain relay of VNC bytes. The browser got its one-time
      // screen ticket from Proxmox through /api/call; Tandem adds its API token on the way out.
      const q = Object.fromEntries(u.searchParams);
      if (config.demo || !pve || !/^[a-zA-Z0-9-]+$/.test(q.node || '') || !/^(qemu|lxc)$/.test(q.kind || '') || !/^\d+$/.test(q.vmid || '') || !/^\d+$/.test(q.port || '') || !q.ticket || q.ticket.length > 800) return refuse(400, 'Bad Request');
      return wss.handleUpgrade(req, socket, head, (ws) => {
        audit(req, 'shell', `open screen ${q.node} ${q.vmid}`, 'ok');
        const base = new URL(config.proxmox.url);
        const up = new WebSocket(`wss://${base.host}/api2/json/nodes/${q.node}/${q.kind}/${q.vmid}/vncwebsocket?port=${q.port}&vncticket=${encodeURIComponent(q.ticket)}`, ['binary'], { rejectUnauthorized: config.proxmox.verifyTls, handshakeTimeout: 15000, headers: { Authorization: 'PVEAPIToken=' + config.proxmox.token } });
        const queue = [];
        openShells += 1;
        let ended = false;
        const end = () => {
          if (ended) return;
          ended = true;
          openShells = Math.max(0, openShells - 1);
          try { up.close(); } catch {}
          try { ws.close(); } catch {}
        };
        up.on('open', () => { for (const d of queue) up.send(d); queue.length = 0; });
        up.on('message', (d) => ws.readyState === WebSocket.OPEN && ws.send(d, { binary: true }));
        ws.on('message', (d) => (up.readyState === WebSocket.OPEN ? up.send(d) : queue.length < 200 && queue.push(d)));
        up.on('close', end);
        up.on('error', end);
        ws.on('close', end);
        ws.on('error', end);
      });
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const q = Object.fromEntries(u.searchParams);
      const label = `${q.script ? 'deploy ' + q.script + ' on ' : ''}${q.target}${q.id ? ' ' + q.id.slice(0, 12) : ''}${q.vm ? ' vm ' + q.vm : ''}${q.virt ? ' instance ' + q.virt : ''}${q.node ? ' ' + q.node : ''}${q.vmid ? ' ' + q.vmid : ''}`;
      let session = null;
      const pending = [];
      ws.on('message', (data, isBinary) => {
        if (!isBinary) {
          try {
            const m = JSON.parse(data.toString());
            if (m.type === 'resize' && session) session.resize(Math.max(20, Math.min(400, m.cols | 0)), Math.max(5, Math.min(200, m.rows | 0)));
          } catch {}
          return;
        }
        if (session) session.write(data);
        else if (pending.length < 64) pending.push(data);
      });
      openShells += 1;
      ws.on('close', () => { openShells = Math.max(0, openShells - 1); if (session) session.close(); });
      (async () => {
        // A script deploy never accepts command text from the browser: only the
        // path of a script that is in the catalog, from which the server builds the command.
        let run = null;
        if (q.script != null) {
          if (q.target !== 'pve' || (q.kind && q.kind !== 'node') || !community || !community.has(q.script)) throw new Error('That script is not in the catalog');
          run = community.command(q.script);
        }
        if (config.demo) return demoShell(ws, q.target === 'docker' ? 'container' : q.target === 'tn' ? 'truenas' : 'proxmox', run);
        if (q.target === 'tn') {
          if (!tn) throw new Error('TrueNAS is not connected');
          // Optionally a machine TrueNAS runs: a VM's serial console or an Instances container.
          let options = null;
          if (q.vm != null) {
            if (!/^\d+$/.test(q.vm)) throw new Error('Bad VM id');
            options = { vm_id: Number(q.vm) };
          } else if (q.virt != null) {
            if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(q.virt)) throw new Error('Bad instance id');
            options = { virt_instance_id: q.virt };
          }
          return truenasShell(ws, { tn, config, options });
        }
        if (q.target === 'docker' && sid && servers.dockerVia(sid) === 'shell') {
          // A container on a TrueNAS that Tandem does not run on: open that server's
          // shell and step into the container from there. Leaving the container ends it.
          const hit = servers.pick('tn', sid);
          if (!hit || !hit.client) throw new Error('TrueNAS is not connected');
          if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(q.id || '')) throw new Error('Bad container id');
          const enter = `clear; if [ "$(id -u)" = 0 ]; then exec docker exec -it ${q.id} sh -c 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'; else exec sudo -n docker exec -it ${q.id} sh -c 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'; fi`;
          return truenasShell(ws, { tn: hit.client, config: { ...config, truenas: hit.spec }, run: enter, title: 'Container shell' });
        }
        if (q.target === 'docker') {
          if (!dockerTarget) throw new Error('Docker is not connected');
          return dockerShell(ws, { target: dockerTarget, id: q.id });
        }
        if (q.target === 'pve') {
          if (!pve) throw new Error('Proxmox is not connected');
          // With Tandem's key on that host, its shell opens without a login.
          const ssh = pveHit && (q.kind || 'node') === 'node' ? servers.sshTarget(pveHit.spec.id) : null;
          if (ssh && (!ssh.node || ssh.node === q.node)) return sshHostShell(ws, ssh, run);
          // Another node of the same cluster: Proxmox shares root's keys between nodes, so the same key opens it.
          if (ssh && q.node && /^[A-Za-z0-9-]+$/.test(String(q.node))) {
            const peer = (await pve.request('GET', '/cluster/status').catch(() => [])).find((x) => x.type === 'node' && x.name === q.node && x.ip);
            const other = peer && servers.sshNode(pveHit.spec.id, peer.name, peer.ip);
            if (other) return sshHostShell(ws, other, run);
          }
          return proxmoxShell(ws, { pve, config, node: q.node, kind: q.kind === 'lxc' ? 'lxc' : q.kind === 'qemu' ? 'qemu' : 'node', vmid: q.vmid, run });
        }
        throw new Error('Unknown shell target');
      })().then(
        (s) => {
          session = s;
          audit(req, 'shell', `open ${label}`, 'ok');
          for (const d of pending.splice(0)) s.write(d);
        },
        (e) => {
          audit(req, 'shell', `open ${label}`, 'failed: ' + e.message);
          say(ws, 'error', e.message);
          ws.close();
        }
      );
    });
  });
}
