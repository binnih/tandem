// Secrets in TrueNAS answers never reach a browser: only the harmless fields are passed on.
const bare = (c) => (c && typeof c === 'object' ? { id: c.id, name: c.name, type: c.type, provider: c.provider } : c);
export function scrub(method, data) {
  // Saved credentials hold private keys and cloud passwords in `attributes`: the page only needs id and name.
  if (/^(keychaincredential|cloudsync\.credentials)\.(query|get_instance|create|update)$/.test(method)) {
    return Array.isArray(data) ? data.map(bare) : bare(data);
  }
  // ...and tasks carry a full copy of the credential they use.
  if (/^(cloudsync|replication|rsynctask)\.(query|get_instance|create|update)$/.test(method)) {
    const task = (t) => (t && typeof t === 'object' ? { ...t, ...(t.credentials ? { credentials: bare(t.credentials) } : {}), ...(t.ssh_credentials ? { ssh_credentials: bare(t.ssh_credentials) } : {}) } : t);
    return Array.isArray(data) ? data.map(task) : task(data);
  }
  // users come with password hashes, SSH keys and API key ids
  if (!/^user\.(query|get_instance)$/.test(method)) return data;
  const safe = (u) => (u && typeof u === 'object' ? { id: u.id, uid: u.uid, username: u.username, full_name: u.full_name, builtin: u.builtin, local: u.local, locked: u.locked, smb: u.smb, home: u.home, shell: u.shell, group: u.group && { id: u.group.id, bsdgrp_gid: u.group.bsdgrp_gid, bsdgrp_group: u.group.bsdgrp_group }, groups: u.groups } : u);
  return Array.isArray(data) ? data.map(safe) : safe(data);
}
