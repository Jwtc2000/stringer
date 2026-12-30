# STRINGER server

Does two jobs:

- gives the app **faster, fuller live feeds** than a browser can reach by itself
  (see [Live feeds](#live-feeds));
- sends STRINGER incident alerts to your phone **while the app is closed**.

The feeds work without any push setup: skip step 1 and leave the VAPID
settings empty, then start at step 2.

The app on GitHub Pages is static, so it can only check the feed while it's open.
This small Node server does the watching instead: it polls the Seattle Fire
real-time 911 feed (`kzjm-xkqj`) every minute and sends a Web Push message
for each new incident that matches the rules you set in the app's Alerts tab
(categories, P1 only, distance radius, quiet hours). The phone's service worker
(`sw.js`) shows it as a notification.

```
phone (STRINGER PWA) ──subscribe + rules──▶ push server ──poll──▶ data.seattle.gov
        ▲                                         │
        └────── Web Push (Apple / Google) ◀───────┘
```

## 1. Generate VAPID keys (once)

VAPID keys identify your server to Apple's and Google's push services.

```bash
cd server
npm install
npm run -s generate-keys
```

That prints three lines. Copy `.env.example` to `.env` and paste them in, and
set `VAPID_SUBJECT` to a real `mailto:` address of yours.

**Never commit the private key.** `.env` is git-ignored. On a host, put the
values in the host's secret settings instead of a file. If the private key
leaks, generate a new pair; every phone re-subscribes automatically the next
time the app is opened.

## 2. Run it

```bash
npm start          # reads server/.env
npm test           # unit tests + an end-to-end encrypted push test
```

It needs to stay running and be reachable over **https** from your phone.
Any small always-on host works. Pick one:

- **Fly.io** (recommended, small free-ish VM with a volume):
  `fly launch --no-deploy` in `server/`, then
  `fly volumes create stringer_data --size 1`, mount it at `/data`,
  `fly secrets set VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… VAPID_SUBJECT=mailto:… ALLOWED_ORIGINS=https://<you>.github.io`,
  `fly deploy`.
- **Any Docker host / Raspberry Pi**: `docker build -t stringer-push . && docker run -d --restart=always -p 8787:8787 -v stringer-data:/data --env-file .env stringer-push`,
  behind something that gives it https (Caddy, Cloudflare Tunnel, Tailscale Funnel).

Avoid hosts that sleep when idle (e.g. free Render web services): a sleeping
server doesn't poll, so it doesn't alert.

Check it: `curl https://<your-server>/health` shows subscriptions and the last
successful poll.

## 3. Connect your phone

1. Open STRINGER → **Alerts** tab → **Background Push** → paste the server URL.
2. Tap **Enable alerts** (on iPhone the app must be on the Home Screen, iOS 16.4+).
3. The status turns green: **Background push on**. Tap **Send test push**, then
   close the app and tap it again from another screen to be sure.

To make the URL the default for every install, set `PUSH_SERVER_DEFAULT` near
the "BACKGROUND PUSH" section of `index.html`.

## Settings

| Variable | Default | |
|---|---|---|
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | needed for push | from `npm run generate-keys` |
| `VAPID_SUBJECT` | needed for push | `mailto:you@…` |
| `ALLOWED_ORIGINS` | any | the app's origin, e.g. `https://jwtc2000.github.io` |
| `PORT` | 8787 | |
| `DATA_DIR` | `./data` | subscriptions + seen incidents (`state.json`) |
| `POLL_SECONDS` | 60 | minimum 30 |
| `MAX_AGE_MINUTES` | 30 | don't alert on incidents older than this |
| `SOCRATA_APP_TOKEN` | none | free token, avoids feed throttling |
| `FEED_URL` | SFD `kzjm-xkqj`, last 6 hours | override for testing |
| `SFD_LIVE_PAGE` | 1 | `0` uses only the slower open-data fire feed |
| `WSDOT_ACCESS_CODE` | none | turns on highway alerts and cameras |
| `MAX_SUBSCRIPTIONS` | 25 | |
| `SCANNER_FEED_URL` / `SCANNER_API_KEY` | none | your own SPD scanner (see below) |

## API (used by the app)

- `GET /health`, `GET /vapid-public-key`
- `GET /feed.json` (live fire calls and highway alerts; public data only, never your scanner)
- `POST /subscribe` `{ subscription, prefs, location?, timeZone? }` (create or update)
- `POST /unsubscribe` `{ endpoint }`
- `POST /test` `{ endpoint }`

## How it behaves

- The first poll after a fresh start only records what's in the feed, so you
  don't get 40 old incidents at once.
- At most 3 alerts per poll per phone; extras roll into one "N more" alert (same as the app).
- Alerts use the same notification tag as the in-app alert, so with the app open
  you get one notification per incident, not two.
- Distance is measured from where the app last reported you (it re-sends your
  location when you open it or move about a quarter mile). It's stored rounded
  to about 100 m.
- Phones the push service reports as gone (HTTP 404/410) are removed.
- SPD has no public real-time feed anymore. Push covers fire/EMS, plus SPD
  dispatch from your own scanner if you set one up (next section).

## Live feeds

Put this server's address in the app under **Alerts → Alerts while STRINGER is
closed**. The app then reads `GET /feed.json` once a minute, and goes back to
the city's open-data feed by itself if the server stops answering.

**Fire calls.** The server reads Seattle Fire's own
[Real-Time 911 page](https://web.seattle.gov/sfd/realtime911/getRecsForDatePub.asp?action=Today&incDate=&rad1=des),
which refreshes every minute and lists the units sent and whether a call is
still open. It merges that with the open-data copy (`kzjm-xkqj`), which has map
coordinates but runs several minutes behind. A call that has no coordinates yet
is placed using past calls at the same address, or on the same block, so a pin
can be off by part of a block for a few minutes. If either source is down, the
other carries on; `/health` shows both.

**Highways.** Request an access code by email at
<https://wsdot.wa.gov/traffic/api/> and set `WSDOT_ACCESS_CODE`. The app gets
crashes and other open incidents within 30 miles of Seattle (not planned road
work), and calls within half a mile of a highway camera show its picture. Highway
crash alerts are off until you turn them on in the Alerts tab, and are never P1.

## Your own SPD scanner (optional)

If you run the scanner pipeline in `../scanner`, the push server can alert on
its transcribed SPD dispatch calls too. Set:

| Variable | |
|---|---|
| `SCANNER_FEED_URL` | the scanner's base URL as this server can reach it, e.g. `http://127.0.0.1:8788` when both run on the same machine |
| `SCANNER_API_KEY` | the same key as the scanner's `.env` |

Scanner pushes are **off unless the phone turns on "📻 My scanner (unverified)"**
in the Alerts tab. They are titled `📻 UNVERIFIED`, quote the transcript, are
never Priority 1, and only fire when a call type was heard (not for every
"copy"). The scanner's first poll only seeds, like the fire feed, and either
feed can be down without stopping the other (`/health` shows both under `feeds`).

The scanner feed is meant to stay private, so the push server has to be able to
reach it: easiest is running both on your server. If you use Tailscale, you can
then expose the push server with
`sudo tailscale serve --bg --https=8443 http://127.0.0.1:8787` (Tailscale Serve
gives each port its own https address), or put it on a host that is on your
tailnet.
