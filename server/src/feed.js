// Seattle Fire real-time 911 feed (Socrata dataset kzjm-xkqj) — fetch + normalize.
//
// The rules (call types → category/P1, Seattle time, addresses) live in
// sources.cjs, a copy of ../../sources.js that the app loads, so a push alert
// and an in-app alert always agree. Edit ../../sources.js, then run
// `npm run sync-sources`.

import sources from './sources.cjs';

export const { classifySFD, parseSeattleTime, cleanAddress, sfdFeedUrl } = sources;

// Kept for tests and the FEED_URL override; the poller builds a fresh
// "last 6 hours" URL each time when FEED_URL is not set.
export const DEFAULT_FEED_URL = sources.SFD_FEED_BASE + '?$limit=200&$order=datetime DESC';

export function categorizeIncident(type) {
  return classifySFD(String(type).replace(/^SFD\s+/, '')).category;
}

export function getPriority(type) {
  return classifySFD(String(type).replace(/^SFD\s+/, '')).priority;
}

export function normalize(rows) {
  return sources.normalizeSFD(rows).map(i => ({
    id: i.id,
    source: 'SFD',
    type: i.type,
    plain: i.plain,
    address: i.address,
    time: i.time,
    lat: i.lat,
    lng: i.lng,
    category: i.category,
    priority: i.priority,
    units: i.units
  }));
}

// Raw open-data rows; `normalize` turns them into incidents.
export async function fetchRows({ url, appToken, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const headers = { Accept: 'application/json' };
  if (appToken) headers['X-App-Token'] = appToken;
  const res = await fetchImpl(url || sfdFeedUrl(), { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Feed HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('Feed did not return a list');
  return rows;
}

export async function fetchFeed(options) {
  return normalize(await fetchRows(options));
}
