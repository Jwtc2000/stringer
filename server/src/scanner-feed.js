// Your own SPD scanner (../scanner): transcribed dispatch calls, fetched from
// its keyed feed so they can be pushed while the app is closed.
//
// Scanner calls are machine transcripts of radio traffic. They are always
// marked unverified, never Priority 1, and only pushed to phones that opted
// in (prefs.scanner), and only when a call type was actually heard.

const CATEGORIES = new Set(['fire', 'police', 'medical', 'other']);
export const SCANNER_ID_PREFIX = 'scanner|';

export function normalizeScanner(data) {
  if (!data || !Array.isArray(data.calls)) throw new Error('Scanner did not return a call list');
  return data.calls.map(c => {
    const lat = Number(c.lat);
    const lng = Number(c.lng);
    const start = Number(c.start);
    return {
      // Same id as the app ('scanner|' + call id), so push and in-app alerts share a tag.
      id: SCANNER_ID_PREFIX + String(c.id),
      source: 'SCANNER',
      scanner: true,
      typed: !!c.call_type,
      type: c.call_type || 'SPD radio traffic',
      transcript: String(c.transcript || ''),
      channel: String(c.channel || ''),
      address: c.location || 'Location not heard',
      time: Number.isFinite(start) && start > 0 ? new Date(start * 1000) : null,
      lat: c.lat != null && Number.isFinite(lat) ? lat : null,
      lng: c.lng != null && Number.isFinite(lng) ? lng : null,
      category: CATEGORIES.has(c.category) ? c.category : 'police',
      priority: 2
    };
  });
}

export async function fetchScanner({ baseUrl, apiKey, fetchImpl = fetch, timeoutMs = 15000 }) {
  const url = baseUrl.replace(/\/+$/, '') + '/scanner/feed.json?limit=50';
  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 401) throw new Error('Scanner rejected SCANNER_API_KEY');
  if (!res.ok) throw new Error(`Scanner HTTP ${res.status}`);
  return normalizeScanner(await res.json());
}
