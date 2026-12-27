/* Timeline film maker
 * Reads a Google Maps Timeline export in the browser, lets you pick dates and hide places,
 * draws a travel animation on a canvas and encodes it to a video file. Nothing is uploaded.
 *
 * Sections: helpers · map data · reading files · example trip · story (camera, names, totals) ·
 *           drawing · video export · page controls
 */
'use strict';

const FPS = 30;
const DEG = Math.PI / 180;
const $ = id => document.getElementById(id);

// ------------------------------------------------------------------------------------ helpers
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
function merc(lon, lat) {
  const s = Math.sin(clamp(lat, -85, 85) * DEG);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}
const unmercLat = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / DEG;
const unmercLon = x => x * 360 - 180;
function hav(lat1, lon1, lat2, lon2) {                       // distance in km
  const p1 = lat1 * DEG, p2 = lat2 * DEG, dl = (lon2 - lon1) * DEG;
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}
function rng(seed) {                                         // small repeatable random source
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const rgba = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const fmtInt = n => Math.round(n).toLocaleString('en-US');
function fmtDay(ms, off, withYear) {
  const d = new Date(ms + off * 60000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}${withYear ? ' ' + d.getUTCFullYear() : ''}`;
}
const isoDay = (ms, off) => new Date(ms + off * 60000).toISOString().slice(0, 10);

// ------------------------------------------------------------------------------------ looks
const THEMES = {
  night: { name: 'Night', dark: true, ocean: [7, 12, 28], land: [24, 34, 60], urban: [36, 49, 84], lake: [10, 17, 38], river: [13, 24, 54],
    border: [150, 172, 224, 0.55], state: [150, 172, 224, 0.2], route: [64, 196, 255], hot: [205, 246, 255], ink: [255, 255, 255], ink2: [205, 214, 230],
    surf: [8, 12, 24], bar: [42, 163, 234], shade: [4, 7, 16] },
  ember: { name: 'Ember', dark: true, ocean: [16, 9, 22], land: [38, 23, 45], urban: [56, 35, 60], lake: [20, 11, 28], river: [26, 14, 36],
    border: [236, 180, 168, 0.5], state: [236, 180, 168, 0.18], route: [255, 157, 77], hot: [255, 232, 200], ink: [255, 255, 255], ink2: [232, 214, 210],
    surf: [20, 12, 26], bar: [231, 102, 36], shade: [10, 5, 14] },
  paper: { name: 'Paper', dark: false, ocean: [205, 222, 230], land: [245, 238, 222], urban: [231, 221, 199], lake: [205, 222, 230], river: [186, 208, 218],
    border: [96, 84, 62, 0.6], state: [96, 84, 62, 0.22], route: [200, 64, 44], hot: [128, 26, 12], ink: [27, 26, 23], ink2: [86, 80, 70],
    surf: [251, 246, 234], bar: [200, 64, 44], shade: [245, 238, 222] },
};
const FONT_D = (w, px) => `${w} ${px}px "Big Shoulders Display","Arial Narrow",Impact,sans-serif`;
const FONT_B = (w, px) => `${w} ${px}px "Albert Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`;

// Where things sit in the frame, for each shape. All numbers are in a 1080-wide frame.
function layoutFor(shape) {
  if (shape === '45') return { W: 1080, H: 1350, yearY: 188, yearSize: 112, subY: 240, subSize: 40, barY: 262, areaJ: [300, 1000], cntY: 1088, cntSize: 84, cntLabY: 1146, cntLabSize: 28,
    areaO: [310, 640], tiles: { cols: 4, y: 676, h: 132, num: 60, lab: 21 }, modesY: 836, modeRows: 5, introY: 520, introSize: 250, shadeTop: 360, shadeBot: 470 };
  if (shape === '11') return { W: 1080, H: 1080, yearY: 150, yearSize: 92, subY: 194, subSize: 34, barY: 212, areaJ: [240, 800], cntY: 872, cntSize: 70, cntLabY: 922, cntLabSize: 25,
    areaO: [250, 760], tiles: { cols: 4, y: 800, h: 132, num: 60, lab: 21 }, modesY: 0, modeRows: 0, introY: 420, introSize: 220, shadeTop: 300, shadeBot: 380 };
  return { W: 1080, H: 1920, yearY: 262, yearSize: 140, subY: 326, subSize: 48, barY: 350, areaJ: [400, 1360], cntY: 1420, cntSize: 104, cntLabY: 1490, cntLabSize: 31,
    areaO: [445, 900], tiles: { cols: 2, y: 930, h: 146, num: 86, lab: 26 }, modesY: 1270, modeRows: 5, introY: 720, introSize: 340, shadeTop: 470, shadeBot: 660 };
}

const MODES = [
  ['Car', ['IN_PASSENGER_VEHICLE', 'IN_VEHICLE', 'IN_TAXI', 'DRIVING']], ['Bus', ['IN_BUS']], ['Motorbike', ['MOTORCYCLING']],
  ['Metro & train', ['IN_SUBWAY', 'IN_TRAIN', 'IN_TRAM', 'IN_RAIL_VEHICLE']], ['Walk & cycle', ['WALKING', 'RUNNING', 'CYCLING', 'ON_FOOT', 'ON_BICYCLE', 'HIKING']],
  ['Flight', ['FLYING']], ['Boat', ['IN_FERRY', 'SAILING', 'BOATING']],
];

// ------------------------------------------------------------------------------------ map data
const MAP = { L: [], K: [], U: [], B: [], S: [], R: [] };      // land, lakes, built-up, borders, state lines, rivers
const PLACES = { n: 0, name: [], lat: null, lon: null, pop: null, reg: [], grid: new Map() };

function decodeShape(str) {                                   // encoded polyline -> world coordinates
  const out = []; let i = 0, lat = 0, lon = 0; const n = str.length;
  while (i < n) {
    let b, shift = 0, res = 0;
    do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
    lat += (res & 1) ? ~(res >> 1) : (res >> 1);
    shift = 0; res = 0;
    do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
    lon += (res & 1) ? ~(res >> 1) : (res >> 1);
    const m = merc(lon / 1000, lat / 1000); out.push(m[0], m[1]);
  }
  return out;
}
async function loadMapData() {
  const [mapRows, placeRows] = await Promise.all([fetch('map.json').then(r => r.json()), fetch('places.json').then(r => r.json())]);
  for (const [code, enc] of mapRows) {
    const xy = Float64Array.from(decodeShape(enc)); let x0 = 9, y0 = 9, x1 = -9, y1 = -9;
    for (let i = 0; i < xy.length; i += 2) { if (xy[i] < x0) x0 = xy[i]; if (xy[i] > x1) x1 = xy[i]; if (xy[i + 1] < y0) y0 = xy[i + 1]; if (xy[i + 1] > y1) y1 = xy[i + 1]; }
    MAP[code].push({ xy, x0, y0, x1, y1 });
  }
  const n = placeRows.length; PLACES.n = n; PLACES.lat = new Float32Array(n); PLACES.lon = new Float32Array(n); PLACES.pop = new Float32Array(n);
  PLACES.x = new Float64Array(n); PLACES.y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = placeRows[i]; PLACES.name.push(r[0]); PLACES.lat[i] = r[1] / 1000; PLACES.lon[i] = r[2] / 1000; PLACES.pop[i] = r[3] * 1000; PLACES.reg.push(r[4]);
    const m = merc(PLACES.lon[i], PLACES.lat[i]); PLACES.x[i] = m[0]; PLACES.y[i] = m[1];
    const key = Math.floor(PLACES.lat[i] * 4) * 4000 + Math.floor(PLACES.lon[i] * 4);
    const cell = PLACES.grid.get(key); if (cell) cell.push(i); else PLACES.grid.set(key, [i]);
  }
}
function nearestPlace(lat, lon) {                             // the best-known town within 28 km; [index, distance]
  let best = -1, bestScore = -1e9, bestD = 0; const gy = Math.floor(lat * 4), gx = Math.floor(lon * 4);
  for (let a = gy - 1; a <= gy + 1; a++) for (let b = gx - 2; b <= gx + 2; b++) {
    const cell = PLACES.grid.get(a * 4000 + b); if (!cell) continue;
    for (const i of cell) {
      const d = hav(lat, lon, PLACES.lat[i], PLACES.lon[i]); if (d > 28) continue;
      const score = 1.5 * Math.log10(Math.max(1000, PLACES.pop[i])) - d / 8;
      if (score > bestScore) { bestScore = score; best = i; bestD = d; }
    }
  }
  return [best, bestD];
}

// ------------------------------------------------------------------------------------ reading files
const LL = /(-?\d+(?:\.\d+)?)[^\d-]+(-?\d+(?:\.\d+)?)/;
function ll(v) {
  if (v && typeof v === 'object') v = v.latLng || v.LatLng || v.point || '';
  const m = LL.exec(String(v == null ? '' : v).replace('geo:', '')); return m ? [+m[1], +m[2]] : null;
}
function e7(o) { return o && o.latitudeE7 != null ? [o.latitudeE7 / 1e7, o.longitudeE7 / 1e7] : o && o.latE7 != null ? [o.latE7 / 1e7, o.lngE7 / 1e7] : null; }
const OFF = /([+-])(\d\d):?(\d\d)$/;
function stamp(v) {                                           // -> [milliseconds, minutes offset from UTC] or null
  if (v == null || v === '') return null;
  if (typeof v === 'number' || /^\d{11,}$/.test(v)) { const t = +v; return [t, -new Date(t).getTimezoneOffset()]; }
  const t = Date.parse(v); if (isNaN(t)) return null;
  const m = OFF.exec(v); return [t, m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : -new Date(t).getTimezoneOffset()];
}
const normKind = k => String(k || '').toUpperCase().replace(/[\s-]+/g, '_');

function readTimeline(objs) {
  const pts = [], visits = [], acts = []; let kinds = new Set();
  const push = (s, c) => { if (s && c && isFinite(c[0]) && isFinite(c[1]) && Math.abs(c[0]) <= 90 && Math.abs(c[1]) <= 180 && !(c[0] === 0 && c[1] === 0)) pts.push([s[0], c[0], c[1], s[1]]); };
  for (const raw of objs) {
    const segs = Array.isArray(raw) ? raw : raw && raw.semanticSegments;
    if (Array.isArray(segs)) {                                // phone export (Android and iPhone)
      kinds.add('phone');
      for (const s of segs) {
        const a = stamp(s.startTime), b = stamp(s.endTime) || a; if (!a) continue;
        for (const p of s.timelinePath || []) {
          const c = ll(p && p.point != null ? p.point : p); let t = p && p.time ? stamp(p.time) : null;
          if (!t && p && p.durationMinutesOffsetFromStartTime != null) t = [a[0] + (+p.durationMinutesOffsetFromStartTime) * 60000, a[1]];
          push(t || a, c);
        }
        if (s.visit) {
          const tc = s.visit.topCandidate || {}, c = ll(tc.placeLocation);
          if (c) { visits.push({ a: a[0], b: b[0], lat: c[0], lon: c[1], kind: normKind(tc.semanticType) }); push(a, c); push(b, c); }
        }
        if (s.activity) {
          const ac = s.activity, c1 = ll(ac.start), c2 = ll(ac.end);
          if (c1 && c2) {
            const km = ac.distanceMeters != null && ac.distanceMeters !== '' ? +ac.distanceMeters / 1000 : hav(c1[0], c1[1], c2[0], c2[1]);
            acts.push({ a: a[0], b: b[0], lat1: c1[0], lon1: c1[1], lat2: c2[0], lon2: c2[1], km, kind: normKind((ac.topCandidate || {}).type) }); push(a, c1); push(b, c2);
          }
        }
      }
    }
    if (raw && Array.isArray(raw.timelineObjects)) {          // older Google Takeout, monthly files
      kinds.add('takeout');
      for (const o of raw.timelineObjects) {
        const pv = o.placeVisit, as = o.activitySegment;
        if (pv) {
          const c = e7(pv.location), d = pv.duration || {}, a = stamp(d.startTimestamp || d.startTimestampMs), b = stamp(d.endTimestamp || d.endTimestampMs) || a;
          if (c && a) { visits.push({ a: a[0], b: b[0], lat: c[0], lon: c[1], kind: normKind((pv.location || {}).semanticType) }); push(a, c); push(b, c); }
        }
        if (as) {
          const c1 = e7(as.startLocation), c2 = e7(as.endLocation), d = as.duration || {}, a = stamp(d.startTimestamp || d.startTimestampMs), b = stamp(d.endTimestamp || d.endTimestampMs) || a;
          if (!a) continue;
          const raws = (as.simplifiedRawPath && as.simplifiedRawPath.points) || [], way = (as.waypointPath && as.waypointPath.waypoints) || [];
          if (c1) push(a, c1);
          if (raws.length) for (const p of raws) push(stamp(p.timestamp || p.timestampMs) || a, e7(p));
          else way.forEach((p, i) => push([a[0] + (b[0] - a[0]) * (i + 1) / (way.length + 1), a[1]], e7(p)));
          if (c2) push(b, c2);
          if (c1 && c2) acts.push({ a: a[0], b: b[0], lat1: c1[0], lon1: c1[1], lat2: c2[0], lon2: c2[1], km: as.distance != null ? as.distance / 1000 : hav(c1[0], c1[1], c2[0], c2[1]), kind: normKind(as.activityType) });
        }
      }
    }
    if (raw && Array.isArray(raw.locations)) {                // older Google Takeout, Records.json
      kinds.add('records'); let lt = -1e15, la = 0, lo = 0;
      for (const p of raw.locations) {
        if (p.accuracy != null && p.accuracy > 250) continue;
        const c = e7(p), s = stamp(p.timestamp || p.timestampMs); if (!c || !s) continue;
        if (s[0] - lt < 45000 && hav(la, lo, c[0], c[1]) < 0.05) continue;
        push(s, c); lt = s[0]; la = c[0]; lo = c[1];
      }
    }
  }
  if (!pts.length) return null;
  pts.sort((p, q) => p[0] - q[0]);
  // drop exact repeats and single wild jumps (a point far from both of its neighbours)
  const keep = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = keep[keep.length - 1];
    if (q && p[0] === q[0] && p[1] === q[1] && p[2] === q[2]) continue;
    if (q && i + 1 < pts.length) {
      const r = pts[i + 1], d1 = hav(q[1], q[2], p[1], p[2]);
      if (d1 > 50 && hav(q[1], q[2], r[1], r[2]) < 0.2 * d1) continue;
    }
    keep.push(p);
  }
  const n = keep.length, D = { n, t: new Float64Array(n), lat: new Float64Array(n), lon: new Float64Array(n), off: new Int16Array(n), visits, acts, kinds: [...kinds] };
  for (let i = 0; i < n; i++) { D.t[i] = keep[i][0]; D.lat[i] = keep[i][1]; D.lon[i] = keep[i][2]; D.off[i] = keep[i][3]; }
  visits.sort((a, b) => a.a - b.a); acts.sort((a, b) => a.a - b.a);
  if (!visits.length) D.visits = staysFromPoints(D);
  analyse(D);
  return D;
}
function staysFromPoints(D) {                                 // for files that only hold raw points: find stays of 45 minutes or more
  const out = []; let i = 0;
  while (i < D.n) {
    let j = i; while (j + 1 < D.n && hav(D.lat[i], D.lon[i], D.lat[j + 1], D.lon[j + 1]) < 0.4) j++;
    if (D.t[j] - D.t[i] >= 45 * 60000) out.push({ a: D.t[i], b: D.t[j], lat: D.lat[i], lon: D.lon[i], kind: '' });
    i = j + 1;
  }
  return out;
}
function analyse(D) {                                         // home, work, places stayed at, trips away
  const cells = new Map();
  const add = (v, kind) => {
    const key = Math.round(v.lat * 300) + ':' + Math.round(v.lon * 300) + ':' + kind;
    let c = cells.get(key); if (!c) cells.set(key, c = { kind, lat: v.lat, lon: v.lon, h: 0, n: 0 });
    c.h += (v.b - v.a) / 3600000; c.n++;
  };
  for (const v of D.visits) add(v, v.kind.includes('HOME') ? 'home' : v.kind.includes('WORK') ? 'work' : 'stay');
  const all = [...cells.values()].sort((a, b) => b.h - a.h);
  let home = all.find(c => c.kind === 'home'); const work = all.find(c => c.kind === 'work');
  D.homeGuessed = false;
  if (!home && all.length && all[0].h >= 24) { home = all[0]; home.kind = 'home'; D.homeGuessed = true; }
  D.home = home ? { lat: home.lat, lon: home.lon } : null;
  const list = []; if (home) list.push(home); if (work) list.push(work);
  for (const c of all) { if (list.length >= 7) break; if (c.kind === 'stay' && c.h >= 3 && !list.some(o => hav(o.lat, o.lon, c.lat, c.lon) < 0.6)) list.push(c); }
  const rand = rng(Math.round((D.t[0] / 1000) % 1e9));
  D.spots = list.map((c, i) => {
    const [pi] = nearestPlace(c.lat, c.lon), ang = rand() * 2 * Math.PI, frac = 0.1 + rand() * 0.25;
    return { id: 'p' + i, kind: c.kind, lat: c.lat, lon: c.lon, hours: c.h, visits: c.n, town: pi >= 0 ? PLACES.name[pi] : '', ang, frac, hide: c.kind !== 'stay', km: 2 };
  });
  // trips: stretches spent more than 60 km from home
  D.trips = [];
  if (D.home) {
    let start = -1, last = -1;
    const close = () => { if (start >= 0 && D.t[last] - D.t[start] >= 5 * 3600000) D.trips.push({ a: D.t[start], b: D.t[last], offA: D.off[start], offB: D.off[last] }); start = -1; };
    for (let i = 0; i < D.n; i++) {
      const far = hav(D.home.lat, D.home.lon, D.lat[i], D.lon[i]) > 60;
      if (far) { if (start < 0) start = i; last = i; }
      else if (start >= 0 && D.t[i] - D.t[last] > 18 * 3600000) close();
    }
    close();
    for (const tr of D.trips) {
      tr.km = D.acts.filter(a => a.a >= tr.a - 12 * 3600000 && a.b <= tr.b + 12 * 3600000).reduce((s, a) => s + a.km, 0);
      const seen = new Set();
      for (const v of D.visits) if (v.a >= tr.a && v.a <= tr.b && v.b - v.a >= 30 * 60000) { const [pi] = nearestPlace(v.lat, v.lon); if (pi >= 0) seen.add(PLACES.name[pi]); }
      tr.towns = [...seen].slice(0, 4);
    }
  }
}

