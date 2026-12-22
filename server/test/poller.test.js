import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { pollOnce } from '../src/poller.js';
import { normalize } from '../src/feed.js';

const quiet = { info() {}, error() {} };
const now = new Date('2026-12-21T18:00:00Z'); // 10:00 Pacific
const minsAgo = m => new Date(now.getTime() - m * 60000).toISOString(); // with Z, so zone-safe

function setup() {
  const store = new Store(mkdtempSync(join(tmpdir(), 'stringer-')));
  store.upsertSubscription({
    subscription: { endpoint: 'https://push.example/a', keys: { p256dh: 'x', auth: 'y' } },
    prefs: { fire: true, police: true, medical: false }, timeZone: 'America/Los_Angeles'
  });
  return store;
}

test('first poll seeds without sending, later polls send only new matches', async () => {
  const store = setup();
  const sent = [];
  const send = async (sub, p) => { sent.push(p); return true; };
  let rows = [{ incident_number: 'A', type: 'Fire in Building', datetime: minsAgo(5) }];
  const getIncidents = async () => normalize(rows);

  let r = await pollOnce({ store, send, getIncidents, now, log: quiet });
  assert.equal(r.seeded, 1);
  assert.equal(sent.length, 0);

  rows = [...rows,
    { incident_number: 'B', type: 'Rubbish Fire', datetime: minsAgo(1) },
    { incident_number: 'C', type: 'Aid Response', datetime: minsAgo(1) },      // medical off
    { incident_number: 'D', type: 'Brush Fire', datetime: minsAgo(90) }];      // too old
  r = await pollOnce({ store, send, getIncidents, now, log: quiet });
  assert.deepEqual(sent.map(p => p.tag), ['stringer-B']);

  r = await pollOnce({ store, send, getIncidents, now, log: quiet });
  assert.equal(sent.length, 1, 'nothing re-sent');
});

test('more than 3 matches rolls up, quiet hours suppress, gone subs stop', async () => {
  const store = setup();
  store.markSeen(['seed']);
  const rows = ['1', '2', '3', '4', '5'].map(n => ({ incident_number: n, type: 'Fire in Building', datetime: minsAgo(1) }));
  const sent = [];
  await pollOnce({ store, send: async (s, p) => { sent.push(p); return true; }, getIncidents: async () => normalize(rows), now, log: quiet });
  assert.equal(sent.length, 4);
  assert.equal(sent[3].tag, 'stringer-more');

  const store2 = setup();
  store2.markSeen(['seed']);
  const sub = store2.listSubscriptions()[0];
  store2.upsertSubscription({ ...sub, prefs: { ...sub.prefs, quiet: true, quietStart: '08:00', quietEnd: '20:00' } });
  const sent2 = [];
  await pollOnce({ store: store2, send: async (s, p) => { sent2.push(p); return true; }, getIncidents: async () => normalize(rows), now, log: quiet });
  assert.equal(sent2.length, 0);

  const store3 = setup();
  store3.markSeen(['seed']);
  let calls = 0;
  await pollOnce({ store: store3, send: async () => { calls++; return false; }, getIncidents: async () => normalize(rows), now, log: quiet });
  assert.equal(calls, 1);
});

test('store survives restart and caps subscriptions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stringer-'));
  const s1 = new Store(dir, { maxSubscriptions: 1 });
  s1.upsertSubscription({ subscription: { endpoint: 'https://p/1', keys: { p256dh: 'a', auth: 'b' } }, prefs: {}, location: { lat: 1, lng: 2 } });
  s1.markSeen(['X']);
  // re-sync without location keeps the old one
  s1.upsertSubscription({ subscription: { endpoint: 'https://p/1', keys: { p256dh: 'a', auth: 'b' } }, prefs: {}, location: null });
  assert.throws(() => s1.upsertSubscription({ subscription: { endpoint: 'https://p/2', keys: { p256dh: 'a', auth: 'b' } }, prefs: {} }), /limit/);
  const s2 = new Store(dir, { maxSubscriptions: 1 });
  assert.equal(s2.isSeen('X'), true);
  assert.deepEqual(s2.getSubscription('https://p/1').location, { lat: 1, lng: 2 });
});
