"""Real aircraft in the air around MIA, from OpenSky Network (ADS-B), no key needed.

    uv run python -m miami_ready.opensky          # who is in the air near MIA right now

OpenSky's anonymous API gives 400 credits a day; one call for this box costs 1 credit and its data
refreshes every 10 s. Results are cached for CACHE_S seconds, so a dashboard polling all day stays
under the limit. Each callsign (e.g. AAL2843) is turned into its flight number (AA 2843) so it can be
matched with the airport's own flight display.
"""

from __future__ import annotations

import json
import math
import threading
import time
import urllib.error
import urllib.request

MIA = (25.7959, -80.2870)  # same origin as the 3D scene (miami_ready/data/airport_MIA.json)
BOX_DEG = 0.35  # about 39 km north/south of MIA
URL = ("https://opensky-network.org/api/states/all"
       "?lamin={lamin:.4f}&lomin={lomin:.4f}&lamax={lamax:.4f}&lomax={lomax:.4f}")
CACHE_S = 90
USER_AGENT = "miami-ready (hackathon demo)"

# ICAO airline designator (callsign prefix) → IATA code used on the airport's flight display.
ICAO_TO_IATA = {
    "AAL": "AA", "ENY": "MQ", "PDT": "PT", "PSA": "OH", "RPA": "YX", "SKW": "OO", "ASH": "YV",
    "DAL": "DL", "EDV": "9E", "UAL": "UA", "JBU": "B6", "NKS": "NK", "SWA": "WN", "FFT": "F9",
    "AAY": "G4", "SCX": "SY", "ASA": "AS", "BWA": "BW", "CAY": "KX", "SIL": "3M", "BHS": "UP",
    "AVA": "AV", "LAN": "LA", "LPE": "LA", "TAM": "LA", "LNE": "XL", "CMP": "CM", "ARG": "AR",
    "AZU": "AD", "GLO": "G3", "TAI": "TA", "LRC": "LR", "AMX": "AM", "VIV": "VB", "VOI": "Y4",
    "SKU": "H2", "BOV": "OB", "CUB": "CU", "WJA": "WS", "ACA": "AC", "TSC": "TS",
    "BAW": "BA", "VIR": "VS", "IBE": "IB", "AEA": "UX", "AFR": "AF", "KLM": "KL", "DLH": "LH",
    "SWR": "LX", "AUA": "OS", "ITY": "AZ", "TAP": "TP", "THY": "TK", "UAE": "EK", "QTR": "QR",
    "ELY": "LY", "EIN": "EI", "FIN": "AY", "SAS": "SK", "CFG": "DE", "EDW": "WK",
    "FDX": "FX", "UPS": "5X", "GTI": "5Y", "ABX": "GB", "ATN": "8C", "CKS": "K4", "LCO": "L7",
}

_cache: dict = {"t": 0.0, "data": None}
_lock = threading.Lock()


def flight_number(callsign: str) -> str | None:
    """AAL2843 → 'AA 2843'. None for private aircraft (N123AB) and unknown airlines."""
    cs = (callsign or "").strip().upper()
    if len(cs) < 4 or not cs[:3].isalpha() or not cs[3].isdigit():
        return None
    iata = ICAO_TO_IATA.get(cs[:3])
    if not iata:
        return None
    digits = "".join(ch for ch in cs[3:] if ch.isdigit())
    return f"{iata} {int(digits)}" if digits else None


def _km(lat1, lon1, lat2, lon2) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(a))


def _key(flight: str) -> str:
    """'AA 077' and 'AA 77' are the same flight."""
    parts = flight.split()
    return f"{parts[0]} {int(parts[1])}" if len(parts) == 2 and parts[1].isdigit() else flight


