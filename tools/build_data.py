#!/usr/bin/env python3
"""build_data.py SRC_DIR OUT_DIR

Builds the two data files the web page loads, from public-domain sources:
  map.json     world outline, borders, lakes, rivers and built-up areas (Natural Earth), simplified
  places.json  towns and cities with position and population (GeoNames cities1000)

Shapes are stored as encoded polylines (Google's algorithm) at 0.001 degree steps, one shape per line.
SRC_DIR holds the Natural Earth .geojson files and cities1000.txt.
"""
import json, os, sys

SRC, OUT = sys.argv[1], sys.argv[2]
Q = 1000.0   # 0.001 degree, about 110 m

def simplify(pts, tol):
    """Douglas-Peucker without recursion."""
    n = len(pts)
    if n < 3: return pts
    keep = [False] * n; keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1: continue
        ax, ay = pts[a]; bx, by = pts[b]; dx, dy = bx - ax, by - ay; d2 = dx * dx + dy * dy
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            if d2 == 0: d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = ((px - ax) * dx + (py - ay) * dy) / d2
                t = 0.0 if t < 0 else 1.0 if t > 1 else t
                d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > best: best, bi = d, i
        if best > tol * tol:
            keep[bi] = True; stack.append((a, bi)); stack.append((bi, b))
    return [p for p, k in zip(pts, keep) if k]

def enc_num(v, out):
    v = ~(v << 1) if v < 0 else (v << 1)
    while v >= 0x20:
        out.append(chr((0x20 | (v & 0x1f)) + 63)); v >>= 5
    out.append(chr(v + 63))

def encode(pts):
    out = []; plat = plon = 0; last = None
    for lon, lat in pts:
        la, lo = round(lat * Q), round(lon * Q)
        if (la, lo) == last: continue
        enc_num(la - plat, out); enc_num(lo - plon, out); plat, plon = la, lo; last = (la, lo)
    return "".join(out)

def load(name): return json.load(open(os.path.join(SRC, name + ".geojson")))["features"]
def rings(g):
    t, c = g["type"], g["coordinates"]
    return [p[0] for p in ([c] if t == "Polygon" else c if t == "MultiPolygon" else [])]
def lines(g):
    t, c = g["type"], g["coordinates"]
    return [c] if t == "LineString" else c if t == "MultiLineString" else []
def size(pts):
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    return max(max(xs) - min(xs), max(ys) - min(ys))

records = []; counts = {}
def add(code, pts, tol, min_size, closed):
    pts = [(p[0], p[1]) for p in pts]
    if len(pts) < 2 or size(pts) < min_size: return
    s = simplify(pts, tol)
    if len(s) < (4 if closed else 2): return
    e = encode(s)
    if len(e) < 4: return
    records.append([code, e]); c = counts.setdefault(code, [0, 0]); c[0] += 1; c[1] += len(s)

for f in load("ne_10m_land"):
    for r in rings(f["geometry"]): add("L", r, 0.0030, 0.02, True)
for f in load("ne_10m_lakes"):
    for r in rings(f["geometry"]): add("K", r, 0.0040, 0.10, True)
for f in load("ne_50m_urban_areas"):
    for r in rings(f["geometry"]): add("U", r, 0.0060, 0.05, True)
for f in load("ne_10m_admin_0_boundary_lines_land"):
    for l in lines(f["geometry"]): add("B", l, 0.0040, 0.0, False)
for f in load("ne_10m_admin_1_states_provinces_lines"):
    if not f.get("geometry"): continue
    for l in lines(f["geometry"]): add("S", l, 0.0100, 0.05, False)
for f in load("ne_10m_rivers_lake_centerlines"):
    if not f.get("geometry") or (f["properties"].get("scalerank") or 9) > 6: continue
    for l in lines(f["geometry"]): add("R", l, 0.0080, 0.15, False)

with open(os.path.join(OUT, "map.json"), "w") as fh:
    fh.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in records) + "\n]\n")
print("map.json: %.2f MB;" % (os.path.getsize(os.path.join(OUT, "map.json")) / 1e6), ", ".join("%s %d shapes %d points" % (k, v[0], v[1]) for k, v in counts.items()))

# Current spellings for places GeoNames lists under an older one. Used only when GeoNames itself lists the spelling as an alternative.
NAME_FIX = {"Suriapet": "Suryapet", "Kodar": "Kodad", "Chik Ballapur": "Chikkaballapura", "Mudgere": "Mudigere"}
places = []
with open(os.path.join(SRC, "cities1000.txt"), encoding="utf-8") as fh:
    for line in fh:
        p = line.rstrip("\n").split("\t")
        try: lat, lon, pop = float(p[4]), float(p[5]), int(p[14] or 0)
        except Exception: continue
        seat = p[7] in ("PPLC", "PPLA", "PPLA2")
        if pop >= 7000 or (seat and pop >= 2000):
            name = p[2] or p[1]
            if name in NAME_FIX and NAME_FIX[name] in p[3].split(","): name = NAME_FIX[name]
            places.append([name, round(lat * 1000), round(lon * 1000), max(1, round(pop / 1000)), p[8] + (p[10] or "")])
places.sort(key=lambda r: -r[3])
with open(os.path.join(OUT, "places.json"), "w") as fh:
    fh.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":"), ensure_ascii=True) for r in places) + "\n]\n")
print("places.json: %.2f MB, %d places" % (os.path.getsize(os.path.join(OUT, "places.json")) / 1e6, len(places)))
