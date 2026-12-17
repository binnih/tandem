import React, { createContext, useContext, useMemo } from 'react';
import { dockerOf, pveOf, serverOf, setServer, tnOf } from './api.js';
import { StatusCtx } from './ctx.js';

// Which Proxmox and which TrueNAS a part of the page belongs to. With it,
// several servers' pages can sit on one screen ("All servers") and each still
// talks to its own server.
const ScopeCtx = createContext(null);

// The API bound to the servers of the surrounding scope. Outside any scope
// (a dialog, say) it is whatever was touched last.
export function useApi() {
  const sc = useContext(ScopeCtx);
  const p = sc ? sc.pve : serverOf('pve');
  const t = sc ? sc.tn : serverOf('tn');
  return useMemo(() => ({ pve: pveOf(p), tn: tnOf(t), docker: dockerOf(t), pveId: p, tnId: t }), [p, t]);
}

// The same, for plain functions that start from a click: taken once at the
// start, so a long job keeps talking to the server it began on.
export const snap = () => ({ pve: pveOf(serverOf('pve')), tn: tnOf(serverOf('tn')), docker: dockerOf(serverOf('tn')) });

// Only the API part of a scope, for a dialog that belongs to one server on an "All
// servers" page: what is inside talks to that server, and nothing else changes.
export function ApiScope({ pve, tn, children }) {
  const value = useMemo(() => ({ pve: pve ? pve.id : serverOf('pve'), tn: tn ? tn.id : serverOf('tn') }), [pve && pve.id, tn && tn.id]);
  return <ScopeCtx.Provider value={value}>{children}</ScopeCtx.Provider>;
}

// Everything inside belongs to these servers. Touching anything inside also
// makes them the "current" pair, which is what dialogs and menus opened from
// here use.
export function ServerScope({ pve, tn, pbs, children }) {
  const status = useContext(StatusCtx);
  const value = useMemo(() => ({ pve: pve ? pve.id : null, tn: tn ? tn.id : null }), [pve && pve.id, tn && tn.id]);
  const view = useMemo(() => ({
    ...status,
    proxmox: pve ? { configured: !pve.problem, url: pve.url, problem: pve.problem, name: pve.name } : status.proxmox,
    truenas: tn ? { configured: !tn.problem, url: tn.url, problem: tn.problem, name: tn.name } : status.truenas,
    docker: tn ? { ...(status.dockerRaw || {}), configured: !!tn.dockerVia } : status.docker,
    curPve: pve || status.curPve,
    curTn: tn || status.curTn,
    // a one-server page for a backup server shows just that one
    shown: pbs ? { ...(status.shown || {}), pbs: [pbs] } : status.shown,
  }), [status, pve, tn, pbs]);
  const touch = () => {
    if (pve) { setServer('pve', pve.id); status.select('pve', pve.id, true); }
    if (tn) { setServer('tn', tn.id); status.select('tn', tn.id, true); }
  };
  return (
    <ScopeCtx.Provider value={value}>
      <StatusCtx.Provider value={view}>
        <div className="server-scope" onPointerDownCapture={touch} onKeyDownCapture={touch} onContextMenuCapture={touch} onFocusCapture={touch}>
          {children}
        </div>
      </StatusCtx.Provider>
    </ScopeCtx.Provider>
  );
}
