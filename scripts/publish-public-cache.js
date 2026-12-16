'use strict';
// Explicit publisher. By default this script performs NO database or R2 requests.
const cache = require('../api/_public-cache');
async function capture(route) {
  const handler = route === 'init' ? require('../api/init') : require('../api/hotdeals');
  const req = { method: 'GET', headers: {}, query: { ...cache.ROUTES[route].query }, [cache.REFRESH]: true };
  let status = 200, body;
  const res = { setHeader() {}, status(code) { status = code; return this; }, json(value) { body = value; return this; }, end() { return this; } };
  const started = Date.now();
  await handler(req, res);
  if (status !== 200 || cache.day(started) !== cache.day(Date.now())) throw new Error('Snapshot capture failed or crossed KST midnight');
  cache.envelope(route, body, started);
  return { body, generatedAt: started };
}
async function main() {
  if (process.env.SEOSA_PUBLIC_CACHE_PUBLISH !== '1') {
    console.log('Public snapshot publishing disabled; no requests made.');
    return;
  }
  // Never run against production without an explicit target and separate writer flag.
  if (!['preview', 'production'].includes(process.env.SEOSA_PUBLIC_CACHE_TARGET)) throw new Error('Specify snapshot target');
  if (process.env.SEOSA_PUBLIC_CACHE_TARGET === 'production' && process.env.SEOSA_PUBLIC_CACHE_ALLOW_PRODUCTION !== '1') throw new Error('Production publishing not approved');
  if (process.env.VERCEL_ENV) throw new Error('Run the publisher only from an explicit CLI or collection job');
  process.env.SEOSA_DB_READONLY = '1';
  process.env.SEOSA_DB_READONLY_RPC = 'price_history_prior_obs';
  let failed = false;
  for (const route of Object.keys(cache.ROUTES)) {
    try {
      const { body, generatedAt } = await capture(route);
      const written = await cache.publish(route, body, generatedAt);
      console.log(written ? 'Published public snapshot:' : 'Snapshot superseded:', route);
    } catch (_) {
      failed = true;
      console.warn('Public snapshot not refreshed:', route);
    }
  }
  if (failed) throw new Error('One or more public snapshots failed');
}
if (require.main === module) main().catch(() => { console.error('Public snapshot refresh failed; live fallback remains available.'); process.exitCode = 1; });
module.exports = { capture, main };
