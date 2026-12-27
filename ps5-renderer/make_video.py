#!/usr/bin/env python3
"""make_video.py TIMELINE.json [OUT.mp4] [--year 2026] [--seconds 32] [--frames-only N] [--at f1,f2] [--jobs 8] [--no-sat 1]

Turns a Google Maps Timeline export (Android "Timeline.json") into a vertical 1080x1920 travel animation:
a darkened satellite map (Sentinel-2 cloudless by EOX) with borders and place names from public-domain data
(Natural Earth, GeoNames), the routes glowing on top, town names as you arrive, counters and a summary at the end.

The Timeline file itself never leaves this machine. The only requests made are for map pictures of a wide block
of whole degrees around the travelled region (hundreds of kilometres), never for single places.
Home and work are drawn like any other place and are never labelled.
"""
import bisect, datetime as dt, json, math, os, pickle, re, subprocess, sys, time, urllib.error, urllib.request
from collections import OrderedDict, defaultdict
from concurrent.futures import ThreadPoolExecutor
from multiprocessing import Pool
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__)); MAP = os.path.join(HERE, "mapdata"); SAT = os.path.join(MAP, "sat")
SAT_URL = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/%d/%d/%d.jpg"      # z / y / x ; 2016 layer, CC BY 4.0
W, H, FPS = 1080, 1920, 30
TILE = 512; SS = 2; K = 2               # map tile size, map supersampling, overlay supersampling
MIN_VIEW_KM = 70.0                      # never closer than this across the frame
AREA_J = (400, 1360); AREA_O = (445, 900)   # screen rows the route is fitted into: journey, summary
FONT_B = "/usr/share/fonts/google-noto/NotoSans-Bold.ttf"; FONT_R = "/usr/share/fonts/google-noto/NotoSans-Regular.ttf"
FONT_X = "/usr/share/fonts/google-noto/NotoSans-Black.ttf"
C = dict(ocean=(9, 13, 26), land=(19, 26, 44), coast=(52, 70, 110), border=(70, 90, 140), state=(38, 50, 82),
         lake=(11, 17, 34), river=(15, 25, 50), urban=(30, 40, 68), road1=(40, 52, 86), road2=(30, 40, 66))
ROUTE = (64, 196, 255); ROUTE_HOT = (190, 245, 255); BAR = (42, 163, 234); INK = (255, 255, 255); INK2 = (205, 214, 230); SURF = (8, 12, 24)
NAME_FIX = {"Suriapet": "Suryapet", "Kodar": "Kodad", "Chik Ballapur": "Chikkaballapura", "Mudgere": "Mudigere"}   # used only when GeoNames lists the spelling
MODES = [("Car", ("IN_PASSENGER_VEHICLE", "IN_VEHICLE", "IN_TAXI", "DRIVING")), ("Bus", ("IN_BUS",)), ("Motorbike", ("MOTORCYCLING",)),
         ("Metro & train", ("IN_SUBWAY", "IN_TRAIN", "IN_TRAM", "IN_RAIL_VEHICLE")), ("Walk & cycle", ("WALKING", "RUNNING", "CYCLING", "ON_FOOT")),
         ("Flight", ("FLYING",)), ("Ferry", ("IN_FERRY", "SAILING", "BOATING"))]

# ----------------------------------------------------------------------------- geometry helpers
def merc(lon, lat):
    s = math.sin(math.radians(max(-85.0, min(85.0, lat))))
    return (lon + 180.0) / 360.0, 0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)
def unmerc_lat(y): return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y))))
def hav(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2); dl = math.radians(lon2 - lon1)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 12742.0 * math.asin(min(1.0, math.sqrt(a)))
def ease(x): x = max(0.0, min(1.0, x)); return x * x * (3 - 2 * x)
def lerp(a, b, t): return a + (b - a) * t

# ----------------------------------------------------------------------------- timeline parsing
LL = re.compile(r"(-?\d+(?:\.\d+)?)\D+?(-?\d+(?:\.\d+)?)")
def ll(s):
    if isinstance(s, dict): s = s.get("latLng") or s.get("LatLng") or s.get("point") or ""
    m = LL.search(str(s).replace("geo:", ""))
    return (float(m.group(1)), float(m.group(2))) if m else None
def ts(s):
    try: return dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except Exception: return None

def parse_timeline(path, year):
    raw = json.load(open(path))
    segs = raw.get("semanticSegments") if isinstance(raw, dict) else raw
    pts, visits, acts = [], [], []
    for s in segs or []:
        a, b = ts(s.get("startTime")), ts(s.get("endTime"))
        if not a or a.year != year: continue
        b = b or a
        for p in s.get("timelinePath") or []:
            c = ll(p.get("point") if isinstance(p, dict) else p); t = ts(p.get("time")) if isinstance(p, dict) else None
            if c is None: continue
            if t is None and isinstance(p, dict) and "durationMinutesOffsetFromStartTime" in p:
                t = a + dt.timedelta(minutes=float(p["durationMinutesOffsetFromStartTime"]))
            pts.append((t or a, c[0], c[1]))
        v = s.get("visit")
        if v:
            tc = v.get("topCandidate") or {}; c = ll(tc.get("placeLocation"))
            if c:
                visits.append(dict(a=a, b=b, lat=c[0], lon=c[1], kind=str(tc.get("semanticType", "")).upper()))
                pts.append((a, c[0], c[1])); pts.append((b, c[0], c[1]))
        ac = s.get("activity")
        if ac:
            c1, c2 = ll(ac.get("start")), ll(ac.get("end")); typ = str((ac.get("topCandidate") or {}).get("type", "")).upper()
            if c1 and c2:
                d = ac.get("distanceMeters"); d = float(d) / 1000.0 if d not in (None, "") else hav(c1[0], c1[1], c2[0], c2[1])
                acts.append(dict(a=a, b=b, c1=c1, c2=c2, km=d, kind=typ))
                pts.append((a, c1[0], c1[1])); pts.append((b, c2[0], c2[1]))
    pts.sort(key=lambda p: p[0]); visits.sort(key=lambda v: v["a"]); acts.sort(key=lambda v: v["a"])
    return pts, visits, acts

# ----------------------------------------------------------------------------- satellite pictures (wide blocks only)
def tile_xy(lon, lat, z):
    x, y = merc(lon, lat); n = 1 << z
    return max(0, min(n - 1, int(x * n))), max(0, min(n - 1, int(y * n)))
