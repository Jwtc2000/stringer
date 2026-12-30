// Decide whether an incident should be pushed to one subscriber, using the
// same rules as the app's Alerts tab (categories, P1 only, radius, quiet hours).

export const DEFAULT_PREFS = {
  fire: true,
  police: true,
  medical: false,
  traffic: false, // WSDOT highway crashes; opt-in
  scanner: false, // your own SPD scanner (unverified transcripts); opt-in
  p1Only: false,
  radius: 0,
  quiet: false,
  quietStart: '08:00',
  quietEnd: '20:00'
};

export function getDistanceMi(lat1, lon1, lat2, lon2) {
  const R = 3958.8;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function minutesInZone(now, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(now);
    const h = Number(parts.find(p => p.type === 'hour').value);
    const m = Number(parts.find(p => p.type === 'minute').value);
    return h * 60 + m;
  } catch {
    return minutesInZone(now, 'America/Los_Angeles');
  }
}

function toMinutes(hhmm, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function inQuietHours(prefs, timeZone, now = new Date()) {
  if (!prefs.quiet) return false;
  const cur = minutesInZone(now, timeZone || 'America/Los_Angeles');
  const start = toMinutes(prefs.quietStart, 8 * 60);
  const end = toMinutes(prefs.quietEnd, 20 * 60);
  if (start === end) return false;
  // Overnight window (e.g. 22:00–06:00) wraps midnight
  return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end);
}

export function incidentMatches(incident, sub) {
  const prefs = { ...DEFAULT_PREFS, ...(sub.prefs || {}) };
  // Scanner calls: only if opted in, and only when a call type was heard
  // (not every "copy" and unit check-in).
  if (incident.scanner && (!prefs.scanner || !incident.typed)) return false;
  if (prefs.p1Only && incident.priority !== 1) return false;
  // "Other" covers rescues, gas leaks, crashes and alarms: only its P1 calls
  // (extrications, water rescues, major gas leaks…) alert. Same rule in the app.
  const catOk = { fire: prefs.fire, police: prefs.police, medical: prefs.medical, other: incident.priority === 1 };
  // Highways: crashes only, not stalled cars or debris
  catOk.traffic = prefs.traffic && !!incident.crash;
  if (!catOk[incident.category]) return false;
  const loc = sub.location;
  if (prefs.radius > 0 && loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) {
    // No coordinates on the incident → alert anyway rather than risk missing a P1
    if (incident.lat != null && incident.lng != null) {
      if (getDistanceMi(loc.lat, loc.lng, incident.lat, incident.lng) > prefs.radius) return false;
    }
  }
  return true;
}

// Clean up whatever the app sent so a bad client can't store junk.
export function sanitizePrefs(input = {}) {
  const out = { ...DEFAULT_PREFS };
  for (const k of ['fire', 'police', 'medical', 'traffic', 'scanner', 'p1Only', 'quiet']) {
    if (k in input) out[k] = !!input[k];
  }
  const r = Number(input.radius);
  if (Number.isFinite(r) && r >= 0 && r <= 100) out.radius = r;
  for (const k of ['quietStart', 'quietEnd']) {
    if (/^\d{1,2}:\d{2}$/.test(String(input[k] || ''))) out[k] = input[k];
  }
  return out;
}

export function sanitizeLocation(input) {
  if (!input) return null;
  const lat = Number(input.lat), lng = Number(input.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  // ~100 m precision is plenty for a radius filter; don't keep more than needed.
  return { lat: Math.round(lat * 1000) / 1000, lng: Math.round(lng * 1000) / 1000, at: new Date().toISOString() };
}

export function sanitizeTimeZone(tz) {
  if (typeof tz !== 'string' || tz.length > 64) return 'America/Los_Angeles';
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; }
  catch { return 'America/Los_Angeles'; }
}

export function formatAlert(incident, sub) {
  let body = '📍 ' + incident.address;
  const loc = sub.location;
  if (loc && incident.lat != null && incident.lng != null) {
    const mi = getDistanceMi(loc.lat, loc.lng, incident.lat, incident.lng);
    body += ' · ' + (mi < 0.1 ? '<0.1mi' : mi.toFixed(1) + 'mi') + ' from your last spot';
  }
  const emoji = { fire: '🔥', police: '🚔', medical: '🚑', traffic: '🚗', other: '📍' }[incident.category] || '📍';
  const p1 = incident.priority === 1 ? '⚡ P1 · ' : '';
  if (incident.units?.length >= 6) body += ' · ' + incident.units.length + ' units';
  if (incident.scanner) {
    // Same wording as the in-app scanner alert: always flagged unverified.
    if (incident.transcript) body = '“' + incident.transcript.slice(0, 120) + '” · ' + body;
    return { title: '📻 UNVERIFIED · ' + emoji + ' ' + incident.type, body, tag: 'stringer-' + incident.id, url: './#call=' + encodeURIComponent(incident.id) };
  }
  return { title: p1 + emoji + ' ' + incident.type, body, tag: 'stringer-' + incident.id, url: './#call=' + encodeURIComponent(incident.id) };
}
