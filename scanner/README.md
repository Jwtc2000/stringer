# STRINGER scanner pipeline

Seattle Police's real-time 911 dataset went private in 2026, but SPD's
**dispatch** radio is still unencrypted. This folder turns your own radio
receiver into an SPD feed for STRINGER:

```
 RTL-SDR dongles ──► trunk-recorder ──► .wav + .json per call ──► stringer-scanner ──► https feed ──► STRINGER
  (PSERN 800 MHz)    (P25 Phase II,       in deploy/data/          (speech-to-text,      (Tailscale     (📻 cards,
                      SPD dispatch only)  recordings/               call type, address)   Serve)          UNVERIFIED)
```

Hardware setup is in **[SETUP.md](SETUP.md)**. You can try the app side
before any radio arrives (see *Try it without a radio* below).

## Why your own receiver

OpenMHz already carries PSERN audio, but its terms forbid using its API or
audio outside its own site. Broadcastify's feed API is paid, and its terms
ban redistribution and scanner apps. Your own receiver avoids both.

## What gets recorded

Only the four SPD dispatch talkgroups on PSERN:

| Talkgroup | Channel |
|---|---|
| 203 | SPD Dispatch West |
| 205 | SPD Dispatch North |
| 207 | SPD Dispatch South |
| 209 | SPD Dispatch East |

Tactical, investigative and command channels are deliberately left out.
`recordUnknown` is off, so trunk-recorder never even records anything else.
Encrypted calls are skipped.

## What STRINGER shows

Each transcribed call shows on **Now** with a yellow **Unverified** tag, the
transcript in quotes, the guessed call type and location, and a button to play
the original audio. Scanner calls:

- are never marked Priority 1, however serious they sound;
- are listed inside a Seattle Fire call when they are close to it in place and
  time, still marked unverified;
- can be hidden under **Setup → Feeds → Your scanner**;
- only alert you if you turn on *My scanner* under Setup → Alerts, and even then
  only when a call type was heard (not for every "copy");
- appear on the map only if geocoding is on and the address was a block or
  street number (intersections can't be geocoded reliably).

Machine transcripts of radio get unit numbers, names and addresses wrong.
**Always confirm a scanner call before pitching it.**

## Pieces

| Path | What it is |
|---|---|
| `trunk-recorder/config.json` | Two RTL-SDRs on the PSERN Core (Seattle/Eastside) simulcast site |
| `trunk-recorder/talkgroups.csv` | The four dispatch talkgroups |
| `stringer_scanner/` | Python service: watch recordings → speech-to-text → extract → SQLite → HTTP feed |
| `deploy/docker-compose.yml` | Runs trunk-recorder and stringer-scanner together |
| `deploy/.env.example` | Settings (API key, speech model, retention, …) |
| `deploy/systemd/` | Units for a native (non-Docker) install |
| `tests/` | `python -m unittest discover -s tests` (no speech model needed) |

### Feed API

All on port 8788 (the push server in `server/` uses 8787), which compose binds to localhost only.

| Endpoint | Key | Returns |
|---|---|---|
| `GET /scanner/health` | no | status, counts, last call time (no call content) |
| `GET /scanner/feed.json?since=&limit=` | yes | recent calls, newest first |
| `GET /scanner/audio/<id>` | yes | the call's audio (supports Range, for iPhone) |

The key goes in `Authorization: Bearer …` or `?key=…`. Browsers can only
read the feed from origins in `SCANNER_ALLOWED_ORIGINS`.

### Commands

```bash
docker compose run --rm scanner keygen        # make an API key
docker compose run --rm scanner link          # print the one-tap STRINGER setup link
docker compose run --rm scanner demo          # load 5 fake calls to test the app
docker compose run --rm scanner transcribe /data/recordings/psern/…/203-…-call_12.wav
```

## Try it without a radio

```bash
cd scanner/deploy
cp .env.example .env            # set SCANNER_API_KEY and SCANNER_PUBLIC_URL
docker compose up -d scanner    # just the transcriber/feed
docker compose run --rm scanner demo
docker compose run --rm scanner link   # open the printed link on your phone
```

## Data and privacy

Dispatch audio includes names, dates of birth, plates and addresses of
people who haven't been charged with anything. So by default:

- calls, transcripts and audio are deleted after 24 hours (`SCANNER_RETENTION_HOURS`);
- the feed needs a key, and compose only listens on localhost; reach it over
  your own tailnet (see SETUP.md) rather than opening it to the internet;
- nothing is sent anywhere else, except address lookups to OpenStreetMap
  if you turn geocoding on.

Listening to unencrypted public-safety radio is generally legal in Washington, but
publishing what you hear is on you: treat it as a tip, not a source.
