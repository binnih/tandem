import fs from 'node:fs';

const env = process.env;

function bool(v, dflt) {
  if (v == null || v === '') return dflt;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

function tlsFiles(cert, key) {
  if (!cert && !key) return null;
  if (!cert || !key) throw new Error('HTTPS needs both TLS_CERT and TLS_KEY (paths to the certificate and its key).');
  try {
    return { cert: fs.readFileSync(cert), key: fs.readFileSync(key) };
  } catch (e) {
    throw new Error(`Cannot read the HTTPS certificate or key: ${e.message}`);
  }
}

export const config = {
  port: Number(env.PORT) || 8080,
  // Optional HTTPS: paths to a certificate (full chain) and its key, in PEM. Needed for
  // "Install app" on Android and desktop browsers, which only offer it over HTTPS.
  tls: tlsFiles(env.TLS_CERT, env.TLS_KEY),
  demo: bool(env.DEMO_MODE, false),
  readOnly: bool(env.READ_ONLY, false),
  shell: bool(env.ENABLE_SHELL, false),
  communityScripts: bool(env.COMMUNITY_SCRIPTS, true),
  // Public demo: start over with fresh sample data every N minutes (0 = never).
  demoResetMinutes: Math.max(0, Number(env.DEMO_RESET_MINUTES) || 0),
  scriptIcons: bool(env.SCRIPT_ICONS, true),
  // Downloading and uploading files through the file browser.
  fileTransfer: bool(env.FILE_TRANSFER, true),
  allowedHosts: (env.ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  updateCheck: {
    enabled: bool(env.UPDATE_CHECK, true),
    url: (env.UPDATE_CHECK_URL || `https://api.github.com/repos/${(env.TANDEM_REPO || 'serversathome/tandem').trim()}/releases/latest`).trim(),
  },
  docker: { host: (env.DOCKER_HOST || '').trim(), enabled: bool(env.DOCKER_ENABLED, true) },
  // Where the list of servers is kept. Mount a volume here.
  dataDir: (env.DATA_DIR || '/data').trim(),
};
