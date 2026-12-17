import React, { useId, useRef, useState } from 'react';

/* Hand-drawn SVG charts. No chart library, so they inherit the theme and
   stay tiny. Text is always in ink colors; color only marks identity. */

// Which kind of measurement a gauge shows, worked out from its label when not given.
export function metricOf(label, metric) {
  if (metric) return metric;
  const l = String(label || '').toLowerCase();
  if (/process|load|cpu/.test(l)) return 'cpu';
  if (/memory|cache|swap/.test(l)) return 'mem';
  if (/storage|disk|used|space/.test(l)) return 'disk';
  return '';
}
export const levelOf = (v) => (v >= 60 ? 'lvl-mid' : 'lvl-low');

export const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)'];

/* ---------- Ring gauge ---------- */
// extra: a second, softer part drawn after the main one (ZFS cache on top of memory in use).
// The color and the warning level follow the main part only.
// better: a figure where more is good news (backups checked): green when high, amber in the middle, red when low.
export function Ring({ value, label, text, sub, size = 132, tone, metric, extra, hint, legend, better, aside }) {
  const id = useId().replace(/:/g, '');
  const v = Math.max(0, Math.min(100, value || 0));
  const stroke = Math.round(size * 0.1);
  const r = (size - stroke) / 2 - 4;
  const c = 2 * Math.PI * r;
  // better: the scale runs the other way. Full is good, empty is bad.
  const auto = better ? (v < 40 ? 'bad' : v < 75 ? 'warn' : 'scope') : tone || (v >= 92 ? 'bad' : v >= 80 ? 'warn' : 'scope');
  const both = Math.max(v, Math.min(100, v + Math.max(0, extra || 0)));
  const dial = (
    <div className={`ring ring-${auto} ring-${metricOf(label, metric)} ${better ? 'lvl-low' : levelOf(v)}`} role="meter" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label} title={hint || `${label}: ${text != null ? text : Math.round(v) + '%'}${typeof sub === 'string' && sub ? ` (${sub})` : ''}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <linearGradient id={`g${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" className="ring-a" />
            <stop offset="1" className="ring-b" />
          </linearGradient>
          <filter id={`f${id}`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="3.5" />
          </filter>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" className="ring-track" strokeWidth={stroke} />
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          {both > v && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--m-cache)" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(c * both) / 100} ${c}`} className="ring-extra" />}
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#g${id})`} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(c * v) / 100} ${c}`} filter={`url(#f${id})`} opacity="0.55" className="ring-arc" />
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#g${id})`} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(c * v) / 100} ${c}`} className="ring-arc" />
        </g>
      </svg>
      <div className="ring-center" style={{ height: size }}>
        <b style={text != null && String(text).length > 5 ? { fontSize: Math.max(13, Math.round(size * 0.15)) } : undefined}>{text != null ? text : `${Math.round(v)}%`}</b>
        <span>{label}</span>
      </div>
      {!aside && sub && <div className="ring-sub num">{sub}</div>}
      {!aside && legend && (
        <div className="ring-sub num">
          <span className="mem-legend">
            {legend.map((l) => (
              <span key={l.kind}>
                {l.kind === 'main' ? <svg width="8" height="8" aria-hidden="true"><rect width="8" height="8" rx="2" fill={`url(#g${id})`} /></svg> : <i className={l.kind === 'extra' ? 'mem-cache' : 'mem-free'} />}
                {l.text}
              </span>
            ))}
          </span>
        </div>
      )}
    </div>
  );
  // aside: details shown to the right of the ring instead of under it (wide cards)
  if (!aside) return dial;
  return (
    <div className="ring-wide">
      {dial}
      <div className="ring-aside">
        {aside}
        {legend && (
          <span className="mem-legend ring-aside-legend num">
            {legend.map((l) => (
              <span key={l.kind}>
                {l.kind === 'main' ? <svg width="8" height="8" aria-hidden="true"><rect width="8" height="8" rx="2" fill={`url(#g${id})`} /></svg> : <i className={l.kind === 'extra' ? 'mem-cache' : 'mem-free'} />}
                {l.text}
              </span>
            ))}
          </span>
        )}
      </div>
    </div>
  );
}

/* ---------- Area / line chart with hover ---------- */
// series: [{ name, color, values: [number|null] }], times: [ms], format(v) -> string
export function AreaChart({ title, series, times, format = (v) => String(v), max, height = 110, empty = 'Collecting data…' }) {
  const id = useId().replace(/:/g, '');
  const box = useRef(null);
  const [hover, setHover] = useState(null);
  const n = times ? times.length : 0;
  const W = 600;
  const H = height;
  const pad = 6;
  const all = series.flatMap((s) => s.values.filter((v) => v != null && isFinite(v)));
  const top = max != null ? max : Math.max(1e-9, ...all) * 1.15;
  const x = (i) => (n <= 1 ? 0 : (i / (n - 1)) * W);
  const y = (v) => H - pad - (Math.max(0, Math.min(top, v)) / top) * (H - pad * 2);
  const path = (vals) => {
    let d = '';
    let pen = false;
    vals.forEach((v, i) => {
      if (v == null || !isFinite(v)) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d;
  };
  const area = (vals) => {
    const idx = vals.map((v, i) => (v != null && isFinite(v) ? i : -1)).filter((i) => i >= 0);
    if (idx.length < 2) return '';
    return `${path(vals)}L${x(idx[idx.length - 1]).toFixed(1)},${H} L${x(idx[0]).toFixed(1)},${H} Z`;
  };
  const onMove = (e) => {
    if (!box.current || n < 2) return;
    const r = box.current.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
    setHover(i);
  };
  const last = (vals) => {
    for (let i = vals.length - 1; i >= 0; i--) if (vals[i] != null && isFinite(vals[i])) return vals[i];
    return null;
  };
  const shown = hover != null ? hover : null;
  return (
    <div className="chart">
      <div className="chart-head">
        <span className="chart-title">{title}</span>
        <span className="chart-legend">
          {series.map((s) => (
            <span key={s.name} className="chart-key">
              <i style={{ background: s.color }} />
              {series.length > 1 && <span className="muted">{s.name}</span>}
              <b className="num">{(shown != null ? s.values[shown] : last(s.values)) != null ? format(shown != null ? s.values[shown] : last(s.values)) : '-'}</b>
            </span>
          ))}
        </span>
      </div>
      {n < 2 ? (
        <div className="chart-empty" style={{ height }}>{empty}</div>
      ) : (
        <div className="chart-plot" ref={box} style={{ height }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height={height} aria-hidden="true">
            <defs>
              {series.map((s, k) => (
                <linearGradient key={k} id={`a${id}${k}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={s.color} stopOpacity="0.38" />
                  <stop offset="1" stopColor={s.color} stopOpacity="0" />
                </linearGradient>
              ))}
            </defs>
            {[0.25, 0.5, 0.75].map((g) => (
              <line key={g} x1="0" x2={W} y1={pad + g * (H - pad * 2)} y2={pad + g * (H - pad * 2)} className="chart-grid" vectorEffect="non-scaling-stroke" />
            ))}
            {series.map((s, k) => (
              <g key={s.name}>
                <path d={area(s.values)} fill={`url(#a${id}${k})`} />
                <path d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              </g>
            ))}
          </svg>
          {shown != null && (
            <>
              <div className="chart-cursor" style={{ left: `${(shown / (n - 1)) * 100}%` }} />
              {series.map((s) =>
                s.values[shown] != null ? <div key={s.name} className="chart-dot" style={{ left: `${(shown / (n - 1)) * 100}%`, top: `${(y(s.values[shown]) / H) * 100}%`, background: s.color }} /> : null
              )}
              <div className="chart-tip" style={(shown / (n - 1)) > 0.6 ? { right: `${100 - (shown / (n - 1)) * 100}%`, marginRight: 10 } : { left: `${(shown / (n - 1)) * 100}%`, marginLeft: 10 }}>
                {times[n - 1] - times[0] > 20 * 3600000 ? new Date(times[shown]).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : new Date(times[shown]).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: times[n - 1] - times[0] < 20 * 60000 ? '2-digit' : undefined })}
              </div>
            </>
          )}
        </div>
      )}
      <div className="chart-axis">
        <span>{n > 1 ? (times[n - 1] - times[0] > 20 * 3600000 ? new Date(times[0]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: times[n - 1] - times[0] > 200 * 86400000 ? 'numeric' : undefined }) : new Date(times[0]).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })) : ''}</span>
        <span className="muted">peak {all.length ? format(Math.max(...all)) : '-'}</span>
        <span>{n > 1 ? 'now' : ''}</span>
      </div>
    </div>
  );
}

/* ---------- Segmented bar: what a whole is made of ---------- */
// segments: [{ label, value, color }]; total is the full width (free space shows as track).
export function StackBar({ segments, total, format = (v) => String(v), freeLabel = 'Free' }) {
  const [hover, setHover] = useState(null);
  const used = segments.reduce((a, s) => a + s.value, 0);
  const whole = Math.max(total || used, used, 1e-9);
  return (
    <div className="stack">
      <div className="stack-bar" role="img" aria-label={segments.map((s) => `${s.label} ${format(s.value)}`).join(', ')}>
        {segments.map((s, i) => (
          <i
            key={s.label}
            title={`${s.label}: ${format(s.value)} (${((s.value / whole) * 100).toFixed(1)}%)`}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            style={{ width: `${(s.value / whole) * 100}%`, background: s.color, opacity: hover == null || hover === i ? 1 : 0.4 }}
          />
        ))}
      </div>
      <div className="stack-legend">
        {segments.map((s, i) => (
          <span key={s.label} className="chart-key" style={{ opacity: hover == null || hover === i ? 1 : 0.5 }} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <i style={{ background: s.color }} />
            <span>{s.label}</span>
            <b className="num">{format(s.value)}</b>
          </span>
        ))}
        {total > used && (
          <span className="chart-key">
            <i className="stack-free" />
            <span>{freeLabel}</span>
            <b className="num">{format(total - used)}</b>
          </span>
        )}
      </div>
    </div>
  );
}

/* ---------- Drive bays: one tile per disk in a pool ---------- */
// groups: [{ title, status, disks: [{ name, model, size, temp, status }] }]
export function DriveBays({ groups, onPick, onMenu }) {
  return (
    <div className="bays">
      {groups.map((g, gi) => (
        <div className="bay-group" key={gi}>
          <div className="bay-title">
            <b>{g.title}</b>
            {g.meta && <span>{g.meta}</span>}
          </div>
          <div className="bay-row">
            {g.disks.map((d) => {
              const tone = (d.status && d.status !== 'ONLINE') || d.health === 'bad' ? 'bad' : d.health === 'warn' || (d.temp != null && d.temp >= 50) ? 'warn' : 'good';
              const heat = d.temp != null ? Math.max(0, Math.min(100, ((d.temp - 20) / 40) * 100)) : null;
              return (
                <button type="button" className={`bay bay-${tone}`} key={d.name} onClick={onPick ? () => onPick(d.name) : undefined} onContextMenu={onMenu ? (e) => onMenu(d.name, e) : undefined} title={`${d.name}${d.model ? ` · ${d.model}` : ''}${d.temp != null ? ` · ${d.temp} °C` : ''}${d.note ? ` · ${d.note}` : ''}. Click for health details.`}>
                  <div className="bay-top">
                    <span className="bay-led" />
                    <span className="bay-name">{d.name}</span>
                    <span className="bay-size num">{d.size || ''}</span>
                  </div>
                  <div className="bay-heat" aria-hidden="true">
                    {heat != null && <i style={{ width: `${heat}%` }} />}
                  </div>
                  <div className="bay-temp num">{d.temp != null ? `${d.temp} °C` : 'no sensor'}</div>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------- Sparkline: a tiny trend for table rows ---------- */
export function Spark({ values, color = 'var(--accent)', width = 96, height = 26, max }) {
  const id = useId().replace(/:/g, '');
  const v = (values || []).filter((x) => x != null && isFinite(x));
  if (v.length < 2) return <svg width={width} height={height} aria-hidden="true" />;
  const top = (max != null ? max : Math.max(...v, 1e-9)) * 1.1;
  const pts = v.map((y, i) => `${((i / (v.length - 1)) * width).toFixed(1)},${(height - 2 - (Math.min(y, top) / top) * (height - 4)).toFixed(1)}`);
  return (
    <svg width={width} height={height} aria-hidden="true" style={{ display: 'block' }}>
      <defs>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.4" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`M${pts.join(' L')} L${width},${height} L0,${height} Z`} fill={`url(#s${id})`} />
      <path d={`M${pts.join(' L')}`} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

// What TrueNAS's memory is doing: the part apps and the system hold on to, and the ZFS
// cache, which TrueNAS hands back the moment something else needs it.
export function memParts(total, available, arc) {
  if (!total || available == null) return null;
  const cache = Math.max(0, Math.min(Number(arc) || 0, total - available));
  const used = Math.max(0, total - available - cache);
  return { total, used, cache, free: Math.max(0, total - used - cache) };
}
export const memLegend = (parts, format) => [
  { kind: 'main', text: `${format(parts.used)} in use` },
  { kind: 'extra', text: `${format(parts.cache)} ZFS cache` },
  { kind: 'free', text: `${format(parts.free)} free` },
];

// The memory ring for any host. With a ZFS cache (TrueNAS, and Proxmox or a backup server
// with ZFS pools) it splits memory into in use / ZFS cache / free, because Linux counts the
// cache as used although ZFS gives it back the moment something needs it.
export function MemoryRing({ total, available, arc, swap, format, size = 118, host = 'the system' }) {
  if (!total) return <Ring label="Memory" value={0} size={size} />;
  const avail = available != null ? available : total;
  const swapLine = swap && swap.total ? <span className="muted">Swap {format(swap.used)} of {format(swap.total)}</span> : null;
  if (Number(arc) > 64 * 1024 ** 2) {
    const p = memParts(total, avail, arc);
    return (
      <Ring label="Memory" value={(p.used / total) * 100} extra={(p.cache / total) * 100} legend={memLegend(p, format)} size={size}
        hint={`Memory: ${format(p.used)} in use by apps and ${host}, ${format(p.cache)} ZFS cache (given back when something needs it), ${format(p.free)} free, ${format(total)} in all`}
        aside={<><b className="vital-title">{format(total)} of memory</b><span className="muted">The ZFS cache is given back the moment something needs it.</span>{swapLine}</>} />
    );
  }
  const used = Math.max(0, total - avail);
  return (
    <Ring label="Memory" value={(used / total) * 100} size={size}
      aside={<><b className="vital-title">{format(total)} of memory</b><span>{format(used)} in use</span><span>{format(avail)} free</span>{swapLine}</>} />
  );
}
