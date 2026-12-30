import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLivePage, pageTime, mergeRows, fetchFireRows, AddressBook } from '../src/sfd-live.js';
import { Wsdot } from '../src/wsdot.js';
import { feedBody } from '../src/feed-body.js';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { pollOnce } from '../src/poller.js';
import { incidentMatches } from '../src/matching.js';
import sources from '../src/sources.cjs';

const head = '<tr><td class="regbold">Date/Time</td><td>Incident</td><td>Level</td><td>Units</td><td>Location</td><td>Type</td></tr>';
const row = (cls, ...c) => `<tr id=row_1 onMouseOver='rowOn(row_1)'>${c.map(x => `<td class="${cls}" width=10% valign="top">${x}</td>`).join('\n')}</tr>`;
const page = head +
  row('active', '12/29/2026 5:50:06 PM', 'F1', '1', 'B5 B7 L13', 'Nb Sr509 At 1 Ave S Bridge', 'MVI - Motor Vehicle Incident') +
  row('active', '12/29/2026 5:50:06 PM', 'F1', '1', 'A10 E26 B5', 'Nb Sr509 At 1 Ave S Bridge', 'MVI - Motor Vehicle Incident') +
  row('closed', '12/29/2026 12:05:00 AM', 'F2', '', 'E32', '4th Ave S &amp; Main', 'Aid Response');
const json = body => ({ ok: true, status: 200, json: async () => body });
const now = new Date('2026-12-30T02:00:00Z'); // 6 PM Dec 29 in Seattle

test('live page: split rows join, status and midnight times read correctly', () => {
  const rows = parseLivePage(page);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].units.split(' '), ['B5', 'B7', 'L13', 'A10', 'E26']);
  assert.deepEqual(rows.map(r => r.active), [true, false]);
  assert.equal(rows[1].datetime, '2026-12-29T00:05:00.000');
  assert.equal(rows[1].address, '4th Ave S & Main');
  assert.equal(pageTime('12/29/2026 12:05:00 PM'), '2026-12-29T12:05:00.000');
  const [inc] = sources.normalizeSFD(rows);
  assert.equal(inc.units.length, 5);
  assert.equal(inc.active, true);
});

test('live page: an empty list is fine, a changed layout is an error', () => {
  assert.deepEqual(parseLivePage(head), []);
  assert.throws(() => parseLivePage('<html>Service unavailable</html>'), /layout/);
  assert.throws(() => parseLivePage(head + '<div>F260187163</div>'), /rows/);
});

test('merge: page wins, open data adds coordinates and calls the page lacks', () => {
  const out = mergeRows(
    [{ incident_number: 'F1', type: 'New type', units: 'E1' }],
    [{ incident_number: 'F1', type: 'Old type', latitude: '47.6', longitude: '-122.3' }, { incident_number: 'F0', type: 'Yesterday' }]);
  assert.deepEqual(out, [{ incident_number: 'F1', type: 'New type', units: 'E1', latitude: '47.6', longitude: '-122.3' }, { incident_number: 'F0', type: 'Yesterday' }]);
});

test('either fire source can be down, both down is an error', async () => {
  const ok = async () => parseLivePage(page);
  const data = async () => [{ incident_number: 'F1', type: 'MVI', address: 'x', datetime: '2026-12-29T17:50:00.000', latitude: '47.5', longitude: '-122.3' }];
  const down = async () => { throw new Error('down'); };
  const both = await fetchFireRows({ fetchPage: ok, fetchData: data, now });
  assert.equal(both.rows.length, 1, 'calls over 6 hours old are dropped');
  assert.equal(both.rows[0].latitude, '47.5');
  assert.equal((await fetchFireRows({ fetchPage: ok, fetchData: down, now })).notes.openData, 'down');
  assert.equal((await fetchFireRows({ fetchPage: down, fetchData: data, now })).notes.livePage, 'down');
  await assert.rejects(fetchFireRows({ fetchPage: down, fetchData: down, now }), /down; down/);
});

test('address lookup: exact, then block, remembered, and quotes are escaped', async () => {
  const asked = [];
  const fetchImpl = async url => {
    const w = new URL(url).searchParams.get('$where');
    asked.push(w);
    if (w.includes(' in (')) return json([{ a: '1301 2ND AVE', la: '47.607', lo: '-122.338' }]);
    return json(w.includes("'73__ O''BRIEN AVE S'") ? [{ la: '47.53', lo: '-122.28' }] : [{}]);
  };
  const book = new AddressBook({ fetchImpl });
  const rows = [{ address: '1301 2nd Ave' }, { address: "7320 O'Brien Ave S" }, { address: 'Sb I5 At Mercer' }, { address: 'known', latitude: '47.1', longitude: '-122.1' }];
  const out = (await book.locate(rows)).rows;
  assert.deepEqual(out.map(r => r.latitude), ['47.607', '47.53', undefined, '47.1']);
  const n = asked.length;
  assert.equal((await book.locate(rows)).rows[1].latitude, '47.53');
  assert.equal(asked.length, n, 'hits and misses are both remembered');

  const broken = new AddressBook({ fetchImpl: async () => { throw new Error('offline'); } });
  const res = await broken.locate([{ address: '1 A St' }]);
  assert.equal(res.rows.length, 1);
  assert.equal(res.error.message, 'offline');
});

