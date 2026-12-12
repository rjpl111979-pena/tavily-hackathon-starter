"""Miami Ready as an MCP server, so any agent (Claude Code, Claude Desktop, Cursor, LangChain,
another Claude app...) can use the same official Miami-Dade sources.

    uv run python -m miami_ready.mcp_server                      # stdio (local agents)
    uv run python -m miami_ready.mcp_server --http               # http://127.0.0.1:8788/mcp
    uv run python -m miami_ready.mcp_server --http --host 0.0.0.0 --port 8788

Over HTTP, set MIAMI_READY_MCP_TOKEN in .env to require `Authorization: Bearer <token>`.
Always set it before binding to anything other than 127.0.0.1.

Tools that need no API key: airport_status, weather_alerts, mia_weather, mia_flights, situation.
Tools that need TAVILY_API_KEY: search_official, read_page.
Tool that needs ANTHROPIC_API_KEY + TAVILY_API_KEY: ask_miami_ready (the full cited agent).

Tools that share state with the running Miami Ready server (miami_ready/server.py), so an agent
sees exactly what the dashboard, the 3D scene and the crisis office show:
changes_since, crisis_office, crisis_events, mia_scene, storm_simulation, approve_proposal.
They call MIAMI_READY_URL (default http://127.0.0.1:8787). `situation` also prefers the server,
and falls back to reading the feeds directly if it is not running.

approve_proposal is off unless MIAMI_READY_MCP_ALLOW_APPROVE=1: approvals are the human check
of the crisis office, so an agent may only approve where a person turned that on. Approving a
"rolando" or "alertas" proposal sends a real WhatsApp message (miami_ready/whatsapp.py).
"""

from __future__ import annotations

import argparse
import hmac
import json
import os
import urllib.error
import urllib.request
from typing import Literal

import anyio
from dotenv import find_dotenv, load_dotenv
from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations

from miami_ready import flights as fids
from miami_ready import live, monitor
from miami_ready.sources import AIRPORTS, NWS_ZONE, TOPICS

load_dotenv(find_dotenv())

Topic = Literal["storms", "county", "shelters", "outages", "roads", "airport", "help"]
READ_ONLY = ToolAnnotations(readOnlyHint=True, openWorldHint=True)
CONTROL = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)
# Approving can send a real WhatsApp message (ROLANDO, ALERTS): it reaches the outside world and cannot be undone,
# so clients that honor these hints ask the person before calling it.
SENDS = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=True)

mcp = MCPServer(
    name="miami-ready",
    title="Miami Ready",
    description="Official, cited emergency information for Miami-Dade and Miami International Airport.",
    version="0.3.0",
    instructions=(
        "Miami Ready gives live, official information for Miami-Dade County: FAA airport status "
        "(MIA, FLL, PBI), MIA departures and arrivals, National Weather Service alerts, current "
        "weather at MIA, and Tavily search restricted to official domains (NHC, NWS, Miami-Dade, "
        "FPL, FDOT, FEMA, TSA...). Prefer the live tools for 'what is happening now', then "
        "search_official + read_page for 'what should I do'. Always cite the 'source' URL each "
        "result carries. If a result has simulated=true, tell the user it is demo data. "
        "ask_miami_ready runs the whole agent and returns a finished, cited answer in the "
        "language of the question (English, Spanish or Haitian Creole). The crisis office "
        "(crisis_office, crisis_events) shows twelve agents watching the feeds and the actions "
        "they propose; proposals wait for a person to approve them. storm_simulation turns a "
        "clearly SIMULATED thunderstorm on or off for demos. To follow what changes, call "
        "changes_since with the last event id you saw. If there is danger to life, tell people "
        "to call 911."
    ),
)


async def _thread(fn, *args, **kwargs):
    """The feeds and SDKs are blocking; keep them off the event loop."""
    return await anyio.to_thread.run_sync(lambda: fn(*args, **kwargs))


def _server_url() -> str:
    return os.getenv("MIAMI_READY_URL", "http://127.0.0.1:8787").rstrip("/")


def _api_sync(path: str, body: dict | None = None, timeout: float = 30):
    req = urllib.request.Request(
        _server_url() + path,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "miami-ready-mcp"},
        method="GET" if body is None else "POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read())
        except Exception:
            detail = {}
        raise ToolError(detail.get("detail") or detail.get("texto") or f"Miami Ready server answered {exc.code}.")
    except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
        raise ToolError(
            f"The Miami Ready server is not reachable at {_server_url()} ({type(exc).__name__}). "
            "Start it with `uv run python -m miami_ready.server` or set MIAMI_READY_URL."
        )


