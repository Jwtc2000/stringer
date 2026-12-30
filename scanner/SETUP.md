# Setting up the scanner hardware

This gets SPD dispatch from the air into STRINGER. You need a radio receiver,
a computer that stays on (called "your server" below), and a private way to
reach it from your phone. Plan on an evening for the first run, mostly spent
on antenna placement and gain.

## 1. What to buy

| Item | Why | About |
|---|---|---|
| 2 × RTL-SDR Blog V4 (or V3) dongles | PSERN's Seattle site spreads its channels over 3.3 MHz; one dongle covers ~2.4 MHz | $40 each |
| 800 MHz antenna (a ¼-wave ground plane, or a discone) | The stock telescopic antennas are poor at 851–854 MHz | $20–60 |
| 2-way splitter, or a second antenna | Feed both dongles | $10 |
| Powered USB hub (if on a Pi) | Two dongles draw more than a Pi's ports like | $20 |
| Your server: a Linux PC, or a Raspberry Pi 5 / Pi 4 (4 GB+) | Runs trunk-recorder and the transcriber | — |

Put the antenna as high and close to a window as you can. PSERN is a
*simulcast* system (several towers transmit the same signal at once), which
cheap SDRs decode badly when two towers arrive equally strong. If decoding
is poor, a directional antenna aimed at the nearest tower often fixes it.

### Linux PC or Raspberry Pi?

Either works.

- **Linux PC**: a modern x86 CPU transcribes a 10-second call with `small.en`
  in a couple of seconds, so one machine can run everything.
- **Raspberry Pi 5**: trunk-recorder is fine. Use `SCANNER_WHISPER_MODEL=base.en`
  (or `tiny.en`); it keeps up with normal dispatch traffic but falls behind
  on a busy night. A Pi 4 should use `tiny.en`.
- **Split**: dongles on a Pi near the window, transcription on a PC. Run
  only the `recorder` service on the Pi, share `deploy/data/recordings`
  to the PC (NFS or Syncthing), and run only the `scanner` service there with
  `SCANNER_CAPTURE_DIR` pointing at the share.

Use a 64-bit OS either way (Ubuntu or Debian on a PC, Raspberry Pi OS 64-bit on a
Pi). The commands below assume a Debian-based system.

## 2. Prepare the dongles

On your server, with only **one** dongle plugged in at a time:

```bash
sudo apt install rtl-sdr
rtl_eeprom -s psern-a      # first dongle; answer y, then unplug/replug
rtl_eeprom -s psern-b      # second dongle
```

The serials let `config.json` tell them apart (`"device": "rtl=psern-a"`).

Stop the kernel's TV driver from grabbing them:

```bash
echo 'blacklist dvb_usb_rtl28xxu' | sudo tee /etc/modprobe.d/blacklist-rtl.conf
sudo modprobe -r dvb_usb_rtl28xxu
```

Optional but helpful: measure each dongle's frequency error with
`rtl_test -p` (let it run a few minutes) and put the number in that
source's `"ppm"` in `trunk-recorder/config.json`. V3/V4 dongles have a TCXO
and are usually within 1 ppm.

