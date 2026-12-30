// One poll of the feeds (fire, plus highways and your own scanner if configured): find
// incidents we haven't seen, then push the ones each subscriber cares about.

// Each feed is seeded on its own first poll, so adding a scanner to a
// server that's been running for weeks doesn't blast its backlog either.
const feedOf = id => (String(id).startsWith(SCANNER_ID_PREFIX) ? 'scanner'
  : String(id).startsWith(WSDOT_ID_PREFIX) ? 'wsdot' : 'sfd');

import { incidentMatches, inQuietHours, formatAlert } from './matching.js';
import { SCANNER_ID_PREFIX } from './scanner-feed.js';
import { WSDOT_ID_PREFIX } from './wsdot.js';

const PER_POLL_LIMIT = 3; // same as the app: top 3 individually, rest rolled up

export async function pollOnce({ store, getIncidents, send, maxAgeMinutes = 30, now = new Date(), log = console }) {
  const incidents = await getIncidents();
  const all = incidents.filter(i => !store.isSeen(i.id));
  const unseeded = new Set(['sfd', 'wsdot', 'scanner'].filter(f => !store.hasSeenWhere(id => feedOf(id) === f)));
  store.markSeen(all.map(i => i.id));

  // A feed's first poll ever (or after the data folder was wiped) just seeds
  // the seen list, so a new server doesn't blast 40 old incidents at you.
  const seeded = all.filter(i => unseeded.has(feedOf(i.id)));
  const fresh = all.filter(i => !unseeded.has(feedOf(i.id)));
  if (seeded.length) log.info?.(`[poll] seeded ${seeded.length} incidents`);
  if (!fresh.length) return { seeded: seeded.length, sent: 0, fresh: 0 };

  // Ignore incidents that are already old by the time we see them
  // (e.g. the server was down for a while, or the feed backfilled).
  const cutoff = now.getTime() - maxAgeMinutes * 60 * 1000;
  const recent = fresh.filter(i => !i.time || i.time.getTime() >= cutoff);
  recent.sort((a, b) => (b.priority === 1) - (a.priority === 1) || (b.time || 0) - (a.time || 0));

  let sent = 0;
  for (const sub of store.listSubscriptions()) {
    if (inQuietHours(sub.prefs || {}, sub.timeZone, now)) continue;
    const matches = recent.filter(i => incidentMatches(i, sub));
    if (!matches.length) continue;
    const payloads = matches.slice(0, PER_POLL_LIMIT).map(i => formatAlert(i, sub));
    if (matches.length > PER_POLL_LIMIT) {
      payloads.push({
        title: '🚨 ' + (matches.length - PER_POLL_LIMIT) + ' more new incidents',
        body: 'Open STRINGER for the full feed', tag: 'stringer-more', url: './'
      });
    }
    for (const p of payloads) {
      if (await send(sub, p)) sent++;
      else break; // subscription is gone; stop trying it
    }
  }
  if (recent.length) log.info?.(`[poll] ${recent.length} new incidents, ${sent} pushes sent`);
  return { seeded: seeded.length, sent, fresh: recent.length };
}
