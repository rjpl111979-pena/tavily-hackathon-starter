"""Crisis office and 3D scene data for Miami Ready (adapted from the team's SkyAI OCC).

Thirteen agents and a chief (Jarvis) watch the monitor's snapshot. When something needs action they
PROPOSE it (a passenger notice, a WhatsApp alert to residents, a ramp safety call...) and a person approves
it in the office inbox; nothing goes out on its own. Approving records the action on the event bus, which
the 3D scene and the office show. ROLANDO keeps everyone up to date on WhatsApp: when something new happens he
drafts a situation update, and once it is approved he sends it (and every approved ALERTS message) through
miami_ready/whatsapp.py. Without WhatsApp credentials those sends are dry runs, and the office says so.

    scene(snapshot)            → GET /api/scene/mia      (SceneData contract of sim/components/escena/types.ts)
    bus_events(limit)          → GET /api/scene/events
    office(snapshot)           → GET /api/oficina/state  (OfiState contract of sim/components/oficina/types.ts)
    confirm(module, id)        → POST /api/oficina/inbox/confirm
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections import deque
from datetime import datetime, timedelta
from functools import lru_cache
from pathlib import Path

from miami_ready import es, storm, whatsapp
from miami_ready.flights import MIAMI_TZ

AIRPORT_FILE = Path(__file__).resolve().parent / "data" / "airport_MIA.json"

AGENTS = [
    ("occ", "JARVIS · CRISIS CHIEF", "Coordinates the room and talks to the person on duty", "Everything; brings decisions to you"),
    ("faa", "FAA · TOWER", "Airport status from the FAA", "Ground stops, ground delay programs, closures at MIA, FLL, PBI"),
    ("clima", "WEATHER", "National Weather Service for Miami-Dade", "Warnings, watches, heat, wind and rain at KMIA"),
    ("vuelos", "FLIGHTS", "Departures and arrivals at MIA", "Cancellations and delays over an hour (airport flight display)"),
    ("refugios", "SHELTERS", "Shelters and cooling centers", "Miami-Dade emergency pages via Tavily"),
    ("energia", "POWER", "Power outages", "FPL outage and restoration pages via Tavily"),
    ("vias", "ROADS", "Roads, bridges and causeways", "FDOT and FL511 closures via Tavily"),
    ("alertas", "ALERTS", "Alerts to residents and travelers", "Drafts WhatsApp/SMS alerts; you approve before they go out"),
    ("ayudas", "AID", "Where to get help", "FEMA, SBA disaster loans, Red Cross, 311"),
    ("rampa", "RAMP", "Ramp safety at MIA", "Lightning holds, fueling stops, aircraft tie-down"),
    ("carga", "CARGO", "Cargo ramp", "Perishable and time-critical cargo held by the stop"),
    ("web", "NOTICES", "Passenger notices", "Drafts the notice shown on the airport screens; you approve it"),
    ("pasajeros", "PASSENGERS", "Arrivals and info desk", "What passengers should do: rebooking, ground transport, hotels"),
    ("voz", "VOICE · CUSTOMER DESK", "Answers travelers and residents by voice, in Spanish and English (ElevenLabs)",
     "Live calls on the /voz page: airport, flights, weather, shelters, outages"),
    ("rolando", "ROLANDO · WHATSAPP", "Keeps the whole team up to date on WhatsApp",
     "Everything in the room: FAA, weather, flights and approved actions; you OK each message before it goes out"),
]
HREF = {"voz": "/voz"}  # agents with their own page; the rest open the dashboard
LABEL = {m: label for m, label, _, _ in AGENTS}

_lock = threading.Lock()
BUS: deque[dict] = deque(maxlen=300)      # {id, ts, t, topic, module, source, payload}
APPROVED: dict[str, dict] = {}            # inbox id → what was approved
NOTICES: list[dict] = []                  # published passenger notices (shown on the scene's public screen)
SENT: list[dict] = []                     # WhatsApp messages ROLANDO sent (or dry-ran)
_seq = [0]
_rolando_seen = [0]                       # last bus seq already covered by a WhatsApp update

SOURCE_TOPIC = {"FAA": ("faa", "faa.status"), "NWS": ("clima", "clima.alert"), "DEMO": ("faa", "faa.demo")}


def _now() -> datetime:
    return datetime.now(MIAMI_TZ)


def publish(module: str, topic: str, payload: dict, source: str = "miami-ready") -> dict:
    with _lock:
        _seq[0] += 1
        ev = {"id": f"mr-{_seq[0]}", "seq": _seq[0], "ts": _now().isoformat(timespec="seconds"), "t": time.time(),
              "topic": topic, "module": module, "source": source, "payload": payload}
        BUS.append(ev)
    return ev


def on_monitor_event(e: dict) -> None:
    """Monitor change → bus event, so agents in the scene and office react."""
    if e.get("source") == "MIA":
        module, topic = "vuelos", "flight." + e.get("status", "update").lower()
    elif e.get("source") == "WEB":
        module = {"airport": "faa", "storms": "clima"}.get(e.get("topic", ""), "clima")
        topic = module + ".page"
    else:
        module, topic = SOURCE_TOPIC.get(e.get("source"), ("faa", "faa.update"))
    publish(module, topic, {"title": e.get("text", ""), "title_es": e.get("text_es"),
                            "flight_no": (e.get("flight") or "").replace(" ", "") or None,
                            "level": e.get("level"), "url": e.get("url")}, source=e.get("source", ""))


def bus_events(limit: int = 15) -> list[dict]:
    with _lock:
        return [{k: v for k, v in ev.items() if k not in ("t", "seq")} for ev in list(BUS)[-limit:]][::-1]


# ---------- proposals (inbox) ----------

def proposals(snap: dict | None) -> list[dict]:
    """What the agents propose right now, from the snapshot. Stable ids so an approval sticks."""
    if not snap:
        return []
    out: list[dict] = []
    tag = "SIMULATED · " if snap.get("simulated") else ""
    tag_es = "SIMULADO · " if snap.get("simulated") else ""
    st = snap.get("storm") or {}
    mia = (snap.get("airports") or {}).get("MIA") or {}
    status = mia.get("status", "ON TIME")
    deps = ((snap.get("flights") or {}).get("departures") or {}).get("summary") or {}
    arrs = ((snap.get("flights") or {}).get("arrivals") or {}).get("summary") or {}
    key = f"{status}-{st.get('from', '')}"

    def add(module, pid, title, detail, by, title_es=None, detail_es=None):
        out.append({"module": module, "label": LABEL[module], "id": pid, "option_id": None, "title": tag + title,
                    "detail": detail, "by": by, "at": _now().strftime("%H:%M"), "action": "approve", "href": "/",
                    "flight_no": None, "title_es": tag_es + title_es if title_es else None, "detail_es": detail_es})

    if status in ("GROUND STOP", "GROUND DELAY", "DELAYED"):
        until = f" until {st['to']}" if st.get("to") else ""
        add("web", f"notice-{key}", f"Publish on airport screens: MIA {status.lower()}{until}",
            f"“{'Thunderstorms' if st else 'FAA'}: flights at MIA are {status.lower()}{until}. Check your flight status "
            "before coming to the airport. Rebooking is free at your airline's counter or app.”", "NOTICES · from FAA status",
            f"Publicar en pantallas del aeropuerto: MIA {es.STATUS.get(status, status.lower())}"
            + (f" hasta {st['to']}" if st.get("to") else ""))
        add("alertas", f"wa-{key}", "Send WhatsApp alert to MIA travelers who subscribed",
            f"{deps.get('delayed', 0)} departures and {arrs.get('delayed', 0)} arrivals delayed, "
            f"{deps.get('cancelled', 0) + arrs.get('cancelled', 0)} cancelled in the next 3 h. Link to official status.",
            "ALERTS · from FAA + flights", "Enviar alerta de WhatsApp a viajeros de MIA suscritos",
            f"MIA: {es.STATUS.get(status, status.lower())}" + (f" hasta {st['to']}" if st.get("to") else "") + ". "
            f"{deps.get('delayed', 0)} salidas y {arrs.get('delayed', 0)} llegadas demoradas, "
            f"{deps.get('cancelled', 0) + arrs.get('cancelled', 0)} canceladas en las próximas 3 h. "
            "Revisa el estado de tu vuelo con tu aerolínea antes de ir al aeropuerto.")
    if status == "GROUND STOP" or st:
        add("rampa", f"ramp-{key}", "Lightning hold on the ramp: stop fueling and baggage loading",
            "Lightning within 5 miles of MIA: ground crews inside, fueling paused, aircraft at gates chocked.", "RAMP · from NWS + FAA",
            "Alerta de rayos en plataforma: suspender combustible y carga de equipaje")
        add("carga", f"cargo-{key}", "Move perishable cargo to cold storage until the stop lifts",
            "Cargo for flights held by the ground stop: perishables to cold rooms, re-plan on the next departures.", "CARGO · from flights",
            "Mover la carga perecedera a cámaras frías hasta que se levante la parada")
        add("pasajeros", f"pax-{key}", "Open the rebooking desk and hotel list at arrivals",
            "Passengers with cancelled connections: rebooking desk, hotel vouchers list, ground transport info.", "PASSENGERS · from flights",
            "Abrir el mostrador de reprogramación y la lista de hoteles en llegadas")
    for a in snap.get("alerts") or []:
        if (a.get("severity") or "").lower() in ("severe", "extreme"):
            add("alertas", f"nws-{a.get('url') or a.get('headline')}", f"Send WhatsApp alert: {a.get('event')}",
                (a.get("headline") or "")[:220], "WEATHER · from NWS",
                f"Enviar alerta de WhatsApp: {es.event(a.get('event'))}",
                (a.get("headline_es") or f"{es.event(a.get('event'))} para Miami-Dade. Sigue las indicaciones oficiales del NWS.")[:220])
            add("refugios", f"shelter-{a.get('url') or a.get('headline')}", "Check open shelters and share the list",
                "Search Miami-Dade emergency pages for open shelters and cooling centers; attach to the alert.", "SHELTERS · via Tavily",
                "Revisar refugios abiertos y compartir la lista")
    worst = [f for f in ((snap.get("flights") or {}).get("departures") or {}).get("summary", {}).get("worst", [])
             if f.get("state") == "CANCELLED" or f.get("delay_min", 0) >= 120][:2]
    for f in worst:
        word = "cancelled" if f["state"] == "CANCELLED" else f"{f['delay_min'] // 60}h{f['delay_min'] % 60:02d} late"
        word_es = "cancelado" if f["state"] == "CANCELLED" else f"{f['delay_min'] // 60}h{f['delay_min'] % 60:02d} de retraso"
        add("vuelos", f"pax-{f['flight']}-{f['scheduled']}", f"Notify passengers of {f['flight']} to {f['city'].title()} ({word})",
            f"Gate {f.get('gate') or '—'} · rebooking options and meal vouchers per the airline's policy.", "FLIGHTS · from airport display",
            f"Avisar a los pasajeros del {f['flight']} a {f['city'].title()} ({word_es})")
    from miami_ready import intel  # agents that searched their official sources (Tavily) and reasoned (Claude)
    for b in list(intel.BRIEFS.values()):
        if b.get("action"):
            dom = b["source_url"].split("/")[2] if b.get("source_url") else ""
            add(b["module"], f"intel-{b['module']}-{b['key']}", b["action"], f"{b['finding']} Source: {dom}.",
                f"{LABEL[b['module']]} · via Tavily + Claude")
            out[-1]["href"] = b["source_url"]
    news = _rolando_news()
    if news:
        n = len(whatsapp.recipients())
        add("rolando", f"wa-update-{news[-1]['seq']}", f"Send WhatsApp update to {_audience()}",
            rolando_message(snap, news), "ROLANDO · from everything in the room",
            f"Enviar actualización por WhatsApp a {n} contacto{'s' if n != 1 else ''}" if n
            else "Enviar actualización por WhatsApp al equipo (aún sin números)")
    return [p for p in out if p["id"] not in APPROVED]


# ---------- ROLANDO: WhatsApp updates ----------

LABEL_ES = {"occ": "JEFE", "faa": "FAA", "clima": "CLIMA", "vuelos": "VUELOS", "refugios": "REFUGIOS", "energia": "ENERGÍA",
            "vias": "VÍAS", "alertas": "ALERTAS", "ayudas": "AYUDAS", "rampa": "RAMPA", "carga": "CARGA", "web": "AVISOS",
            "pasajeros": "PASAJEROS", "voz": "VOZ", "rolando": "ROLANDO"}
_ES_CACHE: dict[str, str] = {}   # bus event id → Spanish translation by Claude (free text with no Spanish version)
_es_pending: set[str] = set()


def _translate_es(eid: str, text: str) -> None:
    try:
        from anthropic import Anthropic
        from miami_ready.agent import DEFAULT_MODEL
        r = Anthropic().messages.create(
            model=DEFAULT_MODEL, max_tokens=2000,
            system="Translate the user's text into Spanish for a WhatsApp update from an emergency office in Miami. "
                   "Return only the translation, one line. Keep flight numbers, gates, times, URLs and agency names "
                   "(FAA, NWS, FPL...) as they are; write SIMULATED as SIMULADO.",
            messages=[{"role": "user", "content": text}])
        out = " ".join(b.text for b in r.content if b.type == "text").strip()
        if out:
            _ES_CACHE[eid] = out
    except Exception:
        pass  # keep the original text
    finally:
        _es_pending.discard(eid)


def _text(e: dict, en: bool) -> str:
    """An event's text in the message language. Spanish: its own title_es, else Claude's translation (made in the
    background the first time, if ANTHROPIC_API_KEY is set), else the original."""
    p = e.get("payload") or {}
    title = str(p.get("title") or e["topic"])
    if en:
        return title
    if p.get("title_es"):
        return str(p["title_es"])
    if e["id"] in _ES_CACHE:
        return _ES_CACHE[e["id"]]
    if os.getenv("ANTHROPIC_API_KEY") and e["id"] not in _es_pending:
        _es_pending.add(e["id"])
        threading.Thread(target=_translate_es, args=(e["id"], title), daemon=True).start()
    return title


def _audience() -> str:
    n = len(whatsapp.recipients())
    return f"{n} contact{'s' if n != 1 else ''}" if n else "the team (no numbers set yet)"


def _rolando_news() -> list[dict]:
    """Bus events since the last WhatsApp update, minus ROLANDO's own, alerts he already sent, and the VOICE desk's
    calls (what a caller asks is theirs, not news for the team's WhatsApp)."""
    with _lock:
        return [e for e in BUS if e["seq"] > _rolando_seen[0] and e["module"] not in ("rolando", "voz")
                and e["topic"] != "alertas.approved"]


def rolando_message(snap: dict | None, news: list[dict]) -> str:
    """Situation update for WhatsApp: airport, flights, weather, then what changed. Spanish unless ROLANDO_LANG=en."""
    en = os.getenv("ROLANDO_LANG", "es").lower().startswith("en")
    snap = snap or {}
    mia = (snap.get("airports") or {}).get("MIA") or {}
    status = mia.get("status", "ON TIME")
    st = snap.get("storm") or {}
    alerts = snap.get("alerts") or []
    severe = [a for a in alerts if (a.get("severity") or "").lower() in ("severe", "extreme")]
    fl = snap.get("flights") or {}
    deps = (fl.get("departures") or {}).get("summary") or {}
    arrs = (fl.get("arrivals") or {}).get("summary") or {}
    light = "🔴" if status == "GROUND STOP" or severe else "🟡" if status != "ON TIME" or alerts else "🟢"
    sim = (" (SIMULATED)" if en else " (SIMULADO)") if snap.get("simulated") else ""
    until = (f" until {st['to']}" if en else f" hasta {st['to']}") if st.get("to") and status != "ON TIME" else ""
    lines = [f"{light} *Miami Ready · {'Update' if en else 'Actualización'} {_now().strftime('%H:%M')}*{sim}",
             f"✈️ MIA: {status.lower() if en else es.STATUS.get(status, status.lower())}{until} (FAA)"]
    if fl:
        cancelled = deps.get("cancelled", 0) + arrs.get("cancelled", 0)
        lines.append(f"🛫 Next 3 h: {deps.get('delayed', 0)} departures and {arrs.get('delayed', 0)} arrivals delayed, "
                     f"{cancelled} cancelled" if en else
                     f"🛫 Próximas 3 h: {deps.get('delayed', 0)} salidas y {arrs.get('delayed', 0)} llegadas demoradas, "
                     f"{cancelled} canceladas")
    if alerts:
        names = ", ".join(dict.fromkeys((a.get("event", "") if en else es.event(a.get("event")))
                                        for a in alerts if a.get("event")))[:160]
        lines.append(f"🌩️ {'NWS alerts' if en else 'Alertas NWS'}: {names}")
    lines.append("")
    lines.append("*What changed:*" if en else "*Novedades:*")
    # FAA, weather and approved actions first; flight-by-flight changes fill the rest and are counted.
    main = [e for e in news if e["module"] != "vuelos"][-5:]
    flights = [e for e in news if e["module"] == "vuelos"]
    shown = main + flights[-max(0, 6 - len(main)):] if len(main) < 6 else main
    for e in shown:
        who = LABEL.get(e["module"], e["module"]).split(" · ")[0] if en else LABEL_ES.get(e["module"], e["module"].upper())
        lines.append(f"• {who}: {_text(e, en)[:160]}")
    more = len(flights) - sum(1 for e in shown if e["module"] == "vuelos")
    if more > 0:
        lines.append(f"• +{more} more flight changes" if en else f"• +{more} cambios más de vuelos")
    lines.append("")
    lines.append("Sources: FAA, NWS, MIA flight display. — Rolando, Miami Ready crisis office" if en else
                 "Fuentes: FAA, NWS, pantallas de MIA. — Rolando, sala de crisis Miami Ready")
    return "\n".join(lines)


def whatsapp_incoming(body: dict) -> dict:
    """A message someone sent back to Rolando's WhatsApp (LoroAPI webhook). Shown in the office, not re-broadcast."""
    msg = whatsapp.parse_incoming(body)
    sender = "".join(ch for ch in str(msg.get("from") or "") if ch.isdigit()) or "unknown"
    text = (msg.get("text") or "").strip() or f"[{msg.get('messageType') or 'media'}]"
    publish("rolando", "rolando.reply", {"title": f"WhatsApp from +{sender}: {text[:140]}"}, source="whatsapp")
    return {"ok": True}


def _rolando_send(text: str, title: str) -> dict:
    res = whatsapp.send(text)
    SENT.append({"id": f"wa-{len(SENT) + 1}", "title": title + ("" if not res["dry_run"] else " (dry run)"),
                 "at": _now().strftime("%H:%M"), "severity": "info" if res["sent"] else "warning"})
    publish("rolando", "rolando.whatsapp", {"title": f"WhatsApp: {title}. {res['note']}"})
    return res


def confirm(module: str, pid: str, snap: dict | None) -> dict:
    item = next((p for p in proposals(snap) if p["id"] == pid and p["module"] == module), None)
    if not item:
        raise KeyError("That proposal is no longer pending.")
    APPROVED[pid] = {**item, "approved_at": _now().isoformat(timespec="seconds")}
    if module == "web":
        notice = {"id": pid, "title": item["title"].replace("Publish on airport screens: ", ""), "at": _now().strftime("%H:%M"),
                  "severity": "warning"}
        NOTICES.append(notice)
        publish("web", "web.notice_published", {"title": notice["title"], "title_es": notice["title"]})
    elif module == "rolando":
        _rolando_seen[0] = int(pid.rsplit("-", 1)[1])
        res = _rolando_send(item["detail"], "situation update")
        return {"ok": True, "module": module, "id": pid, "whatsapp": res, "texto": f"Rolando: {res['note']}"}
    else:
        publish(module, f"{module}.approved", {"title": f"Approved: {item['title']}",
                                               "title_es": f"Aprobado: {item['title_es']}" if item.get("title_es") else None})
    if module == "alertas":  # an approved alert goes out on WhatsApp through ROLANDO, in his language
        en = os.getenv("ROLANDO_LANG", "es").lower().startswith("en")
        if en or not item.get("title_es"):
            title = item["title"].replace("Send WhatsApp alert to MIA travelers who subscribed", "MIA travel alert") \
                                 .replace("Send WhatsApp alert: ", "")
            detail = item["detail"]
        else:
            title = item["title_es"].replace("Enviar alerta de WhatsApp a viajeros de MIA suscritos", "Alerta para viajeros de MIA") \
                                    .replace("Enviar alerta de WhatsApp: ", "")
            detail = item.get("detail_es") or item["detail"]
        res = _rolando_send(f"⚠️ *Miami Ready · {title}*\n{detail}", title)
        return {"ok": True, "module": module, "id": pid, "whatsapp": res, "texto": f"Approved. Rolando: {res['note']}"}
    return {"ok": True, "module": module, "id": pid,
            "texto": "Approved and recorded. Real sending to the airport screens is not connected in this demo."}


# ---------- office state ----------

def office(snap: dict | None) -> dict:
    inbox = proposals(snap)
    now = time.time()
    with _lock:
        evs = list(BUS)
    agents = []
    for module, label, role, watches in AGENTS:
        mine = [e for e in evs if e["module"] == module][-5:][::-1]
        pending = sum(1 for i in inbox if i["module"] == module) if module != "occ" else len(inbox)
        working = bool(mine) and now - mine[0]["t"] < 90
        agent = {"module": module, "label": label, "role": role, "watches": watches, "href": HREF.get(module, "/"),
                 "status": "aprobacion" if pending else ("trabajando" if working else "vigilando"), "pending": pending,
                 "events": [_ofi_event(e) for e in mine], "last_event_age_s": round(now - mine[0]["t"]) if mine else None,
                 "loaded": True, "error": None}
        if module == "web" and NOTICES:
            agent.update(live=NOTICES[-3:][::-1], live_count=len(NOTICES), live_label="on airport screens")
        if module == "rolando":
            agent.update(live=SENT[-3:][::-1], live_count=len(SENT), live_label="sent on WhatsApp")
        agents.append(agent)
    return {"now": _now().isoformat(timespec="seconds"), "demo": bool(snap and snap.get("simulated")), "agents": agents,
            "inbox": inbox, "events": [_ofi_event(e) for e in evs[-25:][::-1]],
            "counts": {"agents": len(agents) - 1, "pending": len(inbox),
                       "working": sum(1 for a in agents if a["status"] == "trabajando")},
            "synthetic": bool(snap and snap.get("simulated"))}


def _ofi_event(e: dict) -> dict:
    p = e.get("payload") or {}
    return {"id": e["id"], "ts": e["ts"], "topic": e["topic"], "module": e["module"],
            "text": str(p.get("title") or p.get("summary") or e["topic"])[:160], "flight_no": p.get("flight_no")}


# ---------- 3D scene ----------

@lru_cache(maxsize=1)
def _airport(mtime: float) -> dict:
    return json.loads(AIRPORT_FILE.read_text(encoding="utf-8"))


def airport() -> dict:
    return _airport(AIRPORT_FILE.stat().st_mtime)


LONG_HAUL = ("LONDON", "MADRID", "PARIS", "FRANKFURT", "MILAN", "ROME", "BARCELONA", "LISBON", "AMSTERDAM", "ZURICH",
             "DOHA", "ISTANBUL", "SAO PAULO", "RIO DE JANEIRO", "BUENOS AIRES", "SANTIAGO", "LIMA", "MUNICH", "DUBLIN",
             "MANCHESTER", "TEL AVIV", "DUBAI", "BRUSSELS", "VIENNA", "COPENHAGEN", "ZRH", "LHR")


def _type_for(f: dict) -> str:
    city = f.get("city", "").upper()
    if any(c in city for c in LONG_HAUL):
        return "B789"
    if f["flight"].startswith(("MQ", "OO", "YX", "9E")):
        return "E190"
    return "A321" if f["flight"].startswith(("AA", "B6", "NK", "F9")) else "B738"


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M")


def _scene_flight(f: dict) -> dict:
    sched = datetime.fromisoformat(f["scheduled"])
    est = sched + timedelta(minutes=f.get("delay_min") or 0)
    arr = f["kind"] == "arrival"
    status = {"CANCELLED": "cancelled", "DELAYED": "delayed", "DEPARTED": "departed", "ARRIVED": "landed"}.get(f["state"], "scheduled")
    city = f["city"].title()
    return {
        "flight_id": f"{f['flight']}-{f['scheduled']}", "flight_no": f["flight"].replace(" ", ""),
        "direction": "ARR" if arr else "DEP", "origin": city if arr else "MIA", "dest": "MIA" if arr else city,
        "sched_dep": None if arr else _iso(sched), "est_dep": None if arr else _iso(est),
        "sched_arr": _iso(sched) if arr else None, "est_arr": _iso(est) if arr else None,
        "status": status, "gate": f.get("gate") or None, "delay_min": f.get("delay_min") or 0,
        "delay_cause": "Thunderstorm ground stop (simulated)" if f.get("simulated") else None,
        "rotation_id": None, "aircraft_type": _type_for(f), "aircraft_model": None, "registration": None,
        "taxi_in_min": 8, "taxi_out_min": 14, "turnaround_min": 55, "diverted_to": None, "seats": None,
        "synthetic": bool(f.get("simulated")),
    }


def scene(snap: dict | None, max_flights: int = 170) -> dict:
    ap = airport()
    now = _now()
    naive = now.replace(tzinfo=None)
    flights = []
    if snap and snap.get("flights"):
        for kind in ("arrivals", "departures"):
            for f in snap["flights"][kind]["flights"]:
                sched = datetime.fromisoformat(f["scheduled"])
                if naive - timedelta(hours=1, minutes=30) <= sched <= naive + timedelta(hours=3):
                    flights.append(f)
    flights.sort(key=lambda f: abs((datetime.fromisoformat(f["scheduled"]) - naive).total_seconds()))
    flights = [_scene_flight(f) for f in flights[:max_flights]]
    w = (snap or {}).get("weather") or {}
    st = storm.status()
    wind_dir = w.get("wind_dir_deg")
    # MIA flies east most of the time (trade winds); west flow when the wind has a westerly component.
    west = isinstance(wind_dir, (int, float)) and 180 <= wind_dir <= 340 and (w.get("wind_mph") or 0) >= 6
    weather = {
        "raw": f"KMIA {w.get('conditions', '')} {w.get('temp_f', '')}F wind {w.get('wind_mph', '?')} mph".strip(),
        "wind_dir_deg": wind_dir, "wind_kt": round((w.get("wind_mph") or 0) / 1.151) if w.get("wind_mph") is not None else None,
        "flight_category": "IFR" if st.get("on") else "VFR", "visibility": None,
        "temp_c": round((w["temp_f"] - 32) * 5 / 9) if w.get("temp_f") is not None else None,
        "synthetic": bool(w.get("simulated")), "source": "NWS KMIA observation",
    } if w else None
    beats = [{"id": f"notice-{n['id']}", "at": n["at"], "topic": "web.notice_published", "module": "web",
              "text": f"Notice on airport screens: {n['title']}", "board": n["title"]} for n in NOTICES]
    return {
        "airport": ap, "now": now.isoformat(timespec="seconds"), "clock_start": now.strftime("%H:%M"),
        "day": now.strftime("%Y-%m-%d"), "demo": bool(st.get("on")),
        "storm": {"from": st["from"], "to": st["to"], "label": st["label"]} if st.get("on") else None,
        "weather": weather,
        "runway_in_use": {"ident": "25" if west else "07",
                          "reason": f"{'west' if west else 'east'} flow on 08R/26L (main runway of the simulation)"},
        "flights_source": "Miami International Airport flight display (WebFIDS), live",
        "synthetic": bool(st.get("on")), "flights": flights, "events": [], "beats": beats,
        "attribution": ap.get("attribution", []) + ["Flights: MIA WebFIDS (live)", "Weather: NWS KMIA"],
        "fillers": [],
    }
