#!/usr/bin/env python3
"""Real plan of Miami International (KMIA) from OpenStreetMap → miami_ready/data/airport_MIA.json.

Adapted from SkyAI's datos/fetch_osm.py (same output schema as airport_SAL.json, so the SkyAI scene
components render MIA unchanged). No API key. Queries `aeroway=*` with `out geom;` in the box
25.775,-80.335,25.815,-80.255 and converts everything to local ENU metres (x = east, y = north) with
origin 25.7959,-80.2870 (near the central terminal).

    uv run python -m miami_ready.airport_osm [--force] [--offline] [--main 08R/26L]

- Raw Overpass response is cached in var/osm/kmia_aeroway_geom.json (TTL 7 days).
- Runways come from OurAirports runways.csv (public domain): thresholds, length, width.
- The scene drives ONE main runway whose heads are keyed "07" (low/west end) and "25" (high/east end)
  in `taxi.runway_heads` (SkyAI's single-runway contract). The real idents are in `le_ident`/`he_ident`.
  The other three runways are drawn only.
- Names and operators are dropped: the scene shows no brands.
Data: © OpenStreetMap contributors, ODbL 1.0. Runways: OurAirports (public domain).
"""
from __future__ import annotations

import argparse
import csv
import heapq
import io
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
RAW = ROOT / "var" / "osm" / "kmia_aeroway_geom.json"
RWY_CSV = ROOT / "var" / "osm" / "ourairports_runways.csv"
OUT = HERE / "data" / "airport_MIA.json"
BBOX = (25.775, -80.335, 25.815, -80.255)  # south, west, north, east
ORIGIN = (25.7959, -80.2870)
UA = "miami-ready-hackathon/0.1"
ENDPOINTS = ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter")
RUNWAYS_URL = "https://davidmegginson.github.io/ourairports-data/runways.csv"
R = 6371008.8
FT = 0.3048
TAXI_W = 23.0      # taxiway width if OSM has none (ICAO code C/E)
TAXILANE_W = 15.0  # apron taxilane
MAX_REMOTE = 24    # remote stands kept (closest to the terminal); the rest of OSM's guides are dropped


# ---------- download ----------

def _fetch(url: str, data: bytes | None = None, timeout: float = 90) -> bytes:
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def overpass(force: bool, ttl_h: float, offline: bool) -> dict:
    if RAW.exists() and (offline or (not force and time.time() - RAW.stat().st_mtime < ttl_h * 3600)):
        print(f"[cache] {RAW.relative_to(ROOT)}")
        return json.loads(RAW.read_text(encoding="utf-8"))
    s, w, n, e = BBOX
    q = f'[out:json][timeout:90];(nwr["aeroway"]({s},{w},{n},{e}););out geom;'
    body = urllib.parse.urlencode({"data": q}).encode()
    last = None
    for url in ENDPOINTS:
        try:
            raw = _fetch(url, body, timeout=120)
            RAW.parent.mkdir(parents=True, exist_ok=True)
            RAW.write_bytes(raw)
            print(f"[overpass] {url} → {RAW.relative_to(ROOT)}")
            return json.loads(raw)
        except Exception as exc:  # try the next mirror
            last = exc
    if RAW.exists():
        print(f"[cache] Overpass failed ({last}); using {RAW.relative_to(ROOT)}")
        return json.loads(RAW.read_text(encoding="utf-8"))
    sys.exit(f"Overpass failed and there is no cache: {last}")


def ourairports_kmia(offline: bool) -> list[dict]:
    if not RWY_CSV.exists() and not offline:
        RWY_CSV.parent.mkdir(parents=True, exist_ok=True)
        RWY_CSV.write_bytes(_fetch(RUNWAYS_URL))
    rows = [r for r in csv.DictReader(io.StringIO(RWY_CSV.read_text(encoding="utf-8"))) if r["airport_ident"] == "KMIA"]
    if not rows:
        sys.exit("KMIA not found in OurAirports runways.csv")
    return rows


# ---------- geometry ----------

def enu(lat: float, lon: float) -> list[float]:
    """Local equirectangular projection (error < 1 cm over 5 km): x east, y north, metres."""
    la0, lo0 = map(math.radians, ORIGIN)
    x = (math.radians(lon) - lo0) * math.cos(la0) * R
    y = (math.radians(lat) - la0) * R
    return [round(x, 2), round(y, 2)]


def pts(geom: list | None) -> list[list[float]]:
    return [enu(g["lat"], g["lon"]) for g in geom or [] if g]


