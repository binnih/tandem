const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function bytes(n, digits = 1) {
  if (n == null || isNaN(n)) return '-';
  let v = Number(n);
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(digits)} ${UNITS[i]}`;
}

export function pct(part, whole) {
  if (!whole) return 0;
  return Math.max(0, Math.min(100, (part / whole) * 100));
}

export function duration(sec) {
  if (sec == null || isNaN(sec)) return '-';
  sec = Math.floor(sec);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  const d = Math.floor(h / 24);
  return `${d} days`;
}

// Accepts unix seconds, unix ms, ISO strings, or TrueNAS {$date: ms}.
export function toDate(v) {
  if (v == null) return null;
  if (typeof v === 'object' && v.$date != null) return new Date(v.$date);
  if (typeof v === 'number') return new Date(v < 1e11 ? v * 1000 : v);
  const d = new Date(v);
  return isNaN(d) ? null : d;
}

export function when(v) {
  const d = toDate(v);
  if (!d) return '-';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function ago(v) {
  const d = toDate(v);
  if (!d) return '-';
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 0) return when(v);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// The folders a TrueNAS cloud sync task really copies. A task can point at a whole pool
// (/mnt/tank) and then limit itself with "include" patterns (/configs/**), so the path alone
// overstates what is copied.
export function cloudFolders(t) {
  const base = String((t && t.path) || '').replace(/\/+$/, '');
  const inc = Array.isArray(t && t.include) ? t.include.filter(Boolean) : [];
  if (!inc.length) return [base];
  const out = inc.map((p) => {
    const s = String(p).startsWith('/') ? String(p) : `/${p}`;
    const lit = s.split(/[*?[{]/)[0];
    // up to the last whole folder before any wildcard
    const dir = lit === s ? s.replace(/\/+$/, '') : lit.endsWith('/') ? lit.slice(0, -1) : lit.slice(0, lit.lastIndexOf('/'));
    return `${base}${dir}`;
  });
  return [...new Set(out)];
}

// TrueNAS records a failed scheduled task (cron job) as a failed job but raises no alert for
// it, unlike cloud sync, replication and rsync, which raise their own alerts (already shown).
// This finds the scheduled tasks whose most recent run failed.
// jobs: core.get_jobs (newest first); names: { cron } map of id -> label.
export const WATCHED_JOBS = ['cronjob.run'];
const JOB_WORD = { 'cronjob.run': 'Scheduled task', 'cloudsync.sync': 'Cloud sync', 'replication.run': 'Replication', 'rsynctask.run': 'Rsync task' };
export function failingJobs(jobs, names = {}) {
  const t = (v) => (v && v.$date != null ? v.$date : 0);
  const dayAgo = Date.now() - 86400000;
  const groups = new Map();
  for (const j of jobs || []) {
    if (!WATCHED_JOBS.includes(j.method)) continue;
    const key = `${j.method}:${(j.arguments || [])[0]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(j);
  }
  const out = [];
  for (const [key, list] of groups) {
    const done = list.filter((j) => j.state === 'SUCCESS' || j.state === 'FAILED').sort((a, b) => b.id - a.id);
    if (!done.length || done[0].state !== 'FAILED') continue;
    const id = (done[0].arguments || [])[0];
    const map = { 'cronjob.run': names.cron, 'cloudsync.sync': names.cloud, 'replication.run': names.repl, 'rsynctask.run': names.rsync }[done[0].method] || {};
    // a task that has since been deleted is history, not a problem
    if (names.cron && done[0].method === 'cronjob.run' && !Object.prototype.hasOwnProperty.call(map, id)) continue;
    const fromError = /CronTask "([^"]+)"/.exec(String(done[0].error || ''));
    const label = map[id] || (fromError ? fromError[1] : `#${id}`);
    const fails = done.filter((j) => j.state === 'FAILED' && t(j.time_finished) > dayAgo).length;
    const raw = String(done[0].error || '').replace(/^\[\w+\]\s*/, '');
    const code = /exited with (\d+)/.exec(raw);
    const why = code ? `it exits with code ${code[1]}${code[1] === '127' ? ' (a command or script it runs was not found)' : code[1] === '126' ? ' (a script it runs is not allowed to run)' : ''}` : raw.split('\n')[0].slice(0, 160);
    out.push({
      key, method: done[0].method, id,
      tone: done[0].method === 'cronjob.run' ? 'warn' : 'bad',
      text: `${JOB_WORD[done[0].method]} "${String(label).slice(0, 80)}" is failing: ${fails > 1 ? `${fails >= (jobs || []).length - 1 ? `${fails} or more` : fails} failed runs in the last day, ` : ''}${why}`,
      path: done[0].method === 'cronjob.run' ? '/tn/cron' : '/tn/protection',
    });
  }
  return out;
}

// Load average in words, measured against the machine's threads: the raw
// "1.8 1.78 1.65" means nothing to most people. The three numbers stay in the
// tooltip. Returns { text, title } or null.
export function loadWords(avg, threads) {
  if (!Array.isArray(avg) || !avg.length) return null;
  const [a1, a5, a15] = avg.map(Number);
  if (!Number.isFinite(a1)) return null;
  const n = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  const trend = Number.isFinite(a15) && a15 > 0.2 ? (a1 > a15 * 1.25 ? 'rising' : a1 < a15 * 0.75 ? 'easing off' : 'steady') : 'steady';
  const raw = [a1, a5, a15].filter(Number.isFinite).map((v) => v.toFixed(2)).join(', ');
  if (!threads) return { text: `${n(a1)}, ${trend}`, title: `Average number of programs wanting the processor over the last 1, 5 and 15 minutes: ${raw}.` };
  const per = a1 / threads;
  const level = per < 0.7 ? 'Light' : per <= 1 ? 'Busy' : 'Overloaded';
  const text = per <= 1 ? `${level}: ${n(a1)} of ${threads} threads busy, ${trend}` : `${level}: ${n(a1)} for ${threads} threads, work is queueing, ${trend}`;
  return { text, title: `Average number of programs wanting the processor over the last 1, 5 and 15 minutes: ${raw}. Up to ${threads} (its thread count) is fine on this machine; well above it means work is waiting its turn.` };
}

// TrueNAS writes some alert texts as HTML for its own web page ("...lost.<br><br>UPS
// Statistics: ..."). Tandem shows them as text: line breaks become real ones, any other
// tag goes, and the common entities are decoded.
export function alertText(a) {
  const raw = String((a && (a.formatted || a.text)) ?? a ?? '');
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// "Intel(R) Core(TM) i3-10105 CPU @ 3.70GHz" -> "Intel Core i3-10105", and its clock.
export const cpuName = (m) => String(m || 'Processor').replace(/\((R|TM|tm|r)\)/g, '').replace(/\s*CPU\b/, '').replace(/\s*@.*$/, '').replace(/\s+\d+-Core Processor/i, '').replace(/\s+/g, ' ').trim();
export const cpuClock = (m) => { const x = /@\s*([\d.]+)\s*GHz/i.exec(String(m || '')); return x ? `${x[1]} GHz` : ''; };