## 3. Install Docker and get the code

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER     # log out and back in
git clone https://github.com/Jwtc2000/stringer.git
cd stringer/scanner/deploy
mkdir -p data/recordings models && sudo chown -R 1000:1000 data models
```

## 4. Configure

```bash
cp .env.example .env
docker compose build scanner
docker compose run --rm scanner keygen     # paste into SCANNER_API_KEY in .env
```

Edit `.env`: set `SCANNER_API_KEY`, and `SCANNER_PUBLIC_URL` once you've
done step 6. On a Pi, set `SCANNER_WHISPER_MODEL=base.en`.

The radio side lives in `../trunk-recorder/config.json`. As shipped it
listens to **PSERN site 025, Core (Seattle/Eastside) simulcast**:

- control channels 851.8875, 852.8625, 853.825, 854.2875 MHz;
- voice channels 851.1375 to 854.4125 MHz, covered by dongle A centred on
  852.000 MHz and dongle B on 853.950 MHz (2.4 MS/s each).

These come from RadioReference's PSERN listing (system 11628) as of
December 2026. If you're in West Seattle or near the city edge and Core is
weak, the *Seattle Perimeter* site 027 may be stronger. Its control channels
are 851.5375, 852.7875, 853.675 and 854.4875, but its voice channels run up
to 859.3 MHz, which needs a third dongle (or an Airspy/SDRplay with more
bandwidth). Check the current list before changing anything:
<https://www.radioreference.com/db/sid/11628>.

## 5. Start it

```bash
docker compose up -d
docker compose logs -f recorder
```

What you want to see in the recorder log within a minute:

- `Control Channel Message Decode Rate: 35/sec` or so. Under ~10/sec means a
  weak or garbled control channel: raise `gain` (try 30–49), move the antenna,
  or try a different control channel first in the list.
- Calls starting on talkgroups 203/205/207/209 and ending with a saved file.
- **No** `Not Recording: no source covering Freq` errors. If you see one, that voice
  frequency is outside both dongles: shift a `center` so it's covered, and
  keep every channel at least ~100 kHz away from a dongle's centre.

Then watch the transcriber:

```bash
docker compose logs -f scanner
# [South] Shots fired / shooting: 2 Sam 21, respond to the 4500 block of …
```

The first start downloads the speech model (about 250 MB for `small.en`)
into `deploy/models`.

## 6. Reach it from your phone (HTTPS)

STRINGER is served over HTTPS, so it can only read an HTTPS feed. Keep the feed
off the public internet: put your server and phone on the same private VPN.
**Tailscale** is one way to do that, and it also provides the HTTPS address:

```bash
# on your server (once): curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up
sudo tailscale serve --bg --https=443 http://127.0.0.1:8788
tailscale serve status        # shows https://<your-server>.<your-tailnet>.ts.net
```

Put that URL in `SCANNER_PUBLIC_URL` in `.env`, then
`docker compose up -d scanner`. Install Tailscale on your phone and sign in
to the same tailnet. The feed is then reachable only from devices on your tailnet.

Any other VPN works too, as long as your server presents the feed over HTTPS
with a certificate your phone trusts. A Cloudflare Tunnel to
`http://127.0.0.1:8788` also gives you HTTPS, but it puts the feed on the public
internet behind just the API key, so prefer a private VPN.

## 7. Connect STRINGER

```bash
docker compose run --rm scanner link
```

Open the printed link on your phone (AirDrop or message it to yourself).
STRINGER saves the address and key and removes them from the address bar.
Or enter both by hand under **Setup → My scanner → Save and test**.

You should see *Connected. N calls* and calls marked **Unverified** on Now. To get
notified, turn on **Setup → Alerts → My scanner (unverified)**.

## 8. Alerts while the app is closed (optional)

The push server in `../server` can push scanner calls too. Run it on your server
next to the scanner, and add to `server/.env`:

```
SCANNER_FEED_URL=http://127.0.0.1:8788
SCANNER_API_KEY=<same key as scanner/deploy/.env>
```

See `server/README.md` ("Your own SPD scanner"). Scanner pushes only go to
phones with **Setup → Alerts → My scanner (unverified)** turned on.

## Native install (no Docker)

If you'd rather build trunk-recorder from source (its Pi guide:
[INSTALL-PI.md](https://github.com/TrunkRecorder/trunk-recorder/blob/master/docs/Install/INSTALL-PI.md)):

1. Put `config.json` and `talkgroups.csv` in `/var/lib/trunk-recorder/`,
   and change `captureDir` to `/var/lib/trunk-recorder/recordings`.
2. `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt` in `scanner/`.
3. Copy the units in `deploy/systemd/` to `/etc/systemd/system/`, adjust
   `User=` and paths, then `sudo systemctl enable --now trunk-recorder stringer-scanner`.

## Troubleshooting

| Symptom | Try |
|---|---|
| `usb_claim_interface error -6` | The DVB driver still has the dongle: step 2's blacklist, then reboot |
| Control decode rate near 0 | Antenna/gain; check `ppm`; confirm the control channel list is current |
| Calls recorded but audio is garbled | Simulcast distortion: directional antenna, lower gain, or move the antenna |
| Scanner log silent, recorder busy | Calls are on talkgroups not in `SCANNER_TALKGROUPS`, or all shorter than `SCANNER_MIN_SECONDS` |
| Transcripts are "Thank you." etc. | That's the speech model hearing static; those clips are dropped automatically |
| Transcriber falls behind | Smaller model (`base.en`, `tiny.en`), or run the transcriber on a faster machine |
| STRINGER says *unreachable* | Phone not on the VPN; `SCANNER_PUBLIC_URL` not https; key mismatch |
| STRINGER says *wrong access key* | Re-run `link`, or re-enter the key from `.env` |

## Legal note

Receiving unencrypted public-safety radio is generally legal in Washington.
Don't try to decode encrypted talkgroups (this setup skips them), and treat
everything heard as a tip to confirm, not something to publish as-is.
