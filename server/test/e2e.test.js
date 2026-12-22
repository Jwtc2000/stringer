// End to end without a phone: the real HTTP API + real web-push encryption,
// delivered to a local fake push service that decrypts the message with the
// subscription's private key, exactly as a browser would.
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';
import { createRequire } from 'node:module';
const ece = createRequire(import.meta.url)('http_ece');
import { Store } from '../src/store.js';
import { makeSender } from '../src/push.js';
import { createApp } from '../src/app.js';
import { pollOnce } from '../src/poller.js';
import { normalize } from '../src/feed.js';

const listen = srv => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

test('subscribe over HTTP, then a new fire is pushed and decrypts on the "phone"', async t => {
  // The phone's push keys
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);

  // Fake push service
  const received = [];
  let pushStatus = 201;
  const certDir = mkdtempSync(join(tmpdir(), 'stringer-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', join(certDir, 'key.pem'), '-out', join(certDir, 'cert.pem'), '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  const tls = { key: readFileSync(join(certDir, 'key.pem')), cert: readFileSync(join(certDir, 'cert.pem')) };
  const pushSvc = https.createServer(tls, (req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(pushStatus); res.end();
    });
  });
  const pushPort = await listen(pushSvc);
  t.after(() => pushSvc.close());

  const vapid = webpush.generateVAPIDKeys();
  const store = new Store(mkdtempSync(join(tmpdir(), 'stringer-e2e-')));
  const send = makeSender({ store, vapid: { subject: 'mailto:test@example.com', ...vapid }, log: { info() {}, error() {} },
    requestOptions: { agent: new https.Agent({ ca: tls.cert }) } });
  const app = createApp({ store, send, vapidPublicKey: vapid.publicKey, allowedOrigins: ['https://app.example'] });
  const port = await listen(app);
  t.after(() => app.close());
  const api = (path, body, origin = 'https://app.example') => fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: body && JSON.stringify(body)
  });

  // App fetches the public key
  const key = await (await api('/vapid-public-key')).json();
  assert.equal(key.publicKey, vapid.publicKey);

  // Wrong origin is refused
  assert.equal((await api('/vapid-public-key', null, 'https://evil.example')).status, 403);

  const endpoint = `https://localhost:${pushPort}/push/abc`;
  const subscription = { endpoint, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };

  // Plain-http endpoints are refused (real push services are all https)
  assert.equal((await api('/subscribe', { subscription: { ...subscription, endpoint: 'http://localhost/x' } })).status, 400);

  const r = await api('/subscribe', { subscription, prefs: { fire: true }, location: { lat: 47.61, lng: -122.34 }, timeZone: 'America/Los_Angeles' });
  assert.equal(r.status, 201);
  assert.equal((await api('/subscribe', { subscription, prefs: { fire: true } })).status, 200, 're-sync updates, not duplicates');
  assert.equal(store.listSubscriptions().length, 1);

  // Feed poll: seed, then a new fire appears
  const now = new Date();
  let rows = [{ incident_number: 'OLD', type: 'Aid Response', datetime: now.toISOString() }];
  const getIncidents = async () => normalize(rows);
  await pollOnce({ store, send, getIncidents, now, log: { info() {} } });
  rows = [...rows, { incident_number: 'F99', type: 'Fire in Building', address: '1st Av / Pine St', datetime: now.toISOString(), latitude: '47.6097', longitude: '-122.3422' }];
  const res = await pollOnce({ store, send, getIncidents, now, log: { info() {} } });
  assert.equal(res.sent, 1);

  // The fake service got a VAPID-signed, encrypted message
  assert.equal(received.length, 1);
  const msg = received[0];
  assert.match(msg.headers.authorization, /^vapid t=.+, k=/);
  assert.equal(msg.headers['content-encoding'], 'aes128gcm');
  assert.equal(msg.headers.urgency, 'high');
  const plain = ece.decrypt(msg.body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') });
  const payload = JSON.parse(plain.toString('utf8'));
  assert.equal(payload.title, '⚡ P1 · 🔥 Fire in Building');
  assert.equal(payload.tag, 'stringer-F99');
  assert.match(payload.body, /1st Av \/ Pine St · 0\.\dmi from your last spot/);

  // /test sends to that phone too
  assert.equal((await api('/test', { endpoint })).status, 200);
  assert.equal(received.length, 2);

  // Push service says the subscription is gone → it gets removed
  pushStatus = 410;
  assert.equal((await api('/test', { endpoint })).status, 410);
  assert.equal(store.listSubscriptions().length, 0);

  // Unsubscribe and health
  assert.deepEqual(await (await api('/unsubscribe', { endpoint })).json(), { ok: true, removed: false });
  assert.equal((await (await api('/health')).json()).subscriptions, 0);

  // Junk bodies
  const bad = await fetch(`http://127.0.0.1:${port}/subscribe`, { method: 'POST', headers: { Origin: 'https://app.example' }, body: '{nope' });
  assert.equal(bad.status, 400);
});