async def _api(path: str, body: dict | None = None, timeout: float = 30):
    """Call the running Miami Ready server, which owns the monitor, storm and crisis office state."""
    return await _thread(_api_sync, path, body, timeout)


def _trim_flights(snap: dict) -> dict:
    flights = snap.get("flights") or {}
    for k in ("departures", "arrivals"):  # summaries only; use mia_flights for the full lists
        if isinstance(flights.get(k), dict):
            flights[k] = {"summary": flights[k].get("summary")}
    return snap


def _need(*keys: str) -> None:
    missing = [k for k in keys if not os.getenv(k)]
    if missing:
        raise ToolError(f"Miami Ready server is missing {', '.join(missing)} in its .env.")


# ---------- live feeds (no API key) ----------

@mcp.tool(title="Airport status (FAA)", annotations=READ_ONLY)
async def airport_status(airports: list[str] | None = None) -> dict:
    """Live FAA status for Miami International (MIA) and nearby FLL and PBI: delays, ground
    stops, ground delay programs and closures. `airports` defaults to MIA, FLL and PBI."""
    status = await _thread(live.airport_status, [a.upper() for a in airports] if airports else None)
    from miami_ready.server import voice_airport_text  # one speakable sentence for voice agents

    return {**status, "board": monitor.airport_board(status), "spoken": voice_airport_text(status)}


@mcp.tool(title="Weather alerts (NWS)", annotations=READ_ONLY)
async def weather_alerts() -> dict:
    """Active National Weather Service alerts for Miami-Dade County (hurricane, tropical storm,
    flood, heat), with instructions and expiry times."""
    return await _thread(live.weather_alerts)


@mcp.tool(title="Weather at MIA now", annotations=READ_ONLY)
async def mia_weather() -> dict:
    """Latest observation at Miami International (station KMIA): conditions, temperature,
    heat index, wind, gusts and humidity."""
    return await _thread(monitor.mia_weather)


@mcp.tool(title="MIA flights", annotations=READ_ONLY)
async def mia_flights(
    kind: Literal["departures", "arrivals", "both"] = "both",
    only_problems: bool = False,
    flight: str | None = None,
    limit: int = 40,
) -> dict:
    """Departures and arrivals at MIA from the airport's own flight board, with a summary of the
    next 3 hours (scheduled, delayed, cancelled, on time). Times are Miami local.
    `flight` filters by flight number (e.g. "AA 1028"); `only_problems` keeps delayed and
    cancelled flights only; `limit` caps how many flights are returned per list."""
    data = await _thread(monitor._flights_cached)
    wanted = ["departures", "arrivals"] if kind == "both" else [kind]
    needle = (flight or "").replace(" ", "").upper()
    out: dict = {"source": data["source"]}
    for k in wanted:
        rows = data[k]["flights"]
        if needle:
            rows = [f for f in rows if needle in f["flight"].replace(" ", "").upper()]
        if only_problems:
            rows = [f for f in rows if f["state"] in ("DELAYED", "CANCELLED")]
        out[k] = {"summary": data[k]["summary"], "matches": len(rows), "flights": rows[: max(1, min(limit, 200))]}
    return out


@mcp.tool(title="Situation snapshot", annotations=READ_ONLY)
async def situation() -> dict:
    """Everything at once: airport board (MIA/FLL/PBI), NWS alerts, weather at MIA, a flight
    summary and the simulated storm if one is on. Comes from the running Miami Ready server
    (`via: "server"`, same data as the dashboard) or, if it is down, straight from the feeds
    (`via: "direct"`). A feed that fails is listed under `errors` instead of failing the call."""
    try:
        state = await _api("/api/state?since=999999999")
        snap = state.get("snapshot")
        if snap:
            return {"via": "server", **_trim_flights(snap)}
    except ToolError:
        pass
    return {"via": "direct", **_trim_flights(await _thread(monitor.snapshot))}


# ---------- shared with the running Miami Ready server ----------

@mcp.tool(title="What changed", annotations=READ_ONLY)
async def changes_since(since: int = 0, limit: int = 50) -> dict:
    """Change events from the monitor (a ground stop starts, a delay clears, a new NWS warning, a
    flight cancelled, a new official page...). Pass the highest `id` you saw last time as `since`
    to get only what is new. Returns the newest `limit` events and `last_id`."""
    state = await _api(f"/api/state?since={max(0, since)}")
    events = state.get("events") or []
    return {"last_id": max([e.get("id", 0) for e in events] + [since]), "count": len(events),
            "events": events[-max(1, min(limit, 300)):], "interval_s": state.get("interval")}