def num(v, default=None):
    try:
        return float(str(v).replace("m", "").strip())
    except (TypeError, ValueError):
        return default


def centroid(p: list[list[float]]) -> list[float]:
    q = p[:-1] if len(p) > 1 and p[0] == p[-1] else p
    return [round(sum(a[0] for a in q) / len(q), 2), round(sum(a[1] for a in q) / len(q), 2)] if q else [0, 0]


def heading_deg(a, b) -> float:
    """Geographic heading (0 = north, clockwise) from a to b in ENU."""
    return round((math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) + 360) % 360, 1)


def rings(members: list[dict]) -> list[list[list[float]]]:
    """Stitch the outer member ways of a multipolygon relation into closed rings."""
    segs = [pts(m.get("geometry")) for m in members if m.get("type") == "way" and m.get("role", "outer") in ("outer", "")]
    segs = [s for s in segs if len(s) >= 2]
    out = []
    while segs:
        ring = segs.pop(0)
        changed = True
        while ring[0] != ring[-1] and changed:
            changed = False
            for i, s in enumerate(segs):
                if s[0] == ring[-1]:
                    ring += s[1:]
                elif s[-1] == ring[-1]:
                    ring += s[::-1][1:]
                elif s[-1] == ring[0]:
                    ring = s[:-1] + ring
                elif s[0] == ring[0]:
                    ring = s[::-1][:-1] + ring
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        if len(ring) >= 4:
            if ring[0] != ring[-1]:
                ring.append(ring[0])
            out.append(ring)
    return out


# ---------- build ----------

