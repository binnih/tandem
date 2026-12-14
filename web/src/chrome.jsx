import React, { useEffect, useState } from 'react';

/* Theme "chrome": the frame around Tandem that gives each theme its
   personality (top bars, docks, taskbars, window title bars). Everything is
   drawn with CSS and simple shapes; no vendor artwork is used. */

/* ---------- which skin is active (kept in sync with the Theme dialog) ---------- */
export function setSkin(id) {
  document.documentElement.dataset.skin = id;
  localStorage.setItem('tandem-skin', id);
  window.dispatchEvent(new Event('tandem-skin'));
}
export function useSkin() {
  const [skin, set] = useState(() => document.documentElement.dataset.skin || 'glass');
  useEffect(() => {
    const on = () => set(document.documentElement.dataset.skin || 'glass');
    window.addEventListener('tandem-skin', on);
    return () => window.removeEventListener('tandem-skin', on);
  }, []);
  return skin;
}

/* ---------- icons ---------- */
const PATHS = {
  overview: 'M4 4h6v7H4zM14 4h6v3h-6zM14 11h6v9h-6zM4 15h6v5H4z',
  guests: 'M3 5h18v11H3zM8 20h8M12 16v4',
  storage: 'M4 6c0-1.700 3.600-3 8-3s8 1.300 8 3v12c0 1.700-3.600 3-8 3s-8-1.300-8-3zM4 6c0 1.700 3.600 3 8 3s8-1.300 8-3M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3',
  backups: 'M12 7v5l3 2M4.500 9A8 8 0 1 1 4 12M4 5v4h4',
  tasks: 'M8 6h12M8 12h12M8 18h12M4 6h.010M4 12h.010M4 18h.010',
  node: 'M4 4h16v6H4zM4 14h16v6H4zM7.500 7h.010M7.500 17h.010',
  pools: 'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4',
  datasets: 'M4 5h16v4H4zM4 10h16v4H4zM4 15h16v4H4z',
  files: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  shares: 'M5 10h4v4H5zM15 4h4v4h-4zM15 16h4v4h-4zM9 11l6-4M9 13l6 4',
  protection: 'M12 3l8 3v6c0 5-3.400 8-8 9-4.600-1-8-4-8-9V6z',
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  machines: 'M12 3l8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9',
  cron: 'M12 7v5l3 3M12 3a9 9 0 1 0 .010 0',
  network: 'M12 3a9 9 0 1 0 .010 0M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  services: 'M4 8h10M18 8h2M14 6v4M4 16h2M10 16h10M6 14v4',
  alerts: 'M6 16v-5a6 6 0 1 1 12 0v5l2 2H4zM10 20h4',
  system: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  theme: 'M12 3a9 9 0 1 0 0 18c1.200 0 2-.800 2-1.800 0-1-.800-1.400-.800-2.400s.800-1.700 2-1.700h2.100c2.100 0 3.700-1.700 3.700-3.900C21 6.600 17 3 12 3zM7.500 11h.010M10.500 7.500h.010M15 8h.010',
};
export function Ico({ name, size = 18 }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.800" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] || PATHS.overview} />
    </svg>
  );
}

