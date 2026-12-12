"""Field agents that think: Tavily searches each agent's official sources, Claude turns the results into a brief.

Every run (on start, every 20 min and whenever the storm is switched) the SHELTERS, POWER, ROADS, WEATHER and AID
agents each search their own official domains with Tavily. One Claude call reads all the results and writes, per
agent, what it found and, when something calls for action, a proposal for the crisis office, always citing a URL
from the results. Briefs land on the event bus (the 3D room and the office show them) and actionable ones go to the
approvals inbox.

    uv run python -m miami_ready.intel      # one run, prints the briefs
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from miami_ready.flights import MIAMI_TZ
from miami_ready.sources import TOPICS

MODEL = os.environ.get("MIAMI_READY_MODEL", "claude-sonnet-5-5")
EVERY_S = 20 * 60

# module → (topic in sources.TOPICS, search query)
WATCH = {
    "clima": ("storms", "Miami-Dade weather forecast thunderstorms flooding wind advisory"),
    "refugios": ("shelters", "Miami-Dade open emergency shelters cooling centers sandbags"),
    "energia": ("outages", "FPL power outages Miami-Dade restoration storm"),
    "vias": ("roads", "Miami-Dade road closures bridges causeways traffic incidents"),
    "ayudas": ("help", "Miami-Dade disaster assistance 311 FEMA Red Cross help"),
}

BRIEFS: dict[str, dict] = {}     # module → latest brief
STATUS = {"running": False, "last_run": None, "seconds": None, "error": None}
_lock = threading.Lock()
_kick = threading.Event()

PROMPT = """It is {now} in Miami. You coordinate the field agents of Miami Ready, a crisis room for Miami-Dade
and Miami International Airport (MIA).

Current situation:
{situation}

Below are fresh search results from each agent's official sources. For EACH agent, write one brief:
- "finding": one or two plain sentences on what the official sources say right now that matters for people in
  Miami-Dade or travelers at MIA. Be concrete (places, times, numbers) and never invent anything that is not in the
  results. If nothing current or relevant was found, say so plainly ("No current notices on fpl.com").
- "actionable": true only if the finding calls for an action by the crisis room now.
- "action": if actionable, a short imperative proposal (max 12 words) a human can approve, e.g.
  "Share the list of 4 open shelters with the WhatsApp alert". Otherwise "".
- "source_url": the single result URL that best supports the finding (must be one of the URLs given), or "".

If the situation is marked SIMULATED, you may connect the findings to the simulated storm, but the findings
themselves must only state what the sources say.

Answer with JSON only: {{"briefs": [{{"module": "...", "finding": "...", "actionable": false, "action": "",
"source_url": ""}}]}}

