import React, { useEffect, useState } from 'react';
import { getStatus, setAllServers, setServer } from './api.js';
import { useHashRoute } from './hooks.js';
import { Page, UIProvider, helpOn, setHelp, useUI } from './ui.jsx';
import { StatusCtx } from './ctx.js';
import Overview from './pages/Overview.jsx';
import * as P from './pages/pve.jsx';
import * as T from './pages/tn.jsx';
import { DockerApps } from './pages/docker.jsx';
import { Cron, Network, PveCron } from './pages/tn2.jsx';
import { Scripts } from './pages/scripts.jsx';
import { Servers } from './pages/servers.jsx';
import { Notifications } from './pages/notify.jsx';
import { AllAlerts, AllGuests, AllPools, Stacked } from './pages/combined.jsx';
import { ServerScope } from './scope.jsx';
import { Fleet, TopSearch } from './pages/fleet.jsx';
import { PbsBackups, PbsCron, PbsHost, PbsJobs, PbsTasks } from './pages/pbs.jsx';
import { BottomChrome, Ico, Mark, RailLinks, TopChrome, WindowBar, setSkin, useSkin } from './chrome.jsx';

const PBS_NAV = [
  ['/pbs/backups', 'Backups', 'backups'],
  ['/pbs/jobs', 'Jobs', 'protection'],
  ['/pbs/tasks', 'Activity', 'tasks'],
  ['/pbs/cron', 'Scheduled tasks', 'cron'],
  ['/pbs/host', 'Host & updates', 'node'],
];
const PVE_NAV = [
  ['/pve/guests', 'Virtual machines & containers', 'guests'],
  ['/pve/scripts', 'Script library', 'apps'],
  ['/pve/storage', 'Storage', 'storage'],
  ['/pve/backups', 'Backups', 'backups'],
  ['/pve/tasks', 'Activity', 'tasks'],
  ['/pve/cron', 'Scheduled tasks', 'cron'],
  ['/pve/node', 'Host & updates', 'node'],
];
const TN_NAV = [
  ['/tn/storage', 'Pools & disks', 'pools'],
  ['/tn/datasets', 'Datasets & snapshots', 'datasets'],
  ['/tn/files', 'Files', 'files'],
  ['/tn/shares', 'Shares', 'shares'],
  ['/tn/protection', 'Data protection', 'protection'],
  ['/tn/apps', 'Apps', 'apps'],
  ['/tn/machines', 'Virtual machines & containers', 'machines'],
  ['/tn/cron', 'Scheduled tasks', 'cron'],
  ['/tn/network', 'Network', 'network'],
  ['/tn/services', 'Services', 'services'],
  ['/tn/alerts', 'Alerts', 'alerts'],
  ['/tn/system', 'Host & updates', 'node'],
];
// Pages that can show every server of their kind together.
const COMBINED = ['/pve/guests', '/pve/storage', '/pve/backups', '/pve/tasks', '/tn/storage', '/tn/datasets', '/tn/files', '/tn/shares', '/tn/protection', '/tn/apps', '/tn/docker', '/tn/machines', '/tn/cron', '/tn/alerts', '/pve/cron', '/pbs/backups', '/pbs/jobs', '/pbs/tasks', '/pbs/cron'];
// Sidebar pages that work on one server at a time. With "All servers" chosen they first ask which one.
const ONE_SERVER = ['/pve/node', '/tn/network', '/tn/services', '/tn/system', '/pbs/host', '/pbs', '/pbs/overview'];
const KIND_NAME = { pve: 'Proxmox', tn: 'TrueNAS', pbs: 'Backup server' };
const navOn = (href, route) => {
  const base = href.replace(/s$/, '');
  return route === href || route.startsWith(href + '/') || (href !== '/' && route.startsWith(base + '/')) || (href === '/tn/datasets' && route.startsWith('/tn/snapshots'));
};