// Shapes follow WSDOT's published JSON examples; values are made up.
const alert = (o = {}) => ({
  AlertID: 1, EventCategory: 'Collision', EventStatus: 'Open', Priority: 'High', HeadlineDescription: 'Collision blocking <b>two</b> lanes',
  StartTime: '/Date(1798594200000-0800)/',
  StartRoadwayLocation: { RoadName: '005', Direction: 'Southbound', Description: 'Mercer St', Latitude: 47.62, Longitude: -122.33 }, ...o
});

test('WSDOT: open incidents near Seattle only, crashes marked', () => {
  const out = sources.normalizeWSDOT([
    alert(), alert({ AlertID: 2, EventCategory: 'Construction' }), alert({ AlertID: 3, EventStatus: 'Closed' }),
    alert({ AlertID: 4, StartRoadwayLocation: { Latitude: 47.65, Longitude: -117.4 } }),
    alert({ AlertID: 5, EventCategory: 'Disabled Vehicle' }), alert({ AlertID: 6, StartRoadwayLocation: null })
  ]);
  assert.deepEqual(out.map(i => [i.id, i.crash]), [['wsdot|1', true], ['wsdot|5', false]]);
  assert.equal(out[0].plain, 'Collision blocking two lanes');
  assert.equal(out[0].time.getTime(), 1798594200000);
  assert.equal(out[0].priority, 2);
  assert.equal(out[0].address, 'I-5 Southbound, Mercer St');
});

test('WSDOT client: cameras are cached and a camera failure keeps alerts', async () => {
  const calls = [];
  let cameraFail = true;
  const fetchImpl = async url => {
    calls.push(url);
    if (!url.includes('Cameras')) return json([alert()]);
    return cameraFail ? { ok: false, status: 500 } : json([
      { Title: 'I-5 Mercer', ImageURL: 'http://images.wsdot.wa.gov/a.jpg', IsActive: true, DisplayLatitude: 47.621, DisplayLongitude: -122.33 },
      { Title: 'Off', ImageURL: 'https://x/b.jpg', IsActive: false, DisplayLatitude: 47.62, DisplayLongitude: -122.33 }]);
  };
  let t = 0;
  const w = new Wsdot({ accessCode: 'secret', fetchImpl, now: () => t, log: { error() {} } });
  assert.equal((await w.alerts()).length, 1);
  assert.equal(w.cameras.length, 0);
  cameraFail = false; t = 11 * 60e3;
  await w.alerts(); await w.alerts();
  assert.equal(calls.filter(u => u.includes('Cameras')).length, 2);
  assert.equal(w.cameras[0].image, 'https://images.wsdot.wa.gov/a.jpg');

  const denied = new Wsdot({ accessCode: 'bad', fetchImpl: async () => ({ ok: false, status: 401 }), log: { error() {} } });
  await assert.rejects(denied.alerts(), /WSDOT_ACCESS_CODE/);

  const body = feedBody({
    sfd: { at: now, livePage: true, rows: [{ incident_number: 'F1', type: 'MVI', latitude: '47.62', longitude: '-122.33', units: 'E1', active: true }, { incident_number: 'F2', type: 'MVI' }] },
    wsdot: { at: now, incidents: sources.normalizeWSDOT([alert()]) }
  }, w.cameras);
  assert.equal(body.sfd.rows[0].cameras[0].title, 'I-5 Mercer');
  assert.equal(body.sfd.rows[1].cameras, undefined);
  assert.equal(body.wsdot.incidents[0].cameras.length, 1);
  assert.ok(!JSON.stringify(body).includes('secret'));
});

test('highway alerts are opt-in, crashes only, and seeded on first sight', async () => {
  const [crash, stall] = sources.normalizeWSDOT([alert(), alert({ AlertID: 5, EventCategory: 'Disabled Vehicle' })]);
  assert.equal(incidentMatches(crash, { prefs: {} }), false);
  assert.equal(incidentMatches(crash, { prefs: { traffic: true } }), true);
  assert.equal(incidentMatches(stall, { prefs: { traffic: true } }), false);

  const store = new Store(mkdtempSync(join(tmpdir(), 'stringer-')));
  store.markSeen(['F0', 'scanner|1']);
  const r = await pollOnce({ store, send: async () => true, getIncidents: async () => [crash], log: {} });
  assert.equal(r.seeded, 1);
});

test('/feed.json answers without push keys, and says when it has nothing', async () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'stringer-')));
  let body = null;
  const server = createApp({ store, send: async () => false, vapidPublicKey: null, allowedOrigins: ['https://a.example'], feed: () => body });
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(base + '/feed.json')).status, 503);
    body = feedBody({ sfd: { at: now, livePage: true, rows: [] }, wsdot: null });
    assert.equal((await (await fetch(base + '/feed.json')).json()).sfd.livePage, true);
    assert.equal((await fetch(base + '/feed.json', { headers: { Origin: 'https://b.example' } })).status, 403);
    assert.equal((await fetch(base + '/vapid-public-key')).status, 503);
  } finally { server.close(); }
});
