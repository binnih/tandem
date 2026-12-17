async function call(body) {
  const r = await fetch('/api/call', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

// Which Proxmox and which TrueNAS the pages are looking at right now. The app
// shell sets these from the sidebar; pages just call pve.get(...) and tn(...).
const current = { pve: null, tn: null };
export const setServer = (kind, id) => { current[kind] = id || null; };
export const serverOf = (kind) => current[kind];
let everyServer = [];
export const setAllServers = (list) => { everyServer = list || []; };
export const allServers = (kind) => everyServer.filter((x) => !kind || x.kind === kind);

// Proxmox VE REST API (paths are relative to /api2/json), for one named server.
export const pveOf = (server) => ({
  get: (path, params) => call({ target: 'pve', server, method: 'GET', path, body: params }),
  post: (path, body) => call({ target: 'pve', server, method: 'POST', path, body }),
  put: (path, body) => call({ target: 'pve', server, method: 'PUT', path, body }),
  del: (path, params) => call({ target: 'pve', server, method: 'DELETE', path, body: params }),
});
// ...and for whichever one is selected.
export const pve = {
  get: (...a) => pveOf(current.pve).get(...a),
  post: (...a) => pveOf(current.pve).post(...a),
  put: (...a) => pveOf(current.pve).put(...a),
  del: (...a) => pveOf(current.pve).del(...a),
};

// Proxmox Backup Server REST API (paths are relative to /api2/json). The server only lets a short list of changes through.
export const pbsOf = (server) => ({
  get: (path, params) => call({ target: 'pbs', server, method: 'GET', path, body: params }),
  post: (path, body) => call({ target: 'pbs', server, method: 'POST', path, body }),
  put: (path, body) => call({ target: 'pbs', server, method: 'PUT', path, body }),
  del: (path, params) => call({ target: 'pbs', server, method: 'DELETE', path, body: params }),
});

// TrueNAS middleware method call, e.g. tn('pool.query').
export const tnOf = (server) => (method, ...params) => call({ target: 'tn', server, method, params });
export const tn = (method, ...params) => tnOf(current.tn)(method, ...params);

// Docker engine operation, e.g. docker('list') or docker('restart', { id }).
export const dockerOf = (server) => (op, args) => call({ target: 'docker', server, op, args });
// ...on the selected TrueNAS (or the machine Tandem runs on when there is none).
export const docker = (op, args) => dockerOf(current.tn)(op, args);

// Community script catalog (list, refresh).
export const catalog = (op) => call({ target: 'catalog', op });

export async function getStatus() {
  const r = await fetch('/api/status');
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

// Add, test, change or remove a server. action: 'test' | 'add' | 'update' | 'remove'.
export async function serverAction(action, server, id, extra) {
  const r = await fetch('/api/servers', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify({ action, server, id, ...(extra || {}) }),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

// Copy something from one server to another. action: 'dataset'.
export async function transferAction(action, body) {
  const r = await fetch('/api/transfer', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify({ action, ...body }),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

// Update several servers in a row. action: 'status' | 'start' | 'dismiss'.
export async function hostCronAction(server, action, body) {
  const r = await fetch('/api/hostcron', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify({ server, action, ...(body || {}) }),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

export async function notifyAction(action, body) {
  const r = await fetch('/api/notify', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify({ action, ...(body || {}) }),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

export async function leftoversAction(action, body) {
  const r = await fetch('/api/leftovers', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify({ action, ...(body || {}) }),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

export async function fleetAction(action, body) {
  const r = await fetch('/api/fleet', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify({ action, ...(body || {}) }),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}