// allPve / allTn: the sidebar is set to "All servers" for that kind.
function resolve(route, allPve, allTn) {
  const seg = route.split('/').filter(Boolean).map(decodeURIComponent);
  const [a, b, ...rest] = seg;
  if (!a) return <Overview />;
  if (a === 'pve') {
    if (b === 'guests') return allPve ? <AllGuests /> : <P.Guests />;
    if (b === 'scripts') return <Scripts />;
    if (b === 'guest') return <P.Guest node={rest[0]} kind={rest[1]} vmid={rest[2]} />;
    if (b === 'storage' && rest.length) return <P.StorageContent node={rest[0]} storage={rest[1]} />;
    if (b === 'storage') return allPve ? <Stacked kind="pve" title="Storage" lede="Where each Proxmox server keeps disks, backups and install images." render={() => <P.Storage />} /> : <P.Storage />;
    if (b === 'backups') return allPve ? <Stacked kind="pve" title="Backups" lede="Backup schedules and recent runs on every Proxmox server." render={() => <P.Backups />} /> : <P.Backups />;
    if (b === 'tasks') return allPve ? <Stacked kind="pve" title="Activity" lede="What every Proxmox server has been doing." render={() => <P.Tasks />} /> : <P.Tasks />;
    if (b === 'cron') return allPve ? <Stacked kind="pve" title="Scheduled tasks" lede="Commands every Proxmox host runs by itself (cron jobs)." render={() => <PveCron />} /> : <PveCron />;
    if (b === 'node') return <P.Node />;
  }
  if (a === 'tn') {
    if (b === 'storage') return allTn ? <AllPools /> : <T.Pools />;
    if (b === 'datasets') return allTn ? <Stacked kind="tn" title="Datasets & snapshots" lede="The datasets and folders on every TrueNAS." render={() => <T.Datasets />} /> : <T.Datasets />;
    if (b === 'snapshots') return <T.Snapshots dataset={rest.join('/')} />;
    if (b === 'files') return allTn && !rest.length ? <Stacked kind="tn" title="Files" lede="Start browsing on any TrueNAS. Opening a folder continues on that server." render={() => <T.Files path="" />} /> : <T.Files path={rest.join('/')} />;
    if (b === 'machines') return allTn ? <Stacked kind="tn" title="Virtual machines & containers" lede="The machines every TrueNAS runs." render={() => <T.Machines />} /> : <T.Machines />;
    if (b === 'cron') return allTn ? <Stacked kind="tn" title="Scheduled tasks" lede="The commands and scripts every TrueNAS runs by itself." render={() => <Cron />} /> : <Cron />;
    if (b === 'network') return <Network />;
    if (b === 'shares') return allTn ? <Stacked kind="tn" title="Shares" lede="Every folder shared from every TrueNAS." render={() => <T.Shares />} /> : <T.Shares />;
    if (b === 'protection') return allTn ? <Stacked kind="tn" title="Data protection" lede="Snapshots, replication, cloud sync and error checks on every TrueNAS." render={() => <T.Protection />} /> : <T.Protection />;
    if (b === 'apps' || b === 'docker') return allTn ? <Stacked kind="tn" title="Apps" lede="Everything running in containers on every TrueNAS." render={() => <DockerApps scope="tn" />} /> : <DockerApps scope="tn" />;
    if (b === 'services') return <T.Services />;
    if (b === 'alerts') return allTn ? <AllAlerts /> : <T.Alerts />;
    if (b === 'system') return <T.System />;
  }
  if (a === 'docker') return <DockerApps scope="" />;
  if (a === 'servers') return <Servers add={b === 'add' ? rest[0] : null} />;
  if (a === 'fleet') return <Fleet />;
  if (a === 'notifications') return <Notifications />;
  if (a === 'pbs') return b === 'backups' ? <PbsBackups /> : b === 'jobs' ? <PbsJobs /> : b === 'tasks' ? <PbsTasks /> : b === 'cron' ? <PbsCron /> : <PbsHost />;
  return (
    <div className="empty">
      <strong>Page not found</strong>
      <a href="#/">Back to the overview</a>
    </div>
  );
}