// ------------------------------------------------------------------------------------ example trip (made up)
function exampleTrip() {
  const r = rng(20260501), pts = [], visits = [], acts = []; const OFFM = 60;
  const C = { lisbon: [38.7223, -9.1393], office: [38.7672, -9.0985], bairro: [38.7139, -9.1450], porto: [41.1496, -8.6110], santiago: [42.8782, -8.5448],
    sevilla: [37.3891, -5.9845], granada: [37.1773, -3.5986], madrid: [40.4168, -3.7038] };
  let t = Date.parse('2026-05-01T07:30:00+01:00'); const H = 3600000;
  const stay = (c, hours, kind) => {
    visits.push({ a: t, b: t + hours * H, lat: c[0], lon: c[1], kind }); pts.push([t, c[0], c[1], OFFM]);
    const walks = Math.floor(hours / 5);
    for (let i = 0; i < walks; i++) pts.push([t + (i + 0.5) * hours * H / (walks + 1), c[0] + (r() - 0.5) * 0.03, c[1] + (r() - 0.5) * 0.04, OFFM]);
    t += hours * H; pts.push([t, c[0], c[1], OFFM]);
  };
  const move = (a, b, hours, kind) => {
    const n = kind === 'FLYING' ? 1 : Math.max(6, Math.round(hav(a[0], a[1], b[0], b[1]) / 6)), bend = (r() - 0.5) * 0.16, wig = 2 + Math.floor(r() * 3); let km = 0, pl = a;
    for (let i = 0; i <= n; i++) {
      const u = i / n, s = Math.sin(Math.PI * u), nx = -(b[0] - a[0]), ny = (b[1] - a[1]);
      const amp = Math.min(0.035, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.03);
      const p = [lerp(a[0], b[0], u) + ny * bend * s * 0.6 + Math.sin(u * Math.PI * wig) * amp * s, lerp(a[1], b[1], u) + nx * bend * s * 0.6 + Math.cos(u * Math.PI * wig * 1.3) * amp * s];
      if (i === 0) p[0] = a[0], p[1] = a[1]; if (i === n) p[0] = b[0], p[1] = b[1];
      km += hav(pl[0], pl[1], p[0], p[1]); pl = p; pts.push([t + u * hours * H, p[0], p[1], OFFM]);
    }
    acts.push({ a: t, b: t + hours * H, lat1: a[0], lon1: a[1], lat2: b[0], lon2: b[1], km, kind }); t += hours * H;
  };
  const workday = () => { stay(C.lisbon, 9, 'HOME'); move(C.lisbon, C.office, 0.5, 'IN_SUBWAY'); stay(C.office, 8.5, 'WORK'); move(C.office, C.lisbon, 0.5, 'IN_SUBWAY'); stay(C.lisbon, 5.5, 'HOME'); };
  for (let d = 0; d < 6; d++) workday();
  stay(C.lisbon, 8, 'HOME'); move(C.lisbon, C.bairro, 0.4, 'WALKING'); stay(C.bairro, 3, 'UNKNOWN'); move(C.bairro, C.lisbon, 0.4, 'WALKING'); stay(C.lisbon, 12, 'HOME');
  move(C.lisbon, C.porto, 3.2, 'IN_TRAIN'); stay(C.porto, 40, 'UNKNOWN'); move(C.porto, C.santiago, 3, 'IN_BUS'); stay(C.santiago, 30, 'UNKNOWN');
  move(C.santiago, C.porto, 3, 'IN_BUS'); stay(C.porto, 3, 'UNKNOWN'); move(C.porto, C.lisbon, 3.2, 'IN_TRAIN');
  for (let d = 0; d < 9; d++) workday();
  stay(C.lisbon, 10, 'HOME'); move(C.lisbon, C.sevilla, 4.6, 'IN_PASSENGER_VEHICLE'); stay(C.sevilla, 44, 'UNKNOWN'); move(C.sevilla, C.granada, 2.8, 'IN_PASSENGER_VEHICLE');
  stay(C.granada, 38, 'UNKNOWN'); move(C.granada, C.madrid, 4.4, 'IN_PASSENGER_VEHICLE'); stay(C.madrid, 50, 'UNKNOWN'); move(C.madrid, C.lisbon, 1.3, 'FLYING');
  for (let d = 0; d < 5; d++) workday();
  pts.sort((a, b) => a[0] - b[0]);
  const n = pts.length, D = { n, t: new Float64Array(n), lat: new Float64Array(n), lon: new Float64Array(n), off: new Int16Array(n), visits, acts, kinds: ['example'] };
  for (let i = 0; i < n; i++) { D.t[i] = pts[i][0]; D.lat[i] = pts[i][1]; D.lon[i] = pts[i][2]; D.off[i] = pts[i][3]; }
  analyse(D); return D;
}