def block_tiles(lon0, lat0, lon1, lat1, z):
    x0, y1 = tile_xy(lon0, lat0, z); x1, y0 = tile_xy(lon1, lat1, z)
    return {(z, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)}

def ensure_sat(bbox, pts):
    want = set()
    for z in range(3, 10): want |= block_tiles(*bbox, z)
    las = [p[1] for p in pts]; los = [p[2] for p in pts]
    want |= block_tiles(math.floor(min(los)) - 1, math.floor(min(las)) - 1, math.ceil(max(los)) + 1, math.ceil(max(las)) + 1, 10)
    cells = defaultdict(int)
    for la, lo in zip(las, los): cells[(math.floor(lo), math.floor(la))] += 1
    for (lo, la), n in cells.items():
        if n >= 0.03 * len(pts): want |= block_tiles(lo, la, lo + 1, la + 1, 11)
    path = lambda k: os.path.join(SAT, str(k[0]), str(k[1]), "%d.jpg" % k[2])
    todo = [k for k in sorted(want) if not os.path.exists(path(k)) and not os.path.exists(path(k) + ".none")]
    def get(k):
        os.makedirs(os.path.dirname(path(k)), exist_ok=True)
        for attempt in range(3):
            try:
                req = urllib.request.Request(SAT_URL % (k[0], k[2], k[1]), headers={"User-Agent": "travel-timeline-video/1.0"})
                data = urllib.request.urlopen(req, timeout=30).read()
                if data[:2] != b"\xff\xd8": open(path(k) + ".none", "w").close(); return 0
                with open(path(k) + ".part", "wb") as fh: fh.write(data)
                os.replace(path(k) + ".part", path(k)); return len(data)
            except urllib.error.HTTPError as e:
                if e.code in (400, 404): open(path(k) + ".none", "w").close(); return 0
                time.sleep(1.5 * (attempt + 1))
            except Exception:
                time.sleep(1.5 * (attempt + 1))
        return 0
    if todo:
        with ThreadPoolExecutor(6) as ex: sizes = list(ex.map(get, todo))
        print("satellite pictures: fetched %d of %d missing (%.1f MB)" % (sum(1 for s in sizes if s), len(todo), sum(sizes) / 1e6))
    have = sum(1 for k in want if os.path.exists(path(k)))
    print("satellite pictures: %d of %d on disk" % (have, len(want)))
    return have

# ----------------------------------------------------------------------------- public map data -> pickle
def rings_of(geom):
    t, c = geom["type"], geom["coordinates"]
    return [c] if t == "Polygon" else (c if t == "MultiPolygon" else [])
def lines_of(geom):
    t, c = geom["type"], geom["coordinates"]
    return [c] if t == "LineString" else (c if t == "MultiLineString" else [])

IDXZ = 7
def build_map(bbox, cache):
    if os.path.exists(cache):
        m = pickle.load(open(cache, "rb"))
        if m.get("bbox") == bbox and m.get("v") == 3: return m
    lon0, lat0, lon1, lat1 = bbox
    def near(bb): return not (bb[2] < lon0 or bb[0] > lon1 or bb[3] < lat0 or bb[1] > lat1)
    feats = []
    def add(layer, kind, parts):
        ps = [[merc(x, y) for x, y in part[:]] for part in parts if len(part) >= 2]
        if not ps: return
        xs = [p[0] for part in ps for p in part]; ys = [p[1] for part in ps for p in part]
        feats.append((layer, kind, (min(xs), min(ys), max(xs), max(ys)), ps))
    def load(name): return json.load(open(os.path.join(MAP, name + ".geojson")))["features"]
    def gbb(parts):
        xs = [p[0] for part in parts for p in part]; ys = [p[1] for part in parts for p in part]
        return (min(xs), min(ys), max(xs), max(ys))
    for f in load("ne_50m_land"):
        for poly in rings_of(f["geometry"]): add("land", "poly", [poly[0]])
    for f in load("ne_10m_admin_0_countries"):
        for poly in rings_of(f["geometry"]):
            if near(gbb([poly[0]])): add("country", "poly", [poly[0]])
    for name, layer in (("ne_10m_admin_1_states_provinces_lines", "state"), ("ne_10m_rivers_lake_centerlines", "river"), ("ne_10m_coastline", "coast")):
        for f in load(name):
            if not f.get("geometry"): continue
            for ln in lines_of(f["geometry"]):
                if near(gbb([ln])): add(layer, "line", [ln])
    for name, layer in (("ne_10m_lakes", "lake"), ("ne_10m_urban_areas", "urban")):
        for f in load(name):
            for poly in rings_of(f["geometry"]):
                if near(gbb([poly[0]])): add(layer, "poly", [poly[0]])
    for f in load("ne_10m_roads"):
        if not f.get("geometry"): continue
        typ = str(f["properties"].get("type", ""))
        if "Ferry" in typ: continue
        layer = "road1" if "Major" in typ or "Beltway" in typ else "road2"
        for ln in lines_of(f["geometry"]):
            if near(gbb([ln])): add(layer, "line", [ln])
    index = defaultdict(list); n = 1 << IDXZ
    for i, (_l, _k, bb, _p) in enumerate(feats):
        for gx in range(max(0, int(bb[0] * n)), min(n - 1, int(bb[2] * n)) + 1):
            for gy in range(max(0, int(bb[1] * n)), min(n - 1, int(bb[3] * n)) + 1):
                index[(gx, gy)].append(i)
    cities = []
    with open(os.path.join(MAP, "cities1000.txt"), encoding="utf-8") as fh:
        for line in fh:
            p = line.rstrip("\n").split("\t")
            try: la, lo, pop = float(p[4]), float(p[5]), int(p[14] or 0)
            except Exception: continue
            if lon0 <= lo <= lon1 and lat0 <= la <= lat1:
                name = p[2] or p[1]
                if name in NAME_FIX and NAME_FIX[name] in p[3].split(","): name = NAME_FIX[name]
                cities.append((name, la, lo, pop, p[8], p[10]))
    places = []
    for f in load("ne_10m_populated_places_simple"):
        pr = f["properties"]; lo, la = f["geometry"]["coordinates"][:2]
        if lon0 <= lo <= lon1 and lat0 <= la <= lat1: places.append((pr.get("name") or pr.get("nameascii") or "", la, lo, int(pr.get("pop_max") or 0)))
    m = dict(v=3, bbox=bbox, feats=feats, index=dict(index), cities=cities, places=places)
    pickle.dump(m, open(cache, "wb"), protocol=pickle.HIGHEST_PROTOCOL)
    return m

