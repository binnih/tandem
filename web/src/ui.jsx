import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// A modal dialog makes everything outside it inert, so a menu opened over one is drawn inside it.
const openDialog = () => [...document.querySelectorAll('dialog[open]')].pop() || null;
import { explain } from './glossary.js';
import { StatusCtx } from './ctx.js';

// Explanations for beginners can be switched off (Theme menu). Remembered per browser.
export const helpOn = () => document.documentElement.dataset.help !== 'off';
export function setHelp(on) {
  if (on) delete document.documentElement.dataset.help;
  else document.documentElement.dataset.help = 'off';
  localStorage.setItem('tandem-help', on ? 'on' : 'off');
}
if (typeof localStorage !== 'undefined' && localStorage.getItem('tandem-help') === 'off') document.documentElement.dataset.help = 'off';


/* ---------- Layout pieces ---------- */

// Inside an "All servers" page each server's own page is embedded: it shows a
// compact heading with the server's name instead of repeating the page title.
export const EmbedCtx = createContext(false);

export function Page({ scope, eyebrow, title, lede, actions, crumb, help, children }) {
  const embedded = useContext(EmbedCtx);
  const status = useContext(StatusCtx);
  if (embedded) {
    const srv = status && (scope === 'pve' ? status.curPve : status.curTn);
    return (
      <div className={`embedded ${scope ? `${scope}-scope` : ''}`}>
        <div className="embed-head">
          <h2><span className={`tag kind-${scope === 'pve' ? 'pve' : 'tn'}`}>{srv ? srv.name : ''}</span></h2>
          {actions && <div className="page-actions">{actions}</div>}
        </div>
        {children}
      </div>
    );
  }
  return (
    <div className={scope ? `${scope}-scope` : ''}>
      <header className="page-head">
        <div>
          {crumb && <div className="crumb">{crumb}</div>}
          {eyebrow && <div className={`eyebrow ${scope || ''}`}>{eyebrow}</div>}
          <h1>{title}<HelpDot label={help || title} /></h1>
          {lede && <p className="lede">{lede}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

// ---- explanations for beginners ----
// A word with a dotted underline, or a small "?" dot: hover, focus or tap it
// for a short explanation from the glossary. Nothing is drawn when the
// glossary has no entry for the label or explanations are switched off.
function useTip(label) {
  const ui = useContext(Ctx);
  const entry = explain(label);
  if (!entry || !ui) return null;
  const show = (e) => helpOn() && ui.tip(e.currentTarget, entry);
  const hide = () => ui.tip(null);
  return { onMouseEnter: show, onFocus: show, onMouseLeave: hide, onBlur: hide, show, hide };
}

export function Explained({ label, children }) {
  const t = useTip(label);
  if (!t) return children;
  return (
    <span className="explained" onMouseEnter={t.onMouseEnter} onMouseLeave={t.onMouseLeave} onFocus={t.onFocus} onBlur={t.onBlur} onTouchStart={t.show}>
      {children}
    </span>
  );
}

// A "?" with its own explanation, for one-off settings that are not in the glossary.
// It follows the same "Explanations" switch as the glossary dots.
export function Tip({ title, children }) {
  const ui = useContext(Ctx);
  if (!ui) return null;
  const show = (e) => ui.tip(e.currentTarget, { title, text: children });
  const hide = () => ui.tip(null);
  return (
    <button type="button" className="help-dot" aria-label={`What is this? ${title}`} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} onClick={(e) => { e.preventDefault(); e.stopPropagation(); show(e); }}>
      ?
    </button>
  );
}

export function HelpDot({ label }) {
  const t = useTip(label);
  if (!t) return null;
  return (
    <button
      type="button"
      className="help-dot"
      aria-label={`What is this? ${typeof label === 'string' ? label : ''}`}
      onMouseEnter={t.onMouseEnter}
      onMouseLeave={t.onMouseLeave}
      onFocus={t.onFocus}
      onBlur={t.onBlur}
      onClick={(e) => { e.stopPropagation(); t.show(e); }}
    >
      ?
    </button>
  );
}

export function Section({ title, hint, actions, children }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}<HelpDot label={title} /></h2>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}

export function Loading({ state, children }) {
  if (state.error && state.data === undefined) return <div className="error-box">{state.error.message}</div>;
  if (state.loading && state.data === undefined) return <div className="loading">Loading…</div>;
  return (
    <>
      {state.error && <div className="error-box">Could not refresh: {state.error.message}</div>}
      {children}
    </>
  );
}

/* ---------- Data display ---------- */

// cols: [{ key, head, cell(row), right, width }]
// Every column with a heading can be sorted. What it sorts by, in order of preference:
// the column's own `sort` function; the raw value in the row under the column's key (so
// sizes and dates sort as numbers, not as "151 MB"); otherwise the text the cell shows.
// `sort: false` switches a column off.
function textOf(node) {
  if (node == null || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (node.props) return [node.props.text, textOf(node.props.children)].filter(Boolean).join(' ');
  return '';
}
const sortValue = (c) => {
  if (c.sort === false || !c.head) return null;
  if (typeof c.sort === 'function') return c.sort;
  return (r) => {
    const raw = r == null ? undefined : r[c.key];
    if (raw != null && typeof raw !== 'object') return raw;
    return c.cell ? textOf(c.cell(r)).trim() : raw;
  };
};
function compare(a, b) {
  const an = a == null || a === '';
  const bn = b == null || b === '';
  if (an || bn) return an === bn ? 0 : an ? 1 : -1; // empty values always go last
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function Table({ cols, rows, rowKey, onRow, empty, emptyHint, rowClass, onContext, sortable = true }) {
  const [order, setOrder] = useState(null); // { key, dir: 1 | -1 }
  if (!rows || rows.length === 0) {
    return (
      <div className="empty">
        <strong>{empty || 'Nothing here yet'}</strong>
        {emptyHint}
      </div>
    );
  }
  const active = order && cols.find((c) => c.key === order.key);
  const canSort = (c) => (sortable ? sortValue(c) : null); // a tree keeps its own order
  const get = active && canSort(active);
  let shown = rows;
  if (get) {
    shown = rows.map((r, i) => [r, i]).sort((x, y) => {
      const xv = get(x[0]);
      const yv = get(y[0]);
      const xe = xv == null || xv === '';
      const ye = yv == null || yv === '';
      if (xe || ye) return xe === ye ? x[1] - y[1] : xe ? 1 : -1;
      return compare(xv, yv) * order.dir || x[1] - y[1];
    }).map((x) => x[0]);
  }
  const cycle = (key) => setOrder((o) => (!o || o.key !== key ? { key, dir: 1 } : o.dir === 1 ? { key, dir: -1 } : null));
  return (
    <div className="table-wrap">
      <table className="t">
        <thead>
          <tr>
            {cols.map((c) => {
              const on = order && order.key === c.key && get;
              return (
                <th key={c.key} className={`${c.right ? 'r' : ''} ${c.wrapHead ? 'wrap' : ''} ${c.center ? 'c' : ''} ${c.hideBelow ? `hide-below-${c.hideBelow}` : ''}`} style={c.width ? { width: c.width } : undefined} aria-sort={on ? (order.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  {canSort(c) ? (
                    <button type="button" className={`th-sort ${on ? 'on' : ''}`} onClick={() => cycle(c.key)} title={`Sort by ${typeof c.head === 'string' ? c.head.toLowerCase() : 'this column'}`}>
                      <Explained label={c.help || c.head}>{c.head}</Explained>
                      <span className="arrow" aria-hidden="true">{on ? (order.dir === 1 ? '▲' : '▼') : '↕'}</span>
                    </button>
                  ) : <Explained label={c.help || c.head}>{c.head}</Explained>}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={rowKey ? rowKey(r) : i} className={`${onRow ? 'click' : ''} ${rowClass ? rowClass(r) : ''}`} onClick={onRow ? () => onRow(r) : undefined} onContextMenu={onContext ? (e) => onContext(r, e) : undefined}>
              {(() => {
                // a column may say "for this row I span n columns" (colSpan), and the next n-1 are skipped
                const cells = [];
                for (let ci = 0; ci < cols.length; ci++) {
                  const c = cols[ci];
                  const span = c.colSpan ? Math.max(1, Math.min(cols.length - ci, c.colSpan(r) || 1)) : 1;
                  cells.push(
                    <td key={c.key} colSpan={span > 1 ? span : undefined} className={`${c.right ? 'r' : ''} ${c.cls || ''} ${c.hideBelow ? `hide-below-${c.hideBelow}` : ''}`} data-label={typeof c.head === 'string' ? c.head : ''}>
                      {c.cell ? c.cell(r) : r[c.key]}
                    </td>
                  );
                  ci += span - 1;
                }
                return cells;
              })()}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const meterMetric = (label, metric) => {
  if (metric) return metric;
  const l = String(label || '').toLowerCase();
  return /process|load/.test(l) ? 'cpu' : /memory/.test(l) ? 'mem' : /disk|space|storage/.test(l) ? 'disk' : '';
};

// progress: the bar shows how far a job has got, where 100% is good news. It keeps one
// calm color instead of turning amber and red as it fills.
export function Meter({ label, value, text, compact, metric, progress }) {
  const v = Math.max(0, Math.min(100, value || 0));
  const tone = progress ? '' : v >= 92 ? 'bad' : v >= 80 ? 'warn' : '';
  return (
    <div className={`meter ${tone} ${compact ? 'compact' : ''} ${progress ? 'progress' : `m-${meterMetric(label, metric)} ${v >= 60 ? 'lvl-mid' : 'lvl-low'}`}`} role="meter" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label || text}>
      <div className="meter-top">
        {label && <span className="lbl">{label}</span>}
        <span className="num">{text != null ? text : `${Math.round(v)}%`}</span>
      </div>
      <div className="meter-bar">
        <i style={{ width: `${v}%` }} />
      </div>
    </div>
  );
}

export function Status({ tone = 'off', children }) {
  return <span className={`status ${tone}`}>{children}</span>;
}

export function Facts({ items }) {
  return (
    <dl className="facts">
      {items
        .filter((x) => x && x[1] != null && x[1] !== '')
        .map(([k, v]) => (
          <div key={k}>
            <dt><Explained label={k}>{k}</Explained></dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([id, label]) => (
        <button key={id} role="tab" aria-selected={value === id} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }) {
  return (
    <label className="switch" title={label}>
      <input type="checkbox" checked={!!checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} onClick={(e) => e.stopPropagation()} />
      <span />
    </label>
  );
}

export function Search({ value, onChange, placeholder }) {
  return (
    <span className="search-wrap">
      <input className="search" type="text" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Search" onKeyDown={(e) => e.key === 'Escape' && onChange('')} />
      {value && (
        <button type="button" className="search-x" aria-label="Clear search" title="Clear" onClick={() => onChange('')}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        </button>
      )}
    </span>
  );
}

// The row's quiet "more" button: three dots that open the same list as
// right-clicking the row, so a table keeps one action column instead of a row of buttons.
export function MoreBtn({ label, items }) {
  const ui = useUI();
  return (
    <button
      type="button"
      className="btn sm more-btn"
      aria-label={label}
      title="Everything you can do with it. Right-clicking the row opens the same list."
      onClick={(e) => {
        e.stopPropagation();
        const b = e.currentTarget.getBoundingClientRect();
        ui.menu({ preventDefault() {}, stopPropagation() {}, clientX: b.right - 8, clientY: b.bottom + 4 }, typeof items === 'function' ? items() : items);
      }}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="3" r="1.5" fill="currentColor" /><circle cx="8" cy="8" r="1.5" fill="currentColor" /><circle cx="8" cy="13" r="1.5" fill="currentColor" /></svg>
    </button>
  );
}

export function Btn({ kind = '', sm, onClick, children, ...rest }) {
  return (
    <button
      type="button"
      className={`btn ${kind} ${sm ? 'sm' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick && onClick(e);
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ---------- Markdown (small and safe: builds elements, never raw HTML) ---------- */
function mdInline(text, keyBase) {
  const out = [];
  const re = /(\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\n]+)\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)]+))/g;
  let last = 0;
  let m;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${k++}`;
    if (m[2] || m[3]) out.push(<strong key={key}>{m[2] || m[3]}</strong>);
    else if (m[4]) out.push(<em key={key}>{m[4]}</em>);
    else if (m[5]) out.push(<code key={key}>{m[5]}</code>);
    else if (m[6]) out.push(<a key={key} href={m[7]} target="_blank" rel="noreferrer noopener">{m[6]}</a>);
    else if (m[8]) out.push(<a key={key} href={m[8]} target="_blank" rel="noreferrer noopener">{m[8]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
export function Md({ text }) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push(<pre key={blocks.length} className="log" style={{ maxHeight: 'none' }}>{buf.join('\n')}</pre>);
    } else if (/^#{1,6}\s/.test(l)) {
      const lvl = l.match(/^#+/)[0].length;
      blocks.push(React.createElement(`h${Math.min(6, lvl + 2)}`, { key: blocks.length, className: 'md-h' }, mdInline(l.replace(/^#+\s+/, ''), `h${i}`)));
      i++;
    } else if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d+[.)]\s+/.test(l);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const raw = lines[i++];
        items.push({ text: raw.replace(/^\s*([-*+]|\d+[.)])\s+/, ''), deep: /^\s{2,}/.test(raw) });
      }
      // an indented item is shown one step in, which is enough for the two-level lists release notes use
      blocks.push(React.createElement(ordered ? 'ol' : 'ul', { key: blocks.length }, items.map((it, k) => <li key={k} style={it.deep ? { marginLeft: 22, listStyleType: 'circle' } : undefined}>{mdInline(it.text, `l${i}-${k}`)}</li>)));
    } else if (/^\s*(---+|\*\*\*+)\s*$/.test(l)) {
      blocks.push(<hr key={blocks.length} />);
      i++;
    } else if (l.trim() === '') {
      i++;
    } else {
      const buf = [];
      while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,6}\s|```|\s*([-*+]|\d+[.)])\s+)/.test(lines[i])) buf.push(lines[i++]);
      blocks.push(<p key={blocks.length}>{buf.flatMap((b, k) => (k ? [<br key={`br${k}`} />, ...mdInline(b, `p${i}-${k}`)] : mdInline(b, `p${i}-${k}`)))}</p>);
    }
  }
  return <div className="md">{blocks}</div>;
}

/* ---------- Copy to clipboard ---------- */

// Browsers only offer the modern clipboard to pages served over https or from localhost,
// and Tandem is usually opened by plain http on a LAN address. So fall back to the older
// way: select the text in a hidden box and ask the browser to copy the selection.
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const host = document.querySelector('dialog[open]') || document.body; // an open dialog traps focus
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
  host.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {}
  host.removeChild(ta);
  return ok;
}

// A block of text (a command, a path) with a one-click Copy button.
export function CopyBox({ text, label = 'Copy' }) {
  const [state, setState] = useState('');
  const go = async () => {
    setState((await copyText(text)) ? 'done' : 'fail');
    setTimeout(() => setState(''), 2200);
  };
  return (
    <div className="copybox">
      <pre className="log">{text}</pre>
      <button type="button" className={`btn sm ${state}`} onClick={go} aria-live="polite">
        {state === 'done' ? 'Copied' : state === 'fail' ? 'Select it and press Ctrl+C' : label}
      </button>
    </div>
  );
}

/* ---------- Dialogs, forms, toasts ---------- */

const Ctx = createContext(null);
export const useUI = () => useContext(Ctx);

function Modal({ wide, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dlg ${wide ? 'wide' : ''}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}

// checks: [{ name, label, help, value }] adds tick boxes; the dialog then resolves with
// { name: true|false, ... } instead of plain true.
function ConfirmDialog({ spec, done }) {
  const [typed, setTyped] = useState('');
  const [ticks, setTicks] = useState(() => Object.fromEntries((spec.checks || []).map((c) => [c.name, !!c.value])));
  const ok = !spec.typed || typed.trim() === spec.typed;
  return (
    <Modal onClose={() => done(false)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) done(spec.checks ? ticks : true);
        }}
      >
        <div className="dlg-body">
          <h2>{spec.title}</h2>
          {spec.body && <p>{spec.body}</p>}
          {(spec.checks || []).map((c) => (
            <div className="field check" key={c.name}>
              <label>
                <input type="checkbox" checked={!!ticks[c.name]} onChange={(e) => setTicks((t) => ({ ...t, [c.name]: e.target.checked }))} />
                <span>{c.label}{c.help && <span className="help" style={{ display: 'block' }}>{c.help}</span>}</span>
              </label>
            </div>
          ))}
          {spec.warning && <div className="danger-note" style={spec.checks ? { marginTop: 14 } : undefined}>{spec.warning}</div>}
          {spec.typed && (
            <div className="field">
              <label htmlFor="confirm-typed">
                Type <span className="mono">{spec.typed}</span> to confirm
              </label>
              <input id="confirm-typed" type="text" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </div>
          )}
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn" onClick={() => done(false)}>
            Cancel
          </button>
          <button type="submit" className={`btn primary ${spec.danger ? 'danger' : ''}`} disabled={!ok}>
            {spec.action || 'Confirm'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// fields: [{ name, label, type: text|number|select|checkbox, value, options: [[value,label]], help, required, placeholder }]
function FormDialog({ spec, done }) {
  const [vals, setVals] = useState(() => Object.fromEntries(spec.fields.map((f) => [f.name, f.value ?? (f.type === 'checkbox' ? false : '')])));
  const set = (k, v) => setVals((s) => ({ ...s, [k]: v }));
  // A field with show(vals) only appears (and only counts as required) while that returns true.
  const fields = spec.fields.filter((f) => !f.show || f.show(vals));
  const txt = (x) => (typeof x === 'function' ? x(vals) : x);
  const missing = fields.some((f) => f.required && (vals[f.name] === '' || vals[f.name] == null));
  return (
    <Modal onClose={() => done(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!missing) done(vals);
        }}
      >
        <div className="dlg-body">
          <h2>{spec.title}</h2>
          {spec.body && <p>{spec.body}</p>}
          {fields.map((f, i) =>
            f.type === 'checkbox' ? (
              <div className="field check" key={f.name}>
                <label>
                  <input type="checkbox" checked={!!vals[f.name]} onChange={(e) => set(f.name, e.target.checked)} />
                  <span>
                    {txt(f.label)}
                    {f.help && <span className="help" style={{ display: 'block' }}>{txt(f.help)}</span>}
                  </span>
                </label>
              </div>
            ) : (
              <div className="field" key={f.name}>
                <label htmlFor={`f-${f.name}`}>{txt(f.label)}</label>
                {f.type === 'textarea' ? (
                  <textarea id={`f-${f.name}`} rows={f.rows || 9} placeholder={f.placeholder} value={vals[f.name]} onChange={(e) => set(f.name, e.target.value)} style={{ fontFamily: 'var(--mono)', fontSize: 13, resize: 'vertical' }} />
                ) : f.type === 'select' ? (
                  <select id={`f-${f.name}`} value={vals[f.name]} onChange={(e) => set(f.name, e.target.value)}>
                    {f.options.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`f-${f.name}`}
                    type={f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : 'text'}
                    autoFocus={i === 0}
                    autoComplete={f.type === 'password' ? 'new-password' : 'off'}
                    min={f.min}
                    placeholder={f.placeholder}
                    value={vals[f.name]}
                    onChange={(e) => set(f.name, e.target.value)}
                  />
                )}
                {f.help && <div className="help">{txt(f.help)}</div>}
              </div>
            )
          )}
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn" onClick={() => done(null)}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={missing}>
            {spec.action || 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ViewDialog({ spec, done }) {
  return (
    <Modal wide onClose={() => done()}>
      <div className="dlg-body">
        <h2>{spec.title}</h2>
        {spec.content}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn primary" onClick={() => done()}>
          Close
        </button>
      </div>
    </Modal>
  );
}

export function UIProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [menu, setMenu] = useState(null);
  const [tip, setTip] = useState(null);
  const showTip = useCallback((el, entry) => {
    if (!el || !entry) return setTip(null);
    const r = el.getBoundingClientRect();
    const w = Math.min(300, window.innerWidth - 16);
    let x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    let y = r.bottom + 8;
    const above = y + 130 > window.innerHeight;
    if (above) y = r.top - 8;
    // inside a dialog the tip must live in the dialog, which sits above the page
    const host = el.closest('dialog[open]');
    if (host) {
      const hr = host.getBoundingClientRect();
      x = x - hr.left + host.scrollLeft;
      y = y - hr.top + host.scrollTop;
    }
    setTip({ x, y, w, above, entry, host });
  }, []);
  useEffect(() => {
    if (!tip) return undefined;
    const close = () => setTip(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('hashchange', close);
    };
  }, [tip]);
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const key = (e) => e.key === 'Escape' && close();
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);

  // Right-click anywhere sensible. A table row or card that has no menu of its
  // own gets one built from what is already on it: its buttons and its links. So
  // the menu can never offer something the page itself does not.
  // Hold Shift to get the browser's own menu instead.
  useEffect(() => {
    const SCOPE = '.t tbody tr, .script-card, .pool-card, .stack-card, .bay, .figure, [data-ctx]';
    const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
    const short = (t, n = 34) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
    const onCtx = (e) => {
      if (e.defaultPrevented || e.shiftKey) return;
      const t = e.target;
      if (!t || !t.closest || t.closest('input, textarea, select, [contenteditable], .xterm, canvas, dialog, .ctx')) return;
      if (String(window.getSelection && window.getSelection()).trim()) return;
      const scope = t.closest(SCOPE);
      if (!scope) return;
      const mine = (el) => el.closest(SCOPE) === scope;
      const items = [];
      const seen = new Set();
      const add = (label, onClick, extra) => {
        if (!label || seen.has(label)) return;
        seen.add(label);
        items.push({ label, onClick, ...extra });
      };
      if (scope.matches('tr.click, .click, a.figure, button.bay, [role="link"]')) add(scope.getAttribute('data-ctx-open') || 'Open', () => scope.click());
      const danger = [];
      scope.querySelectorAll('button, a.btn').forEach((b) => {
        if (!mine(b) || b.classList.contains('th-sort') || b.offsetParent === null) return;
        const label = text(b) || b.getAttribute('aria-label') || b.title || '';
        if (!label || label.length > 40) return;
        const it = [label.replace(/\s*[▾▼]$/, ''), () => b.click(), { disabled: b.disabled, danger: /\b(danger|bad)\b/.test(b.className) }];
        // ordinary things first, destructive ones last
        if (it[2].danger) danger.push(it);
        else add(...it);
      });
      let links = 0;
      scope.querySelectorAll('a[href]').forEach((a) => {
        if (!mine(a) || a === scope || a.classList.contains('btn') || links >= 4) return;
        const label = text(a);
        if (!label) return;
        links++;
        add(`Go to ${short(label, 28)}`, () => a.click());
      });
      const out = [...items];
      if (danger.length) {
        if (out.length) out.push('-');
        danger.forEach(([label, onClick, extra]) => !seen.has(label) && seen.add(label) && out.push({ label, onClick, ...extra }));
      }
      if (!out.length) return;
      e.preventDefault();
      const w = 250;
      const h = out.reduce((n, it) => n + (it === '-' ? 13 : 34), 16);
      setMenu({ x: Math.max(8, Math.min(e.clientX, window.innerWidth - w - 8)), y: Math.max(8, Math.min(e.clientY, window.innerHeight - h - 8)), items: out, host: openDialog() });
    };
    document.addEventListener('contextmenu', onCtx);
    return () => document.removeEventListener('contextmenu', onCtx);
  }, []);

  const open = useCallback(
    (kind, spec) =>
      new Promise((resolve) => {
        setDialog({
          kind,
          spec,
          done: (v) => {
            setDialog(null);
            resolve(v);
          },
        });
      }),
    []
  );
  const toast = useCallback((msg, tone = 'good') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, msg, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'bad' ? 9000 : 4000);
  }, []);
  // Run an action, show the outcome as a toast, return true on success.
  const act = useCallback(
    async (fn, okMsg) => {
      try {
        await fn();
        if (okMsg) toast(okMsg);
        return true;
      } catch (e) {
        // the browser could not reach Tandem at all (it was restarting, or the network dropped)
        const lost = e instanceof TypeError || /NetworkError|Failed to fetch|Load failed/i.test(String(e && e.message));
        toast(lost ? 'Tandem did not answer, so the result is unknown. Tandem may have been restarting. Whatever you started may still have gone through: look at the page again in a moment before trying again.' : e.message || 'Something went wrong', 'bad');
        return false;
      }
    },
    [toast]
  );

  const ui = {
    confirm: (spec) => open('confirm', spec),
    ask: (spec) => open('form', spec),
    view: (spec) => open('view', spec),
    // Free-form dialog: render(close) returns the content; resolves with whatever close() is given.
    custom: (render) => open('custom', render),
    toast,
    act,
    tip: showTip,
    // Right-click menu. items: [{ label, onClick, danger, disabled }] or '-' for a divider.
    menu: (e, items) => {
      // drop what is switched off, then any divider left at an end or next to another one
      const list = items.filter(Boolean).filter((it, k, arr) => it !== '-' || (k > 0 && arr[k - 1] !== '-')).filter((it, k, arr) => it !== '-' || k < arr.length - 1);
      if (!list.length) return;
      e.preventDefault();
      e.stopPropagation();
      const w = 230;
      const h = list.length * 34 + 16;
      let x = e.clientX;
      let y = e.clientY;
      const at = e.currentTarget || e.target;
      if (!x && !y && at && at.getBoundingClientRect) {
        const r = at.getBoundingClientRect();
        x = r.left;
        y = r.bottom + 4;
      }
      setMenu({ x: Math.max(8, Math.min(x, window.innerWidth - w - 8)), y: Math.max(8, Math.min(y, window.innerHeight - h - 8)), items: list, host: openDialog() });
    },
  };

  return (
    <Ctx.Provider value={ui}>
      {children}
      {dialog && dialog.kind === 'confirm' && <ConfirmDialog spec={dialog.spec} done={dialog.done} />}
      {dialog && dialog.kind === 'form' && <FormDialog spec={dialog.spec} done={dialog.done} />}
      {dialog && dialog.kind === 'view' && <ViewDialog spec={dialog.spec} done={dialog.done} />}
      {dialog && dialog.kind === 'custom' && <Modal wide onClose={() => dialog.done(null)}>{dialog.spec(dialog.done)}</Modal>}
      {menu && createPortal(
        <div className="ctx" role="menu" popover="manual" ref={(el) => { try { if (el && !el.matches(':popover-open')) el.showPopover(); } catch { /* older browser: plain fixed position */ } }} style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
          {menu.items.map((it, i) =>
            it === '-' ? (
              <div key={i} className="ctx-sep" />
            ) : (
              <button key={i} type="button" role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.disabled} onClick={() => { setMenu(null); it.onClick && it.onClick(); }}>
                {it.label}
              </button>
            )
          )}
        </div>,
        menu.host || document.body
      )}
      {tip && createPortal(
        <div className={`tip ${tip.above ? 'above' : ''}`} role="tooltip" style={{ left: tip.x, top: tip.y, width: tip.w, position: tip.host ? 'absolute' : 'fixed' }}>
          <b>{tip.entry.title}</b>
          {tip.entry.text}
        </div>,
        tip.host || document.body
      )}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