@mcp.tool(title="Crisis office", annotations=READ_ONLY)
async def crisis_office() -> dict:
    """The crisis office: twelve agents (FAA, weather, flights, shelters, power, roads, alerts, aid,
    ramp, cargo, notices, passengers) and their chief, what each is doing, and the inbox of
    actions they propose (passenger notices, WhatsApp alerts, ramp holds...) waiting for a person
    to approve. Use the inbox `module` and `id` with approve_proposal."""
    return await _api("/api/oficina/state")


@mcp.tool(title="Crisis event bus", annotations=READ_ONLY)
async def crisis_events(limit: int = 20) -> dict:
    """Latest events on the crisis office bus (monitor changes, storm on/off, approvals), newest first."""
    return {"events": await _api(f"/api/scene/events?limit={max(1, min(limit, 100))}")}


@mcp.tool(title="MIA 3D scene data", annotations=READ_ONLY)
async def mia_scene(limit: int = 40, include_airport_map: bool = False) -> dict:
    """Data behind the 3D replica of MIA: flights with gate, aircraft type and status, runway in
    use, weather and storm. The airport map (OpenStreetMap geometry, about 1 MB) is left out
    unless include_airport_map=True."""
    data = await _api("/api/scene/mia", timeout=60)
    if not include_airport_map:
        data.pop("airport", None)
        data["airport"] = "omitted (include_airport_map=True to get it)"
    flights = data.get("flights") or []
    data["flights_total"] = len(flights)
    data["flights"] = flights[: max(1, min(limit, 400))]
    return data


@mcp.tool(title="Storm simulation", annotations=CONTROL)
async def storm_simulation(action: Literal["status", "start", "stop"] = "status") -> dict:
    """See, start or stop the SIMULATED thunderstorm over MIA used for demos: ground stop at MIA,
    ground delay at FLL, a simulated NWS warning and delayed or cancelled flights. Everything it
    touches is marked simulated. It changes what the dashboard, 3D scene and crisis office show
    for everyone, so only start or stop it when the user asked for that."""
    if action == "status":
        return await _api("/api/storm")
    return await _api("/api/storm", {"on": action == "start"})


@mcp.tool(title="Approve a crisis office proposal", annotations=SENDS)
async def approve_proposal(module: str, id: str) -> dict:
    """Approve one pending proposal from the crisis office inbox (see crisis_office). Only works
    when the server owner set MIAMI_READY_MCP_ALLOW_APPROVE=1; approvals are the human check, so
    confirm with the person first. Approving records it and shows it in the office and the 3D
    scene. WARNING: approving a ROLANDO (module "rolando") or ALERTS (module "alertas") proposal
    sends a REAL WhatsApp message through LoroAPI to every number in WHATSAPP_TO (a dry run only if
    LOROAPI_KEY or WHATSAPP_TO is missing); read its detail and get the person's explicit OK for that
    exact message first. Other modules are only recorded (airport screens are not connected)."""
    if os.getenv("MIAMI_READY_MCP_ALLOW_APPROVE") != "1":
        raise ToolError("Approvals through MCP are turned off on this server: a person approves in the crisis "
                        "office (/sim/oficina/). The owner can allow it with MIAMI_READY_MCP_ALLOW_APPROVE=1.")
    return await _api("/api/oficina/inbox/confirm", {"module": module, "id": id})


# ---------- Tavily on official domains ----------

@mcp.tool(title="Search official Miami sources", annotations=READ_ONLY)
async def search_official(
    query: str,
    topic: Topic,
    time_range: Literal["day", "week", "month", "year"] | None = None,
    max_results: int = 5,
) -> dict:
    """Tavily search restricted to official domains for one topic. Topics: storms (NHC, NWS),
    county (Miami-Dade, City of Miami, Miami Beach, FDEM), shelters, outages (FPL), roads (FDOT,
    FL511), airport (MIA, FAA, TSA), help (FEMA, SBA, Red Cross). Use time_range='day' for
    anything happening now."""
    _need("TAVILY_API_KEY")
    from tavily import TavilyClient

    kwargs = {"query": query, "include_domains": TOPICS[topic]["domains"], "search_depth": "advanced",
              "max_results": max(1, min(max_results, 10))}
    if time_range:
        kwargs["time_range"] = time_range
    return await _thread(TavilyClient().search, **kwargs)


@mcp.tool(title="Read official pages", annotations=READ_ONLY)
async def read_page(urls: list[str]) -> dict:
    """Read the full text of up to 5 pages (use the URLs search_official returned)."""
    _need("TAVILY_API_KEY")
    from tavily import TavilyClient

    return await _thread(TavilyClient().extract, urls=urls[:5])


# ---------- the whole agent ----------

