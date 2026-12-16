'use strict';
// Only fixed, explicitly public response shapes. No credentials or request-derived keys.
const BUCKET = 'seosa-price-history';
const MAX_BYTES = 2 * 1024 * 1024;
const REFRESH = Symbol('public snapshot refresh');
const ROUTES = Object.freeze({
  init: { ttl: 300, query: {} },
  todayDrop60: { ttl: 120, query: { view: 'today-drop', limit: '60' } }
});
let client;
function day(now) { return new Date(now + 9 * 3600000).toISOString().slice(0, 10); }
function enabled() { return process.env.SEOSA_R2_PUBLIC_CACHE_ENABLED === '1'; }
function namespace() {
  // In a deployment its own environment always wins over a CLI target.
  if (process.env.VERCEL_ENV) return process.env.VERCEL_ENV === 'production' ? 'production' : 'preview';
  return process.env.SEOSA_PUBLIC_CACHE_TARGET === 'production' ? 'production' : 'preview';
}
function key(route) {
  if (!Object.hasOwn(ROUTES, route)) throw new Error('Unknown public cache route');
  return 'public-cache/v1/' + namespace() + '/' + route + '.json';
}
function ttl(route) {
  const n = Number(process.env.SEOSA_PUBLIC_CACHE_MAX_AGE_SECONDS);
  // Longer freshness windows require a separate explicit rollout decision.
  return Number.isInteger(n) && n > 0 ? Math.min(n, 1800) : ROUTES[route].ttl;
}
function matches(route, req) {
  if (!Object.hasOwn(ROUTES, route) || !req || req.method !== 'GET' || req[REFRESH]) return false;
  const headers = req.headers || {};
  if (Object.keys(headers).some(k => /^(authorization|cookie)$/i.test(k) && headers[k])) return false;
  const q = req.query || {}, expected = ROUTES[route].query;
  return Object.keys(q).length === Object.keys(expected).length &&
    Object.keys(expected).every(k => q[k] === expected[k]);
}
function validBody(route, body, now) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || body.error || body.pending) return false;
  if (route === 'init') return Array.isArray(body.popular) && Array.isArray(body.priceDrop) &&
    !!body.daily && Array.isArray(body.daily.products) && body.daily.products.length > 0;
  if (route === 'todayDrop60') {
    const s = body.stats;
    return body.view === 'today-drop' && Array.isArray(body.items) &&
      Number.isInteger(body.total) && body.total >= body.items.length &&
      body.items.length === Math.min(60, body.total) && body.nextCursor === null &&
      !!s && s.kstDate === day(now) && s.todayPartial === false &&
      !s.priorTimedOut && !s.priorCapped && !s.priorAborted && !s.priorSkipped && !s.priorErrors &&
      !s.optionLinkFailed && s.cardTextRows !== -1;
  }
  return false;
}
function envelope(route, body, now = Date.now()) {
  if (!validBody(route, body, now)) throw new Error('Incomplete public response');
  return { version: 1, route, generatedAt: now, kstDate: day(now), body };
}
function decode(route, value, now = Date.now()) {
  if (!value || value.version !== 1 || value.route !== route || !Number.isSafeInteger(value.generatedAt) ||
      value.generatedAt > now || value.kstDate !== day(now) || value.kstDate !== day(value.generatedAt) ||
      now - value.generatedAt >= ttl(route) * 1000 || !validBody(route, value.body, now)) return null;
  return { body: value.body, remaining: Math.floor((ttl(route) * 1000 - (now - value.generatedAt)) / 1000) };
}
function s3() {
  if (client) return client;
  const { R2_ACCOUNT_ID: account, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_BUCKET: bucket } = process.env;
  if (!account || !/^[0-9a-f]{32}$/i.test(account) || !accessKeyId || !secretAccessKey || bucket !== BUCKET) throw new Error('Private R2 credentials unavailable');
  const { S3Client } = require('@aws-sdk/client-s3');
  return client = new S3Client({ region: 'auto', endpoint: 'https://' + account + '.r2.cloudflarestorage.com',
    credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true, maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
}
async function readObject(objectKey) {
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const r = await s3().send(new GetObjectCommand({ Bucket: BUCKET, Key: objectKey }), { abortSignal: AbortSignal.timeout(800) });
  if (!Number.isFinite(r.ContentLength) || r.ContentLength > MAX_BYTES || r.ContentLength < 1) {
    if (r.Body && typeof r.Body.destroy === 'function') r.Body.destroy();
    return null;
  }
  const chunks = []; let bytes = 0;
  for await (const chunk of r.Body) {
    const b = Buffer.from(chunk); bytes += b.length;
    if (bytes > MAX_BYTES) { if (typeof r.Body.destroy === 'function') r.Body.destroy(); return null; }
    chunks.push(b);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function read(route) { return decode(route, await readObject(key(route))); }
async function serve(route, req, res, reader = read) {
  if (!enabled() || !matches(route, req)) return false;
  let timer;
  try {
    const hit = await Promise.race([reader(route), new Promise(resolve => { timer = setTimeout(() => resolve(null), 900); })]);
    if (!hit || hit.remaining < 1) return false;
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=' + Math.min(ROUTES[route].ttl, hit.remaining));
    res.setHeader('X-Seosa-Public-Cache', 'r2');
    res.json(hit.body);
    return true;
  } catch (_) {
    // Never replace a valid live response with a cache error.
    return false;
  } finally { clearTimeout(timer); }
}
async function publish(route, body, generatedAt) {
  if (process.env.SEOSA_PUBLIC_CACHE_PUBLISH !== '1') throw new Error('Snapshot publishing is disabled');
  const value = envelope(route, body, generatedAt);
  return putObject(key(route), value, 15000);
}
// Conditional writes prevent an older overlapping collector/request from
// replacing a newer snapshot. Never write any archive key.
function writeCondition(head, generatedAt) {
  if (!head) return { IfNoneMatch: '*' };
  const old = Number(head.Metadata && head.Metadata['generated-at']);
  if (Number.isFinite(old) && old >= generatedAt) return null;
  return typeof head.ETag === 'string' && head.ETag ? { IfMatch: head.ETag } : null;
}
async function putObject(objectKey, value, timeoutMs = 800) {
  if (!/^public-cache\/v[12]\/(?:production|preview)\/(?:init\.json|todayDrop60\.json|(?:history|product|page)\/[a-f0-9]{64}\.json)$/.test(objectKey)) throw new Error('Invalid public snapshot key');
  if (!Number.isSafeInteger(value.generatedAt)) throw new Error('Invalid snapshot time');
  const raw = Buffer.from(JSON.stringify(value));
  if (raw.length > MAX_BYTES) throw new Error('Public snapshot exceeds size limit');
  const { HeadObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
  const opts = { abortSignal: AbortSignal.timeout(timeoutMs) };
  const location = { Bucket: BUCKET, Key: objectKey };
  let head;
  try { head = await s3().send(new HeadObjectCommand(location), opts); }
  catch (e) { if (e.$metadata?.httpStatusCode !== 404 && e.name !== 'NotFound' && e.name !== 'NoSuchKey') throw e; }
  const condition = writeCondition(head, value.generatedAt);
  if (!condition) return false;
  try {
    await s3().send(new PutObjectCommand({ ...location, ...condition, Body: raw, ContentType: 'application/json',
      CacheControl: 'private, no-store', Metadata: { 'generated-at': String(value.generatedAt) } }), opts);
    return true;
  } catch (e) { if (e.$metadata?.httpStatusCode === 412 || e.name === 'PreconditionFailed') return false; throw e; }
}
function runtimeWriteEnabled() {
  return enabled() && process.env.SEOSA_R2_PUBLIC_CACHE_READTHROUGH === '1' &&
    ['production', 'preview'].includes(process.env.VERCEL_ENV) &&
    !!process.env.R2_ACCOUNT_ID && !!process.env.R2_ACCESS_KEY_ID &&
    !!process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET === BUCKET;
}
// Fixed-key demand fill. Capture only the existing strict public handler; no user
// credentials are copied. A failed capture returns to the original live path.
const inflight = new Map();
const retryAfter = new Map();
async function serveOrFill(route, req, res, handler) {
  if (await serve(route, req, res)) return true;
  if (!runtimeWriteEnabled() || !matches(route, req) || (retryAfter.get(route) || 0) > Date.now()) return false;
  let pending = inflight.get(route);
  if (!pending) {
    pending = (async () => {
      const started = Date.now();
      let code = 200, body;
      const out = { setHeader() {}, status(n) { code = n; return this; }, json(v) { body = v; return this; }, end() { return this; } };
      try {
        await handler({ method: 'GET', headers: {}, query: { ...ROUTES[route].query }, [REFRESH]: true }, out);
        if (code !== 200) return null;
        const value = envelope(route, body, started);
        if (!decode(route, value)) return null;
        try { await putObject(key(route), value); } catch (_) { retryAfter.set(route, Date.now() + 30000); }
        return decode(route, value);
      } catch (_) { return null; }
    })().finally(() => inflight.delete(route));
    inflight.set(route, pending);
  }
  const hit = await pending;
  if (!hit || hit.remaining < 1) { retryAfter.set(route, Date.now() + 30000); return false; }
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=' + Math.min(ROUTES[route].ttl, hit.remaining));
  res.setHeader('X-Seosa-Public-Cache', 'fill');
  res.json(hit.body);
  return true;
}
module.exports = { ROUTES, REFRESH, day, key, matches, envelope, decode, serve, publish, serveOrFill,
  enabled, namespace, runtimeWriteEnabled, readObject, putObject, writeCondition };
