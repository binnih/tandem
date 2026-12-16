// Docker health check: asks /api/health over whichever protocol Tandem serves.
import http from 'node:http';
import https from 'node:https';

const tls = !!(process.env.TLS_CERT && process.env.TLS_KEY);
const port = process.env.PORT || 8080;
(tls ? https : http)
  .get({ host: '127.0.0.1', port, path: '/api/health', rejectUnauthorized: false, timeout: 4000 }, (res) => process.exit(res.statusCode === 200 ? 0 : 1))
  .on('error', () => process.exit(1))
  .on('timeout', () => process.exit(1));
