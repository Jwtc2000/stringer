// Seattle Fire's own Real-Time 911 web page, merged with the open-data copy.
//
// The page refreshes every minute and lists what the open-data feed
// (kzjm-xkqj) leaves out: the units sent and whether the call is still open.
// The open-data copy runs several minutes behind but has map coordinates.
// So: the page decides what is happening, and the open data fills in where.
//
// New calls reach the page before their coordinates reach the open data. For
// those, the address is looked up in the city's own call history: first the
// same address, then the same hundred block.

import sources from './sources.cjs';

export const LIVE_PAGE_URL = 'https://web.seattle.gov/sfd/realtime911/getRecsForDatePub.asp?action=Today&incDate=&rad1=des';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function text(html) {
  return html.replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#(\d+)|(\w+));/g, (m, n, name) => (n ? String.fromCodePoint(+n) : ENTITIES[name] ?? m))
    .replace(/\s+/g, ' ').trim();
}

// "12/29/2026 9:23:29 PM" → "2026-12-29T21:23:29.000", the same Seattle
// wall-clock format the open data uses.
export function pageTime(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ([AP])M$/i.exec(s);
  if (!m) return null;
  const p = n => String(n).padStart(2, '0');
  const hour = (+m[4] % 12) + (m[7].toUpperCase() === 'P' ? 12 : 0);
  return `${m[3]}-${p(m[1])}-${p(m[2])}T${p(hour)}:${m[5]}:${m[6]}.000`;
}

// Page HTML → one row per incident, in the open-data field names plus
// `units` (space-separated) and `active`.
export function parseLivePage(html) {
  // An empty list is normal just after midnight. A page without its column
  // headings is not: the layout changed or it is an error page.
  if (!/>\s*Units\s*</i.test(html) || !/>\s*Level\s*</i.test(html)) throw new Error('Fire page layout not recognized');
  const byId = new Map();
  for (const [, tr] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...tr.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];
    if (cells.length !== 6) continue;
    const [when, id, , units, address, type] = cells.map(c => text(c[2]));
    const datetime = pageTime(when);
    if (!/^F\d+$/.test(id) || !datetime) continue;
    const active = /class\s*=\s*["']?active/i.test(cells[1][1]);
    // A big incident is split over several lines, each with some of the units
    const prev = byId.get(id);
    if (prev) {
      prev.units = [...new Set(`${prev.units} ${units}`.trim().split(' '))].join(' ');
      prev.active = prev.active || active;
    } else {
      byId.set(id, { incident_number: id, datetime, address, type, units, active });
    }
  }
  if (!byId.size && /F\d{9}/.test(html)) throw new Error('Fire page rows not recognized');
  return [...byId.values()];
}