@mcp.tool(title="Ask Miami Ready", annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=True))
async def ask_miami_ready(question: str, voice: bool = False) -> dict:
    """Ask the Miami Ready agent (Claude + Tavily + FAA + NWS) and get a finished answer with
    official sources, in the language of the question. `voice=True` returns a short answer with
    no URLs, written to be read aloud. Takes 15-60 seconds."""
    _need("ANTHROPIC_API_KEY", "TAVILY_API_KEY")
    from miami_ready.agent import ask
    from miami_ready.server import VOICE_STYLE

    answer = await _thread(ask, question + (VOICE_STYLE if voice else ""))
    return {"answer": answer.text, "tool_calls": answer.tool_calls, "seconds": round(answer.seconds, 1)}


# ---------- resources and prompts ----------

@mcp.resource("miami://sources", title="Official sources by topic", mime_type="application/json")
def sources() -> dict:
    """Which official domains each search topic is restricted to, plus airports and NWS zone."""
    return {"topics": TOPICS, "airports": AIRPORTS, "nws_zone": NWS_ZONE}


@mcp.resource("miami://services", title="Services behind this MCP server", mime_type="application/json")
def services() -> dict:
    """Which services this MCP server reaches and whether each one is configured."""
    return {
        "miami_ready_server": _server_url(),
        "keys": {k: bool(os.getenv(k)) for k in ("ANTHROPIC_API_KEY", "TAVILY_API_KEY")},
        "approvals_via_mcp": os.getenv("MIAMI_READY_MCP_ALLOW_APPROVE") == "1",
        "feeds": {"faa": live.FAA_URL, "nws": live.NWS_URL.format(zone=NWS_ZONE), "kmia": monitor.KMIA_URL,
                  "mia_flights": fids.FIDS_URL.format(kind="Departures")},
        "views": {"dashboard": _server_url() + "/", "airport_3d": _server_url() + "/sim/aeropuerto/",
                  "crisis_office": _server_url() + "/sim/oficina/"},
    }


@mcp.prompt(title="Miami briefing")
def miami_briefing(language: str = "English") -> str:
    """A short situation briefing for Miami-Dade and MIA, built from the live tools."""
    return (
        f"Give me a Miami-Dade situation briefing in {language}. Call `situation` first. If there "
        "are NWS alerts or airport problems, use `search_official` (time_range='day') and "
        "`read_page` to find what people should do. Lead with actions, then facts, each with its "
        "source URL. Say clearly if any data is simulated or a feed failed."
    )


@mcp.prompt(title="Crisis office review")
def crisis_review(language: str = "English") -> str:
    """Review what the crisis office agents propose and help the person on duty decide."""
    return (
        f"In {language}: call `crisis_office` and `situation`. List the pending proposals in the inbox, "
        "most urgent first, each with why it was proposed and the official source behind it. Recommend "
        "which to approve, but do not call `approve_proposal` until I say which ones."
    )


# ---------- HTTP auth ----------

class BearerToken:
    """Minimal ASGI guard: every HTTP request must carry `Authorization: Bearer <token>`."""

    def __init__(self, app, token: str):
        self.app, self.token = app, token.encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            auth = dict(scope.get("headers") or []).get(b"authorization", b"")
            if not hmac.compare_digest(auth, b"Bearer " + self.token):
                await send({"type": "http.response.start", "status": 401,
                            "headers": [(b"content-type", b"application/json"), (b"www-authenticate", b"Bearer")]})
                await send({"type": "http.response.body", "body": b'{"error":"unauthorized"}'})
                return
        await self.app(scope, receive, send)


def http_app(host: str = "127.0.0.1"):
    from mcp.server.transport_security import TransportSecuritySettings

    local = host in ("127.0.0.1", "localhost")
    # DNS-rebinding protection only makes sense for a localhost server; a public one relies on the token.
    security = None if local else TransportSecuritySettings(enable_dns_rebinding_protection=False)
    app = mcp.streamable_http_app(host=host, transport_security=security)
    token = os.getenv("MIAMI_READY_MCP_TOKEN")
    return BearerToken(app, token) if token else app


def main() -> None:
    parser = argparse.ArgumentParser(description="Miami Ready MCP server.")
    parser.add_argument("--http", action="store_true", help="Serve Streamable HTTP instead of stdio.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8788)
    args = parser.parse_args()
    if not args.http:
        mcp.run("stdio")
        return
    if args.host not in ("127.0.0.1", "localhost") and not os.getenv("MIAMI_READY_MCP_TOKEN"):
        parser.error("set MIAMI_READY_MCP_TOKEN in .env before serving on a public interface")
    import uvicorn

    auth = "Bearer token required" if os.getenv("MIAMI_READY_MCP_TOKEN") else "no auth (localhost only)"
    print(f"Miami Ready MCP on http://{args.host}:{args.port}/mcp  ({auth})")
    uvicorn.run(http_app(args.host), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
