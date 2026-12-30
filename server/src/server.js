// STRINGER push server entry point. See ../README.md for setup.

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { fetchRows, normalize } from './feed.js';
import { fetchLivePage, fetchFireRows, AddressBook } from './sfd-live.js';
import { Wsdot } from './wsdot.js';
import { feedBody } from './feed-body.js';
import { fetchScanner } from './scanner-feed.js';
import { pollOnce } from './poller.js';
import { makeSender } from './push.js';
import { createApp } from './app.js';

const here = dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(join(here, '..', '.env')); } catch { /* no .env file; use real env vars */ }

const env = process.env;
const missing = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'].filter(k => !env[k]);
const pushReady = !missing.length;
if (!pushReady) {
  console.warn(`Missing ${missing.join(', ')}: serving live feeds only, no push alerts. For push, run "npm run generate-keys" and see README.md.`);
}

const config = {
  port: Number(env.PORT) || 8787,
  dataDir: env.DATA_DIR || join(here, '..', 'data'),
  feedUrl: env.FEED_URL || null, // null → last 6 hours of SFD calls (sources.sfdFeedUrl)
  appToken: env.SOCRATA_APP_TOKEN || '',
  pollSeconds: Math.max(30, Number(env.POLL_SECONDS) || 60),
  maxAgeMinutes: Number(env.MAX_AGE_MINUTES) || 30,
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  livePage: !env.FEED_URL && !/^(0|false|no|off)$/i.test(env.SFD_LIVE_PAGE || ''),
  wsdotCode: (env.WSDOT_ACCESS_CODE || '').trim(),
  // Optional: your own SPD scanner (../scanner). Base URL, e.g. http://127.0.0.1:8788
  scannerUrl: (env.SCANNER_FEED_URL || '').trim(),
  scannerKey: (env.SCANNER_API_KEY || '').trim()
};

// Fetch every configured feed; one feed being down mustn't stop the others.
const feedState = {};
const book = new AddressBook({ appToken: config.appToken });
const wsdot = config.wsdotCode ? new Wsdot({ accessCode: config.wsdotCode }) : null;
// Last good answer from each public feed, served to the app at /feed.json.
// The scanner is never in here: it is private and has its own access key.
const latest = { sfd: null, wsdot: null };

async function getFire() {
  const fetchData = () => fetchRows({ url: config.feedUrl, appToken: config.appToken });
  if (!config.livePage) {
    const rows = await fetchData();
    latest.sfd = { at: new Date(), rows };
    return normalize(rows);
  }
  const { rows, notes } = await fetchFireRows({ fetchPage: fetchLivePage, fetchData, book });
  latest.sfd = { at: new Date(), rows, livePage: notes.livePage === 'ok', notes };
  return normalize(rows);
}

async function getHighways() {
  const incidents = await wsdot.alerts();
  latest.wsdot = { at: new Date(), incidents };
  return incidents;
}

async function getIncidents() {
  const feeds = { sfd: getFire };
  if (wsdot) feeds.wsdot = getHighways;
  if (config.scannerUrl) feeds.scanner = () => fetchScanner({ baseUrl: config.scannerUrl, apiKey: config.scannerKey });
  const names = Object.keys(feeds);
  const results = await Promise.allSettled(names.map(n => feeds[n]()));
  const incidents = [];
  results.forEach((r, i) => {
    const name = names[i];
    if (r.status === 'fulfilled') {
      incidents.push(...r.value);
      if (feedState[name]?.error) console.log(`[poll] ${name} feed back`);
      feedState[name] = { ok: new Date().toISOString(), error: null, ...(latest[name]?.notes || {}) };
    } else {
      if (!feedState[name]?.error) console.error(`[poll] ${name} feed error:`, r.reason?.message);
      feedState[name] = { ...feedState[name], error: r.reason?.message || String(r.reason) };
    }
  });
  if (results.every(r => r.status === 'rejected')) throw new Error('All feeds failed');
  return incidents;
}

const store = new Store(config.dataDir, { maxSubscriptions: Number(env.MAX_SUBSCRIPTIONS) || 25 });
const send = pushReady ? makeSender({
  store,
  vapid: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
}) : async () => false;

const pollState = { lastPoll: null, lastPollOk: null, lastError: null, consecutiveFailures: 0 };
let polling = false;

async function tick() {
  if (polling) return;
  polling = true;
  try {
    await pollOnce({
      store, send, maxAgeMinutes: config.maxAgeMinutes,
      getIncidents
    });
    pollState.lastPollOk = new Date().toISOString();
    pollState.lastError = null;
    pollState.consecutiveFailures = 0;
  } catch (err) {
    pollState.lastError = err.message;
    pollState.consecutiveFailures++;
    // Log the first failure and then every 10th, so an outage doesn't flood the log
    if (pollState.consecutiveFailures === 1 || pollState.consecutiveFailures % 10 === 0) {
      console.error(`[poll] feed error (${pollState.consecutiveFailures}x):`, err.message);
    }
  } finally {
    pollState.lastPoll = new Date().toISOString();
    polling = false;
  }
}

if (!config.allowedOrigins.length) {
  console.warn('[server] ALLOWED_ORIGINS is not set; any website can call this server. Set it to your app\'s origin.');
}

const server = createApp({
  store, send, vapidPublicKey: pushReady ? env.VAPID_PUBLIC_KEY : null, allowedOrigins: config.allowedOrigins,
  status: () => ({ ...pollState, feeds: feedState }),
  feed: () => feedBody(latest, wsdot ? wsdot.cameras : [])
});
server.listen(config.port, () => {
  console.log(`[server] STRINGER push server on :${config.port}, polling every ${config.pollSeconds}s` +
    (config.scannerUrl ? `, scanner feed ${config.scannerUrl}` : ''));
  tick();
  setInterval(tick, config.pollSeconds * 1000);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