# ----------------------------------------------------------------------------- tile renderer
G = {}                      # per-process state
ORDER = ("land", "country", "urban", "lake", "river", "road2", "road1", "state", "coast")
SAT_STYLE = dict(country=((240, 244, 255, 130), 2.0), state=((240, 244, 255, 78), 1.4), road1=((255, 232, 196, 62), 1.4),
                 road2=((255, 232, 196, 40), 1.0), coast=((150, 200, 255, 70), 1.2))

def grade(im):
    im = ImageEnhance.Color(im).enhance(0.90); im = ImageEnhance.Contrast(im).enhance(1.10); im = ImageEnhance.Brightness(im).enhance(0.68)
    return Image.blend(im, Image.new("RGB", im.size, (8, 14, 34)), 0.14)

def sat_tile(zz, tx, ty):
    key = (zz, tx, ty); c = G["sat"]
    if key in c: c.move_to_end(key); return c[key]
    try: im = Image.open(os.path.join(SAT, str(zz), str(tx), "%d.jpg" % ty)).convert("RGB")
    except Exception: im = None
    c[key] = im
    if len(c) > 320: c.popitem(last=False)
    return im

def sat_patch(z, x, y, size):
    have = G["sat_have"]
    if not have: return None
    for zz in range(min(z + 1, 11), 2, -1):
        f = 2.0 ** (zz - z); fx0, fy0 = x * f, y * f
        tx0, ty0 = int(math.floor(fx0)), int(math.floor(fy0)); tx1, ty1 = int(math.ceil(fx0 + f)) - 1, int(math.ceil(fy0 + f)) - 1
        need = [(zz, tx, ty) for tx in range(tx0, tx1 + 1) for ty in range(ty0, ty1 + 1)]
        if not all(k in have for k in need): continue
        mos = Image.new("RGB", ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256)); ok = True
        for (_z, tx, ty) in need:
            t = sat_tile(zz, tx, ty)
            if t is None: ok = False; break
            mos.paste(t, ((tx - tx0) * 256, (ty - ty0) * 256))
        if not ok: continue
        box = ((fx0 - tx0) * 256, (fy0 - ty0) * 256, (fx0 - tx0 + f) * 256, (fy0 - ty0 + f) * 256)
        return grade(mos.resize((size, size), Image.BICUBIC, box=box))
    return None