const SKINS = [
  { id: 'glass', name: 'Glass', note: 'The Tandem original', pal: 'health', l: ['#f6f2ec', '#ffffff', '#e8651a', '#191512'], d: ['#0e0d0c', '#221f1c', '#ff7e3c', '#f6f2ec'] },
  { id: 'unifi', name: 'Network console', note: 'In the style of UniFi', pal: 'ember', l: ['#f4f5f6', '#ffffff', '#006fff', '#1c1e21'], d: ['#0e0f10', '#18191b', '#4797ff', '#f4f5f6'] },
  { id: 'gnome', name: 'Adwaita', note: 'In the style of GNOME', pal: 'ember', l: ['#ebebeb', '#ffffff', '#3584e4', '#222226'], d: ['#303030', '#3a3a3a', '#3584e4', '#ffffff'] },
  { id: 'macos', name: 'Aqua', note: 'In the style of macOS', pal: 'ember', l: ['#e4e4e6', '#ffffff', '#007aff', '#1d1d1f'], d: ['#2c2c2e', '#323235', '#0a84ff', '#f2f2f2'] },
  { id: 'xp', name: 'Luna', note: 'In the style of Windows XP', pal: 'ember', l: ['#6f8fe0', '#ffffff', '#2ed02e', '#000000'], d: ['#1c3466', '#3a3f4b', '#2ed02e', '#f1f1f1'] },
  { id: 'terminal', name: 'Terminal', note: 'Green phosphor, all monospace', pal: 'ember', l: ['#eef0e6', '#f7f8f0', '#0a7a2e', '#0f2a0f'], d: ['#030603', '#060b06', '#4dff88', '#4dff88'] },
  { id: 'nord', name: 'Nord', note: 'Cool arctic blue-grays', pal: 'ember', l: ['#e5e9f0', '#ffffff', '#5e81ac', '#2e3440'], d: ['#292e39', '#3b4252', '#88c0d0', '#eceff4'] },
  { id: 'contrast', name: 'High contrast', note: 'Largest text, strongest outlines', pal: 'ember', l: ['#ffffff', '#ffffff', '#0037da', '#000000'], d: ['#000000', '#000000', '#ffe600', '#ffffff'] },
];
const PALETTES = [
  { id: 'health', name: 'By health level', note: 'Gauges go green, yellow, orange, red as they fill.', dots: ['#4fd18b', '#d6dc54', '#ff9a3c', '#ff5d5d'] },
  { id: 'signal', name: 'By measurement', note: 'Processor, memory, storage and network each keep one color.', dots: ['#4c9bf5', '#a08bff', '#2fd0b5', '#f472b6'] },
  { id: 'platform', name: 'By platform', note: 'Each kind of server keeps its own color.', dots: ['#ff7e3c', '#ffae83', '#38bdf8', '#8ad8fb'] },
  { id: 'ember', name: 'Theme accent only', note: 'One accent color from the theme. Truest to each theme\'s look.', dots: ['var(--accent)', 'var(--accent-2)', 'var(--muted)', 'var(--rule-strong)'] },
];
const MODES = [['light', 'Light'], ['auto', 'Match my device'], ['dark', 'Dark']];