// Quiet links to where Tandem comes from, under the version number.
const LINKS = [
  {
    href: 'https://serversatho.me',
    label: 'Servers@Home',
    // the Servers@Home mark: a house with a server tower inside
    icon: <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 10.5 12 2.8l9.5 7.7M4.6 8.8V21h14.8V8.8M6.3 7.4V4.2h1.9v1.7" /><rect x="9" y="8.4" width="6" height="10.6" rx="0.9" /><path d="M10.5 10.6h3M10.5 12.3h3M10.5 14.2h3M9 15.8h6" /><circle cx="12" cy="17.5" r="0.45" fill="currentColor" /></g>,
  },
  {
    href: 'https://github.com/serversathome/tandem',
    label: 'Tandem on GitHub',
    icon: <path fill="currentColor" d="M12 1.8a10.2 10.2 0 0 0-3.2 19.9c.5.1.7-.2.7-.5v-1.8c-2.8.6-3.4-1.2-3.4-1.2-.5-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.6 1 1.6 1 .9 1.6 2.4 1.1 3 .9.1-.7.4-1.1.6-1.4-2.3-.3-4.7-1.1-4.7-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.7 0 0 .9-.3 2.8 1a9.7 9.7 0 0 1 5.1 0c1.9-1.3 2.8-1 2.8-1 .6 1.4.2 2.4.1 2.7.6.7 1 1.6 1 2.7 0 3.9-2.4 4.7-4.7 5 .4.3.7.9.7 1.9v2.8c0 .3.2.6.7.5A10.2 10.2 0 0 0 12 1.8z" />,
  },
  {
    href: 'https://buymeacoffee.com/serversathome',
    label: 'Buy me a coffee',
    // Buy Me a Coffee's own mark, from the Simple Icons set (CC0)
    icon: <path fill="currentColor" d="M20.216 6.415l-.132-.666c-.119-.598-.388-1.163-1.001-1.379-.197-.069-.42-.098-.57-.241-.152-.143-.196-.366-.231-.572-.065-.378-.125-.756-.192-1.133-.057-.325-.102-.69-.25-.987-.195-.4-.597-.634-.996-.788a5.723 5.723 0 00-.626-.194c-1-.263-2.05-.36-3.077-.416a25.834 25.834 0 00-3.7.062c-.915.083-1.88.184-2.75.5-.318.116-.646.256-.888.501-.297.302-.393.77-.177 1.146.154.267.415.456.692.58.36.162.737.284 1.123.366 1.075.238 2.189.331 3.287.37 1.218.05 2.437.01 3.65-.118.299-.033.598-.073.896-.119.352-.054.578-.513.474-.834-.124-.383-.457-.531-.834-.473-.466.074-.96.108-1.382.146-1.177.08-2.358.082-3.536.006a22.228 22.228 0 01-1.157-.107c-.086-.01-.18-.025-.258-.036-.243-.036-.484-.08-.724-.13-.111-.027-.111-.185 0-.212h.005c.277-.06.557-.108.838-.147h.002c.131-.009.263-.032.394-.048a25.076 25.076 0 013.426-.12c.674.019 1.347.067 2.017.144l.228.031c.267.04.533.088.798.145.392.085.895.113 1.07.542.055.137.08.288.111.431l.319 1.484a.237.237 0 01-.199.284h-.003c-.037.006-.075.01-.112.015a36.704 36.704 0 01-4.743.295 37.059 37.059 0 01-4.699-.304c-.14-.017-.293-.042-.417-.06-.326-.048-.649-.108-.973-.161-.393-.065-.768-.032-1.123.161-.29.16-.527.404-.675.701-.154.316-.199.66-.267 1-.069.34-.176.707-.135 1.056.087.753.613 1.365 1.37 1.502a39.69 39.69 0 0011.343.376.483.483 0 01.535.53l-.071.697-1.018 9.907c-.041.41-.047.832-.125 1.237-.122.637-.553 1.028-1.182 1.171-.577.131-1.165.2-1.756.205-.656.004-1.31-.025-1.966-.022-.699.004-1.556-.06-2.095-.58-.475-.458-.54-1.174-.605-1.793l-.731-7.013-.322-3.094c-.037-.351-.286-.695-.678-.678-.336.015-.718.3-.678.679l.228 2.185.949 9.112c.147 1.344 1.174 2.068 2.446 2.272.742.12 1.503.144 2.257.156.966.016 1.942.053 2.892-.122 1.408-.258 2.465-1.198 2.616-2.657.34-3.332.683-6.663 1.024-9.995l.215-2.087a.484.484 0 01.39-.426c.402-.078.787-.212 1.074-.518.455-.488.546-1.124.385-1.766zm-1.478.772c-.145.137-.363.201-.578.233-2.416.359-4.866.54-7.308.46-1.748-.06-3.477-.254-5.207-.498-.17-.024-.353-.055-.47-.18-.22-.236-.111-.71-.054-.995.052-.26.152-.609.463-.646.484-.057 1.046.148 1.526.22.577.088 1.156.159 1.737.212 2.48.226 5.002.19 7.472-.14.45-.06.899-.13 1.345-.21.399-.072.84-.206 1.08.206.166.281.188.657.162.974a.544.544 0 01-.169.364zm-6.159 3.9c-.862.37-1.84.788-3.109.788a5.884 5.884 0 01-1.569-.217l.877 9.004c.065.78.717 1.38 1.5 1.38 0 0 1.243.065 1.658.065.447 0 1.786-.065 1.786-.065.783 0 1.434-.6 1.499-1.38l.94-9.95a3.996 3.996 0 00-1.322-.238c-.826 0-1.491.284-2.26.613z" />,
  },
];
export function RailLinks() {
  return (
    <nav className="rail-links" aria-label="About Tandem">
      {LINKS.map((l) => (
        <a key={l.href} href={l.href} target="_blank" rel="noreferrer noopener" title={l.label} aria-label={l.label}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">{l.icon}</svg>
        </a>
      ))}
    </nav>
  );
}

