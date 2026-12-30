// STRINGER — source rules shared by the app (index.html) and the push server
// (server/src/sources.cjs is a byte-for-byte copy; `npm run sync-sources` in
// server/ refreshes it and a server test fails if they drift).
//
// Everything here is about getting what the app shows right:
//  - which agency each item comes from and whether it is an official record
//  - Seattle Fire call types mapped to categories, P1 and plain English,
//    from the real list of types seen on data.seattle.gov (kzjm-xkqj) in 2026
//  - Seattle local timestamps read correctly in any time zone
//  - tidy addresses (the feed writes "Sw" and "Ne" for SW and NE)
//
// Plain script (no build step): in the browser it sets window.StringerSources,
// in Node it is a CommonJS module.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StringerSources = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── WHERE EACH ITEM COMES FROM ──
  const SOURCES = {
    SFD: {
      short: 'SFD',
      name: 'Seattle Fire Dept. 911 dispatch',
      verified: true,
      note: 'Official city record of a 911 dispatch. Shows that units were sent, not what they found.',
      url: 'https://data.seattle.gov/Public-Safety/Seattle-Real-Time-Fire-911-Calls/kzjm-xkqj'
    },
    NWS: {
      short: 'NWS',
      name: 'National Weather Service',
      verified: true,
      note: 'Official weather alert for the Seattle area.',
      url: 'https://www.weather.gov/sew/'
    },
    WSDOT: {
      short: 'WSDOT',
      name: 'Data provided by WSDOT',
      verified: true,
      note: 'Highway alert from the Washington State Department of Transportation. Details can change or be incomplete.',
      url: 'https://wsdot.com/travel/real-time/map'
    },
    SCANNER: {
      short: 'SCANNER',
      name: 'Your scanner (machine transcript of SPD radio)',
      verified: false,
      note: 'Unverified: automatic transcript of police radio. Confirm before reporting.',
      url: null
    }
  };

  function sourceInfo(source) {
    return SOURCES[source] || { short: String(source || '?'), name: String(source || 'Unknown source'), verified: false, note: 'Unknown source', url: null };
  }

  // ── SEATTLE FIRE CALL TYPES ──
  // Order matters: the first rule that matches wins.
  // cat: fire | medical | police | other   p1: big, newsworthy incident
  // plain: what the dispatch code means, only where the meaning is clear
  const SFD_RULES = [
    { re: /^test\b|mis test/i, hide: true },

    // Priority 1: large or rare incidents
    { re: /^fire in (a )?(building|single family|highrise|high.rise|commercial|multi)/i, cat: 'fire', p1: true, plain: 'Fire in a building' },
    { re: /highrise|high.rise/i, cat: 'fire', p1: true, plain: 'Fire in a high-rise' },
    { re: /^multiple casualty|^mci\b/i, cat: 'medical', p1: true, plain: 'Mass-casualty incident (many patients)' },
    { re: /^mayday/i, cat: 'fire', p1: true, plain: 'Firefighter in trouble' },
    { re: /^help the fire ?fighter/i, cat: 'fire', p1: true, plain: 'Firefighters calling for urgent help' },
    { re: /^scenes? of violence major/i, cat: 'police', p1: true, plain: 'Major violent scene; medics wait for police to secure it' },
    { re: /derail/i, cat: 'other', p1: true, plain: 'Train derailment' },
    { re: /^tunnel fire/i, cat: 'fire', p1: true, plain: 'Fire in a tunnel' },
    { re: /^marine fire on water/i, cat: 'fire', p1: true, plain: 'Boat fire on the water' },
    { re: /^vessel sinking on water/i, cat: 'other', p1: true, plain: 'Boat sinking on the water' },
    { re: /^water rescue response/i, cat: 'other', p1: true, plain: 'Water rescue: someone in the water' },
    { re: /^rescue extrication/i, cat: 'other', p1: true, plain: 'Rescue: someone trapped, usually in a vehicle' },
    { re: /^rescue heavy|^rescue confined|^rescue rope|^rescue trench/i, cat: 'other', p1: true, plain: 'Technical rescue' },
    { re: /^tanker fire|^tank farm/i, cat: 'fire', p1: true },
    { re: /^brush fire major/i, cat: 'fire', p1: true, plain: 'Large brush fire' },
    { re: /^natural gas leak major/i, cat: 'other', p1: true, plain: 'Major natural gas leak' },

    // Alarms: most are false, so they are not "fires"
    { re: /^automatic medical alarm/i, cat: 'medical', plain: 'Medical alert device went off' },
    { re: /alarm|^afa\d?\b|co detector/i, cat: 'other', plain: 'Automatic alarm; most turn out to be false' },

    // Violence (SFD medical response, police on scene)
    { re: /^scenes? of violence/i, cat: 'police', plain: 'Medics responding to a violent scene; police secure it first' },
    { re: /^law enforcement standby/i, cat: 'police', plain: 'Fire units standing by for police' },

    // Traffic
    { re: /^mvi|tunnel mvi/i, cat: 'other', plain: 'Motor vehicle incident (crash)' },

    // Medical
    { re: /^mutual aid/i, cat: 'other', plain: 'Seattle units helping a neighboring department' },
    { re: /overdose/i, cat: 'medical', plain: 'Paramedics sent to a possible overdose' },
    { re: /^(bc )?medic|^med resp|^multiple medic|^single medic/i, cat: 'medical', plain: 'Paramedic (advanced life support) call' },
    { re: /^(bc )?aid response/i, cat: 'medical', plain: 'EMT (basic life support) medical call' },
    { re: /^low acuity/i, cat: 'medical', plain: 'Minor medical call' },
    { re: /^trans to amr/i, cat: 'medical', plain: 'Handed to AMR, the private ambulance service' },
    { re: /^hang-up- ?aid|^comed|^poison control|^crisis center|^encampment aid|^tunnel medic|infectious/i, cat: 'medical' },

    // Fire
    { re: /^hang-up- ?fire/i, cat: 'other', plain: '911 hang-up; units checking' },
    { re: /^rubbish fire/i, cat: 'fire', plain: 'Trash fire' },
    { re: /^dumpster fire/i, cat: 'fire', plain: 'Dumpster fire' },
    { re: /^encampment fire/i, cat: 'fire', plain: 'Fire at an encampment' },
    { re: /^illegal burn/i, cat: 'fire', plain: 'Illegal or unattended outdoor burning reported' },
    { re: /^tranformer fire|^transformer fire/i, cat: 'fire', plain: 'Electrical transformer fire' },
    { re: /^food on the stove/i, cat: 'fire', plain: 'Cooking fire' },
    { re: /fire|burn|smoke|chimney/i, cat: 'fire' },

    // Hazards and service calls
    { re: /^wires down/i, cat: 'other', plain: 'Power lines down' },
    { re: /^natural gas/i, cat: 'other', plain: 'Natural gas smell or leak' },
    { re: /hazmat|hazardous|haz.?adv|fuel spill|spill/i, cat: 'other', plain: 'Hazardous materials or spill' },
    { re: /^water job/i, cat: 'other', plain: 'Water leak or flooding inside a building' },
    { re: /^rescue elevator/i, cat: 'other', plain: 'People stuck in an elevator' },
    { re: /^rescue lock/i, cat: 'other', plain: 'Someone locked in or out' },
    { re: /^event - special event/i, cat: 'other', plain: 'Units assigned to a planned event' },
    { re: /^vessel sinking on shore/i, cat: 'other', plain: 'Boat sinking at a dock' }
  ];

  function classifySFD(type) {
    const t = String(type || '').trim();
    for (const r of SFD_RULES) {
      if (r.re.test(t)) {
        return { category: r.cat || 'other', priority: r.p1 ? 1 : 2, plain: r.plain || null, hide: !!r.hide };
      }
    }
    return { category: 'other', priority: 2, plain: null, hide: false };
  }

  // ── TIME ──
  // data.seattle.gov "floating" timestamps (2026-12-20T23:13:00.000) carry no
  // time zone and are Seattle local time. new Date() would read them in the
  // device's zone, which is wrong anywhere outside Pacific time.
  function pacificOffsetMinutes(date) {
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(date).forEach(p => { parts[p.type] = p.value; });
    const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
    return Math.round((local - date.getTime()) / 60000);
  }

  function parseSeattleTime(value) {
    if (!value) return null;
    const s = String(value);
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
      const d = new Date(s);
      return isNaN(d) ? null : d;
    }
    const asUtc = new Date(s + 'Z');
    if (isNaN(asUtc)) return null;
    const guess = new Date(asUtc.getTime() - pacificOffsetMinutes(asUtc) * 60000);
    return new Date(asUtc.getTime() - pacificOffsetMinutes(guess) * 60000);
  }

  // Seattle wall-clock time as a floating timestamp, for $where filters.
  function seattleFloating(date) {
    const local = new Date(date.getTime() + pacificOffsetMinutes(date) * 60000);
    return local.toISOString().slice(0, 19);
  }

  // ── ADDRESSES ──
  function cleanAddress(addr) {
    const s = String(addr || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s
      .replace(/\b(sw|se|nw|ne)\b/gi, m => m.toUpperCase())
      .replace(/\s*\/\s*/g, ' / ');
  }

  // ── SFD ROWS → INCIDENTS ──
  const SFD_FEED_BASE = 'https://data.seattle.gov/resource/kzjm-xkqj.json';

  // Calls from the last `hours` hours, newest first. Socrata compares the
  // floating datetime column against Seattle wall-clock time.
  function sfdFeedUrl({ hours = 6, limit = 200, now = new Date() } = {}) {
    const since = seattleFloating(new Date(now.getTime() - hours * 3600000));
    return SFD_FEED_BASE + '?$limit=' + limit + '&$order=datetime DESC&$where=' +
      encodeURIComponent("datetime > '" + since + "'");
  }

  function sfdId(d) {
    return d.incident_number || 'sfd|' + (d.type || '') + '|' + (d.address || '') + '|' + (d.datetime || '');
  }

  // rows: raw Socrata objects. Returns one incident per incident number,
  // without test calls, newest first.
  function normalizeSFD(rows) {
    if (!Array.isArray(rows)) throw new Error('Feed did not return a list');
    const byId = new Map();
    for (const d of rows) {
      const type = String(d.type || 'Fire/EMS call').trim();
      const cls = classifySFD(type);
      if (cls.hide) continue;
      const id = sfdId(d);
      const time = parseSeattleTime(d.datetime);
      const lat = parseFloat(d.latitude), lng = parseFloat(d.longitude);
      const inc = {
        id,
        source: 'SFD',
        verified: true,
        type,
        plain: cls.plain,
        address: cleanAddress(d.address) || 'Location not given',
        time,
        timeKnown: !!time,
        lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
        lng: Number.isFinite(lng) && lng !== 0 ? lng : null,
        category: cls.category,
        priority: cls.priority,
        // Only the Fire Department's live page has these (via the push server)
        units: d.units ? String(d.units).trim().split(/\s+/) : [],
        active: typeof d.active === 'boolean' ? d.active : null,
        raw: d
      };
      // If the city ever lists one incident twice (type upgraded), keep the newest row
      const prev = byId.get(id);
      if (!prev || (time && prev.time && time > prev.time)) byId.set(id, inc);
    }
    return [...byId.values()].sort((a, b) => (b.time || 0) - (a.time || 0));
  }

  // ── NATIONAL WEATHER SERVICE ──
  const NWS_URL = 'https://api.weather.gov/alerts/active?point=47.6062,-122.3321';

  function normalizeNWS(geojson, now = new Date()) {
    const feats = (geojson && Array.isArray(geojson.features)) ? geojson.features : [];
    return feats.map(f => {
      const p = f.properties || {};
      const ends = p.ends || p.expires;
      if (ends && new Date(ends) < now) return null;
      if (p.status && p.status !== 'Actual') return null;
      const severe = p.severity === 'Extreme' || (p.severity === 'Severe' && /immediate|expected/i.test(p.urgency || ''));
      const area = String(p.areaDesc || 'Seattle area').split(';').map(s => s.trim()).filter(Boolean);
      return {
        id: 'nws|' + (p.id || f.id),
        source: 'NWS',
        verified: true,
        type: p.event || 'Weather alert',
        plain: p.headline || null,
        address: area.slice(0, 3).join(', ') + (area.length > 3 ? ' +' + (area.length - 3) + ' more' : ''),
        time: new Date(p.sent || p.effective || now),
        timeKnown: !!(p.sent || p.effective),
        ends: ends ? new Date(ends) : null,
        lat: null,
        lng: null,
        category: 'weather',
        priority: severe ? 1 : 2,
        link: p['@id'] || null,
        raw: {}
      };
    }).filter(Boolean);
  }

  // ── WSDOT HIGHWAY ALERTS AND CAMERAS ──
  const SEATTLE = { lat: 47.6062, lng: -122.3321 };
  const WSDOT_RADIUS_MI = 30;

  function milesBetween(a, b) {
    const rad = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
    return 7917.6 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // WSDOT's JSON dates: "/Date(928174800000-0700)/" (the number is UTC)
  function parseWsdotDate(s) {
    const m = /\/Date\((-?\d+)/.exec(String(s || ''));
    return m ? new Date(+m[1]) : null;
  }

  function wsdotPoint(loc) {
    const lat = Number(loc && loc.Latitude), lng = Number(loc && loc.Longitude);
    return lat && lng ? { lat, lng } : null;
  }

  // WSDOT writes routes as "005" or "099"; people say I-5 and SR 99
  function roadName(name) {
    const m = /^\s*0*(\d{1,3})\s*$/.exec(String(name || ''));
    if (!m) return String(name || '').trim();
    const n = +m[1];
    return ([5, 82, 90, 182, 205, 405, 705].includes(n) ? 'I-' : [2, 12, 97, 101, 195, 395, 730].includes(n) ? 'US ' : 'SR ') + n;
  }

  // Planned work and travel notices aren't news; everything else is kept.
  const WSDOT_SKIP = /construction|maintenance|road ?work|special event|ferr|restriction|weather|pass report/i;
  const WSDOT_CRASH = /collision|crash|accident/i;

  // alerts: raw HighwayAlerts JSON. Returns open incidents near Seattle.
  function normalizeWSDOT(alerts) {
    if (!Array.isArray(alerts)) throw new Error('WSDOT did not return a list');
    return alerts.map(a => {
      const category = String(a.EventCategory || '').trim();
      const headline = String(a.HeadlineDescription || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      const start = a.StartRoadwayLocation || {};
      const at = wsdotPoint(start) || wsdotPoint(a.EndRoadwayLocation);
      if (WSDOT_SKIP.test(category) || /closed/i.test(a.EventStatus || '')) return null;
      if (!at || milesBetween(SEATTLE, at) > WSDOT_RADIUS_MI) return null;
      const time = parseWsdotDate(a.StartTime) || parseWsdotDate(a.LastUpdatedTime);
      const road = [roadName(start.RoadName), start.Direction].filter(Boolean).join(' ');
      return {
        id: 'wsdot|' + a.AlertID,
        source: 'WSDOT',
        verified: true,
        type: category || 'Highway alert',
        plain: headline || null,
        address: [road, start.Description].filter(Boolean).join(', ') || 'State highway',
        time,
        timeKnown: !!time,
        lat: at.lat,
        lng: at.lng,
        category: 'traffic',
        priority: 2,
        crash: WSDOT_CRASH.test(category),
        impact: String(a.Priority || '').trim() || null
      };
    }).filter(Boolean).sort((a, b) => (b.time || 0) - (a.time || 0));
  }

  // Only https pictures: the app is served over https
  function normalizeCameras(cameras) {
    if (!Array.isArray(cameras)) throw new Error('WSDOT did not return a camera list');
    return cameras.filter(c => c.IsActive !== false && /^https?:\/\//i.test(c.ImageURL || '')).map(c => ({
      title: String(c.Title || 'Highway camera').trim(),
      image: c.ImageURL.replace(/^http:/i, 'https:'),
      owner: String(c.CameraOwner || '').trim() || null,
      ...(wsdotPoint({ Latitude: c.DisplayLatitude, Longitude: c.DisplayLongitude }) || wsdotPoint(c.CameraLocation))
    })).filter(c => c.lat && milesBetween(SEATTLE, c) <= WSDOT_RADIUS_MI);
  }

  function camerasNear(point, cameras, { miles = 0.5, max = 2 } = {}) {
    if (!point || point.lat == null || point.lng == null) return [];
    return cameras.map(c => ({ c, d: milesBetween(point, c) }))
      .filter(x => x.d <= miles).sort((a, b) => a.d - b.d).slice(0, max).map(x => x.c);
  }

  return {
    SOURCES, sourceInfo,
    SFD_RULES, classifySFD,
    parseSeattleTime, seattleFloating, pacificOffsetMinutes,
    cleanAddress,
    SFD_FEED_BASE, sfdFeedUrl, sfdId, normalizeSFD,
    NWS_URL, normalizeNWS,
    parseWsdotDate, normalizeWSDOT, normalizeCameras, camerasNear, milesBetween
  };
});
