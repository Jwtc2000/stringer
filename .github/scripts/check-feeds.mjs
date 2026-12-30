// Checks that the live feeds STRINGER shows still answer with usable data,
// using the same rules as the app (sources.js). Run by the "Check live feeds"
// workflow (Actions tab → Run workflow), since phones and cloud sandboxes
// can't always reach these hosts.
//
// Fails on: an HTTP error, a response the app couldn't read, or no fire calls
// at all in the last 6 hours. Warns (doesn't fail) when the newest fire call
// is over 45 minutes old, the same point where the app shows "Feed delayed".
import { createRequire } from 'node:module';
import { appendFileSync } from 'node:fs';

const S = createRequire(import.meta.url)('../../sources.js');
const UA = 'STRINGER feed check (github.com/Jwtc2000/stringer)';
const lines = ['## Live feed check', '', `Checked ${new Date().toISOString()}`, ''];
let failed = false;

async function get(url, accept) {
  const res = await fetch(url, { headers: { Accept: accept, 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

try {
  const rows = await get(S.sfdFeedUrl({ hours: 6, limit: 200 }), 'application/json');
  const calls = S.normalizeSFD(rows);
  if (!calls.length) throw new Error('no calls in the last 6 hours (feed may be stalled)');
  const newest = calls.find(c => c.time);
  const lag = newest ? Math.round((Date.now() - newest.time) / 60000) : null;
  const p1 = calls.filter(c => c.priority === 1).length;
  const withCoords = calls.filter(c => c.lat != null).length;
  lines.push(`- ✅ Seattle Fire 911 (kzjm-xkqj): ${calls.length} calls in 6h, ${p1} P1, ${withCoords} with a location, newest ${lag} min old (${newest.type}).`);
  if (lag > 45) lines.push(`- ⚠️ Newest fire call is ${lag} min old: the app will show "Feed delayed".`);
} catch (e) {
  failed = true;
  lines.push(`- ❌ Seattle Fire 911 (kzjm-xkqj): ${e.message}`);
}

try {
  const geo = await get(S.NWS_URL, 'application/geo+json');
  if (!Array.isArray(geo.features)) throw new Error('response has no features list');
  const alerts = S.normalizeNWS(geo);
  lines.push(`- ✅ National Weather Service (Seattle point): ${alerts.length} active alert${alerts.length === 1 ? '' : 's'}${alerts.length ? ': ' + alerts.map(a => a.type).join(', ') : ''}.`);
} catch (e) {
  failed = true;
  lines.push(`- ❌ National Weather Service: ${e.message}`);
}

// The page the server reads for faster fire calls. The app still works without
// it, but a layout change should show up here first.
try {
  const { fetchLivePage } = await import('../../server/src/sfd-live.js');
  const calls = S.normalizeSFD(await fetchLivePage());
  const lag = calls.length ? Math.round((Date.now() - calls[0].time) / 60000) : null;
  lines.push(`- ✅ Seattle Fire live page: ${calls.length} calls today, ${calls.filter(c => c.active).length} active${lag == null ? '' : `, newest ${lag} min old`}.`);
} catch (e) {
  failed = true;
  lines.push(`- ❌ Seattle Fire live page: ${e.message}`);
}

const text = lines.join('\n') + '\n';
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
process.exit(failed ? 1 : 0);