export function Clock({ withDate }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 20000);
    return () => clearInterval(id);
  }, []);
  const time = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return <span className="clock">{withDate ? `${now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}  ${time}` : time}</span>;
}

// Tandem's mark: one tile split in two, a screen on the orange half (the machines
// Proxmox runs) and a disk stack on the blue half (the storage TrueNAS keeps).
export function Mark({ size = 26 }) {
  return (
    <svg className="mark" viewBox="0 0 32 32" width={size} height={size} style={{ borderRadius: '22%', flex: 'none', display: 'block' }} aria-hidden="true">
      <path d="M0 0h32L0 32z" fill="#FF7E3C" />
      <path d="M32 0v32H0z" fill="#198AC8" />
      <g fill="none" stroke="#fff" strokeWidth="2.200" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="4.500" width="12.600" height="8.600" rx="1.600" />
        <path d="M8 16.200h4.600M10.300 13.100v3.100" />
        <ellipse cx="22.500" cy="17.300" rx="5.500" ry="2.300" />
        <path d="M17 17.300v8.300c0 1.300 2.500 2.300 5.500 2.300s5.500-1 5.500-2.300v-8.300M17 21.400c0 1.300 2.500 2.300 5.500 2.300s5.500-1 5.500-2.300" />
      </g>
    </svg>
  );
}
const Rings = () => <Mark size={17} />;

/* ---------- top of the screen ---------- */
export function TopChrome({ skin, title, section, openTheme }) {
  if (skin === 'unifi') {
    return (
      <div className="chrome-top unifi-top">
        <div className="u-tabs">
          <a className="u-tab" href="#/"><span className="u-dot" />Home</a>
          <span className="u-tab on"><span className="u-app"><Rings /></span>{section}</span>
        </div>
        <div className="u-word">Tandem</div>
        <div className="u-right">
          <button type="button" className="u-icon" onClick={openTheme} aria-label="Theme" title="Theme"><Ico name="theme" size={17} /></button>
        </div>
      </div>
    );
  }
  return null;
}

/* ---------- the bar inside the window (title bars, header bars) ---------- */
export function WindowBar({ skin, title, section, route }) {
  if (skin === 'gnome') {
    return (
      <div className="winbar gnome-bar">
        <span />
        <b>{title}</b>
        <span />
      </div>
    );
  }
  if (skin === 'macos') {
    return (
      <div className="winbar mac-bar">
        <span className="m-nav"><i>‹</i><i>›</i></span>
        <b>{title}</b>
        <span className="m-sub">{section}</span>
      </div>
    );
  }
  if (skin === 'terminal') {
    return (
      <div className="winbar term-bar">
        <span className="prompt">root@tandem</span>:<span className="path">~</span># show {route === '/' ? 'overview' : route.slice(1).replace(/\//g, ' ')}<i className="cursor" />
      </div>
    );
  }
  return null;
}