def build(raw: dict, rwy_rows: list[dict], main_ref: str) -> dict:
    out = {k: [] for k in ("runways", "taxiways", "aprons", "terminals", "hangars", "gates", "jet_bridges",
                           "stands", "helipads", "windsocks", "other")}
    hangar_n = 0
    osm_runway = {}
    for el in raw.get("elements", []):
        t = el.get("tags") or {}
        aw = t.get("aeroway")
        base = {"osm": f"{el['type']}/{el['id']}"}
        if el["type"] == "node":
            p = enu(el["lat"], el["lon"])
            if aw == "gate":
                out["gates"].append({**base, "ref": t.get("ref"), "pos": p})
            elif aw == "parking_position":
                out["stands"].append({**base, "ref": t.get("ref"), "pos": p})
            elif aw == "windsock":
                out["windsocks"].append({**base, "pos": p})
            continue
        if el["type"] == "relation":
            for ring in rings(el.get("members") or []):
                if aw == "terminal":
                    out["terminals"].append({**base, "name": "Passenger terminal", "height_m": num(t.get("height"), 18.0),
                                             "poly": ring, "center": centroid(ring)})
                elif aw == "apron":
                    out["aprons"].append({**base, "ref": t.get("ref"), "poly": ring})
                elif aw == "hangar":
                    hangar_n += 1
                    out["hangars"].append({**base, "name": f"Hangar {hangar_n}", "mro": False,
                                           "height_m": num(t.get("height"), 20.0), "poly": ring, "center": centroid(ring)})
            continue
        p = pts(el.get("geometry"))
        if len(p) < 2:
            continue
        closed = len(p) > 2 and p[0] == p[-1]
        if aw == "runway":
            osm_runway.setdefault(t.get("ref"), base["osm"])
        elif aw in ("taxiway", "taxilane"):
            out["taxiways"].append({**base, "ref": t.get("ref"),
                                    "width_m": num(t.get("width"), TAXI_W if aw == "taxiway" else TAXILANE_W), "line": p})
        elif aw == "apron":
            out["aprons"].append({**base, "ref": t.get("ref"), "poly": p})
        elif aw == "terminal":
            out["terminals"].append({**base, "name": "Passenger terminal", "height_m": num(t.get("height"), 18.0),
                                     "poly": p, "center": centroid(p)})
        elif aw == "hangar":
            hangar_n += 1
            out["hangars"].append({**base, "name": f"Hangar {hangar_n}", "mro": False,
                                   "height_m": num(t.get("height"), 20.0), "poly": p, "center": centroid(p)})
        elif aw == "jet_bridge":
            out["jet_bridges"].append({**base, "ref": t.get("ref"), "line": p})
        elif aw == "parking_position":
            # drawn as a lead-in line: one end is the aircraft nose
            out["stands"].append({**base, "ref": t.get("ref"), "pos": p[-1] if not closed else centroid(p),
                                  "line": p, "heading_deg": heading_deg(p[0], p[-1]) if not closed else None})
        elif aw == "helipad":
            out["helipads"].append({**base, "poly": p, "center": centroid(p)})
        elif aw in ("aerodrome", "navigationaid", "holding_position", "stopway", "marking", "fuel"):
            continue
        else:
            out["other"].append({**base, "aeroway": aw, "line": p})

    # Runways from OurAirports. The main one goes first, keyed "07"/"25" for the scene's single-runway contract.
    runways = []
    for r in rwy_rows:
        ref = f"{r['le_ident']}/{r['he_ident']}"
        le, he = enu(float(r["le_latitude_deg"]), float(r["le_longitude_deg"])), enu(float(r["he_latitude_deg"]), float(r["he_longitude_deg"]))
        runways.append({"ref": ref, "le_ident": r["le_ident"], "he_ident": r["he_ident"], "le": le, "he": he,
                        "length_m": round(float(r["length_ft"]) * FT, 1), "width_m": round(float(r["width_ft"]) * FT, 1),
                        "heading_deg": heading_deg(le, he), "source": "OurAirports runways.csv (public domain)",
                        "osm": osm_runway.get(ref), "line": [le, he], "disused": r.get("closed") == "1", "main": ref == main_ref})
    main = next((r for r in runways if r["main"]), None)
    if not main:
        sys.exit(f"Main runway {main_ref} not in OurAirports: {[r['ref'] for r in runways]}")
    main["scene_idents"] = {"07": main["le_ident"], "25": main["he_ident"]}
    out["runways"] = [main] + [r for r in runways if not r["main"]]

    # Gates → parking position (nose at the end nearest the terminal), as in SAL.
    def d2(a, b):
        return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2

    def seg_d2(p, a, b):
        vx, vy = b[0] - a[0], b[1] - a[1]
        L = vx * vx + vy * vy
        t = 0 if L == 0 else max(0, min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L))
        return d2(p, (a[0] + t * vx, a[1] + t * vy))

    edges = [(poly[i], poly[i + 1]) for t in out["terminals"] for poly in [t["poly"]] for i in range(len(poly) - 1)]

    def d_term(p):
        return math.sqrt(min(seg_d2(p, a, b) for a, b in edges)) if edges else 0.0

    guides = []
    for st in out["stands"]:
        line = st.get("line")
        if not line or len(line) < 2 or line[0] == line[-1]:
            continue
        a, b = line[0], line[-1]
        near, far = (a, b) if d_term(a) <= d_term(b) else (b, a)
        guides.append({"osm": st["osm"], "nose": near, "tail": far, "nose_heading_deg": heading_deg(far, near),
                       "d_terminal_m": round(d_term(near), 1), "len_m": round(math.dist(near, far), 1)})
    used = set()
    out["gates"] = [g for g in out["gates"] if g.get("ref")]
    for g in out["gates"]:
        if out["jet_bridges"]:
            jb = min(out["jet_bridges"], key=lambda j: min(d2(g["pos"], q) for q in j["line"]))
            if min(d2(g["pos"], q) for q in jb["line"]) < 60 ** 2:
                g["jet_bridge"] = jb["osm"]
                g["bridge_end"] = max((jb["line"][0], jb["line"][-1]), key=d_term)  # where the aircraft docks
        ref = g.get("bridge_end", g["pos"])
        cand = [x for x in guides if x["osm"] not in used and d2(ref, x["nose"]) < 45 ** 2]
        if cand:
            x = min(cand, key=lambda x: d2(ref, x["nose"]))
            used.add(x["osm"])
            g.update(stand=x["osm"], stop=x["nose"], nose_heading_deg=x["nose_heading_deg"])
        elif edges:  # no guide: nose at the bridge, facing the nearest terminal wall
            a, b = min(edges, key=lambda e: seg_d2(ref, *e))
            vx, vy = b[0] - a[0], b[1] - a[1]
            L = (vx * vx + vy * vy) or 1
            t = max(0, min(1, ((ref[0] - a[0]) * vx + (ref[1] - a[1]) * vy) / L))
            foot = [a[0] + t * vx, a[1] + t * vy]
            g.update(stand=None, stop=ref, nose_heading_deg=heading_deg(ref, foot))
    out["gates"].sort(key=lambda g: (str(g["ref"])[0], len(str(g["ref"])), str(g["ref"])))
    remote = sorted((x for x in guides if x["osm"] not in used and x["len_m"] >= 20), key=lambda x: x["d_terminal_m"])[:MAX_REMOTE]
    remote.sort(key=lambda x: x["nose"][0])
    out["remote_stands"] = [{"ref": f"R{i + 1}", "osm": x["osm"], "stop": x["nose"],
                             "nose_heading_deg": x["nose_heading_deg"]} for i, x in enumerate(remote)]
    keep = used | {x["osm"] for x in remote}
    out["stands"] = [s for s in out["stands"] if s["osm"] in keep]  # only guides the scene uses

    allp = [q for k in ("taxiways", "aprons", "terminals", "hangars") for e in out[k] for q in e.get("line", e.get("poly", []))]
    allp += [q for r in out["runways"] for q in r["line"]]
    xs, ys = [q[0] for q in allp], [q[1] for q in allp]
    return {
        "airport": "MIA", "icao": "KMIA", "name": "Miami International Airport (MIA)",
        "origin": {"lat": ORIGIN[0], "lon": ORIGIN[1]},
        "frame": "Local ENU: x = east, y = north, metres; geographic headings (0 = north, clockwise)",
        "bbox_m": [round(min(xs)), round(min(ys)), round(max(xs)), round(max(ys))],
        "elevation_m": 2,
        "synthetic": False,
        "attribution": ["© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)",
                        "Runways: OurAirports (public domain)"],
        "license": "ODbL-1.0",
        "fetched": time.strftime("%Y-%m-%d", time.gmtime(RAW.stat().st_mtime)) if RAW.exists() else None,
        "counts": {k: len(v) for k, v in out.items()},
        **out,
    }