// ------------------------------------------------------------------------------------ story
function zonesOf(D, custom) {                                 // hidden areas; a detected place gets its circle shifted off-centre
  const z = [];
  for (const s of D.spots) if (s.hide) {
    const d = s.km * s.frac, lat = s.lat + (d * Math.cos(s.ang)) / 111.2, lon = s.lon + (d * Math.sin(s.ang)) / (111.2 * Math.cos(s.lat * DEG));
    z.push({ lat, lon, km: s.km, from: s.id });
  }
  for (const c of custom) z.push(c);
  return z;
}
function lowerBound(arr, n, v) { let a = 0, b = n; while (a < b) { const m = (a + b) >> 1; if (arr[m] < v) a = m + 1; else b = m; } return a; }

function buildStory(D, o) {
  const L = layoutFor(o.shape), W = L.W, H = L.H, zones = o.zones || [];
  const hidden = (la, lo) => { for (const z of zones) if (Math.abs(la - z.lat) < z.km / 100 && hav(la, lo, z.lat, z.lon) < z.km) return true; return false; };
  const i0 = lowerBound(D.t, D.n, o.from), i1 = lowerBound(D.t, D.n, o.to + 1);
  const T = [], LA = [], LO = [], OF = [], BRK = []; let cut = true;
  for (let i = i0; i < i1; i++) {
    if (hidden(D.lat[i], D.lon[i])) { cut = true; continue; }
    T.push(D.t[i]); LA.push(D.lat[i]); LO.push(D.lon[i]); OF.push(D.off[i]); BRK.push(cut ? 1 : 0); cut = false;
  }
  const n = T.length; if (n < 2 || i1 - i0 < 2) return null;
  const r0 = D.t[i0], r1 = D.t[i1 - 1], ro0 = D.off[i0], ro1 = D.off[i1 - 1];
  const X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const m = merc(LO[i], LA[i]); X[i] = m[0]; Y[i] = m[1]; }
  const visits = D.visits.filter(v => v.a >= o.from && v.a <= o.to), acts = D.acts.filter(a => a.a >= o.from && a.a <= o.to);
  // flights: from the file, or guessed where two points are far apart and fast
  const flights = acts.filter(a => a.kind.includes('FLY') && a.km > 80).map(a => ({ a: a.a, b: a.b, p1: merc(a.lon1, a.lat1), p2: merc(a.lon2, a.lat2) }));
  if (!acts.length) for (let i = 1; i < n; i++) {
    const d = hav(LA[i - 1], LO[i - 1], LA[i], LO[i]), h = (T[i] - T[i - 1]) / 3600000;
    if (d > 250 && d / Math.max(h, 0.01) > 250 && d / Math.max(h, 0.01) < 1100) flights.push({ a: T[i - 1], b: T[i], p1: [X[i - 1], Y[i - 1]], p2: [X[i], Y[i]], guessed: true });
  }
  flights.sort((a, b) => a.a - b.a);
  const AIR = new Uint8Array(n);
  for (const f of flights) for (let i = lowerBound(T, n, f.a + 1); i < n && T[i] < f.b; i++) AIR[i] = 1;
  for (const f of flights) if (f.guessed) { const i = lowerBound(T, n, f.b); if (i < n) BRK[i] = 1; }
  // progress through the film: mostly distance travelled away from home, partly plain time
  const home = D.home, cum = new Float64Array(n), KM = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    let d = hav(LA[i - 1], LO[i - 1], LA[i], LO[i]); const h = (T[i] - T[i - 1]) / 3600000;
    if (d > 2 && d / Math.max(1e-6, h) > 1100) d = 0;
    if (T[i] - T[i - 1] > 6 * 3600000 && d > 75) BRK[i] = 1;
    const far = !home || hav(home.lat, home.lon, LA[i], LO[i]) > 40 || hav(home.lat, home.lon, LA[i - 1], LO[i - 1]) > 40;
    cum[i] = cum[i - 1] + d * (far ? 1 : 0.06); KM[i] = KM[i - 1] + d;
  }
  const t0 = T[0], t1 = T[n - 1], tot = cum[n - 1], I = new Float64Array(n), wT = tot > 0 ? 0.28 : 1;
  for (let i = 0; i < n; i++) I[i] = wT * (T[i] - t0) / Math.max(1, t1 - t0) + (1 - wT) * (tot > 0 ? cum[i] / tot : 0);
  const idxAt = u => {
    u = clamp(u, 0, 1); const j = lowerBound(I, n, u);
    if (j <= 0) return 0; if (j >= n) return n - 1;
    const a = I[j - 1], b = I[j]; return j - 1 + (b <= a ? 0 : (u - a) / (b - a));
  };
  // names of places stayed at, dots for every stay, totals
  const labels = new Map(), regions = new Set(), countries = new Set(), spotCells = new Map();
  for (const v of visits) {
    const dur = v.b - v.a; if (dur < 20 * 60000) continue;
    const [pi, d] = nearestPlace(v.lat, v.lon);
    if (pi >= 0) { regions.add(PLACES.reg[pi]); countries.add(PLACES.reg[pi].slice(0, 2)); }
    if (hidden(v.lat, v.lon)) continue;
    const key = Math.round(v.lat * 300) + ':' + Math.round(v.lon * 300); let s = spotCells.get(key);
    if (!s) spotCells.set(key, s = { t: v.a, xy: merc(v.lon, v.lat), h: 0 }); s.h += dur / 3600000;
    if (pi < 0 || v.kind.includes('HOME') || v.kind.includes('WORK') || dur < 30 * 60000) continue;
    if (!labels.has(pi)) labels.set(pi, { name: PLACES.name[pi], pop: PLACES.pop[pi], t: v.a, xy: d <= 12 ? [PLACES.x[pi], PLACES.y[pi]] : merc(v.lon, v.lat), lat: PLACES.lat[pi], lon: PLACES.lon[pi] });
  }
  const kmActs = acts.reduce((s, a) => s + a.km, 0), totalKm = kmActs || KM[n - 1];
  const modes = [];
  for (const [name, kinds] of MODES) { const km = acts.reduce((s, a) => s + (kinds.includes(a.kind) ? a.km : 0), 0); if (km >= 0.5) modes.push([name, km]); }
  const other = kmActs - modes.reduce((s, m) => s + m[1], 0); if (other >= 0.5) modes.push(['Other', other]);
  modes.sort((a, b) => b[1] - a[1]);
  const away = new Set(); if (home) for (let i = 0; i < n; i++) if (hav(home.lat, home.lon, LA[i], LO[i]) > 60) away.add(isoDay(T[i], OF[i]));
  const days = Math.max(1, Math.round((t1 - t0) / 86400000));
  const stats = { km: totalKm, places: labels.size, regions: regions.size, countries: countries.size, flights: flights.length, daysAway: home ? away.size : null, days, modes: modes.slice(0, 5) };
  // camera
  const secs = o.seconds, N = Math.round(secs * FPS), nIn = Math.round(Math.min(2.8, secs * 0.1) * FPS), nOut = Math.round((o.card ? Math.min(5.8, secs * 0.2) : Math.min(2.6, secs * 0.1)) * FPS), nJ = N - nIn - nOut;
  const viewFor = (bb, area, fill) => {
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2, minSpan = o.minViewKm / (40075 * Math.cos(unmercLat(cy) * DEG));
    const S = Math.min(W * fill / Math.max(bb[2] - bb[0], 1e-9), (area[1] - area[0]) * fill / Math.max(bb[3] - bb[1], 1e-9), W / minSpan);
    return [cx, cy + (H / 2 - (area[0] + area[1]) / 2) / S, S];
  };
  let fx0 = 9, fy0 = 9, fx1 = -9, fy1 = -9;
  for (let i = 0; i < n; i++) { if (X[i] < fx0) fx0 = X[i]; if (X[i] > fx1) fx1 = X[i]; if (Y[i] < fy0) fy0 = Y[i]; if (Y[i] > fy1) fy1 = Y[i]; }
  const full = [fx0, fy0, fx1, fy1];
  let cams = [], fi = [];
  for (let f = 0; f < nJ; f++) {
    const u = f / Math.max(1, nJ - 1), a = Math.floor(idxAt(u - 0.04)), b = Math.min(n - 1, Math.max(Math.ceil(idxAt(u + 0.05)), a + 1));
    let x0 = 9, y0 = 9, x1 = -9, y1 = -9;
    for (let i = a; i <= b; i++) { if (X[i] < x0) x0 = X[i]; if (X[i] > x1) x1 = X[i]; if (Y[i] < y0) y0 = Y[i]; if (Y[i] > y1) y1 = Y[i]; }
    cams.push(viewFor([x0, y0, x1, y1], L.areaJ, 0.84)); fi.push(idxAt(u));
  }
  const smooth = (seq, k) => {
    const out = seq.slice();
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < out.length; i++) out[i] = out[i - 1] + (out[i] - out[i - 1]) * k;
      for (let i = out.length - 2; i >= 0; i--) out[i] = out[i + 1] + (out[i] - out[i + 1]) * k;
    }
    return out;
  };
  const k = clamp(0.10 * 720 / Math.max(60, nJ), 0.05, 0.3), ac = (L.areaJ[0] + L.areaJ[1]) / 2;
  const sx = smooth(cams.map(c => c[0]), k), sy = smooth(cams.map(c => c[1] - (H / 2 - ac) / c[2]), k), sl = smooth(cams.map(c => Math.log(c[2])), k);
  cams = sx.map((x, i) => [x, sy[i] + (H / 2 - ac) / Math.exp(sl[i]), Math.exp(sl[i])]);
  const headAt = i => { const kk = Math.floor(i), fr = i - kk; return kk + 1 >= n ? [X[kk], Y[kk]] : [lerp(X[kk], X[kk + 1], fr), lerp(Y[kk], Y[kk + 1], fr)]; };
  const safe = [120, W - 120, L.areaJ[0] + 50, L.areaJ[1] - 50];
  for (let pass = 0; pass < 4; pass++) {                      // keep the moving marker inside the picture
    let dx = [], dy = [];
    cams.forEach((c, j) => {
      const p = headAt(fi[j]), px = (p[0] - c[0]) * c[2] + W / 2, py = (p[1] - c[1]) * c[2] + H / 2;
      dx.push((px > safe[1] ? px - safe[1] : px < safe[0] ? px - safe[0] : 0) / c[2]); dy.push((py > safe[3] ? py - safe[3] : py < safe[2] ? py - safe[2] : 0) / c[2]);
    });
    dx = smooth(dx, 0.3); dy = smooth(dy, 0.3); cams = cams.map((c, j) => [c[0] + dx[j], c[1] + dy[j], c[2]]);
  }
  const endArea = o.card ? L.areaO : L.areaJ;                 // leave room above the top-most place for its name
  const vIn = viewFor(full, L.areaJ, 0.8), vOut = viewFor(full, [endArea[0] + 70, endArea[1]], 0.9);
  const mix = (a, b, q) => [lerp(a[0], b[0], q), lerp(a[1], b[1], q), Math.exp(lerp(Math.log(a[2]), Math.log(b[2]), q))];
  const tOf = i => { const kk = Math.floor(i); return T[kk] + (T[Math.min(kk + 1, n - 1)] - T[kk]) * (i - kk); };
  const frames = [];
  for (let f = 0; f < N; f++) {
    if (f < nIn) { const q = f / Math.max(1, nIn - 1); frames.push({ f, phase: 'intro', q, cam: mix(vIn, cams[0], ease((q - 0.35) / 0.65)), i: 0, t: T[0] }); }
    else if (f < nIn + nJ) { const j = f - nIn; frames.push({ f, phase: 'journey', q: j / Math.max(1, nJ - 1), cam: cams[j], i: fi[j], t: tOf(fi[j]) }); }
    else { const j = f - nIn - nJ; frames.push({ f, phase: 'outro', q: j / Math.max(1, nOut - 1), cam: mix(cams[nJ - 1], vOut, ease(j / (1.5 * FPS))), i: n - 1, t: T[n - 1] }); }
  }
  const labelList = [...labels.values()];
  for (const l of labelList) { l.key = l.name; const e = (o.nameEdits || {})[l.key]; if (e) { l.off = e.off; if (e.text) l.name = e.text; } }
  for (const l of labelList) { const fr = frames.find(fr => fr.phase !== 'intro' && fr.t >= l.t); l.f0 = fr ? fr.f : N - 1; }
  const y0 = new Date(r0 + ro0 * 60000).getUTCFullYear(), y1 = new Date(r1 + ro1 * 60000).getUTCFullYear();
  return { L, n, T, X, Y, OF, BRK, AIR, KM, kmScale: KM[n - 1] > 0 ? totalKm / KM[n - 1] : 1, labels: labelList, spots: [...spotCells.values()], stats, frames, flights, t0: r0, t1: r1,
    multiYear: y0 !== y1, big: y0 === y1 ? String(y0) : `${y0}–${String(y1).slice(2)}`, range: `${fmtDay(r0, ro0, y0 !== y1)} – ${fmtDay(r1, ro1, y0 !== y1)}` };
}