/* ---------- bottom of the screen: taskbar, dock, status line ---------- */
export function BottomChrome({ skin, title, route, groups, openTheme }) {
  const [start, setStart] = useState(false);
  useEffect(() => {
    if (!start) return undefined;
    const close = () => setStart(false);
    window.addEventListener('click', close);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('hashchange', close);
    };
  }, [start]);

  if (skin === 'xp') {
    return (
      <>
        {start && (
          <div className="xp-start-menu" onClick={(e) => e.stopPropagation()}>
            <div className="xp-sm-head"><span className="xp-user" />Administrator</div>
            <div className="xp-sm-body">
              <div className="xp-sm-left">
                <a href="#/"><Ico name="overview" /> <b>Overview</b></a>
                {groups[0] && groups[0].items.map(([href, label, icon]) => (
                  <a key={href} href={`#${href}`}><Ico name={icon} /> {label}</a>
                ))}
              </div>
              <div className="xp-sm-right">
                {groups.slice(1).map((g, gi) => (
                  <React.Fragment key={g.prefix}>
                    {gi > 0 && <hr />}
                    {g.items.map(([href, label, icon]) => (
                      <a key={href} href={`#${href}`}><Ico name={icon} /> {label}</a>
                    ))}
                  </React.Fragment>
                ))}
                <hr />
                <button type="button" onClick={() => { setStart(false); openTheme(); }}><Ico name="theme" /> Appearance</button>
              </div>
            </div>
            <div className="xp-sm-foot">Tandem</div>
          </div>
        )}
        <div className="chrome-bottom xp-taskbar">
          <button type="button" className={`xp-start ${start ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setStart((v) => !v); }}>
            <Rings /> start
          </button>
          <span className="xp-task on"><Ico name="files" size={14} /> {title} - Tandem</span>
          <span className="xp-tray"><button type="button" onClick={openTheme} aria-label="Theme" title="Appearance"><Ico name="theme" size={14} /></button><Clock /></span>
        </div>
      </>
    );
  }
  if (skin === 'macos') {
    // colour by what the group is, not where it sits: Proxmox orange, TrueNAS blue, backup server a deeper orange
    const TONE = { pve: 'd1', tn: 'd2', pbs: 'd4' };
    const items = [['/', 'Overview', 'overview', 'd0'], ...groups.flatMap((g) => g.items.map(([href, label, icon]) => [href, label, icon, TONE[g.kind] || 'd3']))];
    return (
      <div className="chrome-bottom mac-dock" role="navigation" aria-label="Dock">
        {items.map(([href, label, icon, tone]) => {
          const on = href === '/' ? route === '/' : route === href || route.startsWith(href + '/');
          return (
            <a key={href} href={`#${href}`} className={`dock-app ${tone} ${on ? 'on' : ''}`} aria-label={label}>
              <span className="tip">{label}</span>
              <span className="tile"><Ico name={icon} size={22} /></span>
            </a>
          );
        })}
        <span className="dock-sep" />
        <button type="button" className="dock-app d3" onClick={openTheme} aria-label="Appearance">
          <span className="tip">Appearance</span>
          <span className="tile"><Ico name="theme" size={22} /></span>
        </button>
      </div>
    );
  }
  if (skin === 'terminal') {
    return (
      <div className="chrome-bottom term-status">
        <span className="t-sess">[tandem]</span>
        <a href="#/" className={route === '/' ? 'on' : ''}>0:overview{route === '/' ? '*' : ''}</a>
        {groups.map((g, i) => {
          const on = route.startsWith(g.prefix);
          return <a key={g.prefix} href={`#${g.items[0][0]}`} className={on ? 'on' : ''}>{i + 1}:{g.title.toLowerCase()}{on ? '*' : ''}</a>;
        })}
        <button type="button" onClick={openTheme}>F2:theme</button>
        <span className="t-right">"{title.toLowerCase()}" <Clock withDate /></span>
      </div>
    );
  }
  return null;
}
