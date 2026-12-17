import { pveOf } from '../api.js';
import { bytes, when } from '../format.js';

// Bring a whole virtual machine or container back from a backup, as a new machine.
// Proxmox does the restoring, so this always ends at a Proxmox node; it is reached from the
// Proxmox Backups page and from the backup server's pages alike.

const isoOf = (t) => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
// How a Proxmox storage pointing at a backup server names one backup there.
export const pbsVolid = (storage, type, id, time) => `${storage}:backup/${type}/${id}/${isoOf(time)}`;
export const KIND_OF = { vm: 'qemu', ct: 'lxc', qemu: 'qemu', lxc: 'lxc' };

// name: what the machine was called. kind: 'qemu' | 'lxc'. vmid: the ID it had.
// backups: newest first, each { time, size, volid?, node?, storage?, shared? } (volid when Proxmox
//   already named it; otherwise built from pbsRef and the target's storage).
// targets: [{ pveId, pveName, storage?, nodes: [node] }], every place it could be restored to.
export async function restoreMachine(ui, { name, kind, vmid, backups, targets, pbsRef }) {
  const places = targets.flatMap((t) => t.nodes.map((node) => ({ ...t, node, key: `${t.pveId}|${node}` })));
  if (!places.length) return ui.toast('No Proxmox server added to Tandem can reach this backup.', 'bad');
  let place = places[0];
  if (places.length > 1) {
    const pick = await ui.ask({
      title: `Restore ${name}: to which node?`,
      body: 'Choose the Proxmox node that will run the restored machine.',
      fields: [{ name: 'to', label: 'Restore to', type: 'select', value: places[0].key, options: places.map((p) => [p.key, targets.length > 1 || places.length > p.nodes.length ? `${p.pveName}, node ${p.node}` : `Node ${p.node}`]) }],
      action: 'Next',
    });
    if (!pick) return;
    place = places.find((p) => p.key === pick.to);
  }
  const pve = pveOf(place.pveId);
  let nextid;
  let used;
  let stores;
  try {
    [nextid, used, stores] = await Promise.all([pve.get('/cluster/nextid'), pve.get('/cluster/resources', { type: 'vm' }), pve.get(`/nodes/${place.node}/storage`, { enabled: 1 })]);
  } catch (e) {
    return ui.toast(e.message, 'bad');
  }
  const need = kind === 'lxc' ? 'rootdir' : 'images';
  stores = (stores || []).filter((x) => String(x.content || '').split(',').includes(need) && x.active !== 0);
  const taken = (id) => (used || []).some((r) => Number(r.vmid) === Number(id));
  const free = vmid != null && !taken(vmid);
  const what = kind === 'lxc' ? 'container' : 'virtual machine';
  const v = await ui.ask({
    title: `Restore ${name}`,
    body: `Creates a ${what} on ${place.pveName} (node ${place.node}) from the backup: its disks and its settings, as they were when it was taken.`,
    fields: [
      backups.length > 1 && { name: 'b', label: 'From the backup of', type: 'select', value: '0', options: backups.map((b, i) => [String(i), `${when(b.time)}${b.size ? ` (${bytes(b.size)})` : ''}${i === 0 ? ', the newest' : ''}`]) },
      { name: 'vmid', label: 'ID', type: 'number', min: 100, value: String(free ? vmid : nextid), required: true, help: free ? `${vmid} is the ID it had, and it is free.` : vmid != null ? `${vmid}, the ID it had, is in use now, so the next free ID is filled in.` : 'The next free ID is filled in.' },
      { name: 'storage', label: 'Put its disks on', type: 'select', value: kind === 'lxc' ? (stores[0] && stores[0].storage) || '' : '', options: [...(kind === 'lxc' ? [] : [['', 'The same storage as when it was backed up']]), ...stores.map((x) => [x.storage, `${x.storage}${x.avail != null ? ` (${bytes(x.avail)} free)` : ''}`])] },
      { name: 'unique', type: 'checkbox', label: 'Give it new network addresses (MAC)', value: !free, help: free ? 'Leave off to keep its old addresses, so DHCP reservations and firewall rules for it still match.' : 'Keep on while the original or another copy may still be running: two machines with one address conflict.' },
      { name: 'start', type: 'checkbox', label: 'Start it when the restore is finished', value: false },
    ].filter(Boolean),
    action: 'Restore',
  });
  if (!v) return;
  const id = Number(v.vmid);
  if (!(id >= 100)) return ui.toast('The ID must be a whole number, 100 or higher.', 'bad');
  if (taken(id)) return ui.toast(`ID ${id} is already in use on ${place.pveName}. Choose another.`, 'bad');
  const b = backups[Number(v.b || 0)];
  if (b.node && b.shared === false && b.node !== place.node) return ui.toast(`That backup is on ${b.storage}, which only node ${b.node} can read. Restore it to ${b.node}.`, 'bad');
  const volid = b.volid || pbsVolid(place.storage, pbsRef.type, pbsRef.id, b.time);
  const body = kind === 'lxc' ? { vmid: id, ostemplate: volid, restore: 1 } : { vmid: id, archive: volid };
  if (v.unique) body.unique = 1;
  if (v.storage) body.storage = v.storage;
  if (v.start) body.start = 1;
  await ui.act(() => pve.post(`/nodes/${place.node}/${kind}`, body), `Restoring ${name} as ID ${id} on ${place.pveName}. Follow it under Proxmox, Activity; it appears in the list when done.`);
}
