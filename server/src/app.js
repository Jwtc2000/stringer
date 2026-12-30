// HTTP API the STRINGER app talks to.
//   GET  /health            → { ok, subscriptions, lastPoll }
//   GET  /vapid-public-key  → { publicKey }
//   GET  /feed.json         → live fire calls and highway alerts for the app
//   POST /subscribe         { subscription, prefs, location?, timeZone? } — create or update
//   POST /unsubscribe       { endpoint }
//   POST /test              { endpoint } — send a test push to that phone

import http from 'node:http';
import { sanitizePrefs, sanitizeLocation, sanitizeTimeZone } from './matching.js';

const MAX_BODY = 16 * 1024;

function validSubscription(s) {
  if (!s || typeof s.endpoint !== 'string' || s.endpoint.length > 1024) return false;
  try { if (new URL(s.endpoint).protocol !== 'https:') return false; } catch { return false; }
  const k = s.keys || {};
  return typeof k.p256dh === 'string' && typeof k.auth === 'string' &&
    k.p256dh.length < 200 && k.auth.length < 100;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

export function createApp({ store, vapidPublicKey, send, allowedOrigins = [], status = () => ({}), feed = () => null }) {
  const allowAll = allowedOrigins.length === 0;

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const originOk = !origin || allowAll || allowedOrigins.includes(origin);
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (origin && originOk) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type';
      headers['Access-Control-Max-Age'] = '600';
    }
    const reply = (code, body) => { res.writeHead(code, headers); res.end(JSON.stringify(body)); };

    if (!originOk) return reply(403, { error: 'Origin not allowed' });
    if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }

    const path = new URL(req.url, 'http://x').pathname;
    try {
      if (req.method === 'GET' && path === '/health') {
        return reply(200, { ok: true, subscriptions: store.listSubscriptions().length, ...status() });
      }
      if (req.method === 'GET' && path === '/feed.json') {
        const body = feed();
        return body ? reply(200, body) : reply(503, { error: 'No feed data yet' });
      }
      if (req.method === 'GET' && path === '/vapid-public-key') {
        if (!vapidPublicKey) return reply(503, { error: 'Push is not set up on this server' });
        return reply(200, { publicKey: vapidPublicKey });
      }
      if (req.method === 'POST' && path === '/subscribe') {
        const body = await readJson(req);
        if (!validSubscription(body.subscription)) return reply(400, { error: 'Invalid subscription' });
        const created = store.upsertSubscription({
          subscription: { endpoint: body.subscription.endpoint, keys: { p256dh: body.subscription.keys.p256dh, auth: body.subscription.keys.auth } },
          prefs: sanitizePrefs(body.prefs),
          location: sanitizeLocation(body.location),
          timeZone: sanitizeTimeZone(body.timeZone)
        });
        return reply(created ? 201 : 200, { ok: true, created });
      }
      if (req.method === 'POST' && path === '/unsubscribe') {
        const body = await readJson(req);
        const removed = store.removeSubscription(String(body.endpoint || ''));
        return reply(200, { ok: true, removed });
      }
      if (req.method === 'POST' && path === '/test') {
        const body = await readJson(req);
        const sub = store.getSubscription(String(body.endpoint || ''));
        if (!sub) return reply(404, { error: 'Not subscribed' });
        const ok = await send(sub, {
          title: '⚡ P1 · 🔥 Structure Fire (TEST)',
          body: '📍 Background push works. This came from the STRINGER push server.',
          tag: 'stringer-push-test', url: './'
        });
        return ok ? reply(200, { ok: true }) : reply(410, { error: 'Subscription expired' });
      }
      return reply(404, { error: 'Not found' });
    } catch (err) {
      return reply(err.status || 500, { error: err.status ? err.message : 'Server error' });
    }
  });
}
