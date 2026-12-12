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
"""

from __future__ import annotations

import argparse
import hmac
import os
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

mcp = MCPServer(
    name="miami-ready",
    title="Miami Ready",
    description="Official, cited emergency information for Miami-Dade and Miami International Airport.",
    version="0.2.0",
    instructions=(
        "Miami Ready gives live, official information for Miami-Dade County: FAA airport status "
        "(MIA, FLL, PBI), MIA departures and arrivals, National Weather Service alerts, current "
        "weather at MIA, and Tavily search restricted to official domains (NHC, NWS, Miami-Dade, "
        "FPL, FDOT, FEMA, TSA...). Prefer the live tools for 'what is happening now', then "
        "search_official + read_page for 'what should I do'. Always cite the 'source' URL each "
        "result carries. If a result has simulated=true, tell the user it is demo data. "
        "ask_miami_ready runs the whole agent and returns a finished, cited answer in the "
        "language of the question (English, Spanish or Haitian Creole). If there is danger to "
        "life, tell people to call 911."
    ),
)


async def _thread(fn, *args, **kwargs):
    """The feeds and SDKs are blocking; keep them off the event loop."""
    return await anyio.to_thread.run_sync(lambda: fn(*args, **kwargs))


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
    """Everything at once: airport board (MIA/FLL/PBI), NWS alerts, weather at MIA and a flight
    summary. A feed that fails is listed under `errors` instead of failing the call."""
    snap = await _thread(monitor.snapshot)
    for k in ("departures", "arrivals"):  # summaries only; use mia_flights for the full lists
        if k in snap.get("flights", {}):
            snap["flights"][k] = {"summary": snap["flights"][k]["summary"]}
    return snap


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


@mcp.prompt(title="Miami briefing")
def miami_briefing(language: str = "English") -> str:
    """A short situation briefing for Miami-Dade and MIA, built from the live tools."""
    return (
        f"Give me a Miami-Dade situation briefing in {language}. Call `situation` first. If there "
        "are NWS alerts or airport problems, use `search_official` (time_range='day') and "
        "`read_page` to find what people should do. Lead with actions, then facts, each with its "
        "source URL. Say clearly if any data is simulated or a feed failed."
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
