"""Miami Ready monitor: polls the live feeds and reports only what changed.

Every `interval` seconds it takes a snapshot (FAA status for MIA/FLL/PBI, NWS alerts for
Miami-Dade, current weather at MIA) and diffs it against the previous one. Each change
becomes an event: a ground stop starts, a delay clears, a new hurricane warning, etc.
If Tavily is configured, every `news_interval` seconds it also searches official airport and
storm pages from the last day and reports URLs it has not seen before.

    uv run python -m miami_ready.monitor            # print changes as they happen
    uv run python -m miami_ready.monitor --once     # one snapshot as JSON

The server (miami_ready/server.py) runs this in a background thread for the dashboard.
`on_event` callbacks are where WhatsApp or other alert channels plug in.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import threading
import time
from collections import deque
from pathlib import Path

from miami_ready import flights as fids
from miami_ready import es, live, storm
from miami_ready.sources import AIRPORTS, TOPICS

KMIA_URL = "https://api.weather.gov/stations/KMIA/observations/latest"
STATE_FILE = Path(__file__).resolve().parent.parent / "var" / "monitor-state.json"

# Board status per airport, from most to least severe.
SEVERITY = {"GROUND STOP": 4, "GROUND DELAY": 3, "DELAYED": 2, "RESTRICTED": 1, "ON TIME": 0}
LEVEL = {4: "urgent", 3: "important", 2: "important", 1: "info", 0: "info"}


# ---------- snapshot ----------

def _event_status(e: dict) -> str:
    kind = e.get("type", "").lower()
    if "ground stop" in kind:
        return "GROUND STOP"
    if "ground delay" in kind:
        return "GROUND DELAY"
    if "closure" in kind:
        return "RESTRICTED"  # FAA closures are usually partial (e.g. "closed to transient aircraft")
    return "DELAYED"


def _event_text(e: dict) -> str:
    reason = e.get("Reason", "").replace("OTHER:", "").strip()
    bits = []
    for kind in ("Departure", "Arrival"):
        if e.get(f"{kind}_Max"):
            bits.append(f"{kind.lower()}s {e.get(kind + '_Min', '?')}–{e[kind + '_Max']}"
                        + (f" ({e[kind + '_Trend'].lower()})" if e.get(kind + "_Trend") else ""))
    if e.get("Avg"):
        bits.append(f"avg {e['Avg']}, max {e.get('Max', '?')}")
    if e.get("End_Time"):
        bits.append(f"until {e['End_Time']}")
    if e.get("Reopen"):
        bits.append(f"until {e['Reopen']}")
    if reason:
        bits.append(reason[:140])
    return " · ".join(bits)


def airport_board(faa: dict) -> dict:
    """One row per airport for the departures-style board."""
    board = {}
    for code, name in AIRPORTS.items():
        events = [e for e in faa.get("events", []) if e.get("ARPT") == code]
        statuses = [_event_status(e) for e in events]
        status = max(statuses, key=SEVERITY.get) if statuses else "ON TIME"
        board[code] = {
            "code": code,
            "name": name,
            "status": status,
            "level": LEVEL[SEVERITY[status]],
            "details": [{"status": s, "text": _event_text(e)} for s, e in zip(statuses, events)],
        }
    return board


def mia_weather() -> dict:
    p = json.loads(live._get(KMIA_URL))["properties"]
    val = lambda k: (p.get(k) or {}).get("value")
    temp_c = val("temperature")
    heat_c = val("heatIndex")
    wind = val("windSpeed")
    gust = val("windGust")
    return {
        "observed": p.get("timestamp"),
        "conditions": p.get("textDescription") or "",
        "temp_f": round(temp_c * 9 / 5 + 32) if temp_c is not None else None,
        "heat_index_f": round(heat_c * 9 / 5 + 32) if heat_c is not None else None,
        "wind_mph": round(wind / 1.609) if wind is not None else None,
        "wind_dir_deg": val("windDirection"),
        "gust_mph": round(gust / 1.609) if gust is not None else None,
        "humidity": round(val("relativeHumidity")) if val("relativeHumidity") is not None else None,
        "source": KMIA_URL,
    }


_flight_cache: dict = {"t": 0.0, "data": None}
FLIGHTS_TTL = 120  # seconds; the FIDS pages are ~0.5 MB each, no need to hit them every tick


def _flights_cached() -> dict:
    if _flight_cache["data"] is None or time.time() - _flight_cache["t"] > FLIGHTS_TTL:
        _flight_cache.update(t=time.time(), data=fids.mia_flights())
    return _flight_cache["data"]


def snapshot() -> dict:
    """Everything the dashboard shows, from keyless live feeds. A failing feed is reported, not raised."""
    snap: dict = {"t": time.time(), "errors": {}}
    try:
        faa = live.airport_status()
        snap["faa_updated"] = faa.get("updated")
        snap["simulated"] = bool(faa.get("simulated"))
        snap["airports"] = airport_board(faa)
    except Exception as exc:
        snap["errors"]["faa"] = f"{type(exc).__name__}: {exc}"
    try:
        snap["alerts"] = live.weather_alerts()["alerts"]
    except Exception as exc:
        snap["errors"]["nws"] = f"{type(exc).__name__}: {exc}"
    try:
        snap["flights"] = _flights_cached()
    except Exception as exc:
        snap["errors"]["flights"] = f"{type(exc).__name__}: {exc}"
    try:
        snap["weather"] = mia_weather()
    except Exception as exc:
        snap["errors"]["weather"] = f"{type(exc).__name__}: {exc}"
    return storm.apply(snap)


# ---------- diff ----------

def diff(prev: dict | None, cur: dict) -> list[dict]:
    """Changes between two snapshots, as events. The first snapshot reports what is already active."""
    prev = prev or {}
    out: list[dict] = []
    before_ap, now_ap = prev.get("airports") or {}, cur.get("airports") or {}
    for code, row in now_ap.items():
        old = (before_ap.get(code) or {}).get("status")
        if old == row["status"]:
            continue
        if old is None and row["status"] == "ON TIME":
            continue  # nothing to report on a quiet first run
        detail = "; ".join(d["text"] for d in row["details"])
        if row["status"] == "ON TIME":
            text = f"{row['name']} is back to normal operations (was {old.lower()})."
            text_es = f"{row['name']} vuelve a operar normal (antes: {es.STATUS.get(old, old.lower())})."
        else:
            text = f"{row['name']}: {row['status'].lower()}" + (f" — {detail}" if detail else "") + "."
            # the FAA detail is raw NOTAM text in English: the Spanish line gives the status and the time only
            until = next((m.group(1) for d in row["details"] if (m := re.search(r"until (\d{1,2}:\d{2})\b", d["text"]))), None)
            text_es = f"{row['name']}: {es.STATUS.get(row['status'], row['status'].lower())}" + (f" hasta {until}" if until else "") + "."
        out.append({"source": "FAA", "code": code, "level": "info" if row["status"] == "ON TIME" else row["level"],
                    "status": row["status"], "text": text, "text_es": text_es})

    out += _flight_changes(prev.get("flights"), cur.get("flights"))

    old_alerts = {a.get("url") or a.get("headline") for a in prev.get("alerts") or []}
    new_alerts = {a.get("url") or a.get("headline") for a in cur.get("alerts") or []}
    for a in cur.get("alerts") or []:
        if (a.get("url") or a.get("headline")) not in old_alerts:
            sev = (a.get("severity") or "").lower()
            out.append({"source": "NWS", "level": "urgent" if sev in ("extreme", "severe") else "important",
                        "status": "NEW ALERT", "text": a.get("headline") or a.get("event") or "New alert",
                        "text_es": a.get("headline_es") or f"Nueva alerta del NWS: {es.event(a.get('event'))}."})
    if prev:
        # An alert that comes back under a new id (NWS updates, a restarted simulated storm) was replaced,
        # not ended: only say "no longer active" when no current alert has the same event name.
        still = {a.get("event") for a in cur.get("alerts") or [] if a.get("event")}
        for a in prev.get("alerts") or []:
            if (a.get("url") or a.get("headline")) not in new_alerts and a.get("event") not in still:
                out.append({"source": "NWS", "level": "info", "status": "ENDED",
                            "text": f"{a.get('event') or 'Alert'} is no longer active.",
                            "text_es": f"{es.event(a.get('event'))}: ya no está activa."})
    if cur.get("simulated") and not prev.get("simulated"):
        out.insert(0, {"source": "DEMO", "level": "info", "status": "SIMULATED",
                       "text": "Demo mode: airport status is simulated, not live FAA data.",
                       "text_es": "Modo demo: el estado del aeropuerto es simulado, no son datos en vivo de la FAA."})
    return out


BIG_DELAY_MIN = 60


def _flight_changes(before: dict | None, now: dict | None) -> list[dict]:
    """Cancellations and delays of an hour or more that were not there in the previous snapshot."""
    if not now or not before:
        return []  # the first snapshot is a baseline; the board already shows the current state
    out = []
    for kind in ("departures", "arrivals"):
        old = {f["flight"] + f["scheduled"]: f for f in (before.get(kind) or {}).get("flights", [])}
        for f in (now.get(kind) or {}).get("flights", []):
            o = old.get(f["flight"] + f["scheduled"])
            if not o:
                continue
            word = "departure" if kind == "departures" else "arrival"
            leg_es = f"{f['flight']} {'salida a' if word == 'departure' else 'llegada desde'} {f['city'].title()}"
            if f["state"] == "CANCELLED" and o["state"] != "CANCELLED":
                out.append({"source": "MIA", "level": "urgent", "status": "CANCELLED", "flight": f["flight"],
                            "text": f"{f['flight']} {word} {'to' if word == 'departure' else 'from'} {f['city'].title()} is cancelled.",
                            "text_es": f"{leg_es}: cancelado."})
            elif f["delay_min"] >= BIG_DELAY_MIN and o["delay_min"] < BIG_DELAY_MIN:
                h, m = divmod(f["delay_min"], 60)
                out.append({"source": "MIA", "level": "important", "status": "DELAYED", "flight": f["flight"],
                            "text": f"{f['flight']} {word} {'to' if word == 'departure' else 'from'} {f['city'].title()} "
                                    f"now {h}h{m:02d} late ({f['status']}), gate {f['gate'] or '—'}.",
                            "text_es": f"{leg_es}: {h}h{m:02d} de retraso ({es.fids_status(f['status'])}), "
                                       f"puerta {f['gate'] or '—'}."})
    return out


NEWS_SKIP = ("flightaware.com",)  # per-flight tracking pages: useful to the agent, noise in the feed


def news_check(tavily, seen: set[str]) -> list[dict]:
    """Official pages from the last day about MIA and storms that we have not reported yet.
    The first call only records a baseline, so the feed starts with real changes, not a page dump."""
    baseline = not seen
    out = []
    for topic, query in (("airport", "Miami International Airport MIA flights advisory"),
                         ("storms", "South Florida Miami-Dade storm advisory")):
        domains = [d for d in TOPICS[topic]["domains"] if d not in NEWS_SKIP]
        res = tavily.search(query=query, include_domains=domains,
                            time_range="day", max_results=5, search_depth="basic")
        for r in res.get("results", []):
            url = r.get("url")
            if url and url not in seen:
                seen.add(url)
                if baseline:
                    continue
                out.append({"source": "WEB", "level": "info", "status": "NEW PAGE",
                            "text": r.get("title") or url, "url": url, "topic": topic})
    return out


# ---------- monitor ----------

class Monitor:
    def __init__(self, interval: int = 60, news_interval: int = 900, state_file: Path | None = STATE_FILE):
        self.interval, self.news_interval = interval, news_interval
        self.state_file = state_file
        self.events: deque[dict] = deque(maxlen=200)
        self.next_id = 1
        self.current: dict | None = None
        self.seen_urls: set[str] = set()
        self.on_event: list = []  # callbacks(event): WhatsApp, Jarvis, etc.
        self._last_news = 0.0
        self._lock = threading.Lock()
        self._tick_lock = threading.Lock()  # one tick at a time: a slow, older snapshot must not overwrite a newer one
        self._load()

    def _load(self) -> None:
        if self.state_file and self.state_file.exists():
            try:
                saved = json.loads(self.state_file.read_text())
                self.current = saved.get("snapshot")
                self.seen_urls = set(saved.get("seen_urls", []))
                for e in saved.get("events", []):
                    self.events.append(e)
                self.next_id = max([e["id"] for e in self.events], default=0) + 1
            except (json.JSONDecodeError, KeyError):
                pass

    def _save(self) -> None:
        if not self.state_file:
            return
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(json.dumps({"snapshot": self.current, "events": list(self.events)[-50:],
                                               "seen_urls": sorted(self.seen_urls)[-500:]}, default=str))

    def _emit(self, changes: list[dict]) -> list[dict]:
        out = []
        for c in changes:
            e = {"id": self.next_id, "t": time.time(), **c}
            self.next_id += 1
            self.events.append(e)
            out.append(e)
            for cb in self.on_event:
                try:
                    cb(e)
                except Exception as exc:
                    print(f"[monitor] alert callback failed: {exc}")
        return out

    def tick(self, tavily=None) -> list[dict]:
        with self._tick_lock:
            return self._tick(tavily)

    def _tick(self, tavily=None) -> list[dict]:
        snap = snapshot()
        with self._lock:
            # keep the last good value of a feed that failed this time
            for key in ("airports", "alerts", "weather", "flights"):
                if key not in snap and self.current and key in self.current:
                    snap[key] = self.current[key]
            new = self._emit(diff(self.current, snap))
            self.current = snap
            if tavily and time.time() - self._last_news >= self.news_interval:
                self._last_news = time.time()
                try:
                    new += self._emit(news_check(tavily, self.seen_urls))
                except Exception as exc:
                    snap["errors"]["tavily"] = f"{type(exc).__name__}: {exc}"
            self._save()
        return new

    def state(self, since: int = 0) -> dict:
        with self._lock:
            return {"snapshot": self.current, "interval": self.interval,
                    "events": [e for e in self.events if e["id"] > since]}

    def run_forever(self, tavily=None, stop: threading.Event | None = None) -> None:
        stop = stop or threading.Event()
        while not stop.is_set():
            try:
                self.tick(tavily)
            except Exception as exc:
                print(f"[monitor] tick failed: {exc}")
            stop.wait(self.interval)

    def start(self, tavily=None) -> threading.Thread:
        t = threading.Thread(target=self.run_forever, args=(tavily,), daemon=True, name="miami-ready-monitor")
        t.start()
        return t


def tavily_if_configured():
    if not os.getenv("TAVILY_API_KEY"):
        return None
    from tavily import TavilyClient
    return TavilyClient()


def main() -> None:
    from dotenv import find_dotenv, load_dotenv

    parser = argparse.ArgumentParser(description="Miami Ready monitor: report only what changed.")
    parser.add_argument("--interval", type=int, default=60, help="Seconds between checks.")
    parser.add_argument("--once", action="store_true", help="Print one snapshot as JSON and exit.")
    args = parser.parse_args()
    load_dotenv(find_dotenv())
    if args.once:
        print(json.dumps(snapshot(), indent=2, ensure_ascii=False, default=str))
        return
    mon = Monitor(interval=args.interval)
    mon.on_event.append(lambda e: print(f"{time.strftime('%H:%M:%S')} [{e['source']}] {e['status']}: {e['text']}"))
    print(f"Watching MIA/FLL/PBI, NWS Miami-Dade and KMIA weather every {args.interval}s. Ctrl+C to stop.")
    mon.run_forever(tavily_if_configured())


if __name__ == "__main__":
    main()
