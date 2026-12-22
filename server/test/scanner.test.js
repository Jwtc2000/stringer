import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { pollOnce } from '../src/poller.js';
import { normalize } from '../src/feed.js';
import { normalizeScanner, fetchScanner } from '../src/scanner-feed.js';
import { incidentMatches, sanitizePrefs, formatAlert } from '../src/matching.js';

const quiet = { info() {}, error() {} };
const now = new Date('2026-12-21T18:00:00Z');
const secsAgo = m => Math.floor(now.getTime() / 1000) - m * 60;

const call = (id, extra = {}) => ({
  id, channel: 'South', start: secsAgo(1), transcript: 'Shots fired, 4500 block of Rainier Ave S',
  call_type: 'Shots fired / shooting', category: 'police', location: '4500 block of Rainier Ave S',
  lat: null, lng: null, verified: false, ...extra
});

function store(prefs) {
  const s = new Store(mkdtempSync(join(tmpdir(), 'stringer-scan-')));
  s.upsertSubscription({
    subscription: { endpoint: 'https://push.example/a', keys: { p256dh: 'x', auth: 'y' } },
    prefs: sanitizePrefs(prefs), timeZone: 'America/Los_Angeles'
  });
  return s;
}

test('normalizeScanner keeps the app id, never P1, unverified', () => {
  const [i] = normalizeScanner({ calls: [call('psern-207-1')] });
  assert.equal(i.id, 'scanner|psern-207-1');
  assert.equal(i.priority, 2);
  assert.equal(i.scanner, true);
  assert.equal(i.typed, true);
  assert.equal(i.lat, null);
  assert.throws(() => normalizeScanner({}), /call list/);
});

test('scanner alerts are opt-in and need a call type', () => {
  const [typed, chatter] = normalizeScanner({ calls: [call('a'), call('b', { call_type: null })] });
  const off = { prefs: sanitizePrefs({ police: true }) };
  const on = { prefs: sanitizePrefs({ police: true, scanner: true }) };
  assert.equal(incidentMatches(typed, off), false, 'default is off');
  assert.equal(incidentMatches(typed, on), true);
  assert.equal(incidentMatches(chatter, on), false, 'no call type, no alert');
  const p = formatAlert(typed, on);
  assert.match(p.title, /^📻 UNVERIFIED · /);
  assert.match(p.body, /Shots fired/);
  assert.equal(p.tag, 'stringer-scanner|a');
  assert.equal(p.url, './#call=scanner%7Ca', 'tapping the push opens this call in the app');
});

test('scanner feed seeds on its own first poll, then pushes new calls', async () => {
  const s = store({ fire: true, police: true, scanner: true });
  s.markSeen(['sfd-already-running']); // the fire feed has been running a while
  const sent = [];
  const send = async (sub, p) => { sent.push(p); return true; };
  let calls = [call('old1'), call('old2')];
  const getIncidents = async () => normalizeScanner({ calls });

  let r = await pollOnce({ store: s, send, getIncidents, now, log: quiet });
  assert.equal(r.seeded, 2);
  assert.equal(sent.length, 0, 'backlog is not pushed');

  calls = [...calls, call('new1')];
  await pollOnce({ store: s, send, getIncidents, now, log: quiet });
  assert.deepEqual(sent.map(p => p.tag), ['stringer-scanner|new1']);
});

test('adding the scanner does not re-seed or silence the fire feed', async () => {
  const s = store({ fire: true, police: true, scanner: true });
  const sent = [];
  const send = async (sub, p) => { sent.push(p); return true; };
  const iso = m => new Date(now.getTime() - m * 60000).toISOString();
  let fire = [{ incident_number: 'F1', type: 'Fire in Building', datetime: iso(5) }];
  let calls = [];
  const getIncidents = async () => [...normalize(fire), ...normalizeScanner({ calls })];
  await pollOnce({ store: s, send, getIncidents, now, log: quiet }); // seeds fire

  fire = [...fire, { incident_number: 'F2', type: 'Fire in Building', datetime: iso(1) }];
  calls = [call('s1')];                                           // scanner's first poll
  await pollOnce({ store: s, send, getIncidents, now, log: quiet });
  assert.deepEqual(sent.map(p => p.tag), ['stringer-F2']);
});

test('fetchScanner sends the key and reports a wrong one', async () => {
  let seen;
  const ok = async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200, json: async () => ({ calls: [call('x')] }) }; };
  const out = await fetchScanner({ baseUrl: 'https://your-server.example.ts.net/', apiKey: 'k123', fetchImpl: ok });
  assert.equal(seen.url, 'https://your-server.example.ts.net/scanner/feed.json?limit=50');
  assert.equal(seen.opts.headers.Authorization, 'Bearer k123');
  assert.equal(out.length, 1);
  const denied = async () => ({ ok: false, status: 401 });
  await assert.rejects(fetchScanner({ baseUrl: 'https://x', apiKey: 'bad', fetchImpl: denied }), /SCANNER_API_KEY/);
});