export async function fetchLivePage({ url = LIVE_PAGE_URL, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const res = await fetchImpl(url, { headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Fire page HTTP ${res.status}`);
  return parseLivePage(await res.text());
}

// Page rows win; open-data rows add coordinates, and cover the hours before
// midnight that "today's" page no longer lists.
export function mergeRows(pageRows, dataRows) {
  const data = new Map(dataRows.filter(d => d.incident_number).map(d => [d.incident_number, d]));
  const merged = pageRows.map(p => {
    const d = data.get(p.incident_number);
    data.delete(p.incident_number);
    return d ? { ...p, latitude: d.latitude, longitude: d.longitude } : p;
  });
  return [...merged, ...data.values(), ...dataRows.filter(d => !d.incident_number)];
}

// ── WHERE A NEW CALL IS ──
const quote = s => "'" + s.replace(/'/g, "''") + "'";
const key = address => String(address || '').replace(/\s+/g, ' ').trim().toUpperCase();
const IN_AREA = 'latitude > 47 AND latitude < 48 AND longitude > -123 AND longitude < -122';

export class AddressBook {
  constructor({ appToken = '', fetchImpl = fetch, timeoutMs = 15000, maxLookups = 10, retryMs = 3600e3, now = Date.now } = {}) {
    Object.assign(this, { appToken, fetchImpl, timeoutMs, maxLookups, retryMs, now });
    this.known = new Map(); // address → { latitude, longitude } or { missedAt }
  }

  remember(address, value) {
    this.known.set(key(address), value);
    if (this.known.size > 5000) this.known.delete(this.known.keys().next().value);
  }

  async query(params) {
    const headers = { Accept: 'application/json' };
    if (this.appToken) headers['X-App-Token'] = this.appToken;
    const url = sources.SFD_FEED_BASE + '?' + new URLSearchParams(params);
    const res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`Address lookup HTTP ${res.status}`);
    return res.json();
  }

  async lookUp(addresses) {
    const found = await this.query({
      $select: 'upper(address) as a,avg(latitude) as la,avg(longitude) as lo',
      $where: `upper(address) in (${addresses.map(quote).join(',')}) AND ${IN_AREA}`,
      $group: 'a'
    });
    for (const r of found) this.remember(r.a, { latitude: r.la, longitude: r.lo });
    await Promise.all(addresses.filter(a => !this.known.get(a)?.latitude).map(async a => {
      const m = /^(\d+) ([^%_]+)$/.exec(a);
      let row = null;
      if (m) {
        const block = Math.floor(+m[1] / 100) || '';
        [row] = await this.query({
          $select: 'avg(latitude) as la,avg(longitude) as lo',
          $where: `upper(address) like ${quote(`${block}__ ${m[2]}`)} AND ${IN_AREA}`
        });
      }
      this.remember(a, row?.la ? { latitude: row.la, longitude: row.lo } : { missedAt: this.now() });
    }));
  }

  // Adds coordinates to rows that lack them. A failed lookup never holds up
  // the calls themselves: they go out without a map pin.
  async locate(rows) {
    for (const r of rows) if (Number(r.latitude) && r.address) this.remember(r.address, { latitude: r.latitude, longitude: r.longitude });
    const wanted = new Set();
    for (const r of rows) {
      const k = key(r.address);
      const hit = this.known.get(k);
      if (Number(r.latitude) || !k || hit?.latitude || (hit && this.now() - hit.missedAt < this.retryMs)) continue;
      wanted.add(k);
    }
    // Newest calls come first in the list, so they are looked up first
    const batch = [...wanted].slice(0, this.maxLookups);
    let error = null;
    if (batch.length) await this.lookUp(batch).catch(e => { error = e; });
    return {
      error,
      rows: rows.map(r => {
        const hit = Number(r.latitude) ? null : this.known.get(key(r.address));
        return hit?.latitude ? { ...r, latitude: hit.latitude, longitude: hit.longitude } : r;
      })
    };
  }
}

// Both sources at once. Either can be down; only both down is an error.
export async function fetchFireRows({ fetchPage, fetchData, book, hours = 6, now = new Date() }) {
  const [page, data] = await Promise.allSettled([fetchPage(), fetchData()]);
  if (page.status === 'rejected' && data.status === 'rejected') {
    throw new Error(`${page.reason.message}; ${data.reason.message}`);
  }
  const cutoff = now.getTime() - hours * 3600e3;
  const rows = mergeRows(page.value || [], data.value || [])
    .filter(r => { const t = sources.parseSeattleTime(r.datetime); return !t || t.getTime() >= cutoff; })
    .sort((a, b) => String(b.datetime).localeCompare(String(a.datetime)));
  const located = book ? await book.locate(rows) : { rows, error: null };
  return {
    rows: located.rows,
    notes: {
      livePage: page.status === 'fulfilled' ? 'ok' : page.reason.message,
      openData: data.status === 'fulfilled' ? 'ok' : data.reason.message,
      ...(located.error ? { addressLookup: located.error.message } : {})
    }
  };
}
