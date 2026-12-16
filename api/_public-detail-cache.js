'use strict';
// Cache only stable, explicitly public Coupang identity routes. No raw request,
// user data, or arbitrary titles in object keys. Unknown inputs follow live code.
const crypto = require('node:crypto');
const C = require('./_public-cache');
const TTL = 300;
const PID = /^[1-9][0-9]{0,19}$/;
function spec(route, req) {
  if (!req || req.method !== 'GET' || req[C.REFRESH]) return null;
  const headers = req.headers || {};
  if (Object.keys(headers).some(k => /^(authorization|cookie)$/i.test(k) && headers[k])) return null;
  const q = req.query || {};
  const known = keys => Object.keys(q).every(k => keys.includes(k) && typeof q[k] === 'string');
  let id, identity;
  if (route === 'history') {
    if (!known(['title','productId','mall','vendorItemId','deal','fair']) || !PID.test(q.productId || '') ||
        q.mall !== '쿠팡' || !PID.test(q.vendorItemId || '') ||
        (q.title || '').length > 300 ||
        (q.deal !== undefined && q.deal !== '1') || (q.fair !== undefined && q.fair !== '1')) return null;
    id = q.productId;
    identity = [id, q.mall, q.vendorItemId, q.deal || '', q.fair || ''];
  } else if (route === 'product' || route === 'page') {
    const mallKey = route === 'page' ? 'm' : 'mall';
    if (!known(['__route','pid',mallKey]) || q.__route !== route ||
        !PID.test(q.pid || '') || (q[mallKey] !== undefined && q[mallKey] !== '쿠팡')) return null;
    id = q.pid;
    identity = [id, q[mallKey] || ''];
  } else return null;
  const digest = crypto.createHash('sha256').update(JSON.stringify([route, ...identity])).digest('hex');
  return { route, id, identity, digest, key: 'public-cache/v2/' + C.namespace() + '/' + route + '/' + digest + '.json' };
}
function revision() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA || '';
  return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}
function pointsValid(points) {
  return Array.isArray(points) && points.length > 0 && points.length <= 3000 &&
    points.every((p,i) => p && /^\d{4}-\d{2}-\d{2}$/.test(p.date) &&
      typeof p.price === 'number' && Number.isFinite(p.price) && p.price > 0 &&
      (!i || points[i-1].date < p.date));
}
function valid(s, body) {
  if (s.route === 'history') {
    const envelope = !!(s.identity[3] || s.identity[4]);
    if (!envelope) return pointsValid(body);
    return !!body && !Array.isArray(body) && pointsValid(body.points) &&
      (!s.identity[3] || body.deal != null) && (!s.identity[4] || body.fair != null);
  }
  if (s.route === 'product') return !!body && !!body.product && String(body.product.productId) === s.id &&
    body.product.mall === '쿠팡' && pointsValid(body.points) && !!body.deal && typeof body.indexable === 'boolean';
  if (s.route === 'page') return !!body && typeof body.html === 'string' && body.html.length > 100 &&
    typeof body.indexable === 'boolean';
  return false;
}
function encode(s, body, now = Date.now(), rev = revision()) {
  if (!rev || !valid(s, body)) return null;
  return { version: 2, digest: s.digest, revision: rev, generatedAt: now, kstDate: C.day(now), body };
}
function decode(s, e, now = Date.now(), rev = revision()) {
  if (!rev || !e || e.version !== 2 || e.digest !== s.digest || e.revision !== rev ||
      !Number.isSafeInteger(e.generatedAt) || e.generatedAt > now ||
      e.kstDate !== C.day(now) || e.kstDate !== C.day(e.generatedAt) ||
      now - e.generatedAt >= TTL * 1000 || !valid(s,e.body)) return null;
  return { body: e.body, remaining: Math.floor((TTL*1000 - (now-e.generatedAt))/1000) };
}
function routeSpec(route, req) { return C.enabled() && revision() ? spec(route, req) : null; }
async function serve(s, res, reader = C.readObject) {
  if (!s) return false;
  let timer;
  try {
    const e = await Promise.race([reader(s.key), new Promise(resolve => { timer = setTimeout(() => resolve(null), 900); })]);
    const hit = decode(s,e);
    if (!hit || hit.remaining < 1) return false;
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=' + hit.remaining);
    res.setHeader('X-Seosa-Public-Cache','r2');
    if (s.route === 'page') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      if (!hit.body.indexable) res.setHeader('X-Robots-Tag','noindex');
      res.status(200).end(hit.body.html);
    } else res.json(hit.body);
    return true;
  } catch (_) { return false; } finally { clearTimeout(timer); }
}
async function store(s, body, started, eligible, writer = C.putObject) {
  if (!s || !eligible || !C.runtimeWriteEnabled()) return false;
  const e = encode(s,body,started);
  if (!e || !decode(s,e)) return false;
  try { return (await writer(s.key,e)) === true; } catch (_) { return false; }
}
module.exports = { spec, routeSpec, encode, decode, serve, store, pointsValid };