function ThemePanel() {
  const root = document.documentElement;
  const [skin, setSkinState] = useState(() => localStorage.getItem('tandem-skin') || 'glass');
  const [pal, setPal] = useState(() => localStorage.getItem('tandem-palette') || 'health');
  const [mode, setMode] = useState(() => localStorage.getItem('tandem-theme') || 'auto');
  const [help, setHelpState] = useState(helpOn);
  const isDark = mode === 'dark' || (mode === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const applyPal = (id) => {
    setPal(id);
    root.dataset.palette = id;
    localStorage.setItem('tandem-palette', id);
  };
  const applySkin = (s) => {
    setSkinState(s.id);
    setSkin(s.id);
    applyPal('health'); // every theme starts with colors by health level; change them below
  };
  const applyMode = (id) => {
    setMode(id);
    if (id === 'auto') {
      delete root.dataset.theme;
      localStorage.removeItem('tandem-theme');
    } else {
      root.dataset.theme = id;
      localStorage.setItem('tandem-theme', id);
    }
  };
  return (
    <div>
      <div className="theme-section" style={{ marginTop: 6 }}>
        <div className="panel-title">Theme</div>
        <div className="skin-grid">
          {SKINS.map((s) => {
            const c = isDark ? s.d : s.l;
            return (
              <button key={s.id} type="button" className="skin-card" aria-pressed={skin === s.id} onClick={() => applySkin(s)}>
                <span className="skin-prev" style={{ background: c[0] }} aria-hidden="true">
                  <span className="side">
                    <i className="on" style={{ background: c[2] }} />
                    <i style={{ background: c[3] }} />
                    <i style={{ background: c[3] }} />
                  </span>
                  <span className="body" style={{ background: c[0] }}>
                    <span className="card" style={{ background: c[1], boxShadow: `0 0 0 1px ${c[3]}22` }}><i style={{ background: c[2] }} /></span>
                    <span className="btnp" style={{ background: c[2] }} />
                  </span>
                </span>
                <span className="skin-name">{s.name}</span>
                <span className="skin-note">{s.note}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="theme-section">
        <div className="panel-title">Light or dark</div>
        <div className="seg" role="group" aria-label="Light or dark">
          {MODES.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={mode === id} onClick={() => applyMode(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="theme-section">
        <div className="panel-title">Explanations</div>
        <div className="seg" role="group" aria-label="Explanations for beginners">
          <button type="button" aria-pressed={help} onClick={() => { setHelp(true); setHelpState(true); }}>Show</button>
          <button type="button" aria-pressed={!help} onClick={() => { setHelp(false); setHelpState(false); }}>Hide</button>
        </div>
        <p className="muted small" style={{ margin: '8px 0 0' }}>Small ? marks and dotted words explain a term when you hover or tap them. Hide them once you know your way around.</p>
      </div>
      <div className="theme-section">
        <div className="panel-title">Colors for gauges and graphs</div>
        <div className="opt-list">
          {PALETTES.map((p) => (
            <button key={p.id} type="button" className="opt" aria-pressed={pal === p.id} onClick={() => applyPal(p.id)}>
              <b>{p.name}</b>
              <span>{p.note}</span>
              <span className="dots" aria-hidden="true">{p.dots.map((d, k) => <i key={k} style={{ background: d }} />)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ThemeButton() {
  const ui = useUI();
  return (
    <button type="button" className="btn sm theme-btn" onClick={() => ui.view({ title: 'Appearance', content: <ThemePanel /> })}>
      <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M10 2.5a7.5 7.5 0 100 15c1 0 1.6-.7 1.6-1.5 0-.9-.7-1.2-.7-2 0-.8.7-1.4 1.6-1.4h1.8c1.8 0 3.2-1.4 3.2-3.3C17.500 5.500 14.200 2.500 10 2.500z" fill="none" stroke="currentColor" strokeWidth="1.6" /><circle cx="6.500" cy="9" r="1.100" fill="currentColor" /><circle cx="9" cy="6" r="1.100" fill="currentColor" /><circle cx="13" cy="6.500" r="1.100" fill="currentColor" /></svg>
      Theme
    </button>
  );
}

// Official product marks, copied from each product's own web interface.
const PLATFORM_ICON = {
  pve: <img src="/brand/proxmox.png" alt="" width="20" height="20" />,
  tn: <img src="/brand/truenas.svg" alt="" width="21" height="17" />,
  // Proxmox uses the same mark for all its products
  pbs: <img src="/brand/proxmox.png" alt="" width="20" height="20" />,
};
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

// Which servers of a kind are on screen: all of them, one, or any few.
// From "All", choosing a name shows just that server; after that, names add or remove.
function ServerChips({ kind, status }) {
  const every = status.servers.filter((x) => x.kind === kind);
  if (every.length < 2) return null;
  const shown = status.shown[kind];
  const isAll = shown.length === every.length;
  return (
    <div className="seg server-seg" role="group" aria-label="Servers to show">
      <button type="button" aria-pressed={isAll} onClick={() => status.select(kind, 'all')} title="Show every server together">All</button>
      {every.map((c) => (
        <button key={c.id} type="button" aria-pressed={!isAll && shown.some((x) => x.id === c.id)} onClick={() => status.toggle(kind, c.id)} title={isAll || every.length === 2 ? `Show only ${c.name}` : `Add or remove ${c.name}`}>{c.name}</button>
      ))}
    </div>
  );
}

// Which menu sections are folded away, remembered in this browser. All start open.
const FOLD_KEY = 'tandem.nav.folded';
const readFolded = () => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch { return new Set(); } };

function NavGroup({ cls, title, sub, items, route, status, all }) {
  const [folded, setFolded] = useState(() => readFolded().has(cls));
  const flip = () => {
    const f = readFolded();
    if (folded) f.delete(cls); else f.add(cls);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...f])); } catch {}
    setFolded(!folded);
  };
  return (
    <div className={`nav-group ${cls} ${folded ? 'folded' : ''}`}>
      <div className="nav-head-row">
        <a className={`nav-head ${items.some(([href]) => navOn(href, route)) ? 'on' : ''}`} href={`#${items[0][0]}`} title={title}>
          <span className="plat-badge">{PLATFORM_ICON[cls]}</span>
          <span className="plat-name">
            <b>{title}</b>
            {sub && <i>{sub}</i>}
          </span>
        </a>
        <button type="button" className="nav-fold" aria-expanded={!folded} aria-label={`${folded ? 'Show' : 'Hide'} the ${title} menu`} title={folded ? `Show the ${title} menu` : `Hide the ${title} menu`} onClick={flip}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
      </div>
      {status && <ServerChips kind={cls} status={status} />}
      <nav className="nav">
        {items.map(([href, label, icon]) => (
          <a key={href} href={`#${href}`} className={navOn(href, route) ? 'on' : ''} title={label}>
            <span className="nav-ico"><Ico name={icon} /></span>
            <span className="nav-lbl">{label}</span>
            {all && COMBINED.includes(href) && (
              <svg className="nav-all" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Shows every server together">
                <title>Shows every server together</title>
                <path d="M12 3 3 8l9 5 9-5-9-5Z" />
                <path d="m3 13 9 5 9-5" />
              </svg>
            )}
          </a>
        ))}
      </nav>
    </div>
  );
}

export default function App() {
  const route = useHashRoute();
  const [status, setStatus] = useState(null);
  const [err, setErr] = useState(null);
  const [hideUpdate, setHideUpdate] = useState(false);
  const [sel, setSel] = useState(() => ({ pve: localStorage.getItem('tandem-server-pve'), tn: localStorage.getItem('tandem-server-tn'), pbs: localStorage.getItem('tandem-server-pbs') }));
  // The version this tab was loaded with. If the server reports another one later, the tab is out of date.
  const firstVersion = React.useRef(null);
  const [last, setLast] = useState(() => ({ pve: localStorage.getItem('tandem-server-last-pve'), tn: localStorage.getItem('tandem-server-last-tn'), pbs: localStorage.getItem('tandem-server-last-pbs') }));
  const load = () =>
    getStatus().then(
      (st) => {
        // the public demo opens in the GNOME (Adwaita) look unless the visitor has picked one
        if (st && st.demo && !localStorage.getItem('tandem-skin')) setSkin('gnome');
        setStatus(st);
        if (st.update && st.update.latest && localStorage.getItem('tandem-hide-update') === st.update.latest) setHideUpdate(true);
      },
      (e) => setErr((old) => old || e.message)
    );
  useEffect(() => {
    load();
    // Re-check now and then so a long-open tab still learns about new versions.
    // Also how an open tab notices that Tandem itself was updated underneath it.
    const id = setInterval(() => !document.hidden && load(), 60 * 1000);
    return () => clearInterval(id);
  }, []);

  if (err && !status) return <div className="main"><div className="error-box" style={{ whiteSpace: 'pre-wrap' }}>{err}</div></div>;
  if (!status) return <div className="main loading">Loading…</div>;

  if (firstVersion.current == null) firstVersion.current = status.version;
  const stale = firstVersion.current !== status.version;
  const list = status.servers || [];
  const of = (kind) => list.filter((x) => x.kind === kind);
  // "all" = the combined view. The pages that have no combined view keep showing the server last opened.
  // With more than one server of a kind, "All servers" is what you see until you pick one.
  // sel[kind] is 'all', one id, or several ids joined by commas.
  const shownOf = (kind) => {
    const every = of(kind);
    if (!sel[kind] || sel[kind] === 'all') return every;
    const ids = String(sel[kind]).split(',');
    const some = every.filter((x) => ids.includes(x.id));
    return some.length ? some : every;
  };
  const isAll = (kind) => shownOf(kind).length > 1;
  const chosen = (kind) => { const sh = shownOf(kind); return sh.find((x) => x.id === last[kind]) || sh[0] || null; };
  const curPve = chosen('pve');
  const curTn = chosen('tn');
  // Tell the API helper which servers the pages are looking at (before they render).
  setAllServers(list);
  setServer('pve', curPve && curPve.id);
  setServer('tn', curTn && curTn.id);
  // soft = something on a combined page or the Overview was opened: remember
  // which server it belongs to, but stay in "All servers" if that is where we are.
  const select = (kind, id, soft) => {
    if (id !== 'all' && !String(id).includes(',')) {
      localStorage.setItem(`tandem-server-last-${kind}`, id);
      setLast((o) => (o[kind] === id ? o : { ...o, [kind]: id }));
      setServer(kind, id);
    }
    if (soft && isAll(kind)) return;
    localStorage.setItem(`tandem-server-${kind}`, id);
    setSel((o) => (o[kind] === id ? o : { ...o, [kind]: id }));
  };
  // A name in the sidebar: from "All" it means "only this one"; otherwise it joins or leaves the set.
  const toggle = (kind, id) => {
    const every = of(kind);
    const now = shownOf(kind).map((x) => x.id);
    // With just two servers a name always means "only this one"; All is its own button.
    if (now.length === every.length || every.length === 2) return select(kind, id);
    let next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    if (!next.length) return undefined;
    next = every.map((x) => x.id).filter((x) => next.includes(x));
    return select(kind, next.length === every.length ? 'all' : next.join(','));
  };
  const hasPve = !!curPve;
  const hasTn = !!curTn;
  // Docker containers: on the selected TrueNAS (by socket or through its shell), or on this machine when there is no TrueNAS at all.
  const hasDocker = curTn ? !!curTn.dockerVia : !!(status.docker && status.docker.configured);
  const tnNav = TN_NAV;
  const blocked = (route.startsWith('/pve') && !hasPve) || (route.startsWith('/tn') && !hasTn && !((route === '/tn/docker' || route === '/tn/apps') && hasDocker));
  // Pages read the selected pair through the same fields they always have.
  const view = {
    ...status,
    proxmox: { configured: hasPve && !curPve.problem, url: curPve ? curPve.url : '', problem: curPve ? curPve.problem : null, name: curPve ? curPve.name : '' },
    truenas: { configured: hasTn && !curTn.problem, url: curTn ? curTn.url : '', problem: curTn ? curTn.problem : null, name: curTn ? curTn.name : '' },
    dockerRaw: status.docker,
    docker: { ...(status.docker || {}), configured: hasDocker },
    curPve,
    curTn,
    stale,
    allPve: isAll('pve'),
    allTn: isAll('tn'),
    allPbs: isAll('pbs'),
    shown: { pve: shownOf('pve'), tn: shownOf('tn'), pbs: shownOf('pbs') },
    toggle,
    select,
    refresh: load,
  };

  return (
    <StatusCtx.Provider value={view}>
      <UIProvider>
        <Frame status={view} route={route} hasPve={hasPve} hasTn={hasTn} hasDocker={hasDocker} tnNav={tnNav} blocked={blocked} hideUpdate={hideUpdate} setHideUpdate={setHideUpdate} />
      </UIProvider>
    </StatusCtx.Provider>
  );
}

// The frame around every page. Themes add their own chrome here (top bars,
// window title bars, docks, taskbars); see chrome.jsx.
function Frame({ status, route, hasPve, hasTn, hasDocker, tnNav, blocked, hideUpdate, setHideUpdate }) {
  // phones: the side menu folds into a bar with a menu button, and closes again on every page change
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [route]);
  const ui = useUI();
  const skin = useSkin();
  const openTheme = () => ui.view({ title: 'Appearance', content: <ThemePanel /> });
  const groups = [
    // same order as the left menu: Proxmox, TrueNAS, Backup server
    hasPve && { prefix: '/pve', kind: 'pve', title: 'Proxmox', items: PVE_NAV },
    hasTn && { prefix: '/tn', kind: 'tn', title: 'TrueNAS', items: tnNav },
    status.servers.some((x) => x.kind === 'pbs') && { prefix: '/pbs', kind: 'pbs', title: 'Backup server', items: PBS_NAV },
  ].filter(Boolean);
  // the backup server's first page answers to /pbs as well
  const navRoute = route === '/pbs' || route === '/pbs/overview' ? '/pbs/host' : route;
  const hit = [...PVE_NAV, ...TN_NAV].find(([href]) => navOn(href, route));
  const title = route === '/' ? 'Overview' : route.startsWith('/servers') ? 'Servers' : route === '/notifications' ? 'Notifications' : route === '/fleet' ? 'Health & updates' : route.startsWith('/pbs') ? (PBS_NAV.find(([h]) => route.startsWith(h)) || PBS_NAV[0])[1] === 'Overview' ? 'Backup server' : (PBS_NAV.find(([h]) => route.startsWith(h)) || PBS_NAV[0])[1] : hit ? hit[1] : 'Tandem';
  const section = route.startsWith('/pve') ? 'Proxmox' : route.startsWith('/pbs') ? 'Backup server' : route.startsWith('/tn') || route.startsWith('/docker') ? 'TrueNAS' : 'Tandem';
  useEffect(() => {
    const m = document.querySelector('.main');
    if (m) m.scrollTop = 0;
  }, [route]);
  // In "All servers" mode a one-server page shows nothing until the person says which server.
  // The answer only lasts while they stay on that page.
  // One-server pages (Host & updates and the like): a chip per server of that kind picks which
  // one the page shows. It opens on the one picked last, and never asks first.
  const oneKind = ONE_SERVER.includes(route) ? (route.startsWith('/pve') ? 'pve' : route.startsWith('/pbs') ? 'pbs' : 'tn') : null;
  const oneEvery = oneKind ? status.servers.filter((x) => x.kind === oneKind) : [];
  const onePicked = oneKind ? oneEvery.find((x) => x.id === localStorage.getItem(`tandem-server-last-${oneKind}`)) || (oneKind === 'pve' ? status.curPve : oneKind === 'tn' ? status.curTn : (status.shown.pbs || [])[0]) || oneEvery[0] || null : null;
  const subOf = (kind) => {
    const every = status.servers.filter((x) => x.kind === kind).length;
    const sh = status.shown[kind];
    return sh.length === 1 ? sh[0].name : sh.length === every ? 'All servers' : `${sh.length} of ${every} servers`;
  };
  const hasBar = ['gnome', 'macos', 'terminal'].includes(skin);
  // UniFi layout: the icon rail picks the section, a second sidebar lists its pages by name.
  const sideGroup = skin === 'unifi' ? groups.find((g) => g.items.some(([href]) => navOn(href, navRoute))) : null;
  const sideKind = sideGroup ? sideGroup.kind || (sideGroup.prefix === '/pve' ? 'pve' : 'tn') : null;

  return (
      <div className="desk">
        <TopChrome skin={skin} title={title} section={section} openTheme={openTheme} />
        <div className={`shell ${sideGroup ? 'has-side' : ''}`}>
          {hasBar && <div className="winhead"><WindowBar skin={skin} title={title} section={section} route={route} /></div>}
          <aside className={`rail ${menuOpen ? 'open' : ''}`}>
            <a className="brand" href="#/" style={{ textDecoration: 'none' }}>
              <Mark size={26} />
              <span className="brand-mark">Tandem</span>
            </a>
            <span className="rail-where" aria-hidden="true">{title}</span>
            <button type="button" className="rail-burger" aria-label={menuOpen ? 'Close the menu' : 'Open the menu'} aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                {menuOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
              </svg>
            </button>
            <nav className="nav">
              <a href="#/" className={route === '/' ? 'on' : ''} title="Overview">
                <span className="nav-ico"><Ico name="overview" /></span>
                <span className="nav-lbl">Overview</span>
              </a>
              {status.servers.length > 0 && (
                <a href="#/fleet" className={route === '/fleet' ? 'on' : ''} title="Health & updates">
                  <span className="nav-ico"><Ico name="protection" /></span>
                  <span className="nav-lbl">Health & updates</span>
                </a>
              )}
              <a href="#/servers" className={route.startsWith('/servers') ? 'on' : ''} title="Servers">
                <span className="nav-ico"><Ico name="node" /></span>
                <span className="nav-lbl">Servers</span>
              </a>
              <a href="#/notifications" className={route === '/notifications' ? 'on' : ''} title="Notifications">
                <span className="nav-ico"><Ico name="alerts" /></span>
                <span className="nav-lbl">Notifications</span>
              </a>
            </nav>
            {hasPve && <NavGroup cls="pve" title="Proxmox" sub={subOf('pve')} items={PVE_NAV} route={route} status={status} all={status.allPve} />}
            {hasTn && <NavGroup cls="tn" title="TrueNAS" sub={subOf('tn')} items={tnNav} route={route} status={status} all={status.allTn} />}
            {status.servers.some((x) => x.kind === 'pbs') && <NavGroup cls="pbs" title="Backup server" sub={subOf('pbs')} items={PBS_NAV} route={route === '/pbs' || route === '/pbs/overview' ? '/pbs/host' : route} status={status} all={status.allPbs} />}
            {!hasTn && hasDocker && <NavGroup cls="tn" title="Docker" items={[['/docker', 'Apps']]} route={route} />}
            <div className="rail-foot">
              <ThemeButton />
              {status.update && status.update.available ? (
                <a className="update-pill" href={status.update.url || '#'} target="_blank" rel="noreferrer noopener" title={`You are running ${status.version}. Open the release page.`}>
                  Update to {status.update.latest}
                </a>
              ) : (
                <span className="muted small" title={status.update && status.update.checked ? 'Up to date as of the last check' : undefined}>v{status.version}</span>
              )}
            </div>
            {/* themes that hide the foot still say which version this is, quietly */}
            <a className={`rail-ver ${status.update && status.update.available ? 'new' : ''}`} href={status.update && status.update.available && status.update.url ? status.update.url : '#/servers'} target={status.update && status.update.available && status.update.url ? '_blank' : undefined} rel="noreferrer noopener" title={status.update && status.update.available ? `Tandem ${status.version}. Version ${status.update.latest} is available.` : `Tandem ${status.version}`}>{status.version}</a>
            <RailLinks />
          </aside>
          {sideGroup && (
            <aside className="u-side" aria-label={`${sideGroup.title} pages`}>
              <div className="u-side-head">{sideGroup.title}<i>{subOf(sideKind)}</i></div>
              <ServerChips kind={sideKind} status={status} />
              {sideGroup.items.map(([href, label, icon]) => (
                <a key={href} href={`#${href}`} className={navOn(href, navRoute) ? 'on' : ''}>
                  <Ico name={icon} size={16} />
                  <span>{label}</span>
                </a>
              ))}
            </aside>
          )}
          <main className="main">
            {status.demo && (
              <div className="banner">
                <strong>Demo mode.</strong> Everything on screen is sample data and nothing you do here touches a real server.{status.demoResetAt ? ` Try anything: the demo starts over at ${new Date(status.demoResetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : ''}
              </div>
            )}
            {status.stale && (
              <div className="banner update">
                <span><strong>Tandem was updated to {status.version}.</strong> This tab is still showing the old version, so new buttons and fixes are missing until you reload.</span>
                <span className="page-actions"><button type="button" className="btn sm primary" onClick={() => window.location.reload()}>Reload now</button></span>
              </div>
            )}
            {status.update && status.update.available && !hideUpdate && (
              <div className="banner update">
                <span>
                  <strong>Tandem {status.update.latest} is available.</strong> You are running {status.version}. Pull the new image and recreate the container to update.
                </span>
                <span className="page-actions">
                  {status.update.url && <a className="btn sm" href={status.update.url} target="_blank" rel="noreferrer noopener">What's new</a>}
                  <button type="button" className="btn sm" onClick={() => { localStorage.setItem('tandem-hide-update', status.update.latest); setHideUpdate(true); }}>Dismiss</button>
                </span>
              </div>
            )}
            {status.readOnly && (
              <div className="banner">
                <strong>Read-only mode.</strong> You can look at everything, but actions are switched off (READ_ONLY=true).
              </div>
            )}
            {status.servers.length > 0 && <TopSearch />}
            {route.startsWith('/pve') && status.proxmox.problem && <div className="banner bad"><strong>{status.proxmox.name}:</strong> {status.proxmox.problem}</div>}
            {status.docker && status.docker.problem && <div className="banner bad"><strong>Docker:</strong> {status.docker.problem}</div>}
            {route.startsWith('/tn') && status.truenas.problem && <div className="banner bad"><strong>{status.truenas.name}:</strong> {status.truenas.problem}</div>}
            {blocked ? (
              <div className="empty">
                <strong>No server of this kind yet</strong>
                <a href="#/servers">Add one under Servers.</a>
              </div>
            ) : (
              <React.Fragment key={`${route}|${status.shown.pve.map((x) => x.id).join()}|${status.shown.tn.map((x) => x.id).join()}|${(status.shown.pbs || []).map((x) => x.id).join()}|${onePicked ? onePicked.id : ''}`}>
                {(
                  <>
                    {oneEvery.length > 1 && (
                      <div className={`seg one-server kind-${oneKind}`} role="group" aria-label={`Which ${KIND_NAME[oneKind]} server this page shows`}>
                        {oneEvery.map((x) => (
                          <button key={x.id} type="button" aria-pressed={!!onePicked && x.id === onePicked.id} onClick={() => status.select(oneKind, x.id, true)} title={x.problem ? `${x.name}: not connected` : `Show ${x.name}`}>
                            {x.name}{x.problem ? <span className="one-off" aria-label="not connected"> !</span> : null}
                          </button>
                        ))}
                      </div>
                    )}
                    {!oneKind && ((route.startsWith('/pve') && status.allPve) || (route.startsWith('/tn') && status.allTn)) && route !== '/pve/scripts' && !COMBINED.some((h) => route === h) && (
                      <div className="per-server-note"><span>On <span className={`tag kind-${route.startsWith('/pve') ? 'pve' : 'tn'}`}>{route.startsWith('/pve') ? status.proxmox.name : status.truenas.name}</span></span></div>
                    )}
                    <ServerScope pve={oneKind === 'pve' ? onePicked : status.curPve} tn={oneKind === 'tn' ? onePicked : status.curTn} pbs={oneKind === 'pbs' ? onePicked : null}>{resolve(route, oneKind === 'pve' ? false : status.allPve, oneKind === 'tn' ? false : status.allTn)}</ServerScope>
                  </>
                )}
              </React.Fragment>
            )}
          </main>
        </div>
        <BottomChrome skin={skin} title={title} route={route} groups={groups} openTheme={openTheme} />
      </div>
  );
}
