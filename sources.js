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

  // ── HEADLINES ──
  // What the app calls each Seattle Fire call type: a few plain words. First
  // match wins; anything unlisted keeps the city's own wording.
  const HEADLINES = [
    [/^fire in (a )?single family/i, 'House fire'],
    [/highrise|high.rise/i, 'High-rise fire'],
    [/^fire in/i, 'Building fire'],
    [/^multiple casualty|^mci\b/i, 'Mass-casualty call'],
    [/^mayday/i, 'Firefighter mayday'],
    [/^help the fire ?fighter/i, 'Firefighters need help'],
    [/^scenes? of violence major/i, 'Major violent scene'],
    [/^scenes? of violence/i, 'Violent scene'],
    [/derail/i, 'Train derailment'],
    [/^tunnel fire/i, 'Tunnel fire'],
    [/^marine fire/i, 'Boat fire'],
    [/^vessel sinking/i, 'Boat sinking'],
    [/^water rescue standby/i, 'Water rescue standby'],
    [/^water rescue/i, 'Water rescue'],
    [/^rescue extrication/i, 'Person trapped'],
    [/^rescue (heavy|confined|rope|trench)/i, 'Technical rescue'],
    [/^rescue elevator/i, 'Stuck elevator'],
    [/^rescue lock/i, 'Lockout'],
    [/^tanker fire/i, 'Tanker fire'],
    [/^brush fire major/i, 'Large brush fire'],
    [/^brush fire/i, 'Brush fire'],
    [/^natural gas leak major/i, 'Major gas leak'],
    [/^natural gas/i, 'Gas smell or leak'],
    [/^automatic medical alarm/i, 'Medical alarm'],
    [/co detector/i, 'Carbon monoxide alarm'],
    [/alarm|^afa\d?\b/i, 'Automatic alarm'],
    [/^law enforcement standby/i, 'Standing by for police'],
    [/^mvi.*(freeway|major)/i, 'Freeway or major crash'],
    [/^mvi|tunnel mvi/i, 'Crash'],
    [/^mutual aid/i, 'Helping a nearby city'],
    [/overdose/i, 'Possible overdose'],
    [/^(bc )?medic|^med resp|^multiple medic|^single medic|^tunnel medic/i, 'Medic call'],
    [/^(bc )?aid response|^encampment aid/i, 'Aid call'],
    [/^low acuity/i, 'Minor medical call'],
    [/^trans to amr/i, 'Private ambulance'],
    [/^hang-up/i, '911 hang-up'],
    [/^car fire freeway/i, 'Car fire on the freeway'],
    [/^rubbish fire/i, 'Trash fire'],
    [/^illegal burn/i, 'Outdoor burning'],
    [/^tran?s?former fire/i, 'Transformer fire'],
    [/^food on the stove/i, 'Cooking fire'],
    [/^wires down/i, 'Power lines down'],
    [/hazmat|hazardous|haz.?adv/i, 'Hazardous materials'],
    [/fuel spill/i, 'Fuel spill'],
    [/^water job major/i, 'Major water leak'],
    [/^water job/i, 'Water leak'],
    [/^event - special event/i, 'Planned event']
  ];

  function headline(type) {
    const t = String(type || '').trim();
    const hit = HEADLINES.find(([re]) => re.test(t));
    return hit ? hit[1] : t;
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

  return {
    SOURCES, sourceInfo,
    SFD_RULES, classifySFD, headline,
    parseSeattleTime, seattleFloating, pacificOffsetMinutes,
    cleanAddress,
    SFD_FEED_BASE, sfdFeedUrl, sfdId, normalizeSFD,
    NWS_URL, normalizeNWS
  };
});