def render_tile(z, x, y):
    key = (z, x, y); cache = G["tiles"]
    if key in cache: cache.move_to_end(key); return cache[key]
    n = 1 << z; size = TILE * SS; scale = size * n
    sat = sat_patch(z, x, y, size)
    if sat is None: img = Image.new("RGB", (size, size), C["ocean"]); ov = None; d = ImageDraw.Draw(img)
    else: img = sat; ov = Image.new("RGBA", (size, size), (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
    x0, y0 = x / n, y / n
    ids = set(); feats, index = G["map"]["feats"], G["map"]["index"]
    if z >= IDXZ: ids.update(index.get((x >> (z - IDXZ), y >> (z - IDXZ)), ()))
    else:
        k = 1 << (IDXZ - z)
        for gx in range(x * k, (x + 1) * k):
            for gy in range(y * k, (y + 1) * k): ids.update(index.get((gx, gy), ()))
    tol = 0.7 / scale; x1, y1 = x0 + 1.0 / n, y0 + 1.0 / n
    by = defaultdict(list)
    for i in ids:
        layer, kind, bb, parts = feats[i]
        if bb[2] < x0 or bb[0] > x1 or bb[3] < y0 or bb[1] > y1: continue
        if sat is not None:
            if layer in ("land", "urban", "lake", "river"): continue
            if layer in ("road1", "road2") and (z > 9 or z < 6): continue
            if layer == "road2" and z < 8: continue
        else:
            if layer == "land" and z >= 5: continue
            if layer == "country" and z < 5: continue
            if layer == "road2" and z < 8: continue
            if layer in ("road1", "river", "urban") and z < 6: continue
        if layer == "state" and z < 4: continue
        by[layer].append((kind, parts))
    for layer in ORDER:
        for kind, parts in by.get(layer, ()):
            for part in parts:
                pts = []; lx = ly = None
                for (wx, wy) in part:
                    if lx is not None and abs(wx - lx) < tol and abs(wy - ly) < tol: continue
                    lx, ly = wx, wy; pts.append(((wx - x0) * scale, (wy - y0) * scale))
                if len(pts) < 2: continue
                if sat is not None:
                    col, wd = SAT_STYLE[layer]
                    d.line(pts + ([pts[0]] if kind == "poly" else []), fill=col, width=max(1, int(round(wd * SS))), joint="curve")
                elif kind == "poly":
                    if len(pts) < 3: continue
                    d.polygon(pts, fill=C["land"] if layer in ("land", "country") else C[layer])
                    if layer == "country": d.line(pts + [pts[0]], fill=C["border"], width=SS * 2)
                else:
                    wd = {"coast": 2, "state": 1, "river": 2, "road1": 2, "road2": 1}[layer]
                    d.line(pts, fill=C[layer], width=wd * SS, joint="curve")
    if ov is not None: img = Image.alpha_composite(img.convert("RGBA"), ov).convert("RGB")
    img = img.resize((TILE, TILE), Image.LANCZOS)
    cache[key] = img
    if len(cache) > 130: cache.popitem(last=False)
    return img

def base_map(cx, cy, S):
    """Map picture for a view centred on world (cx, cy) with S pixels per world unit."""
    z = max(1, min(13, math.ceil(math.log2(S / TILE) - 1e-9))); n = 1 << z; tw = 1.0 / n
    wx0, wy0 = cx - W / (2 * S), cy - H / (2 * S); wx1, wy1 = cx + W / (2 * S), cy + H / (2 * S)
    tx0, tx1 = math.floor(wx0 / tw), math.floor(wx1 / tw); ty0, ty1 = max(0, math.floor(wy0 / tw)), min(n - 1, math.floor(wy1 / tw))
    mos = Image.new("RGB", ((tx1 - tx0 + 1) * TILE, (ty1 - ty0 + 1) * TILE), C["ocean"])
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            mos.paste(render_tile(z, tx % n, ty), ((tx - tx0) * TILE, (ty - ty0) * TILE))
    a = TILE * n / S
    return mos.transform((W, H), Image.AFFINE, (a, 0, (wx0 - tx0 * tw) * TILE * n, 0, a, (wy0 - ty0 * tw) * TILE * n), resample=Image.BICUBIC)

# ----------------------------------------------------------------------------- story: time mapping, camera, labels
def prepare(pts, visits, acts, year, seconds, mp):
    tz = pts[0][0].tzinfo
    T = [p[0].timestamp() for p in pts]; LA = [p[1] for p in pts]; LO = [p[2] for p in pts]
    XY = [merc(lo, la) for la, lo in zip(LA, LO)]
    cell = defaultdict(float)
    for v in visits:
        if "HOME" in v["kind"]: cell[(round(v["lat"], 2), round(v["lon"], 2))] += (v["b"] - v["a"]).total_seconds()
    if not cell:
        for la, lo in zip(LA, LO): cell[(round(la, 1), round(lo, 1))] += 1
    home = max(cell, key=cell.get)
    flights = [a for a in acts if "FLY" in a["kind"] and a["km"] > 80]
    fl_iv = sorted((a["a"].timestamp(), a["b"].timestamp()) for a in flights)
    def in_air(t):
        i = bisect.bisect_right(fl_iv, (t, 9e18)) - 1
        return i >= 0 and fl_iv[i][0] <= t <= fl_iv[i][1]
    AIRF = [in_air(t) for t in T]
    cum = [0.0]; km_all = [0.0]
    for i in range(1, len(T)):
        d = hav(LA[i - 1], LO[i - 1], LA[i], LO[i]); h = (T[i] - T[i - 1]) / 3600.0
        if d > 2 and d / max(1e-6, h) > 1100: d = 0.0                                     # impossible jump: not counted
        far = hav(home[0], home[1], LA[i], LO[i]) > 40 or hav(home[0], home[1], LA[i - 1], LO[i - 1]) > 40
        cum.append(cum[-1] + d * (1.0 if far else 0.06)); km_all.append(km_all[-1] + d)
    t0, t1 = T[0], T[-1]; tot = cum[-1] or 1.0
    I = [0.28 * (t - t0) / max(1.0, t1 - t0) + 0.72 * c / tot for t, c in zip(T, cum)]
    def idx_at(u):
        u = max(0.0, min(1.0, u)); j = bisect.bisect_left(I, u)
        if j <= 0: return 0.0
        if j >= len(I): return float(len(I) - 1)
        a, b = I[j - 1], I[j]; return j - 1 + (0.0 if b <= a else (u - a) / (b - a))
    # place names
    grid = defaultdict(list)
    for c in mp["cities"]: grid[(int(c[1] * 4), int(c[2] * 4))].append(c)
    def city_of(la, lo):
        best = None
        for gx in range(int(la * 4) - 1, int(la * 4) + 2):
            for gy in range(int(lo * 4) - 1, int(lo * 4) + 2):
                for c in grid.get((gx, gy), ()):
                    d = hav(la, lo, c[1], c[2])
                    if d > 28: continue
                    score = 1.5 * math.log10(max(1000, c[3])) - d / 8.0                    # prefer known and near
                    if best is None or score > best[0]: best = (score, c, d)
        return (best[1], best[2]) if best else (None, 0)
    labels = OrderedDict(); countries = set(); regions = set(); spots = OrderedDict()
    for v in visits:
        dur = (v["b"] - v["a"]).total_seconds()
        if dur < 20 * 60: continue
        key = (round(v["lat"] * 300), round(v["lon"] * 300))                               # about 350 m cells
        s = spots.setdefault(key, dict(t=v["a"].timestamp(), xy=merc(v["lon"], v["lat"]), h=0.0)); s["h"] += dur / 3600.0
        c, d = city_of(v["lat"], v["lon"])
        if not c: continue
        countries.add(c[4]); regions.add((c[4], c[5]))
        if "HOME" in v["kind"] or "WORK" in v["kind"] or dur < 30 * 60: continue
        if c[0] not in labels:
            at = (c[2], c[1]) if d <= 12 else (v["lon"], v["lat"])
            labels[c[0]] = dict(name=c[0], pop=c[3], t=v["a"].timestamp(), xy=merc(*at))
    named = [(unmerc_lat(L["xy"][1]), L["xy"][0] * 360.0 - 180.0) for L in labels.values()]
    context = [dict(name=c[0], pop=c[3], xy=merc(c[2], c[1])) for c in sorted(mp["places"], key=lambda c: -c[3])
               if c[0] and c[3] >= 150000 and all(hav(c[1], c[2], la, lo) > 35 for la, lo in named)]
    all_km = sum(a["km"] for a in acts) or km_all[-1]
    modes = []
    for name, kinds in MODES:
        km = sum(a["km"] for a in acts if a["kind"] in kinds)
        if km >= 0.5: modes.append((name, km))
    other = all_km - sum(m[1] for m in modes)
    if other >= 0.5: modes.append(("Other", other))
    modes.sort(key=lambda m: -m[1])
    days_away = len({dt.datetime.fromtimestamp(t, tz).date() for t, la, lo in zip(T, LA, LO) if hav(home[0], home[1], la, lo) > 60})
    stats = dict(km=all_km, cities=len(labels), flights=len(flights), countries=len(countries), regions=len(regions), days_away=days_away, modes=modes[:5])
    # camera
    n = int(seconds * FPS); n_in = int(2.8 * FPS); n_out = int(5.6 * FPS); n_j = n - n_in - n_out
    xs = [p[0] for p in XY]; ys = [p[1] for p in XY]
    def view_for(bb, area, fill=0.84):
        cx, cy = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
        min_span = MIN_VIEW_KM / (40075.0 * math.cos(math.radians(unmerc_lat(cy))))
        S = min(W * fill / max(bb[2] - bb[0], 1e-9), (area[1] - area[0]) * fill / max(bb[3] - bb[1], 1e-9), W / min_span)
        return cx, cy + (H / 2 - (area[0] + area[1]) / 2) / S, S
    full = (min(xs), min(ys), max(xs), max(ys))
    cams = []; fi = []
    for f in range(n_j):
        u = f / max(1, n_j - 1); i_now = idx_at(u)
        a = int(idx_at(u - 0.040)); b = min(len(XY) - 1, max(int(math.ceil(idx_at(u + 0.050))), a + 1))
        cams.append(view_for((min(xs[a:b + 1]), min(ys[a:b + 1]), max(xs[a:b + 1]), max(ys[a:b + 1])), AREA_J)); fi.append(i_now)
    def smooth(seq, k):
        out = list(seq)
        for _ in range(2):
            for i in range(1, len(out)): out[i] = out[i - 1] + (out[i] - out[i - 1]) * k
            for i in range(len(out) - 2, -1, -1): out[i] = out[i + 1] + (out[i] - out[i + 1]) * k
        return out
    k = 0.10
    # smooth the map point shown at the centre of the route area (not the screen centre), then rebuild the camera
    ac = (AREA_J[0] + AREA_J[1]) / 2
    fx = smooth([c[0] for c in cams], k); fy = smooth([c[1] - (H / 2 - ac) / c[2] for c in cams], k); ls = smooth([math.log(c[2]) for c in cams], k)
    cams = [(x, y + (H / 2 - ac) / math.exp(l), math.exp(l)) for x, y, l in zip(fx, fy, ls)]
    def head_at(i):
        kk = int(i); fr2 = i - kk
        return XY[kk] if kk + 1 >= len(XY) else (lerp(XY[kk][0], XY[kk + 1][0], fr2), lerp(XY[kk][1], XY[kk + 1][1], fr2))
    safe = (120, W - 120, AREA_J[0] + 50, AREA_J[1] - 50)
    for _ in range(4):
        dxs = []; dys = []
        for c, i in zip(cams, fi):
            p = head_at(i); sx = (p[0] - c[0]) * c[2] + W / 2; sy = (p[1] - c[1]) * c[2] + H / 2
            dxs.append(((sx - safe[1]) if sx > safe[1] else (sx - safe[0]) if sx < safe[0] else 0.0) / c[2])
            dys.append(((sy - safe[3]) if sy > safe[3] else (sy - safe[2]) if sy < safe[2] else 0.0) / c[2])
        dxs = smooth(dxs, 0.30); dys = smooth(dys, 0.30)
        cams = [(c[0] + dx, c[1] + dy, c[2]) for c, dx, dy in zip(cams, dxs, dys)]
    pan = sorted(math.hypot(b[0] - a[0], b[1] - a[1]) * b[2] for a, b in zip(cams, cams[1:]))
    zoom = sorted(abs(math.log(b[2] / a[2])) for a, b in zip(cams, cams[1:]))
    motion = (pan[-1], pan[int(len(pan) * 0.95)], math.exp(zoom[-1]), math.exp(zoom[int(len(zoom) * 0.95)]))
    v_in = view_for(full, AREA_J, 0.80); v_out = view_for(full, AREA_O, 0.86)
    def mix(c0, c1, q): return (lerp(c0[0], c1[0], q), lerp(c0[1], c1[1], q), math.exp(lerp(math.log(c0[2]), math.log(c1[2]), q)))
    def t_of(i):
        kk = int(i); return T[kk] + (T[min(kk + 1, len(T) - 1)] - T[kk]) * (i - kk)
    frames = []
    for f in range(n):
        if f < n_in: frames.append(dict(f=f, phase="intro", q=f / max(1, n_in - 1), cam=mix(v_in, cams[0], ease((f / max(1, n_in - 1) - 0.35) / 0.65)), i=0.0))
        elif f < n_in + n_j: j = f - n_in; frames.append(dict(f=f, phase="journey", q=j / max(1, n_j - 1), cam=cams[j], i=fi[j]))
        else: j = f - n_in - n_j; frames.append(dict(f=f, phase="outro", q=j / max(1, n_out - 1), cam=mix(cams[-1], v_out, ease(j / (1.5 * FPS))), i=float(len(XY) - 1)))
    off = 0
    for fr in frames:
        fr["t"] = t_of(fr["i"])
        if fr["phase"] == "journey":
            p = head_at(fr["i"])
            sx = (p[0] - fr["cam"][0]) * fr["cam"][2] + W / 2; sy = (p[1] - fr["cam"][1]) * fr["cam"][2] + H / 2
            if not (50 < sx < W - 50 and AREA_J[0] - 30 < sy < AREA_J[1] + 30): off += 1
    for L in labels.values(): L["f0"] = next((fr["f"] for fr in frames if fr["phase"] != "intro" and fr["t"] >= L["t"]), frames[-1]["f"])
    arcs = [dict(a=a["a"].timestamp(), b=a["b"].timestamp(), p1=merc(a["c1"][1], a["c1"][0]), p2=merc(a["c2"][1], a["c2"][0])) for a in flights]
    d0, d1 = pts[0][0], pts[-1][0]
    rng = "%d %s – %d %s" % (d0.day, d0.strftime("%b").upper(), d1.day, d1.strftime("%b").upper())
    whole = d0.month == 1 and d1.month == 12
    return dict(T=T, XY=XY, AIR=AIRF, KM=km_all, labels=list(labels.values()), context=context, spots=list(spots.values()), stats=stats, frames=frames,
                arcs=arcs, year=year, t0=t0, t1=t1, tz=tz, range=rng, whole=whole, off=off, motion=motion, km_scale=(all_km / km_all[-1]) if km_all[-1] else 1.0)

# ----------------------------------------------------------------------------- drawing
def font(path, size):
    key = (path, int(size)); f = G["fonts"].get(key)
    if f is None: f = G["fonts"][key] = ImageFont.truetype(path, int(size))
    return f

class Layer:
    """Drawing surface at K times the frame size, scaled down at the end so every edge comes out smooth."""
    def __init__(self): self.im = Image.new("RGBA", (W * K, H * K), (0, 0, 0, 0)); self.d = ImageDraw.Draw(self.im)
    def line(self, pts, fill, width, caps=True):
        w = max(1, int(round(width * K))); p = [(x * K, y * K) for x, y in pts]
        self.d.line(p, fill=fill, width=w, joint="curve")
        if caps:
            for (x, y) in (p[0], p[-1]): self.d.ellipse((x - w / 2, y - w / 2, x + w / 2, y + w / 2), fill=fill)
    def dot(self, x, y, r, fill=None, outline=None, width=0):
        self.d.ellipse(((x - r) * K, (y - r) * K, (x + r) * K, (y + r) * K), fill=fill, outline=outline, width=int(round(width * K)))
    def rrect(self, box, radius, fill=None, outline=None, width=0):
        self.d.rounded_rectangle([v * K for v in box], radius=radius * K, fill=fill, outline=outline, width=int(round(width * K)))
    def text(self, xy, s, path, size, fill, anchor="la", shadow=0):
        f = font(path, size * K)
        if shadow: self.d.text((xy[0] * K + 2 * K, xy[1] * K + 3 * K), s, font=f, fill=(0, 0, 0, int(shadow)), anchor=anchor)
        self.d.text((xy[0] * K, xy[1] * K), s, font=f, fill=fill, anchor=anchor)
    def tlen(self, s, path, size): return self.d.textlength(s, font=font(path, size * K)) / K
    def done(self): return self.im.resize((W, H), Image.LANCZOS)

def shade():
    if "shade" in G: return G["shade"]
    band = Image.new("L", (1, H), 0); bp = band.load()
    for yy in range(H):
        a = 0
        if yy < 470: a = int(205 * (1 - yy / 470.0) ** 1.3)
        if yy > H - 660: a = max(a, int(205 * ((yy - (H - 660)) / 660.0) ** 1.2))
        bp[0, yy] = a
    small = Image.new("L", (54, 96), 0); sp = small.load()
    for yy in range(96):
        for xx in range(54):
            r = math.hypot((xx - 26.5) / 27.0, (yy - 47.5) / 48.0); sp[xx, yy] = int(max(0.0, min(1.0, (r - 0.72) / 0.7)) * 150)
    vig = small.resize((W, H), Image.BICUBIC)
    sh = Image.new("RGBA", (W, H), (4, 7, 16, 255)); sh.putalpha(ImageChops.lighter(band.resize((W, H)), vig))
    G["shade"] = sh; return sh

def A(col, a): return (col[0], col[1], col[2], int(max(0, min(255, a))))

def draw_frame(fr):
    st = G["story"]; cx, cy, S = fr["cam"]; XY, T, AIRF = st["XY"], st["T"], st["AIR"]; ph = fr["phase"]; stats = st["stats"]
    def px(p): return ((p[0] - cx) * S + W / 2, (p[1] - cy) * S + H / 2)
    img = base_map(cx, cy, S).convert("RGBA")
    i_now = fr["i"]; k = int(i_now); frac = i_now - k; t_now = fr["t"]
    head = XY[k] if k + 1 >= len(XY) else (lerp(XY[k][0], XY[k + 1][0], frac), lerp(XY[k][1], XY[k + 1][1], frac))
    mx, my = W / S * 0.8, H / S * 0.8
    rv = []
    def polylines(a, b):
        run = []
        for j in range(a, b + 1):
            p = XY[j]; out = AIRF[j] or abs(p[0] - cx) > mx or abs(p[1] - cy) > my
            gap = bool(run) and T[j] - T[j - 1] > 6 * 3600 and abs(p[0] - XY[j - 1][0]) + abs(p[1] - XY[j - 1][1]) > 0.002
            if out or gap:
                if len(run) > 1: yield run
                run = [] if out else [px(p)]
                continue
            run.append(px(p)); rv.append(run[-1])
        if len(run) > 1: yield run
    # ---- routes
    rl = Layer()
    if ph != "intro":
        recent_from = max(0, k - max(30, int(len(XY) * 0.01)))
        for run in polylines(0, k): rl.line(run, A(ROUTE, 235), 5)
        if ph == "journey":
            for run in polylines(recent_from, k): rl.line(run + ([px(head)] if not AIRF[k] else []), A(ROUTE_HOT, 255), 7)
        for a in st["arcs"]:
            if a["a"] > t_now: continue
            prog = 1.0 if t_now >= a["b"] else (t_now - a["a"]) / max(1.0, a["b"] - a["a"])
            p1, p2 = px(a["p1"]), px(a["p2"]); dx, dy = p2[0] - p1[0], p2[1] - p1[1]
            qx, qy = (p1[0] + p2[0]) / 2 - dy * 0.18, (p1[1] + p2[1]) / 2 + dx * 0.18 - abs(dx) * 0.10
            pts = [((1 - u) ** 2 * p1[0] + 2 * u * (1 - u) * qx + u * u * p2[0], (1 - u) ** 2 * p1[1] + 2 * u * (1 - u) * qy + u * u * p2[1])
                   for u in [s / 60.0 for s in range(0, int(60 * prog) + 1)]]
            if len(pts) > 1:
                rl.line(pts, A(ROUTE_HOT, 220), 4)
                if prog < 1.0: head = None; rl.dot(pts[-1][0], pts[-1][1], 9, fill=A(INK, 255))
        for s in st["spots"]:
            if s["t"] > t_now: continue
            x, y = px(s["xy"])
            if not (-20 < x < W + 20 and -20 < y < H + 20): continue
            r = 3.2 + min(4.2, math.log10(1 + s["h"]) * 2.0)
            rl.dot(x, y, r, fill=A(INK, 235), outline=A(ROUTE, 255), width=1.6)
    r1 = rl.done(); glow = r1.filter(ImageFilter.GaussianBlur(10))
    img = Image.alpha_composite(img, glow); img = Image.alpha_composite(img, glow); img = Image.alpha_composite(img, r1)
    img = Image.alpha_composite(img, shade())
    # ---- names, counters, cards
    tl = Layer(); placed = []
    def hits(b): return any(not (b[2] < o[0] or b[0] > o[2] or b[3] < o[1] or b[1] > o[3]) for o in placed)
    ymin, ymax = (AREA_J[0] - 10, AREA_J[1] + 40) if ph != "outro" else (AREA_O[0] - 20, AREA_O[1] + 30)
    if ph != "intro":
        for L in sorted([L for L in st["labels"] if L["t"] <= t_now], key=(lambda L: -L["pop"]) if ph == "outro" else (lambda L: -L["t"])):
            x, y = px(L["xy"])
            if not (20 < x < W - 20 and ymin + 50 < y < ymax): continue
            a = min(1.0, max(0.0, (fr["f"] - L["f0"] + 1) / 9.0)); size = 36 if ph != "outro" else 30
            tw = tl.tlen(L["name"], FONT_B, size); bw = tw + 34; bx = min(max(x - bw / 2, 24), W - 24 - bw); bh = size + 18
            box = (bx, y - 26 - bh, bx + bw, y - 26)
            tl.dot(x, y, 8, fill=A(INK, 255 * a), outline=A(ROUTE, 255 * a), width=3)
            if hits(box): continue
            placed.append(box)
            tl.rrect(box, 13, fill=A(SURF, 215 * a), outline=A(ROUTE, 170 * a), width=2)
            tl.text((bx + bw / 2, y - 26 - bh / 2 - 1), L["name"], FONT_B, size, A(INK, 255 * a), anchor="mm")
            tl.line([(x, y - 26), (x, y - 10)], A(ROUTE, 200 * a), 2, caps=False)
    view_km = W / S * 40075.0 * math.cos(math.radians(unmerc_lat(cy)))
    min_pop = 4e6 if view_km > 1600 else 1.5e6 if view_km > 800 else 6e5 if view_km > 350 else 2.5e5 if view_km > 150 else 1.5e5
    shown = 0
    for c in (st["context"] if ph != "intro" else ()):
        if c["pop"] < min_pop or shown >= 10: break
        x, y = px(c["xy"])
        if not (30 < x < W - 30 and ymin + 20 < y < ymax - 70): continue
        tw = tl.tlen(c["name"].upper(), FONT_B, 22); box = (x - 10, y - 18, x + 16 + tw, y + 18)
        if box[2] > W - 20 or hits(box): continue
        if any(box[0] - 8 < vx < box[2] + 8 and box[1] - 8 < vy < box[3] + 8 for vx, vy in rv): continue
        placed.append(box); shown += 1
        tl.dot(x, y, 3.5, fill=A(INK2, 170))
        tl.text((x + 12, y - 1), c["name"].upper(), FONT_B, 22, A(INK2, 165), anchor="lm", shadow=150)
    if head is not None and ph == "journey":
        hx, hy = px(head); r = 12 + 3.5 * math.sin(fr["f"] * 0.45)
        tl.dot(hx, hy, r + 11, outline=A(ROUTE_HOT, 130), width=3); tl.dot(hx, hy, r, fill=A(INK, 255), outline=A(ROUTE, 255), width=3)
    yr = str(st["year"])
    if ph == "intro":
        q = fr["q"]; a = 255 * (1.0 if q < 0.72 else max(0.0, (1 - q) / 0.28))
        tl.text((W / 2, 700), yr, FONT_X, 300, A(INK, a), anchor="mm", shadow=a * 0.6)
        tl.text((W / 2, 900), "MY TRAVEL TIMELINE", FONT_B, 60, A(INK, a), anchor="mm", shadow=a * 0.6)
        tl.rrect((W / 2 - 60, 955, W / 2 + 60, 963), 4, fill=A(BAR, a))
        tl.text((W / 2, 1010), st["range"], FONT_B, 40, A(INK2, a), anchor="mm", shadow=a * 0.6)
    hud = 1.0 if ph != "intro" else ease((fr["q"] - 0.75) / 0.25)
    if hud > 0:
        now = dt.datetime.fromtimestamp(t_now, st["tz"]); a = 255 * hud
        tl.text((70, 262), yr, FONT_X, 124, A(INK, a), anchor="ls", shadow=a * 0.6)
        sub = ("%d %s" % (now.day, now.strftime("%B").upper())) if ph != "outro" else (st["range"] if not st["whole"] else "THE WHOLE YEAR")
        tl.text((76, 326), sub, FONT_B, 50, A(INK2, a), anchor="ls", shadow=a * 0.6)
        fy_ = (t_now - st["t0"]) / max(1.0, st["t1"] - st["t0"])
        tl.rrect((76, 352, W - 76, 361), 4.5, fill=A(INK, 55 * hud))
        tl.rrect((76, 352, 76 + (W - 152) * max(0.012, min(1.0, fy_)), 361), 4.5, fill=A(BAR, a))
    if ph == "journey":
        km = st["KM"][k] * st["km_scale"]; ncity = sum(1 for L in st["labels"] if L["t"] <= t_now)
        cols = [(format(int(round(km, -1)), ","), "KM"), (str(ncity), "TOWNS & CITIES")] + ([(str(sum(1 for a in st["arcs"] if a["a"] <= t_now)), "FLIGHTS")] if st["arcs"] else [])
        cw = (W - 140) / len(cols)
        for n_, (v, lab) in enumerate(cols):
            x = 70 + cw * (n_ + 0.5)
            tl.text((x, 1418), v, FONT_X, 90, A(INK, 255), anchor="mm", shadow=170)
            tl.text((x, 1486), lab, FONT_B, 32, A(INK2, 255), anchor="mm", shadow=170)
    if ph == "outro":
        q = fr["q"]
        tiles = [(format(int(round(stats["km"], -1)), ","), "KILOMETRES"), (str(stats["cities"]), "TOWNS & CITIES")]
        tiles.append((str(stats["countries"]), "COUNTRIES") if stats["countries"] > 1 else (str(stats["regions"]), "STATES"))
        tiles.append((str(stats["flights"]), "FLIGHTS") if stats["flights"] else (str(stats["days_away"]), "DAYS AWAY"))
        gx0, gy0, gw, gh, gap = 60, 930, (W - 120 - 20) / 2, 142, 20
        for n_, (v, lab) in enumerate(tiles):
            a = ease((q - 0.20 - 0.05 * n_) / 0.12)
            if a <= 0: continue
            bx = gx0 + (gw + gap) * (n_ % 2); by_ = gy0 + (gh + gap) * (n_ // 2) + (1 - a) * 24
            tl.rrect((bx, by_, bx + gw, by_ + gh), 22, fill=A(SURF, 205 * a), outline=A(INK, 46 * a), width=2)
            tl.text((bx + 30, by_ + 86), v, FONT_X, 74, A(INK, 255 * a), anchor="ls")
            tl.text((bx + 32, by_ + 124), lab, FONT_B, 27, A(INK2, 255 * a), anchor="ls")
        a = ease((q - 0.44) / 0.14); modes = stats["modes"]
        if a > 0 and modes:
            top = 1262 + (1 - a) * 24; rh = 46; top_km = modes[0][1] or 1.0
            tl.rrect((60, top, W - 60, top + 62 + rh * len(modes) + 16), 22, fill=A(SURF, 205 * a), outline=A(INK, 46 * a), width=2)
            tl.text((92, top + 44), "HOW I MOVED", FONT_B, 27, A(INK2, 255 * a), anchor="ls")
            tl.text((W - 92, top + 44), "KM", FONT_B, 27, A(INK2, 255 * a), anchor="rs")
            for r_, (name, km) in enumerate(modes):
                yy = top + 62 + rh * r_ + rh / 2; grow = ease((q - 0.48 - 0.03 * r_) / 0.16)
                tl.text((92, yy), name, FONT_R, 31, A(INK, 255 * a), anchor="lm")
                x0b, x1b = 330, W - 220; wlen = max(8.0, (x1b - x0b) * km / top_km * grow)
                tl.rrect((x0b, yy - 9, x0b + wlen, yy + 9), 4, fill=A(BAR, 255 * a))
                tl.text((W - 92, yy), format(int(round(km)), ","), FONT_B, 31, A(INK, 255 * a), anchor="rm")
    tl.text((W / 2, H - 22), "Imagery: Sentinel-2 cloudless by EOX (s2maps.eu), contains modified Copernicus Sentinel data 2016  ·  Natural Earth  ·  GeoNames" if G["sat_have"]
            else "Map data: Natural Earth, GeoNames", FONT_R, 15, A(INK2, 150), anchor="ms")
    img = Image.alpha_composite(img, tl.done()).convert("RGB")
    img.save(os.path.join(G["out"], "f%05d.jpg" % fr["f"]), quality=95, subsampling=0)
    return fr["f"]

def init(pkl, out, use_sat):
    G.update(pickle.load(open(pkl, "rb"))); G["tiles"] = OrderedDict(); G["sat"] = OrderedDict(); G["fonts"] = {}; G["out"] = out
    have = set()
    if use_sat and os.path.isdir(SAT):
        for zz in os.listdir(SAT):
            for tx in os.listdir(os.path.join(SAT, zz)):
                for fn in os.listdir(os.path.join(SAT, zz, tx)):
                    if fn.endswith(".jpg"): have.add((int(zz), int(tx), int(fn[:-4])))
    G["sat_have"] = have
def work(chunk): return [draw_frame(fr) for fr in chunk]

# ----------------------------------------------------------------------------- main
def main():
    args = []; opt = {}; it = iter(sys.argv[1:])
    for a in it:
        if a.startswith("--"): opt[a[2:]] = next(it, "")
        else: args.append(a)
    src = args[0]; year = int(opt.get("year", 2026)); seconds = float(opt.get("seconds", 32)); use_sat = "no-sat" not in opt
    out = args[1] if len(args) > 1 else os.path.join(HERE, "travel-%d.mp4" % year)
    t = time.time(); pts, visits, acts = parse_timeline(src, year)
    if len(pts) < 10: sys.exit("no usable location points for %d in this file (%d found)" % (year, len(pts)))
    print("timeline: %d points, %d visits, %d moves in %d (%s to %s)" % (len(pts), len(visits), len(acts), year, pts[0][0].date(), pts[-1][0].date()))
    las = [p[1] for p in pts]; los = [p[2] for p in pts]
    pad_la = max(3.0, (max(las) - min(las)) * 0.5); pad_lo = max(3.0, (max(los) - min(los)) * 0.5)
    bbox = (round(min(los) - pad_lo), round(min(las) - pad_la), round(max(los) + pad_lo), round(max(las) + pad_la))
    if use_sat: ensure_sat(bbox, pts)
    mp = build_map(bbox, os.path.join(HERE, "map-cache.pkl")); print("map: %d shapes, %d place names (%.0f s)" % (len(mp["feats"]), len(mp["cities"]), time.time() - t))
    story = prepare(pts, visits, acts, year, seconds, mp); s = story["stats"]
    print("story: %.0f km, %d named places, %d flights, %d regions, %d days away, %d frames, marker outside the route area in %d frames" %
          (s["km"], s["cities"], s["flights"], s["regions"], s["days_away"], len(story["frames"]), story["off"]))
    print("modes:", ", ".join("%s %.0f" % m for m in s["modes"]), "| range:", story["range"])
    print("camera: fastest pan %.0f px per frame (95 %% of frames under %.0f), fastest zoom x%.3f per frame (95 %% under x%.3f)" % story["motion"])
    if "list" in opt: print("names:", ", ".join(L["name"] for L in story["labels"]))
    frames_dir = os.path.join(HERE, "frames"); os.makedirs(frames_dir, exist_ok=True)
    for f in os.listdir(frames_dir): os.remove(os.path.join(frames_dir, f))
    pkl = os.path.join(HERE, "render-state.pkl"); pickle.dump(dict(map=dict(feats=mp["feats"], index=mp["index"]), story=story), open(pkl, "wb"), protocol=pickle.HIGHEST_PROTOCOL)
    frames = story["frames"]; partial = False
    if "frames-only" in opt: frames = frames[::max(1, len(frames) // int(opt["frames-only"]))]; partial = True
    if "at" in opt: frames = [story["frames"][int(x)] for x in opt["at"].split(",")]; partial = True
    nproc = int(opt.get("jobs", 8)); size = max(1, math.ceil(len(frames) / nproc)); chunks = [frames[i:i + size] for i in range(0, len(frames), size)]
    t = time.time()
    with Pool(nproc, initializer=init, initargs=(pkl, frames_dir, use_sat)) as pool:
        done = sum(len(r) for r in pool.imap_unordered(work, chunks))
    print("rendered %d frames in %.0f s" % (done, time.time() - t))
    if partial: return
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(frames_dir, "f%05d.jpg"), "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
           "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-profile:v", "high", "-level", "4.2", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
           "-movflags", "+faststart", out]
    subprocess.run(cmd, check=True); print("video:", out, "%.1f MB" % (os.path.getsize(out) / 1e6))

if __name__ == "__main__":
    main()