def parse_states(payload: dict, flights: dict | None = None) -> dict:
    """OpenSky /states/all → aircraft in the air, nearest first, matched to MIA flights when possible.

    `flights` is the monitor's flights block ({"departures": {"flights": [...]}, "arrivals": {...}}).
    """
    board: dict[str, dict] = {}
    for kind in ("arrivals", "departures"):
        for f in ((flights or {}).get(kind) or {}).get("flights", []):
            board.setdefault(_key(f.get("flight", "")), {**f, "kind": kind[:-1]})

    aircraft = []
    for s in payload.get("states") or []:
        lon, lat, on_ground = s[5], s[6], s[8]
        if lat is None or lon is None or on_ground:
            continue  # parked and taxiing aircraft are left to the airport's own flight data
        alt_m = s[13] if s[13] is not None else s[7]  # geometric altitude, else barometric
        callsign = (s[1] or "").strip()
        number = flight_number(callsign)
        match = board.get(number) if number else None
        aircraft.append({
            "icao24": s[0], "callsign": callsign or s[0], "flight": number, "country": s[2],
            "lat": lat, "lon": lon, "alt_m": round(max(alt_m or 0, 0)), "alt_ft": round(max(alt_m or 0, 0) * 3.281),
            "speed_kt": round((s[9] or 0) * 1.944), "heading": round(s[10] or 0), "vrate_fpm": round((s[11] or 0) * 196.85),
            "seen": s[4], "distance_km": round(_km(MIA[0], MIA[1], lat, lon), 1),
            "mia": {"kind": match["kind"], "city": match.get("city"), "airline": match.get("airline"),
                    "scheduled": match.get("scheduled"), "status": match.get("status"), "gate": match.get("gate")}
            if match else None,
        })
    aircraft.sort(key=lambda a: a["distance_km"])
    return {
        "source": "OpenSky Network (ADS-B), https://opensky-network.org",
        "time": payload.get("time"),
        "center": {"lat": MIA[0], "lon": MIA[1]},
        "aircraft": aircraft,
        "matched": sum(1 for a in aircraft if a["mia"]),
        "summary": f"{len(aircraft)} aircraft in the air within ~40 km of MIA "
                   f"({sum(1 for a in aircraft if a['mia'])} matched to MIA flights).",
    }


def _fetch() -> tuple[dict, str | None]:
    url = URL.format(lamin=MIA[0] - BOX_DEG, lomin=MIA[1] - BOX_DEG / math.cos(math.radians(MIA[0])),
                     lamax=MIA[0] + BOX_DEG, lomax=MIA[1] + BOX_DEG / math.cos(math.radians(MIA[0])))
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read()), r.headers.get("X-Rate-Limit-Remaining")


def airborne(flights: dict | None = None, *, max_age: float = CACHE_S) -> dict:
    """Aircraft in the air near MIA. Cached; on error the last good data is returned, marked stale."""
    with _lock:
        if _cache["data"] is None or time.time() - _cache["t"] > max_age:
            try:
                payload, remaining = _fetch()
                _cache.update(t=time.time(), data=payload, remaining=remaining, error=None)
            except urllib.error.HTTPError as exc:
                _cache["error"] = "OpenSky daily limit reached" if exc.code == 429 else f"OpenSky HTTP {exc.code}"
            except Exception as exc:  # network down, timeout
                _cache["error"] = f"OpenSky unavailable: {type(exc).__name__}"
        payload, error = _cache["data"], _cache.get("error")
    if payload is None:
        return {"ok": False, "texto": error or "OpenSky unavailable.", "aircraft": []}
    out = parse_states(payload, flights)
    out.update(ok=True, fetched=_cache["t"], credits_left=_cache.get("remaining"),
               stale=bool(error), **({"warning": error} if error else {}))
    return out


if __name__ == "__main__":
    from miami_ready.flights import mia_flights

    data = airborne(mia_flights())
    print(data["summary"], "· credits left today:", data.get("credits_left"))
    for a in data["aircraft"][:20]:
        m = a["mia"]
        where = f"{m['kind']} {m['city']} ({m['status']})" if m else ""
        print(f"  {a['callsign']:8} {a['flight'] or '':9} {a['distance_km']:5.1f} km  {a['alt_ft']:6} ft  "
              f"{a['speed_kt']:3} kt  {where}")
