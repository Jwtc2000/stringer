import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sources from '../src/sources.cjs';
import { normalize } from '../src/feed.js';

const { classifySFD, headline, parseSeattleTime, cleanAddress, normalizeSFD, normalizeNWS, sfdFeedUrl, seattleFloating } = sources;

test('server copy matches the app copy of sources.js', () => {
  const root = fileURLToPath(new URL('../../sources.js', import.meta.url));
  if (!existsSync(root)) return; // Docker image has only server/
  const here = fileURLToPath(new URL('../src/sources.cjs', import.meta.url));
  assert.equal(readFileSync(here, 'utf8'), readFileSync(root, 'utf8'), 'run `npm run sync-sources`');
});

// Real SFD call types (data.seattle.gov kzjm-xkqj, 2026) → [category, priority]
const EXPECT = {
  'Aid Response': ['medical', 2],
  'Aid Response Yellow': ['medical', 2],
  'Medic Response': ['medical', 2],
  'Medic Response- Overdose': ['medical', 2],
  'Medic Response- 7 per Rule': ['medical', 2],
  'BC Medic Response- 6 per rule': ['medical', 2],
  'Mutual Aid- Engine': ['other', 2],
  'Auto Fire Alarm': ['other', 2],
  'Automatic Fire Alarm Resd': ['other', 2],
  'Automatic Fire Alarm False': ['other', 2],
  'Alarm Bell': ['other', 2],
  'Activated CO Detector': ['other', 2],
  'Automatic Medical Alarm': ['medical', 2],
  'Fire in Building': ['fire', 1],
  'Fire in Single Family Res': ['fire', 1],
  'Fire In A Highrise': ['fire', 1],
  'Rubbish Fire': ['fire', 2],
  'Car Fire Freeway': ['fire', 2],
  'Tranformer Fire': ['fire', 2],
  'Illegal Burn': ['fire', 2],
  'Food On The Stove': ['fire', 2],
  'Hang-Up- Fire': ['other', 2],
  'Scenes Of Violence 7': ['police', 2],
  'Scenes Of Violence Major': ['police', 1],
  'MVI - Motor Vehicle Incident': ['other', 2],
  'Rescue Extrication': ['other', 1],
  'Water Rescue Response': ['other', 1],
  'Water Rescue Standby': ['other', 2],
  'Water Job Major': ['other', 2],
  'Natural Gas Leak Major': ['other', 1],
  'Multiple Casualty Incident': ['medical', 1],
  'Mayday Incident': ['fire', 1],
  'Wires Down': ['other', 2],
  'Rescue Elevator': ['other', 2]
};

test('SFD call types map to the right category and P1', () => {
  for (const [type, [cat, pri]] of Object.entries(EXPECT)) {
    const c = classifySFD(type);
    assert.deepEqual([c.category, c.priority], [cat, pri], type);
  }
  assert.equal(classifySFD('TEST - MIS TEST').hide, true);
});

test('Seattle floating timestamps are read as Pacific time', () => {
  assert.equal(parseSeattleTime('2026-12-20T23:13:00.000').toISOString(), '2026-12-21T07:13:00.000Z'); // PST
  assert.equal(parseSeattleTime('2026-07-04T22:00:00.000').toISOString(), '2026-07-05T05:00:00.000Z'); // PDT
  assert.equal(parseSeattleTime('2026-12-21T07:13:00Z').toISOString(), '2026-12-21T07:13:00.000Z');
  assert.equal(parseSeattleTime(''), null);
  assert.equal(seattleFloating(new Date('2026-12-21T07:13:00Z')), '2026-12-20T23:13:00');
});

test('feed URL asks for recent calls only', () => {
  const u = decodeURIComponent(sfdFeedUrl({ hours: 6, now: new Date('2026-12-21T07:00:00Z') }));
  assert.match(u, /datetime > '2026-12-20T17:00:00'/);
});

test('addresses are tidied', () => {
  assert.equal(cleanAddress('Delridge Way Sw / Sw Findlay St'), 'Delridge Way SW / SW Findlay St');
  assert.equal(cleanAddress('9001 Lake City Way Ne'), '9001 Lake City Way NE');
  assert.equal(cleanAddress('  '), '');
});

test('normalizeSFD drops tests, dedupes by incident number, keeps newest', () => {
  const rows = [
    { incident_number: 'F1', type: 'Auto Fire Alarm', address: '1 A St', datetime: '2026-12-20T23:00:00.000' },
    { incident_number: 'F1', type: 'Fire in Building', address: '1 A St', datetime: '2026-12-20T23:05:00.000' },
    { incident_number: 'F2', type: 'TEST - MIS TEST', address: '2 B St', datetime: '2026-12-20T23:06:00.000' },
    { incident_number: 'F3', type: 'Aid Response', address: '', datetime: '2026-12-20T22:00:00.000', latitude: '0', longitude: '0' }
  ];
  const out = normalizeSFD(rows);
  assert.deepEqual(out.map(i => i.id), ['F1', 'F3']);
  assert.equal(out[0].type, 'Fire in Building');
  assert.equal(out[0].verified, true);
  assert.equal(out[1].address, 'Location not given');
  assert.equal(out[1].lat, null);
  assert.equal(normalize(rows).length, 2);
});

test('NWS alerts: expired and test alerts dropped, severe ones are P1', () => {
  const now = new Date('2026-12-21T07:00:00Z');
  const gj = { features: [
    { properties: { id: 'a', event: 'Wind Advisory', severity: 'Moderate', urgency: 'Expected', status: 'Actual', sent: '2026-12-21T05:00:00Z', ends: '2026-12-21T12:00:00Z', areaDesc: 'City of Seattle; Bellevue' } },
    { properties: { id: 'b', event: 'High Wind Warning', severity: 'Severe', urgency: 'Immediate', status: 'Actual', sent: '2026-12-21T06:00:00Z', expires: '2026-12-21T10:00:00Z', areaDesc: 'City of Seattle' } },
    { properties: { id: 'c', event: 'Old', severity: 'Minor', status: 'Actual', sent: '2026-12-20T00:00:00Z', expires: '2026-12-20T06:00:00Z' } },
    { properties: { id: 'd', event: 'Test', severity: 'Minor', status: 'Test', sent: '2026-12-21T06:00:00Z' } }
  ] };
  const out = normalizeNWS(gj, now);
  assert.deepEqual(out.map(a => [a.type, a.priority]), [['Wind Advisory', 2], ['High Wind Warning', 1]]);
  assert.equal(out[0].address, 'City of Seattle, Bellevue');
  assert.equal(out[0].category, 'weather');
});

test('headlines are plain words, and unknown types keep the city wording', () => {
  assert.equal(headline('Fire in Building'), 'Building fire');
  assert.equal(headline('Fire In Single Family Res'), 'House fire');
  assert.equal(headline('Scenes Of Violence 7'), 'Violent scene');
  assert.equal(headline('Scenes Of Violence Major'), 'Major violent scene');
  assert.equal(headline('Automatic Medical Alarm'), 'Medical alarm');
  assert.equal(headline('Auto Fire Alarm'), 'Automatic alarm');
  assert.equal(headline('Medic Response- Overdose'), 'Possible overdose');
  assert.equal(headline('Something New'), 'Something New');
});
