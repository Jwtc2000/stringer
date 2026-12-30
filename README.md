# STRINGER

An incident feed, map, pitch builder and shoot log for Seattle news stringers.
It runs in the browser and installs to a phone's Home Screen.

**Live app: <https://jwtc2000.github.io/stringer/>**

- **Live**: Seattle Fire 911 calls and National Weather Service alerts, each
  labeled with its source. With your own server: faster fire calls, the units
  sent, and WSDOT highway crashes and cameras.
- **Map**: the same incidents on a map, with your location.
- **Pitch**: builds a pitch to send to a news desk.
- **Log**: keeps track of your shoots.

## The three parts

| Part | What it does | Docs |
|---|---|---|
| The app | A static web app with no build step: `index.html`, `sources.js` (feed rules) and `sw.js` (service worker) | This page |
| Server, in `server/` | Faster fire calls, highway alerts, and alerts on your phone while the app is closed | [server/README.md](server/README.md) |
| Scanner, in `scanner/` (optional) | Turns your own radio receiver into a feed of Seattle Police dispatch calls | [scanner/README.md](scanner/README.md), [hardware setup](scanner/SETUP.md) |

The app works on its own. The push server and scanner are things you run
yourself, if you want them.

## Scanner privacy

Dispatch radio can include personal details about people who haven't been
charged with anything, and machine transcripts get things wrong. So:

- every scanner call is marked **unverified**; confirm it before you pitch it;
- calls, transcripts and audio are deleted after 24 hours by default;
- the feed needs an access key and is meant to stay on your own private network.