# ---------- taxi routes ----------

def _simplify(path: list, tol_deg: float = 4.0) -> list:
    """Drop nearly collinear (and repeated) points so routes stay light."""
    out = [path[0]]
    for i in range(1, len(path) - 1):
        a, b, c = out[-1], path[i], path[i + 1]
        if math.dist(a, b) < 1:
            continue
        h1 = math.atan2(b[1] - a[1], b[0] - a[0])
        h2 = math.atan2(c[1] - b[1], c[0] - b[0])
        if abs((math.degrees(h2 - h1) + 180) % 360 - 180) > tol_deg:
            out.append(b)
    if math.dist(out[-1], path[-1]) >= 0.5:
        out.append(path[-1])
    return [[round(x, 1), round(y, 1)] for x, y in out]


def taxi_routes(data: dict) -> dict:
    """Taxi routes over OSM's taxiway graph (shared nodes = same point), per runway head of the main runway.

    `arr_<head>`: runway exit → tail of the stand's lead-in line; `dep_<head>`: tail → departure entry.
    Heads are "07" (low end) and "25" (high end) for the scene; see runways[0].scene_idents for MIA's idents.
    """
    key = lambda p: (round(p[0], 1), round(p[1], 1))
    adj: dict[tuple, dict[tuple, float]] = {}

    def link(a, b):
        ka, kb = key(a), key(b)
        if ka == kb:
            return
        w = math.dist(a, b)
        adj.setdefault(ka, {})[kb] = w
        adj.setdefault(kb, {})[ka] = w

    for t in data["taxiways"]:
        for a, b in zip(t["line"], t["line"][1:]):
            link(a, b)
    if not adj:
        return {}
    rw = data["runways"][0]
    le, he = rw["le"], rw["he"]
    L = math.dist(le, he)
    ux, uy = (he[0] - le[0]) / L, (he[1] - le[1]) / L

    def along(p):
        return (p[0] - le[0]) * ux + (p[1] - le[1]) * uy

    def off(p):
        return abs(-(p[0] - le[0]) * uy + (p[1] - le[1]) * ux)

    on_rwy = [n for n in adj if off(n) < rw["width_m"] / 2 + 3 and -50 < along(n) < L + 50]
    on_rwy_set = set(on_rwy)
    # other runways are crossed only when needed
    others = data["runways"][1:]

    def near_other(n):
        for r in others:
            a, b = r["le"], r["he"]
            l = math.dist(a, b)
            vx, vy = (b[0] - a[0]) / l, (b[1] - a[1]) / l
            t = (n[0] - a[0]) * vx + (n[1] - a[1]) * vy
            if -30 < t < l + 30 and abs(-(n[0] - a[0]) * vy + (n[1] - a[1]) * vx) < r["width_m"] / 2 + 3:
                return True
        return False

    other_set = {n for n in adj if n not in on_rwy_set and near_other(n)}

    def dijkstra(src: tuple) -> tuple[dict, dict]:
        dist, prev, pq = {src: 0.0}, {}, [(0.0, src)]
        while pq:
            d, u = heapq.heappop(pq)
            if d > dist.get(u, 1e18):
                continue
            for v, w in adj[u].items():
                pen = 5000 if (v in on_rwy_set and v != src) else (300 if v in other_set else 0)
                nd = d + w + pen
                if nd < dist.get(v, 1e18):
                    dist[v], prev[v] = nd, u
                    heapq.heappush(pq, (nd, v))
        return dist, prev

    def path_to(prev, src, dst):
        out = [dst]
        while out[-1] != src:
            if out[-1] not in prev:
                return None
            out.append(prev[out[-1]])
        return out[::-1]

    heads = {}
    for ident, sign in (("07", 1), ("25", -1)):
        from_thr = (lambda n: along(n)) if sign == 1 else (lambda n: L - along(n))
        exits = sorted((n for n in on_rwy if 1700 <= from_thr(n) <= L - 200), key=from_thr)
        entry = min(on_rwy, key=from_thr)
        heads[ident] = {"exit": list(exits[0]) if exits else None, "entry": list(entry),
                        "entry_along_m": round(from_thr(entry)), "exit_along_m": round(from_thr(exits[0])) if exits else None,
                        "real_ident": rw["le_ident"] if ident == "07" else rw["he_ident"]}

    stop_of = {g.get("stand"): g.get("stop") for g in data["gates"] if g.get("stand")}
    stop_of.update({r["osm"]: r["stop"] for r in data["remote_stands"] if r.get("osm")})
    guide_tail = {}
    for st in data["stands"]:
        if st.get("line") and len(st["line"]) > 1 and st["osm"] in stop_of:
            a, b = st["line"][0], st["line"][-1]
            s = stop_of[st["osm"]]
            guide_tail[st["osm"]] = b if math.dist(a, s) < math.dist(b, s) else a
    stands = [(g["ref"], g.get("stop"), g.get("stand")) for g in data["gates"]] + \
             [(r["ref"], r["stop"], r.get("osm")) for r in data["remote_stands"]]
    nodes = [n for n in adj if n not in on_rwy_set]
    trees = {ident: {k: dijkstra(key(h[k])) for k in ("exit", "entry") if h[k]} for ident, h in heads.items()}
    routes = {}
    for ref, stop, osm in stands:
        if not stop:
            continue
        tail = guide_tail.get(osm)
        anchor = tail or stop
        n = min(nodes, key=lambda q: (q[0] - anchor[0]) ** 2 + (q[1] - anchor[1]) ** 2)
        r = {"tail": [round(c, 1) for c in (tail or n)]}
        for ident, tr in trees.items():
            if "exit" in tr:
                p = path_to(tr["exit"][1], key(heads[ident]["exit"]), n)
                if p:
                    r[f"arr_{ident}"] = _simplify([list(q) for q in p] + ([tail] if tail else []))
            if "entry" in tr:
                p = path_to(tr["entry"][1], key(heads[ident]["entry"]), n)
                if p:
                    r[f"dep_{ident}"] = _simplify(([tail] if tail else []) + [list(q) for q in p[::-1]])
        routes[ref] = r
    return {"runway_heads": heads, "stands": routes,
            "note": "Routes over OSM's taxiway graph (Dijkstra, never taxiing on the main runway; other runways "
                    "crossed with a penalty). ENU metres. Heads '07'/'25' = main runway low/high end."}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--force", action="store_true", help="Ignore the Overpass cache.")
    ap.add_argument("--offline", action="store_true", help="Use cached downloads only.")
    ap.add_argument("--ttl-h", type=float, default=168)
    ap.add_argument("--main", default="08R/26L", help="Main runway for the simulation (08R/26L: shortest, most even taxi routes to the gates).")
    ap.add_argument("--out", type=Path, default=OUT)
    a = ap.parse_args()
    data = build(overpass(a.force, a.ttl_h, a.offline), ourairports_kmia(a.offline), a.main)
    data["taxi"] = taxi_routes(data)
    missing = [k for k, v in data["taxi"].get("stands", {}).items() if not any(x.startswith("arr_") for x in v)]
    if missing:
        print(f"[warn] no arrival route: {missing}", file=sys.stderr)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[ok] {a.out}: {data['counts']} · {a.out.stat().st_size / 1e6:.2f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
