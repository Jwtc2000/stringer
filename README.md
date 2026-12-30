# STRINGER

An incident feed, map, pitch builder and shoot log for Seattle news stringers.
It runs in the browser and installs to a phone's Home Screen.

**Live app: <https://jwtc2000.github.io/stringer/>**

- **Now**: Seattle Fire 911 calls and National Weather Service alerts on one
  screen with a map. The biggest call comes first and routine calls are folded
  away. Each call shows who is reporting it.
- **Runs**: one record per call you go to, from rolling to on scene, pitched
  and paid. The pitch is filled in from the call.
- **Setup**: feeds, alerts, news desks, gear and links.

Runs are saved in your browser on that device. Use **Export as CSV** in Runs to
keep a copy.

## The three parts

| Part | What it does | Docs |
|---|---|---|
| The app | A static web app with no build step: `index.html`, `sources.js` (feed rules) and `sw.js` (service worker) | This page |
| Push server, in `server/` | Sends alerts to your phone while the app is closed | [server/README.md](server/README.md) |
| Scanner, in `scanner/` (optional) | Turns your own radio receiver into a feed of Seattle Police dispatch calls | [scanner/README.md](scanner/README.md), [hardware setup](scanner/SETUP.md) |

The app works on its own. The push server and scanner are things you run
yourself, if you want them.

## Scanner privacy

Dispatch radio can include personal details about people who haven't been
charged with anything, and machine transcripts get things wrong. So:

- every scanner call is marked **unverified**; confirm it before you pitch it;
- calls, transcripts and audio are deleted after 24 hours by default;
- the feed needs an access key and is meant to stay on your own private network.
