import test from 'node:test';
import assert from 'node:assert/strict';
import { incidentMatches, inQuietHours, sanitizePrefs, sanitizeLocation, sanitizeTimeZone, formatAlert } from '../src/matching.js';
import { normalize } from '../src/feed.js';

const byId = Object.fromEntries(normalize([
  { incident_number: 'F1', type: 'Fire in Building', address: '3rd Av / Pike St', datetime: '2026-12-21T10:00:00.000', latitude: '47.609', longitude: '-122.338' },
  { incident_number: 'F2', type: 'Aid Response', address: '100 Main St', datetime: '2026-12-21T10:01:00.000', latitude: '47.6', longitude: '-122.33' },
  { incident_number: 'F3', type: 'Fire In A Highrise', address: 'Somewhere' }
]).map(i => [i.id, i]));
const { F1: fire, F2: aid, F3: noCoords } = byId;

test('normalize mirrors the app categories', () => {
  assert.equal(fire.category, 'fire');
  assert.equal(aid.category, 'medical');
  assert.equal(noCoords.priority, 1);
  assert.equal(noCoords.lat, null);
  assert.equal(fire.id, 'F1');
});

test('category and P1 filters', () => {
  assert.equal(incidentMatches(fire, { prefs: {} }), true);
  assert.equal(incidentMatches(aid, { prefs: {} }), false); // medical off by default
  assert.equal(incidentMatches(aid, { prefs: { medical: true } }), true);
  assert.equal(incidentMatches(fire, { prefs: { p1Only: true } }), true); // "Fire in Building" is P1
  assert.equal(incidentMatches(aid, { prefs: { p1Only: true, medical: true } }), false);
  assert.equal(incidentMatches(noCoords, { prefs: { p1Only: true } }), true);
});

test('P1 calls outside fire/police/EMS alert; routine "other" calls do not', () => {
  const other = Object.fromEntries(normalize([
    { incident_number: 'R1', type: 'Rescue Extrication', address: 'I-5 NB / Mercer St', datetime: '2026-12-21T10:02:00.000' },
    { incident_number: 'G1', type: 'Natural Gas Leak Major', address: '4th Ave S', datetime: '2026-12-21T10:03:00.000' },
    { incident_number: 'A1', type: 'Auto Fire Alarm', address: '1 Main St', datetime: '2026-12-21T10:04:00.000' },
    { incident_number: 'M1', type: 'MVI - Motor Vehicle Incident', address: '2 Main St', datetime: '2026-12-21T10:05:00.000' }
  ]).map(i => [i.id, i]));
  const { R1: extrication, G1: gasMajor, A1: alarm, M1: crash } = other;
  for (const i of [extrication, gasMajor, alarm, crash]) assert.equal(i.category, 'other', i.type);
  assert.equal(incidentMatches(extrication, { prefs: {} }), true);
  assert.equal(incidentMatches(gasMajor, { prefs: { p1Only: true } }), true);
  assert.equal(incidentMatches(alarm, { prefs: {} }), false);
  assert.equal(incidentMatches(crash, { prefs: { fire: true, police: true, medical: true } }), false);
});

test('radius uses last known location; no coords still alerts', () => {
  const far = { prefs: { radius: 1 }, location: { lat: 47.7, lng: -122.3 } };   // ~6mi north
  const near = { prefs: { radius: 1 }, location: { lat: 47.61, lng: -122.34 } };
  assert.equal(incidentMatches(fire, far), false);
  assert.equal(incidentMatches(fire, near), true);
  assert.equal(incidentMatches(noCoords, far), true);
  assert.equal(incidentMatches(fire, { prefs: { radius: 1 } }), true); // no location known yet
});

test('quiet hours in the subscriber time zone, including overnight windows', () => {
  const at = iso => new Date(iso);
  const overnight = { quiet: true, quietStart: '22:00', quietEnd: '06:00' };
  // 07:30 UTC = 23:30 Pacific (PST)
  assert.equal(inQuietHours(overnight, 'America/Los_Angeles', at('2026-12-21T07:30:00Z')), true);
  // 18:00 UTC = 10:00 Pacific
  assert.equal(inQuietHours(overnight, 'America/Los_Angeles', at('2026-12-21T18:00:00Z')), false);
  assert.equal(inQuietHours({ ...overnight, quiet: false }, 'America/Los_Angeles', at('2026-12-21T07:30:00Z')), false);
  const day = { quiet: true, quietStart: '08:00', quietEnd: '20:00' };
  assert.equal(inQuietHours(day, 'America/Los_Angeles', at('2026-12-21T18:00:00Z')), true);
});

test('sanitizers reject junk', () => {
  const p = sanitizePrefs({ fire: 0, radius: 'x', quietStart: '<script>', extra: 1 });
  assert.equal(p.fire, false);
  assert.equal(p.radius, 0);
  assert.equal(p.quietStart, '08:00');
  assert.equal('extra' in p, false);
  assert.equal(sanitizeLocation({ lat: 200, lng: 0 }), null);
  assert.deepEqual(Object.keys(sanitizeLocation({ lat: 47.60912, lng: -122.33789 })), ['lat', 'lng', 'at']);
  assert.equal(sanitizeTimeZone('Not/AZone'), 'America/Los_Angeles');
  assert.equal(sanitizeTimeZone('America/New_York'), 'America/New_York');
});

test('alert text', () => {
  const a = formatAlert(noCoords, {});
  assert.equal(a.title, '⚡ P1 · 🔥 Fire In A Highrise');
  assert.equal(a.tag, 'stringer-F3');
  assert.equal(a.url, './#call=F3', 'tapping the push opens this call in the app');
  assert.match(formatAlert(fire, { location: { lat: 47.61, lng: -122.34 } }).body, /mi from your last spot/);
});

test('Socrata floating timestamps are read as Seattle time', async () => {
  const { parseSeattleTime } = await import('../src/feed.js');
  assert.equal(parseSeattleTime('2026-12-21T10:00:00.000').toISOString(), '2026-12-21T18:00:00.000Z'); // PST
  assert.equal(parseSeattleTime('2026-07-04T10:00:00.000').toISOString(), '2026-07-04T17:00:00.000Z'); // PDT
  assert.equal(parseSeattleTime('2026-12-21T10:00:00Z').toISOString(), '2026-12-21T10:00:00.000Z');
  assert.equal(parseSeattleTime(''), null);
  assert.equal(parseSeattleTime('garbage'), null);
});
