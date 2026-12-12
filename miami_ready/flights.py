"""Live MIA departures and arrivals from the airport's own flight information display (WebFIDS).

The page (webvids.miami-airport.com, found with Tavily) is server-rendered HTML, so no key is
needed. Each row gives airline, flight, city, scheduled time, status, gate and terminal.
Status is "On Time", "Now 6:14P" (new estimate), "Departed 12:43P" or "Arrived 11:22A";
comparing those times with the schedule gives the delay in minutes.
"""

from __future__ import annotations

import html
import re
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from miami_ready import live

FIDS_URL = "https://webvids.miami-airport.com/webfids/webfids?action=showAll{kind}"
MIAMI_TZ = ZoneInfo("America/New_York")
DELAYED_AFTER_MIN = 15  # FAA/BTS convention: 15+ minutes late counts as delayed

_ROW = re.compile(r'<tr class="flightData\d" id="([^"]+)_row">(.*?)</tr>', re.S)
_CELL = re.compile(r"<td[^>]*>(.*?)</td>", re.S)
_STATUS = re.compile(r'<font class="([^"]*)">(.*?)(?:</font>|</td>)', re.S)
_TIME = re.compile(r"(\d{1,2}):(\d{2})([AP])")


def _text(fragment: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fragment))).replace("\xa0", " ").strip()


def _at(clock: str, scheduled: datetime) -> datetime | None:
    """'6:14P' on the day of `scheduled`, picking the day that keeps it closest to the schedule."""
    m = _TIME.search(clock)
    if not m:
        return None
    hour = int(m.group(1)) % 12 + (12 if m.group(3) == "P" else 0)
    t = scheduled.replace(hour=hour, minute=int(m.group(2)), second=0)
    return min((t + timedelta(days=d) for d in (-1, 0, 1)), key=lambda x: abs(x - scheduled))


def parse_fids(page: str, kind: str) -> list[dict]:
    flights = []
    for row_id, row in _ROW.findall(page):
        # row id: "AA 1028_2026-12-12T12:51:00_ARUBA"
        parts = row_id.split("_")
        if len(parts) < 2:
            continue
        try:
            scheduled = datetime.fromisoformat(parts[1])
        except ValueError:
            continue
        cells = [_text(c) for c in _CELL.findall(row)]
        airline = re.search(r'title="([^"]+)"', row)
        st = _STATUS.search(row)
        status_text = _text(st.group(2)) if st else (cells[4] if len(cells) > 4 else "")
        when = _at(status_text, scheduled) if status_text[:3] in ("Now", "Dep", "Arr") else None
        delay = round((when - scheduled).total_seconds() / 60) if when else 0
        low = status_text.lower()
        if "cancel" in low:
            state = "CANCELLED"
        elif low.startswith(("departed", "arrived")):
            state = "DEPARTED" if low.startswith("departed") else "ARRIVED"
        elif delay >= DELAYED_AFTER_MIN or "delay" in low:
            state = "DELAYED"
        else:
            state = "ON TIME"
        gate = re.search(r'_gate">([^<]*)<', row)  # arrivals keep the gate in an HTML comment
        terminal = re.search(r'_terminal">([^<]*)<', row)
        flights.append({
            "kind": kind,
            "flight": parts[0],
            "airline": airline.group(1) if airline else (cells[0] if cells else ""),
            "city": cells[2] if len(cells) > 2 else "",
            "scheduled": scheduled.isoformat(timespec="minutes"),
            "status": status_text,
            "state": state,
            "delay_min": max(delay, 0),
            "gate": (gate.group(1).strip() if gate else "") or "",
            "terminal": (terminal.group(1).strip() if terminal else "") or "",
        })
    return flights


def summarize(flights: list[dict], now: datetime | None = None, window_h: int = 3) -> dict:
    """Counts for the next `window_h` hours of scheduled flights, plus the worst delays."""
    now = now or datetime.now(MIAMI_TZ).replace(tzinfo=None)  # FIDS times are Miami local, naive
    soon = [f for f in flights if now - timedelta(hours=1) <= datetime.fromisoformat(f["scheduled"]) <= now + timedelta(hours=window_h)]
    count = lambda s: sum(1 for f in soon if f["state"] == s)
    delayed = sorted((f for f in flights if f["state"] in ("DELAYED", "CANCELLED")), key=lambda f: -f["delay_min"])
    return {
        "window_hours": window_h,
        "scheduled": len(soon),
        "delayed": count("DELAYED"),
        "cancelled": count("CANCELLED"),
        "on_time": count("ON TIME"),
        "worst": delayed[:8],
    }


def mia_flights(now: datetime | None = None) -> dict:
    """Departures and arrivals at MIA, with a summary for the next 3 hours. Times are Miami local."""
    out: dict = {"source": FIDS_URL.format(kind="Departures"), "fetched": time.time()}
    for kind in ("Departures", "Arrivals"):
        page = live._get(FIDS_URL.format(kind=kind), timeout=25).decode("latin-1")
        flights = parse_fids(page, kind[:-1].lower())
        out[kind.lower()] = {"summary": summarize(flights, now), "flights": flights}
    return out