Search results:
{results}"""


def _now() -> datetime:
    return datetime.now(MIAMI_TZ)


def _situation(snap: dict | None) -> str:
    if not snap:
        return "No live snapshot yet."
    mia = (snap.get("airports") or {}).get("MIA") or {}
    detail = "; ".join(d.get("text", "") for d in mia.get("details") or [])
    lines = [f"MIA airport: {mia.get('status', 'unknown')} {detail}".strip()]
    for a in (snap.get("alerts") or [])[:4]:
        lines.append(f"NWS alert: {a.get('event')}: {(a.get('headline') or '')[:160]}")
    w = snap.get("weather") or {}
    if w:
        lines.append(f"KMIA weather: {w.get('conditions', '')}, {w.get('temp_f', '?')}°F, wind {w.get('wind_mph', '?')} mph")
    if snap.get("simulated"):
        lines.append("SIMULATED: a demo thunderstorm is active over MIA (ground stop). Treat it as a drill.")
    return "\n".join(lines)


def _search(tavily, module: str) -> dict:
    topic, query = WATCH[module]
    try:
        r = tavily.search(query=query, include_domains=TOPICS[topic]["domains"], time_range="week", max_results=4)
        res = [{"title": x.get("title", ""), "url": x.get("url", ""), "content": (x.get("content") or "")[:700]}
               for x in r.get("results", [])]
    except Exception as e:  # one failed search must not sink the others
        res, err = [], str(e)[:120]
        return {"module": module, "domains": TOPICS[topic]["domains"], "results": res, "error": err}
    return {"module": module, "domains": TOPICS[topic]["domains"], "results": res}


def _parse(text: str) -> list[dict]:
    text = text.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1].rsplit("```", 1)[0]
    start, end = text.find("{"), text.rfind("}")
    return json.loads(text[start:end + 1]).get("briefs", [])


def run_once(snap: dict | None, tavily=None, client=None) -> dict[str, dict]:
    """One round: Tavily per agent in parallel, one Claude call for all. Returns the new briefs."""
    from anthropic import Anthropic
    from tavily import TavilyClient

    tavily = tavily or TavilyClient()
    client = client or Anthropic()
    with ThreadPoolExecutor(max_workers=len(WATCH)) as ex:
        searches = list(ex.map(lambda m: _search(tavily, m), WATCH))
    urls = {s["module"]: {r["url"] for r in s["results"]} for s in searches}
    msg = client.messages.create(
        model=MODEL, max_tokens=2000,
        messages=[{"role": "user", "content": PROMPT.format(
            now=_now().strftime("%Y-%m-%d %H:%M"), situation=_situation(snap),
            results=json.dumps(searches, ensure_ascii=False))}])
    text = "".join(b.text for b in msg.content if getattr(b, "type", "") == "text")
    out: dict[str, dict] = {}
    for b in _parse(text):
        m = b.get("module")
        if m not in WATCH:
            continue
        src = b.get("source_url") or ""
        if src not in urls.get(m, set()):  # only URLs Tavily actually returned
            src = ""
        finding = str(b.get("finding") or "").strip()
        action = str(b.get("action") or "").strip() if b.get("actionable") and src else ""
        out[m] = {"module": m, "finding": finding, "action": action, "source_url": src,
                  "domains": TOPICS[WATCH[m][0]]["domains"], "at": _now().strftime("%H:%M"),
                  "key": hashlib.sha1((m + finding + action).encode()).hexdigest()[:10]}
    return out


def refresh(get_snap) -> None:
    """Run once and publish what changed. Safe to call from any thread; overlapping calls are skipped."""
    from miami_ready import crisis

    with _lock:
        if STATUS["running"]:
            return
        STATUS["running"] = True
    t0 = time.time()
    try:
        new = run_once(get_snap())
        for m, b in new.items():
            old = BRIEFS.get(m)
            BRIEFS[m] = b
            if not old or old["key"] != b["key"]:
                crisis.publish(m, f"{m}.brief", {"title": b["finding"], "url": b["source_url"] or None},
                               source="Tavily + Claude")
        STATUS.update(error=None)
    except Exception as e:
        STATUS.update(error=f"{type(e).__name__}: {str(e)[:160]}")
        print(f"[intel] {STATUS['error']}")
    finally:
        STATUS.update(running=False, last_run=_now().isoformat(timespec="seconds"), seconds=round(time.time() - t0, 1))


def kick() -> None:
    """Ask the background loop to run now (e.g. the storm was switched)."""
    _kick.set()


def start(get_snap) -> threading.Thread | None:
    """Background loop. Needs both API keys; without them the agents keep their rule-based proposals."""
    if not (os.environ.get("ANTHROPIC_API_KEY") and os.environ.get("TAVILY_API_KEY")):
        print("[intel] off: needs ANTHROPIC_API_KEY and TAVILY_API_KEY")
        return None

    def loop():
        time.sleep(5)  # let the monitor take its first snapshot
        while True:
            refresh(get_snap)
            _kick.wait(EVERY_S)
            _kick.clear()

    th = threading.Thread(target=loop, daemon=True, name="intel")
    th.start()
    return th


def state() -> dict:
    return {**STATUS, "briefs": list(BRIEFS.values())}


if __name__ == "__main__":
    from dotenv import load_dotenv

    load_dotenv()
    for b in run_once(None).values():
        print(f"\n[{b['module']}] {b['finding']}\n  action: {b['action'] or '—'}\n  source: {b['source_url'] or '—'}")