// ------------------------------------------------------------------------------------ drawing
function clipRing(xy, x0, y0, x1, y1) {                       // Sutherland-Hodgman against a box; returns a plain array
  let pts = xy;
  for (let edge = 0; edge < 4; edge++) {
    const out = [], n = pts.length; if (n < 6) return [];
    const inside = edge === 0 ? (x, y) => x >= x0 : edge === 1 ? (x, y) => x <= x1 : edge === 2 ? (x, y) => y >= y0 : (x, y) => y <= y1;
    let px = pts[n - 2], py = pts[n - 1], pin = inside(px, py);
    for (let i = 0; i < n; i += 2) {
      const cx = pts[i], cy = pts[i + 1], cin = inside(cx, cy);
      if (cin !== pin) {
        let t;
        if (edge === 0) t = (x0 - px) / (cx - px); else if (edge === 1) t = (x1 - px) / (cx - px); else if (edge === 2) t = (y0 - py) / (cy - py); else t = (y1 - py) / (cy - py);
        out.push(px + (cx - px) * t, py + (cy - py) * t);
      }
      if (cin) out.push(cx, cy);
      px = cx; py = cy; pin = cin;
    }
    pts = out;
  }
  return pts;
}
function drawBase(ctx, cam, W, H, th, detail = 1) {
  const cx = cam[0], cy = cam[1], S = cam[2], m = 30 / S;
  const vx0 = cx - W / (2 * S) - m, vx1 = cx + W / (2 * S) + m, vy0 = cy - H / (2 * S) - m, vy1 = cy + H / (2 * S) + m;
  const ox = W / 2 - cx * S, oy = H / 2 - cy * S, step = 0.8 / detail;
  ctx.fillStyle = rgba(th.ocean); ctx.fillRect(0, 0, W, H);
  const fill = (feats, col, minPx) => {
    ctx.beginPath();
    for (const f of feats) {
      if (f.x1 < vx0 || f.x0 > vx1 || f.y1 < vy0 || f.y0 > vy1) continue;
      if (minPx && Math.max(f.x1 - f.x0, f.y1 - f.y0) * S < minPx) continue;
      const whole = f.x0 >= vx0 && f.x1 <= vx1 && f.y0 >= vy0 && f.y1 <= vy1, pts = whole ? f.xy : clipRing(f.xy, vx0, vy0, vx1, vy1);
      let lx = 1e9, ly = 1e9, first = true;
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i] * S + ox, y = pts[i + 1] * S + oy;
        if (!first && Math.abs(x - lx) < step && Math.abs(y - ly) < step) continue;
        if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
        lx = x; ly = y;
      }
      ctx.closePath();
    }
    ctx.fillStyle = rgba(col); ctx.fill();
  };
  const stroke = (feats, col, width) => {
    ctx.beginPath();
    for (const f of feats) {
      if (f.x1 < vx0 || f.x0 > vx1 || f.y1 < vy0 || f.y0 > vy1) continue;
      const pts = f.xy; let lx = 1e9, ly = 1e9, pen = false;
      for (let i = 0; i < pts.length; i += 2) {
        const wx = pts[i], wy = pts[i + 1];
        if (wx < vx0 - m * 20 || wx > vx1 + m * 20 || wy < vy0 - m * 20 || wy > vy1 + m * 20) { pen = false; continue; }
        const x = wx * S + ox, y = wy * S + oy;
        if (pen && Math.abs(x - lx) < step && Math.abs(y - ly) < step) continue;
        if (!pen) { ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y);
        lx = x; ly = y;
      }
    }
    ctx.strokeStyle = col.length > 3 ? rgba(col, col[3]) : rgba(col); ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
  };
  fill(MAP.L, th.land, 0.6);
  if (S > 2500) fill(MAP.U, th.urban, 1.5);
  fill(MAP.K, th.lake, 1.2);
  if (S > 5000) stroke(MAP.R, th.river, 1.6);
  if (S > 2200) stroke(MAP.S, th.state, 1.3);
  stroke(MAP.B, th.border, S > 2200 ? 2 : 1.2);
}
function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2); ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function text(ctx, th, s, x, y, font, col, a, align, base, halo) {
  ctx.font = font; ctx.textAlign = align || 'left'; ctx.textBaseline = base || 'alphabetic';
  if (halo) { ctx.fillStyle = th.dark ? `rgba(0,0,0,${0.6 * a})` : rgba(th.shade, 0.9 * a); if (th.dark) ctx.fillText(s, x + 2, y + 3); else { ctx.lineWidth = 6; ctx.strokeStyle = ctx.fillStyle; ctx.lineJoin = 'round'; ctx.strokeText(s, x, y); } }
  ctx.fillStyle = rgba(col, a); ctx.fillText(s, x, y);
}

