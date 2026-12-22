// STRINGER push server entry point. See ../README.md for setup.

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { fetchFeed } from './feed.js';
import { fetchScanner } from './scanner-feed.js';
import { pollOnce } from './poller.js';
import { makeSender } from './push.js';
import { createApp } from './app.js';

const here = dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(join(here, '..', '.env')); } catch { /* no .env file; use real env vars */ }

const env = process.env;
const missing = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'].filter(k => !env[k]);
if (missing.length) {
  console.error(`Missing ${missing.join(', ')}. Run "npm run generate-keys" and see README.md.`);
  process.exit(1);
}

const config = {
  port: Number(env.PORT) || 8787,
  dataDir: env.DATA_DIR || join(here, '..', 'data'),
  feedUrl: env.FEED_URL || null, // null → last 6 hours of SFD calls (sources.sfdFeedUrl)
  appToken: env.SOCRATA_APP_TOKEN || '',
  pollSeconds: Math.max(30, Number(env.POLL_SECONDS) || 60),
  maxAgeMinutes: Number(env.MAX_AGE_MINUTES) || 30,
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  // Optional: your own SPD scanner (../scanner). Base URL, e.g. http://127.0.0.1:8788
  scannerUrl: (env.SCANNER_FEED_URL || '').trim(),
  scannerKey: (env.SCANNER_API_KEY || '').trim()
};

// Fetch every configured feed; one feed being down mustn't stop the others.
const feedState = {};
async function getIncidents() {
  const feeds = { sfd: () => fetchFeed({ url: config.feedUrl, appToken: config.appToken }) };
  if (config.scannerUrl) feeds.scanner = () => fetchScanner({ baseUrl: config.scannerUrl, apiKey: config.scannerKey });
  const names = Object.keys(feeds);
  const results = await Promise.allSettled(names.map(n => feeds[n]()));
  const incidents = [];
  results.forEach((r, i) => {
    const name = names[i];
    if (r.status === 'fulfilled') {
      incidents.push(...r.value);
      if (feedState[name]?.error) console.log(`[poll] ${name} feed back`);
      feedState[name] = { ok: new Date().toISOString(), error: null };
    } else {
      if (!feedState[name]?.error) console.error(`[poll] ${name} feed error:`, r.reason?.message);
      feedState[name] = { ...feedState[name], error: r.reason?.message || String(r.reason) };
    }
  });
  if (results.every(r => r.status === 'rejected')) throw new Error('All feeds failed');
  return incidents;
}

const store = new Store(config.dataDir, { maxSubscriptions: Number(env.MAX_SUBSCRIPTIONS) || 25 });
const send = makeSender({
  store,
  vapid: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
});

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
  store, send, vapidPublicKey: env.VAPID_PUBLIC_KEY, allowedOrigins: config.allowedOrigins,
  status: () => ({ ...pollState, feeds: feedState })
});
server.listen(config.port, () => {
  console.log(`[server] STRINGER push server on :${config.port}, polling every ${config.pollSeconds}s` +
    (config.scannerUrl ? `, scanner feed ${config.scannerUrl}` : ''));
  tick();
  setInterval(tick, config.pollSeconds * 1000);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
