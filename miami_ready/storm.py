"""Storm button: a SIMULATED thunderstorm over MIA layered on top of the live data.

When it is on, every snapshot gets: a ground stop at MIA and a ground delay at FLL (FAA), a simulated
Severe Thunderstorm Warning (NWS), storm weather at KMIA, and the real departures and arrivals of the
next two hours pushed back or cancelled. Everything it touches is marked simulated, and the dashboard,
the 3D scene and the crisis office all show that. Turning it off returns to the live feeds.
"""

from __future__ import annotations

import copy
import time
import zlib
from datetime import datetime, timedelta

from miami_ready import flights as fids

STATE = {"on": False, "since": 0.0, "minutes": 75}


def start(minutes: int = 75) -> dict:
    STATE.update(on=True, since=time.time(), minutes=minutes)
    return status()


def stop() -> dict:
    STATE.update(on=False)
    return status()


def status() -> dict:
    if not STATE["on"]:
        return {"on": False}
    a = datetime.fromtimestamp(STATE["since"], fids.MIAMI_TZ)
    b = a + timedelta(minutes=STATE["minutes"])
    return {"on": True, "from": a.strftime("%H:%M"), "to": b.strftime("%H:%M"),
            "label": "Thunderstorm over MIA (simulated)", "until_iso": b.isoformat(timespec="minutes")}


def _h(key: str) -> int:
    return zlib.crc32(key.encode())


def _clock(t: datetime) -> str:
    return t.strftime("%I:%M%p").lstrip("0")[:-1]  # "3:48P", WebFIDS style


def _storm_flights(data: dict, now: datetime) -> dict:
    data = copy.deepcopy(data)
    end = now + timedelta(minutes=STATE["minutes"])
    for kind in ("departures", "arrivals"):
        rows = data[kind]["flights"]
        for f in rows:
            if f["state"] in ("DEPARTED", "ARRIVED", "CANCELLED"):
                continue
            sched = datetime.fromisoformat(f["scheduled"])
            if not (now - timedelta(minutes=20) <= sched <= now + timedelta(hours=2)):
                continue
            k = _h(f["flight"] + f["scheduled"])
            if k % 100 < 7:  # ~7 % cancelled
                f.update(state="CANCELLED", status="Cancelled", delay_min=0, simulated=True)
                continue
            new = max(sched, end) + timedelta(minutes=10 + k % 35)  # nothing moves until the stop lifts
            f.update(state="DELAYED", delay_min=round((new - sched).total_seconds() / 60),
                     status=f"Now {_clock(new)}", simulated=True)
        data[kind]["summary"] = fids.summarize(rows, now.replace(tzinfo=None))
    return data


def apply(snap: dict) -> dict:
    """Layer the simulated storm on a monitor snapshot (in place)."""
    if not STATE["on"]:
        return snap
    st = status()
    now = datetime.now(fids.MIAMI_TZ).replace(tzinfo=None)
    snap["simulated"] = True
    snap["storm"] = st
    ap = snap.get("airports") or {}
    if "MIA" in ap:
        ap["MIA"].update(status="GROUND STOP", level="urgent")
        ap["MIA"]["details"] = [{"status": "GROUND STOP", "text": f"SIMULATED · thunderstorms · until {st['to']}"}] + ap["MIA"]["details"]
    if "FLL" in ap:
        ap["FLL"].update(status="GROUND DELAY", level="important")
        ap["FLL"]["details"] = [{"status": "GROUND DELAY", "text": "SIMULATED · MIA diversions · avg 52 minutes"}] + ap["FLL"]["details"]
    snap["alerts"] = [{"event": "Severe Thunderstorm Warning (SIMULATED)", "severity": "Severe",
                       "headline": f"SIMULATED: Severe Thunderstorm Warning for Miami-Dade until {st['to']}. "
                                   "Winds to 60 mph, frequent lightning, flooding in low areas.",
                       "headline_es": f"SIMULADO: Aviso de tormenta severa para Miami-Dade hasta {st['to']}. "
                                      "Vientos de hasta 60 mph, rayos frecuentes e inundaciones en zonas bajas.",
                       "instruction": "Move indoors. Avoid flooded roads.", "url": f"simulated-{int(STATE['since'])}",
                       "simulated": True}] + list(snap.get("alerts") or [])
    w = dict(snap.get("weather") or {})
    w.update(conditions="Thunderstorm, heavy rain (simulated)", wind_mph=38, gust_mph=55, wind_dir_deg=250, simulated=True)
    snap["weather"] = w
    if snap.get("flights"):
        snap["flights"] = _storm_flights(snap["flights"], now)
    return snap