function drawFrame(ctx, st, f, o, scale) {
  const L = st.L, W = L.W, H = L.H, th = THEMES[o.theme] || THEMES.night, fr = st.frames[clamp(f, 0, st.frames.length - 1)], ph = fr.phase, stats = st.stats;
  const cx = fr.cam[0], cy = fr.cam[1], S = fr.cam[2], X = st.X, Y = st.Y, n = st.n, units = o.units === 'mi' ? 0.621371 : 1, unitName = o.units === 'mi' ? 'MILES' : 'KM';
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawBase(ctx, fr.cam, W, H, th, scale);
  const px = (x, y) => [(x - cx) * S + W / 2, (y - cy) * S + H / 2];
  const k = Math.floor(fr.i), frac = fr.i - k, tNow = fr.t;
  let head = k + 1 >= n || st.BRK[k + 1] ? [X[k], Y[k]] : [lerp(X[k], X[k + 1], frac), lerp(Y[k], Y[k + 1], frac)];
  const rv = [];                                              // route points on screen, so background names can keep clear
  const trace = (a, b, tail) => {
    const p = new Path2D(); let pen = false, lx = 0, ly = 0, lin = false;
    for (let j = a; j <= b; j++) {
      if (st.AIR[j]) { pen = false; continue; }
      const x = (X[j] - cx) * S + W / 2, y = (Y[j] - cy) * S + H / 2, inside = x > -W * 0.3 && x < W * 1.3 && y > -H * 0.3 && y < H * 1.3;
      if (st.BRK[j] || !pen || (!inside && !lin)) { p.moveTo(x, y); pen = true; lx = x; ly = y; lin = inside; continue; }
      if (inside && Math.abs(x - lx) + Math.abs(y - ly) < 1) continue;
      p.lineTo(x, y); lx = x; ly = y; lin = inside; if (inside) rv.push(x, y);
    }
    if (tail && pen) p.lineTo(tail[0], tail[1]);
    return p;
  };
  const strokeRoute = (p, col, w) => {
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (th.dark) { ctx.strokeStyle = rgba(col, 0.10); ctx.lineWidth = w * 5; ctx.stroke(p); ctx.strokeStyle = rgba(col, 0.20); ctx.lineWidth = w * 2.6; ctx.stroke(p); }
    else { ctx.strokeStyle = rgba(th.shade, 0.9); ctx.lineWidth = w + 5; ctx.stroke(p); }
    ctx.strokeStyle = rgba(col); ctx.lineWidth = w; ctx.stroke(p);
  };
  if (ph !== 'intro') {
    strokeRoute(trace(0, k, null), th.route, 5);
    for (const fl of st.flights) {
      if (fl.a > tNow) continue;
      const prog = tNow >= fl.b ? 1 : (tNow - fl.a) / Math.max(1, fl.b - fl.a), p1 = px(fl.p1[0], fl.p1[1]), p2 = px(fl.p2[0], fl.p2[1]), dx = p2[0] - p1[0], dy = p2[1] - p1[1];
      const qx = (p1[0] + p2[0]) / 2 - dy * 0.18, qy = (p1[1] + p2[1]) / 2 + dx * 0.18 - Math.abs(dx) * 0.1, p = new Path2D(); let ex = p1[0], ey = p1[1];
      p.moveTo(p1[0], p1[1]);
      for (let s = 1; s <= Math.round(48 * prog); s++) { const u = s / 48; ex = (1 - u) * (1 - u) * p1[0] + 2 * u * (1 - u) * qx + u * u * p2[0]; ey = (1 - u) * (1 - u) * p1[1] + 2 * u * (1 - u) * qy + u * u * p2[1]; p.lineTo(ex, ey); }
      ctx.setLineDash([14, 12]); strokeRoute(p, th.hot, 3.5); ctx.setLineDash([]);
      if (prog < 1 && ph === 'journey') head = null, (ctx.fillStyle = rgba(th.ink), ctx.beginPath(), ctx.arc(ex, ey, 10, 0, 7), ctx.fill());
    }
    if (ph === 'journey') { const from = Math.max(0, k - Math.max(30, Math.round(n * 0.01))); strokeRoute(trace(from, k, head && !st.AIR[k] ? px(head[0], head[1]) : null), th.hot, 7); }
    for (const s of st.spots) {
      if (s.t > tNow) continue; const p = px(s.xy[0], s.xy[1]);
      if (p[0] < -20 || p[0] > W + 20 || p[1] < -20 || p[1] > H + 20) continue;
      const r = 3.4 + Math.min(4.2, Math.log10(1 + s.h) * 2);
      ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); ctx.fillStyle = rgba(th.dark ? th.ink : th.surf); ctx.fill(); ctx.lineWidth = 1.8; ctx.strokeStyle = rgba(th.route); ctx.stroke();
    }
  }
  // soft bands so text reads on any map
  let g = ctx.createLinearGradient(0, 0, 0, L.shadeTop); g.addColorStop(0, rgba(th.shade, th.dark ? 0.82 : 0.9)); g.addColorStop(1, rgba(th.shade, 0)); ctx.fillStyle = g; ctx.fillRect(0, 0, W, L.shadeTop);
  g = ctx.createLinearGradient(0, H - L.shadeBot, 0, H); g.addColorStop(0, rgba(th.shade, 0)); g.addColorStop(1, rgba(th.shade, th.dark ? 0.85 : 0.92)); ctx.fillStyle = g; ctx.fillRect(0, H - L.shadeBot, W, L.shadeBot);
  // names
  const placed = [], hits = b => placed.some(q => !(b[2] < q[0] || b[0] > q[2] || b[3] < q[1] || b[1] > q[3]));
  const area = ph === 'outro' && o.card ? L.areaO : L.areaJ, ymin = area[0] - 10, ymax = area[1] + 40;
  if (ph !== 'intro' && o.names) {
    const list = st.labels.filter(l => l.t <= tNow && !l.off).sort(ph === 'outro' ? (a, b) => b.pop - a.pop : (a, b) => b.t - a.t);
    for (const l of list) {
      const p = px(l.xy[0], l.xy[1]); if (p[0] < 20 || p[0] > W - 20 || p[1] < ymin + 50 || p[1] > ymax) continue;
      const a = clamp((fr.f - l.f0 + 1) / 9, 0, 1), size = ph === 'outro' ? 30 : 36; ctx.font = FONT_B(700, size);
      const tw = ctx.measureText(l.name).width, bw = tw + 34, bh = size + 20, bx = clamp(p[0] - bw / 2, 24, W - 24 - bw), box = [bx, p[1] - 26 - bh, bx + bw, p[1] - 26];
      ctx.beginPath(); ctx.arc(p[0], p[1], 8, 0, 7); ctx.fillStyle = rgba(th.dark ? th.ink : th.surf, a); ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = rgba(th.route, a); ctx.stroke();
      if (hits(box)) continue; placed.push(box);
      roundRect(ctx, box[0], box[1], bw, bh, 13); ctx.fillStyle = rgba(th.surf, 0.86 * a); ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = rgba(th.route, 0.7 * a); ctx.stroke();
      text(ctx, th, l.name, bx + bw / 2, box[1] + bh / 2 + 1, FONT_B(700, size), th.ink, a, 'center', 'middle');
      ctx.beginPath(); ctx.moveTo(p[0], p[1] - 26); ctx.lineTo(p[0], p[1] - 10); ctx.lineWidth = 2; ctx.strokeStyle = rgba(th.route, 0.8 * a); ctx.stroke();
    }
  }
  if (ph !== 'intro' && o.context) {
    const viewKm = W / S * 40075 * Math.cos(unmercLat(cy) * DEG), minPop = viewKm > 6000 ? 6e6 : viewKm > 3000 ? 4e6 : viewKm > 1600 ? 2.5e6 : viewKm > 800 ? 1.2e6 : viewKm > 350 ? 5e5 : viewKm > 150 ? 2.5e5 : 1.5e5;
    let shown = 0; ctx.font = FONT_B(700, 22);
    for (let i = 0; i < PLACES.n && PLACES.pop[i] >= minPop && shown < 10; i++) {
      const x = (PLACES.x[i] - cx) * S + W / 2, y = (PLACES.y[i] - cy) * S + H / 2; if (x < 30 || x > W - 30 || y < ymin + 20 || y > ymax - 70) continue;
      if (st.labels.some(l => !l.off && hav(l.lat, l.lon, PLACES.lat[i], PLACES.lon[i]) < 35)) continue;
      const nm = PLACES.name[i].toUpperCase(), tw = ctx.measureText(nm).width, box = [x - 10, y - 18, x + 16 + tw, y + 18]; if (box[2] > W - 20 || hits(box)) continue;
      let onRoute = false; for (let j = 0; j < rv.length; j += 2) if (rv[j] > box[0] - 8 && rv[j] < box[2] + 8 && rv[j + 1] > box[1] - 8 && rv[j + 1] < box[3] + 8) { onRoute = true; break; }
      if (onRoute) continue; placed.push(box); shown++;
      ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fillStyle = rgba(th.ink2, 0.7); ctx.fill();
      text(ctx, th, nm, x + 12, y, FONT_B(700, 22), th.ink2, 0.66, 'left', 'middle', true); ctx.font = FONT_B(700, 22);
    }
  }
  if (head && ph === 'journey') {
    const p = px(head[0], head[1]), r = 12 + 3.5 * Math.sin(fr.f * 0.45);
    ctx.beginPath(); ctx.arc(p[0], p[1], r + 11, 0, 7); ctx.lineWidth = 3; ctx.strokeStyle = rgba(th.hot, 0.5); ctx.stroke();
    ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); ctx.fillStyle = rgba(th.dark ? th.ink : th.surf); ctx.fill(); ctx.strokeStyle = rgba(th.route); ctx.stroke();
  }
  // title, date, counters, summary
  const big = o.big || st.big;
  if (ph === 'intro') {
    const a = fr.q < 0.72 ? 1 : Math.max(0, (1 - fr.q) / 0.28), y = L.introY;
    text(ctx, th, big, W / 2, y, FONT_D(900, big.length > 5 ? L.introSize * 0.62 : L.introSize), th.ink, a, 'center', 'middle', true);
    text(ctx, th, (o.title || 'My travel timeline').toUpperCase(), W / 2, y + L.introSize * 0.62, FONT_B(800, 56), th.ink, a, 'center', 'middle', true);
    ctx.fillStyle = rgba(th.bar, a); roundRect(ctx, W / 2 - 60, y + L.introSize * 0.62 + 52, 120, 8, 4); ctx.fill();
    text(ctx, th, st.range, W / 2, y + L.introSize * 0.62 + 110, FONT_B(700, 38), th.ink2, a, 'center', 'middle', true);
  }
  const hud = ph !== 'intro' ? 1 : ease((fr.q - 0.75) / 0.25);
  if (hud > 0) {
    text(ctx, th, big, 70, L.yearY, FONT_D(900, big.length > 5 ? L.yearSize * 0.8 : L.yearSize), th.ink, hud, 'left', 'alphabetic', true);
    const kk = Math.min(k, n - 1), d = new Date(tNow + st.OF[kk] * 60000);
    const sub = ph === 'outro' ? st.range : o.date ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${st.multiYear ? ' ' + d.getUTCFullYear() : ''}` : (o.title || '').toUpperCase();
    text(ctx, th, sub, 74, L.subY, FONT_B(800, L.subSize), th.ink2, hud, 'left', 'alphabetic', true);
    const p = clamp((tNow - st.t0) / Math.max(1, st.t1 - st.t0), 0.012, 1);
    ctx.fillStyle = rgba(th.ink, 0.22 * hud); roundRect(ctx, 76, L.barY, W - 152, 9, 4.5); ctx.fill();
    ctx.fillStyle = rgba(th.bar, hud); roundRect(ctx, 76, L.barY, (W - 152) * p, 9, 4.5); ctx.fill();
  }
  if (ph === 'journey' && o.counters) {
    const km = st.KM[k] * st.kmScale * units, cols = [[fmtInt(Math.round(km / 10) * 10), unitName], [String(st.labels.filter(l => l.t <= tNow).length), 'TOWNS & CITIES']];
    if (st.flights.length) cols.push([String(st.flights.filter(fl => fl.a <= tNow).length), 'FLIGHTS']);
    const cw = (W - 140) / cols.length;
    cols.forEach((c, i) => { const x = 70 + cw * (i + 0.5); text(ctx, th, c[0], x, L.cntY, FONT_D(900, L.cntSize), th.ink, 1, 'center', 'middle', true); text(ctx, th, c[1], x, L.cntLabY, FONT_B(800, L.cntLabSize), th.ink2, 1, 'center', 'middle', true); });
  }
  if (ph === 'outro' && o.card) {
    const q = fr.q, tiles = [[fmtInt(Math.round(stats.km * units / 10) * 10), unitName === 'KM' ? 'KILOMETRES' : 'MILES'], [String(stats.places), 'TOWNS & CITIES']];
    tiles.push(stats.countries > 1 ? [String(stats.countries), 'COUNTRIES'] : [String(stats.regions), 'REGIONS']);
    tiles.push(stats.flights ? [String(stats.flights), 'FLIGHTS'] : stats.daysAway != null ? [String(stats.daysAway), 'DAYS AWAY'] : [String(stats.days), 'DAYS']);
    const T = L.tiles, gap = 18, gw = (W - 120 - gap * (T.cols - 1)) / T.cols;
    tiles.forEach((tile, i) => {
      const a = ease((q - 0.2 - 0.05 * i) / 0.12); if (a <= 0) return;
      const bx = 60 + (gw + gap) * (i % T.cols), by = T.y + (T.h + gap) * Math.floor(i / T.cols) + (1 - a) * 24;
      roundRect(ctx, bx, by, gw, T.h, 22); ctx.fillStyle = rgba(th.surf, 0.82 * a); ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = rgba(th.ink, 0.18 * a); ctx.stroke();
      text(ctx, th, tile[0], bx + 28, by + T.h * 0.60, FONT_D(900, T.num), th.ink, a, 'left', 'alphabetic');
      text(ctx, th, tile[1], bx + 30, by + T.h * 0.60 + T.lab * 1.45, FONT_B(800, T.lab), th.ink2, a, 'left', 'alphabetic');
    });
    const a = ease((q - 0.44) / 0.14), modes = o.modes && L.modeRows ? stats.modes.slice(0, L.modeRows) : [];
    if (a > 0 && modes.length) {
      const top = L.modesY + (1 - a) * 24, rh = 46, max = modes[0][1] || 1;
      roundRect(ctx, 60, top, W - 120, 62 + rh * modes.length + 16, 22); ctx.fillStyle = rgba(th.surf, 0.82 * a); ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = rgba(th.ink, 0.18 * a); ctx.stroke();
      text(ctx, th, 'HOW I MOVED', 92, top + 44, FONT_B(800, 26), th.ink2, a); text(ctx, th, unitName, W - 92, top + 44, FONT_B(800, 26), th.ink2, a, 'right');
      modes.forEach((m, i) => {
        const y = top + 62 + rh * i + rh / 2, grow = ease((q - 0.48 - 0.03 * i) / 0.16), x0 = 330, x1 = W - 230;
        text(ctx, th, m[0], 92, y, FONT_B(400, 31), th.ink, a, 'left', 'middle');
        ctx.fillStyle = rgba(th.bar, a); roundRect(ctx, x0, y - 9, Math.max(8, (x1 - x0) * m[1] / max * grow), 18, 4); ctx.fill();
        text(ctx, th, fmtInt(m[1] * units), W - 92, y, FONT_B(700, 31), th.ink, a, 'right', 'middle');
      });
    }
  }
  text(ctx, th, 'Map: Natural Earth · Place names: GeoNames', W / 2, H - 20, FONT_B(400, 16), th.ink2, 0.55, 'center');
}

// ------------------------------------------------------------------------------------ video export
async function pickEncoder(w, h, bitrate) {
  if (typeof VideoEncoder === 'undefined' || typeof Mp4Muxer === 'undefined') return null;
  const tries = [['avc1.640032', 'avc', 'H.264'], ['avc1.640028', 'avc', 'H.264'], ['avc1.4d4028', 'avc', 'H.264'], ['avc1.42e028', 'avc', 'H.264'], ['avc1.42001f', 'avc', 'H.264'],
    ['vp09.00.40.08', 'vp9', 'VP9'], ['av01.0.08M.08', 'av1', 'AV1']];
  for (const [codec, mux, label] of tries) {
    const cfg = { codec, width: w, height: h, bitrate, framerate: FPS };
    try { const r = await VideoEncoder.isConfigSupported(cfg); if (r && r.supported) return { cfg, mux, label }; } catch (e) { /* try the next one */ }
  }
  return null;
}
async function makeVideo(st, o, onProgress, isCancelled) {
  const L = st.L, scale = o.quality === 720 ? 2 / 3 : 1, w = Math.round(L.W * scale / 2) * 2, h = Math.round(L.H * scale / 2) * 2, N = st.frames.length;
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false }), bitrate = Math.round(w * h * 4.2);
  const enc = await pickEncoder(w, h, bitrate);
  if (enc) {
    const muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: enc.mux, width: w, height: h, frameRate: FPS }, fastStart: 'in-memory' });
    let failed = null;
    const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { failed = e; } });
    encoder.configure(enc.cfg);
    for (let f = 0; f < N; f++) {
      if (failed) throw failed;
      if (isCancelled()) { try { encoder.close(); } catch (e) { /* already closed */ } return null; }
      drawFrame(ctx, st, f, o, w / L.W);
      const frame = new VideoFrame(canvas, { timestamp: Math.round(f * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      encoder.encode(frame, { keyFrame: f % (FPS * 2) === 0 }); frame.close();
      if (encoder.encodeQueueSize > 5) await new Promise(r => { const t = setTimeout(r, 200); encoder.addEventListener('dequeue', () => { clearTimeout(t); r(); }, { once: true }); });
      if (f % 4 === 0) { onProgress(f / N); await new Promise(r => setTimeout(r, 0)); }
    }
    await encoder.flush(); if (failed) throw failed; encoder.close(); muxer.finalize(); onProgress(1);
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), ext: 'mp4', codec: enc.label, w, h, seconds: N / FPS, exact: true };
  }
  // no frame-by-frame encoder in this browser: record the canvas while it plays
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) throw new Error('This browser cannot make video files. Try Chrome, Edge or Safari.');
  const mime = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error('This browser cannot make video files. Try Chrome, Edge or Safari.');
  const rec = new MediaRecorder(canvas.captureStream(FPS), { mimeType: mime, videoBitsPerSecond: bitrate }), parts = [];
  rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
  drawFrame(ctx, st, 0, o, w / L.W); rec.start(500);
  const t0 = performance.now(); let cancelled = false;
  await new Promise(done => {
    const tick = () => {
      const f = Math.floor((performance.now() - t0) / 1000 * FPS);
      if (isCancelled()) { cancelled = true; return done(); }
      if (f >= N) return done();
      drawFrame(ctx, st, f, o, w / L.W); onProgress(f / N); requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await new Promise(r => { rec.onstop = r; rec.stop(); });
  if (cancelled) return null;
  onProgress(1);
  return { blob: new Blob(parts, { type: mime.split(';')[0] }), ext: mime.includes('mp4') ? 'mp4' : 'webm', codec: mime.includes('mp4') ? 'H.264' : 'WebM', w, h, seconds: N / FPS, exact: false };
}

// ------------------------------------------------------------------------------------ page controls
const app = { data: null, example: true, fileNote: '', custom: [], nameEdits: {}, sig: {}, story: null, frame: 0, playing: false, playT0: 0, over: null, result: null, busy: false, cancel: false, saver: null };
const PREVIEW_SCALE = 0.5;

function options() {
  const D = app.data, theme = (document.querySelector('input[name="o_theme"]:checked') || {}).value || 'night';
  let from = $('f_from').value ? Date.parse($('f_from').value + 'T00:00:00Z') - D.off[0] * 60000 : D.t[0];
  let to = $('f_to').value ? Date.parse($('f_to').value + 'T23:59:59Z') - D.off[D.n - 1] * 60000 : D.t[D.n - 1];
  if (!(from < to) || to < D.t[0] || from > D.t[D.n - 1]) { from = D.t[0]; to = D.t[D.n - 1]; }
  return { from, to, zones: zonesOf(D, app.custom), shape: $('o_shape').value, seconds: +$('o_len').value, quality: +$('o_quality').value, theme, units: $('o_units').value,
    minViewKm: +$('z_min').value, nameEdits: app.nameEdits, title: $('o_title').value.trim(), big: $('o_big').value.trim(), names: $('t_names').checked, date: $('t_date').checked, counters: $('t_counters').checked,
    card: $('t_card').checked, modes: $('t_modes').checked, context: $('t_context').checked };
}

let refreshTimer = 0;
function refresh(keepFrame) { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => rebuild(keepFrame), 40); }
function rebuild(keepFrame) {
  if (!app.data) return;
  const o = app.opts = options(), prevN = app.story ? app.story.frames.length : 0, rel = prevN ? app.frame / prevN : 0.62;
  app.story = buildStory(app.data, o);
  const cv = $('screen'), L = layoutFor(o.shape);
  cv.width = L.W * PREVIEW_SCALE; cv.height = L.H * PREVIEW_SCALE; cv.style.aspectRatio = `${L.W} / ${L.H}`;
  $('stage').dataset.shape = o.shape;
  if (app.story) { app.frame = clamp(Math.round((keepFrame === false ? 0.62 : rel) * app.story.frames.length), 0, app.story.frames.length - 1); $('scrub').max = app.story.frames.length - 1; }
  $('empty').hidden = !!app.story; $('make').disabled = !app.story || app.busy;
  paint(); summary(); drawOverview();
}
function paint() {
  const cv = $('screen'), ctx = cv.getContext('2d', { alpha: false });
  if (!app.story) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#070c1c'; ctx.fillRect(0, 0, cv.width, cv.height); return; }
  drawFrame(ctx, app.story, app.frame, app.opts, PREVIEW_SCALE);
  $('scrub').value = app.frame; const s = app.frame / FPS, tot = app.story.frames.length / FPS;
  $('clock').textContent = `${s.toFixed(1)} / ${tot.toFixed(0)} s`;
}
function play(on) {
  app.playing = on && !!app.story; $('play').textContent = app.playing ? 'Pause' : 'Play'; $('play').setAttribute('aria-pressed', String(app.playing));
  if (!app.playing) return;
  if (app.frame >= app.story.frames.length - 1) app.frame = 0;
  app.playT0 = performance.now() - app.frame / FPS * 1000;
  const tick = () => {
    if (!app.playing || !app.story) return;
    const f = Math.floor((performance.now() - app.playT0) / 1000 * FPS);
    if (f >= app.story.frames.length) { app.frame = app.story.frames.length - 1; paint(); play(false); return; }
    if (f !== app.frame) { app.frame = f; paint(); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function summary() {
  const D = app.data, st = app.story, o = app.opts, off0 = D.off[0], off1 = D.off[D.n - 1];
  const y0 = new Date(D.t[0] + off0 * 60000).getUTCFullYear(), y1 = new Date(D.t[D.n - 1] + off1 * 60000).getUTCFullYear();
  $('covers').textContent = `${fmtDay(D.t[0], off0, true)} to ${fmtDay(D.t[D.n - 1], off1, true)}`;
  $('covers_days').textContent = `${fmtInt((D.t[D.n - 1] - D.t[0]) / 86400000)} days, ${fmtInt(D.n)} recorded points`;
  $('f_from').min = $('f_to').min = isoDay(D.t[0], off0); $('f_from').max = $('f_to').max = isoDay(D.t[D.n - 1], off1);
  const u = o.units === 'mi' ? 0.621371 : 1, un = o.units === 'mi' ? 'miles' : 'km';
  $('sel_stats').textContent = st ? `Selected: ${st.range} · ${fmtInt(st.stats.km * u)} ${un} · ${st.stats.places} towns and cities${st.stats.flights ? ' · ' + st.stats.flights + (st.stats.flights === 1 ? ' flight' : ' flights') : ''}` : 'Nothing to show in these dates.';
  $('source_note').textContent = app.example ? 'Showing a made-up example trip. Add your own file to replace it.' : app.fileNote;
  $('source_note').classList.toggle('is-example', app.example);
  $('back_example').hidden = app.example;
  // quick ranges
  const chips = $('chips'); chips.textContent = '';
  const chip = (label, a, b) => { const bt = document.createElement('button'); bt.type = 'button'; bt.className = 'chip'; bt.textContent = label; bt.addEventListener('click', () => { setRange(a, b); }); chips.appendChild(bt); };
  chip('Everything', D.t[0], D.t[D.n - 1]);
  for (let y = y1; y >= y0 && y > y1 - 4 && y0 !== y1; y--) chip(String(y), Math.max(D.t[0], Date.UTC(y, 0, 1) - off0 * 60000), Math.min(D.t[D.n - 1], Date.UTC(y + 1, 0, 1) - off0 * 60000 - 1));
  if (D.t[D.n - 1] - D.t[0] > 45 * 86400000) chip('Last 30 days', D.t[D.n - 1] - 30 * 86400000, D.t[D.n - 1]);
  const trips = $('trips'); trips.textContent = '';
  $('trips_wrap').hidden = !D.trips.length;
  for (const tr of D.trips.slice(-12).reverse()) {
    const li = document.createElement('li'), bt = document.createElement('button'), sp = document.createElement('span');
    sp.textContent = `${fmtDay(tr.a, tr.offA, y0 !== y1)} – ${fmtDay(tr.b, tr.offB, y0 !== y1)}${tr.towns.length ? ' · ' + tr.towns.join(', ') : ''}${tr.km ? ' · ' + fmtInt(tr.km * u) + ' ' + un : ''}`;
    bt.type = 'button'; bt.className = 'chip'; bt.textContent = 'Use these dates'; bt.addEventListener('click', () => setRange(tr.a - 6 * 3600000, tr.b + 6 * 3600000));
    li.append(sp, bt); trips.appendChild(li);
  }
  // places to hide
  const box = $('spots'), spotSig = D.t[0] + ':' + D.n + ':' + D.spots.length;
  if (app.sig.spots !== spotSig) { app.sig.spots = spotSig; box.textContent = ''; box.hidden = !D.spots.length;
  for (const s of D.spots) {
    const row = document.createElement('div'); row.className = 'spot';
    const lab = document.createElement('label'), cb = document.createElement('input'), tx = document.createElement('span'), sel = document.createElement('select');
    cb.type = 'checkbox'; cb.checked = s.hide; cb.id = 'hide_' + s.id; lab.htmlFor = cb.id;
    const what = s.kind === 'home' ? (D.homeGuessed ? 'Where you spent most time (probably home)' : 'Home') : s.kind === 'work' ? 'Work' : `A place you stayed ${fmtInt(s.hours)} h${s.town ? ', near ' + s.town : ''}`;
    tx.textContent = `Hide: ${what}`; lab.append(cb, tx);
    sel.id = 'rad_' + s.id; sel.setAttribute('aria-label', `Hidden radius for ${what}`);
    for (const km of [1, 2, 5, 10]) { const op = document.createElement('option'); op.value = km; op.textContent = `within ${km} km`; if (km === s.km) op.selected = true; sel.appendChild(op); }
    cb.addEventListener('change', () => { s.hide = cb.checked; refresh(); }); sel.addEventListener('change', () => { s.km = +sel.value; refresh(); });
    row.append(lab, sel); box.appendChild(row);
  } }
  // names shown in the film: each can be switched off or respelled
  const nb = $('names'), labs = st ? st.labels : [], nameSig = labs.map(l => l.key).join('|');
  $('names_wrap').hidden = !labs.length || !o.names;
  if (app.sig.names !== nameSig) {
    app.sig.names = nameSig; nb.textContent = '';
    labs.forEach((l, i) => {
      const row = document.createElement('div'), cb = document.createElement('input'), tx = document.createElement('input'), e = app.nameEdits[l.key] || {};
      row.className = 'namerow'; cb.type = 'checkbox'; cb.id = 'nm_on_' + i; cb.checked = !e.off; cb.setAttribute('aria-label', 'Show ' + l.key);
      tx.type = 'text'; tx.id = 'nm_tx_' + i; tx.value = e.text || l.key; tx.maxLength = 28; tx.autocomplete = 'off'; tx.setAttribute('aria-label', 'Name shown for ' + l.key);
      const save = () => { app.nameEdits[l.key] = { off: !cb.checked, text: tx.value.trim() && tx.value.trim() !== l.key ? tx.value.trim() : '' }; refresh(); };
      cb.addEventListener('change', save); tx.addEventListener('input', save); row.append(cb, tx); nb.appendChild(row);
    });
  }
  const cl = $('custom_list'); cl.textContent = '';
  app.custom.forEach((z, i) => {
    const li = document.createElement('li'), bt = document.createElement('button'); const [pi] = nearestPlace(z.lat, z.lon);
    li.textContent = `Hidden area ${i + 1}: ${z.km} km${pi >= 0 ? ' near ' + PLACES.name[pi] : ''} `;
    bt.type = 'button'; bt.className = 'chip'; bt.textContent = 'Remove'; bt.addEventListener('click', () => { app.custom.splice(i, 1); refresh(); }); li.appendChild(bt); cl.appendChild(li);
  });
  const hiddenN = o.zones.length; $('hide_note').textContent = hiddenN ? `${hiddenN} hidden ${hiddenN === 1 ? 'area' : 'areas'}: routes and stops inside are left out of the film. Each circle around a detected place is shifted off-centre, so the exact spot cannot be read from the gap.` : 'Nothing is hidden. Your home and other regular places will be visible as dots where routes meet.';
  if (!$('o_big').value) $('o_big').placeholder = st ? st.big : '';
}
function setRange(a, b) { const D = app.data; $('f_from').value = isoDay(Math.max(a, D.t[0]), D.off[0]); $('f_to').value = isoDay(Math.min(b, D.t[D.n - 1]), D.off[D.n - 1]); app.over = null; refresh(false); }

// overview map for hiding places
function overviewFit() {
  const st = app.story, cv = $('overview'); if (!st) return;
  let x0 = 9, y0 = 9, x1 = -9, y1 = -9; for (let i = 0; i < st.n; i++) { if (st.X[i] < x0) x0 = st.X[i]; if (st.X[i] > x1) x1 = st.X[i]; if (st.Y[i] < y0) y0 = st.Y[i]; if (st.Y[i] > y1) y1 = st.Y[i]; }
  for (const z of app.opts.zones) { const m = merc(z.lon, z.lat); x0 = Math.min(x0, m[0]); x1 = Math.max(x1, m[0]); y0 = Math.min(y0, m[1]); y1 = Math.max(y1, m[1]); }
  const W = cv.width, H = cv.height, S = Math.min(W * 0.84 / Math.max(x1 - x0, 1e-5), H * 0.84 / Math.max(y1 - y0, 1e-5), W / (8 / 40075));
  app.over = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, S };
}
function drawOverview() {
  const cv = $('overview'), ctx = cv.getContext('2d', { alpha: false }), D = app.data, W = cv.width, H = cv.height, th = THEMES.night;
  if (!D) return; if (!app.over) overviewFit();
  const v = app.over; if (!v) { ctx.fillStyle = '#070c1c'; ctx.fillRect(0, 0, W, H); return; }
  ctx.setTransform(1, 0, 0, 1, 0, 0); drawBase(ctx, [v.cx, v.cy, v.S], W, H, th, 1);
  const o = app.opts, i0 = lowerBound(D.t, D.n, o.from), i1 = lowerBound(D.t, D.n, o.to + 1), zones = o.zones;
  const hid = (la, lo) => zones.some(z => hav(la, lo, z.lat, z.lon) < z.km);
  for (const pass of [0, 1]) {                                // 0 = visible route, 1 = the hidden part
    ctx.beginPath(); let pen = false, lx = 0, ly = 0;
    for (let i = i0; i < i1; i++) {
      const m = merc(D.lon[i], D.lat[i]), x = (m[0] - v.cx) * v.S + W / 2, y = (m[1] - v.cy) * v.S + H / 2, h = hid(D.lat[i], D.lon[i]);
      if ((pass === 1) !== h || (i > i0 && D.t[i] - D.t[i - 1] > 6 * 3600000 && Math.abs(x - lx) + Math.abs(y - ly) > 80)) { pen = false; lx = x; ly = y; continue; }
      if (!pen) { ctx.moveTo(x, y); pen = true; } else if (Math.abs(x - lx) + Math.abs(y - ly) >= 1) ctx.lineTo(x, y); else continue;
      lx = x; ly = y;
    }
    ctx.lineWidth = pass ? 2 : 2.5; ctx.strokeStyle = pass ? 'rgba(255,179,71,.55)' : 'rgba(64,196,255,.95)'; ctx.lineJoin = 'round'; ctx.stroke();
  }
  for (const z of zones) {
    const m = merc(z.lon, z.lat), x = (m[0] - v.cx) * v.S + W / 2, y = (m[1] - v.cy) * v.S + H / 2, r = Math.max(5, z.km / (40075 * Math.cos(z.lat * DEG)) * v.S);
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = 'rgba(255,179,71,.22)'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,179,71,.95)'; ctx.stroke();
  }
}
function overviewEvents() {
  const cv = $('overview'); let drag = null;
  const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  cv.addEventListener('pointerdown', e => { if (!app.over) return; cv.setPointerCapture(e.pointerId); const p = pos(e); drag = { x: p[0], y: p[1], cx: app.over.cx, cy: app.over.cy, moved: false }; });
  cv.addEventListener('pointermove', e => {
    if (!drag) return; const p = pos(e); if (Math.abs(p[0] - drag.x) + Math.abs(p[1] - drag.y) > 6) drag.moved = true;
    if (drag.moved) { app.over.cx = drag.cx - (p[0] - drag.x) / app.over.S; app.over.cy = drag.cy - (p[1] - drag.y) / app.over.S; drawOverview(); }
  });
  cv.addEventListener('pointerup', e => {
    if (!drag) return; const d = drag; drag = null; if (d.moved || !app.over) return;
    const p = pos(e), wx = app.over.cx + (p[0] - cv.width / 2) / app.over.S, wy = app.over.cy + (p[1] - cv.height / 2) / app.over.S;
    app.custom.push({ lat: unmercLat(wy), lon: unmercLon(wx), km: +$('z_tap').value }); refresh();
  });
  cv.addEventListener('pointercancel', () => { drag = null; });
  const zoom = f => { if (!app.over) return; app.over.S = clamp(app.over.S * f, 400, 4e6); drawOverview(); };
  $('ov_in').addEventListener('click', () => zoom(1.6)); $('ov_out').addEventListener('click', () => zoom(1 / 1.6)); $('ov_fit').addEventListener('click', () => { app.over = null; drawOverview(); });
  cv.addEventListener('wheel', e => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.25 : 0.8); }, { passive: false });
}

// files
async function takeFiles(files) {
  const note = $('file_msg'); note.textContent = 'Reading…'; note.className = 'msg';
  try {
    const objs = [], names = [];
    for (const f of files) { objs.push(JSON.parse(await f.text())); names.push(f.name); }
    const D = readTimeline(objs);
    if (!D || D.n < 2) throw new Error('No location history was found in ' + (names.length > 1 ? 'these files' : 'this file') + '. It should be the Timeline export from your phone (Timeline.json) or an older Google Takeout location file.');
    useData(D, false, `${names.join(', ')} loaded.`); note.textContent = '';
  } catch (e) {
    note.className = 'msg is-error';
    note.textContent = e instanceof SyntaxError ? 'That file is not valid JSON, so it could not be read. Export the Timeline again and choose the new file.' : e.message;
  }
}
function useData(D, example, note) {
  app.data = D; app.example = example; app.fileNote = note || ''; app.custom = []; app.nameEdits = {}; app.sig = {}; app.over = null; app.story = null; clearResult();
  $('f_from').value = isoDay(D.t[0], D.off[0]); $('f_to').value = isoDay(D.t[D.n - 1], D.off[D.n - 1]); play(false); rebuild(false);
}
function clearResult() {
  if (app.result && app.result.url) URL.revokeObjectURL(app.result.url);
  app.result = null; $('result').hidden = true; $('film').removeAttribute('src');
}

// making and saving
async function onMake() {
  if (app.busy || !app.story) return;
  app.busy = true; app.cancel = false; play(false); clearResult();
  $('make').disabled = true; $('progress_wrap').hidden = false; $('cancel').hidden = false; $('make_msg').textContent = ''; $('make_msg').className = 'msg';
  const t0 = performance.now(), bar = $('progress'), st = app.story, o = app.opts;
  try {
    try { await Promise.all([document.fonts.load(FONT_D(900, 100)), document.fonts.load(FONT_B(800, 40)), document.fonts.load(FONT_B(700, 40)), document.fonts.load(FONT_B(400, 40))]); } catch (e) { /* system fonts are fine */ }
    const res = await makeVideo(st, o, p => { bar.value = p; const el = (performance.now() - t0) / 1000; $('progress_txt').textContent = p > 0.03 ? `${Math.round(p * 100)} %, about ${Math.max(1, Math.round(el / p - el))} s left` : 'Starting…'; }, () => app.cancel);
    if (!res) { $('make_msg').textContent = 'Stopped. Nothing was made.'; }
    else {
      res.url = URL.createObjectURL(res.blob); app.result = res; $('film').src = res.url; $('result').hidden = false;
      $('film_facts').textContent = `${res.w}×${res.h}, ${res.seconds.toFixed(0)} s, ${(res.blob.size / 1e6).toFixed(1)} MB, ${res.codec} ${res.ext.toUpperCase()}` + (res.ext === 'webm' ? '. This browser could only make WebM; Instagram may ask for MP4, which Chrome, Edge and Safari produce.' : res.codec !== 'H.264' ? '. This browser has no H.264 encoder, so some apps may not accept the file; Chrome, Edge and Safari produce H.264.' : '');
      $('result').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  } catch (e) {
    $('make_msg').className = 'msg is-error'; $('make_msg').textContent = 'The video could not be made: ' + (e && e.message ? e.message : e) + ' Try the 720p quality or a shorter length.';
  }
  app.busy = false; $('progress_wrap').hidden = true; $('cancel').hidden = true; $('make').disabled = !app.story;
}
async function saveBlob(blob, filename, msgEl) {
  msgEl.className = 'msg'; msgEl.textContent = '';
  let saver = app.saver;
  if (saver === null && window.claude && window.claude.use) { try { saver = app.saver = await Promise.race([window.claude.use('downloads'), new Promise(r => setTimeout(() => r(undefined), 4000))]); } catch (e) { saver = undefined; } }
  if (saver) {
    try { await saver.save({ filename, data: blob }); msgEl.textContent = 'Saved.'; }
    catch (e) {
      const code = e && e.code;
      msgEl.className = 'msg is-error';
      msgEl.textContent = code === 'declined' ? 'Not saved: the save was declined.' : code === 'rate_limited' ? 'A save prompt is already open. Answer it, then try again.' : code === 'too_large' ? 'This file is too large to save here. Make it again at 720p or shorter.' : code === 'host_unavailable' ? 'This app cannot save files. Open the page in a browser on a phone or computer and save from there.' : 'Saving is not available in this view. Open the page in a browser and try again.';
    }
    return;
  }
  if (window.claude && window.claude.use) { msgEl.className = 'msg is-error'; msgEl.textContent = 'This view cannot save files. Open the page in a browser while signed in, then make the video again.'; return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000); msgEl.textContent = 'Saved to your downloads.';
}
function saveStill() {
  const st = app.story; if (!st) return; const L = st.L, cv = document.createElement('canvas'); cv.width = L.W; cv.height = L.H;
  drawFrame(cv.getContext('2d', { alpha: false }), st, st.frames.length - 1, app.opts, 1);
  cv.toBlob(b => { if (b) saveBlob(b, 'travel-timeline.png', $('save_msg')); }, 'image/png');
}

async function start() {
  const msg = $('load_msg');
  try { await loadMapData(); } catch (e) { msg.textContent = 'The map could not be loaded. Reload the page to try again.'; msg.className = 'msg is-error'; return; }
  msg.textContent = '';
  if (window.claude && window.claude.use) window.claude.use('downloads').then(s => { app.saver = s || undefined; }, () => { app.saver = undefined; });
  // controls
  const ids = ['f_from', 'f_to', 'o_shape', 'o_len', 'o_quality', 'o_units', 'z_min', 't_names', 't_date', 't_counters', 't_card', 't_modes', 't_context'];
  for (const id of ids) $(id).addEventListener('change', () => { if (id === 'f_from' || id === 'f_to') app.over = null; refresh(); });
  for (const id of ['o_title', 'o_big']) $(id).addEventListener('input', () => refresh());
  for (const el of document.querySelectorAll('input[name="o_theme"]')) el.addEventListener('change', () => refresh());
  $('play').addEventListener('click', () => play(!app.playing));
  $('scrub').addEventListener('input', () => { play(false); app.frame = +$('scrub').value; paint(); });
  $('file').addEventListener('change', e => { if (e.target.files.length) takeFiles([...e.target.files]); e.target.value = ''; });
  const drop = $('drop');
  for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('is-over'); });
  for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('is-over'); });
  drop.addEventListener('drop', e => { const fs = [...(e.dataTransfer ? e.dataTransfer.files : [])]; if (fs.length) takeFiles(fs); });
  $('back_example').addEventListener('click', () => useData(exampleTrip(), true));
  $('make').addEventListener('click', onMake); $('cancel').addEventListener('click', () => { app.cancel = true; });
  $('save').addEventListener('click', () => { if (app.result) saveBlob(app.result.blob, 'travel-timeline.' + app.result.ext, $('save_msg')); });
  $('save_still').addEventListener('click', saveStill);
  overviewEvents();
  useData(exampleTrip(), true);
  // draw again once the display faces arrive, then play the example once
  const fontsReady = (document.fonts && document.fonts.load) ? Promise.all([document.fonts.load(FONT_D(900, 100)), document.fonts.load(FONT_B(800, 40)), document.fonts.load(FONT_B(700, 40))]).catch(() => {}) : Promise.resolve();
  fontsReady.then(() => { paint(); if (!matchMedia('(prefers-reduced-motion: reduce)').matches && !window.__noAutoplay) { app.frame = 0; play(true); } });
}
window.timelineFilm = { app, readTimeline, useData, rebuild, makeVideo, drawFrame, options };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
