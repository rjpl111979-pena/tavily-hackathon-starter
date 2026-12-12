# Miami Ready

**Track:** Ready for Anything. Cited, official answers for Miami-Dade on storms and heat, outages, road closures, shelters and **Miami International Airport (MIA)**, in English, Spanish or Haitian Creole.

## Run

```bash
uv run python -m miami_ready --airport          # live FAA status for MIA/FLL/PBI (no keys)
uv run python -m miami_ready --alerts           # live NWS alerts for Miami-Dade (no keys)
uv run python -m miami_ready "Is MIA delayed right now, and why?"
uv run python -m miami_ready "¿Hay refugios abiertos en Hialeah?"
uv run python -m unittest discover tests        # offline tests
```

The question mode needs `ANTHROPIC_API_KEY` and `TAVILY_API_KEY` in `.env`.

## Dashboard and monitor

```bash
uv run python -m miami_ready.server     # open http://localhost:8787
uv run python -m miami_ready.monitor    # same monitor in the terminal, prints only changes
```

The dashboard shows MIA right now (FAA status, departures and arrivals for the next 3 hours,
weather at the airport), FLL and PBI, NWS alerts for Miami-Dade, a live departures/arrivals
board, the monitor feed and an "Ask" box (Claude + Tavily).

The monitor checks every 60 s and reports only what changed: a ground stop starts or clears,
a flight is cancelled or passes one hour late, an NWS alert is issued or ends. With a Tavily key
it also reports new official pages about MIA and storms from the last day (every 15 min).
Flights come from the airport's own flight display (WebFIDS), which Tavily found.

## Voice (Jarvis) and other front ends

```bash
uv run python -m miami_ready.server     # http://localhost:8787
```

| Endpoint | What it returns |
|---|---|
| `GET /` | Service status and the current MIA status in one sentence |
| `GET /airport` | FAA status plus `texto`, a sentence ready to be spoken |
| `GET /alerts` | NWS alerts for Miami-Dade |
| `POST /ask` `{"question": "...", "voice": true}` | Full Claude + Tavily answer; with `voice` it is short, with no URLs, and names each agency out loud |

Jarvis calls these endpoints through its `miami_ready` client tool (actions `aeropuerto`, `alertas`, `preguntar`). The server binds to localhost only and allows CORS, so the Jarvis page on `:8000` can reach it.

## MCP server (connect other agents)

`mcp_server.py` exposes Miami Ready over the [Model Context Protocol](https://modelcontextprotocol.io), so any MCP client (Claude Code, Claude Desktop, Cursor, LangChain, your own agent) can use the same official sources.

| Tool | What it does | Needs |
|---|---|---|
| `airport_status` | FAA delays, ground stops, closures at MIA/FLL/PBI, plus a board and a spoken sentence | nothing |
| `weather_alerts` | NWS alerts for Miami-Dade | nothing |
| `mia_weather` | Current weather at MIA (KMIA) | nothing |
| `mia_flights` | MIA departures/arrivals; filter by flight or by delayed/cancelled | nothing |
| `situation` | All of the above in one call | nothing |
| `search_official` | Tavily search restricted to official domains by topic | `TAVILY_API_KEY` |
| `read_page` | Tavily extract of up to 5 URLs | `TAVILY_API_KEY` |
| `ask_miami_ready` | The full agent: finished, cited answer (EN/ES/HT); `voice` for spoken style | both keys |
| `changes_since` | Monitor change events after a given id (poll it to follow what changes) | server |
| `crisis_office` | The 12 office agents, what each is doing, and the inbox of proposals | server |
| `crisis_events` | Latest events on the crisis office bus | server |
| `mia_scene` | Data behind the 3D replica: flights, gates, runway in use, storm (map optional) | server |
| `storm_simulation` | Status, start or stop the SIMULATED storm (changes what everyone sees) | server |
| `approve_proposal` | Approve an inbox proposal; off unless `MIAMI_READY_MCP_ALLOW_APPROVE=1` | server |

"server" means the tool reads the running Miami Ready server (`MIAMI_READY_URL`, default `http://127.0.0.1:8787`), so agents see the same state as the dashboard, the 3D scene and the crisis office. `situation` prefers the server and falls back to the feeds if it is down. Approvals stay with a person unless the owner turns them on.

Resources: `miami://sources` (topics → domains), `miami://services` (what is configured, feed and view URLs). Prompts: `miami_briefing`, `crisis_review`.

**Local agents (stdio).** Claude Code picks it up from the repo's `.mcp.json`. For another client:

```json
{
  "mcpServers": {
    "miami-ready": {
      "command": "uv",
      "args": ["--directory", "/path/to/tavily-hackathon-starter", "run", "python", "-m", "miami_ready.mcp_server"]
    }
  }
}
```

Or: `claude mcp add miami-ready -- uv --directory /path/to/tavily-hackathon-starter run python -m miami_ready.mcp_server`

**Remote agents (Streamable HTTP).**

```bash
uv run python -m miami_ready.mcp_server --http                     # http://127.0.0.1:8788/mcp
uv run python -m miami_ready.mcp_server --http --host 0.0.0.0      # needs MIAMI_READY_MCP_TOKEN in .env
```

With Docker (`deploy/docker-compose.yml`) the `miami-ready-mcp` service runs next to the server and nginx serves it at `https://miamiready.intrebu.com/mcp`.

Clients send `Authorization: Bearer <MIAMI_READY_MCP_TOKEN>`:

```bash
claude mcp add --transport http miami-ready https://your-host/mcp --header "Authorization: Bearer $TOKEN"
```

From Python:

```python
from mcp import Client
async with Client("http://127.0.0.1:8788/mcp") as c:
    print(await c.call_tool("airport_status", {}))
```

## How it works

Claude runs a tool loop (same pattern as `quickstart/claude.py`) with four tools:

| Tool | Source |
|---|---|
| `mia_airport_status` | FAA NAS status feed: delays, ground stops, closures at MIA, FLL, PBI |
| `weather_alerts` | National Weather Service alerts for Miami-Dade (zone FLC086) |
| `search_official` | Tavily search restricted to official domains per topic |
| `read_page` | Tavily extract on the official pages it found |

Topics and their domains live in [`sources.py`](sources.py): `storms`, `county`, `shelters`, `outages`, `roads`, `airport`, `help`. Edit that file to add sources.

## Files

- `sources.py`: topics → official domains
- `live.py`: FAA and NWS feeds (no API key)
- `agent.py`: the Claude + Tavily loop; `ask(question)` returns text and the tool calls it made
- `__main__.py`: command line
- `server.py`: HTTP server: dashboard, monitor API, voice endpoints
- `mcp_server.py`: MCP server (stdio and Streamable HTTP) so other agents can use Miami Ready
- `monitor.py`: snapshots + diff → change events (`on_event` callbacks for alert channels)
- `flights.py`: MIA departures and arrivals from WebFIDS
- `web/`: dashboard (HTML, CSS, JS, no build step)

## Next

- WhatsApp alerts by ZIP code, with a human approving each alert before it goes out
- Map of shelters, outages and road closures

## Aircraft in the air (OpenSky)

```bash
uv run python -m miami_ready.opensky    # real aircraft within ~40 km of MIA, matched to MIA flights
```

`GET /api/air` on the dashboard server returns the same list. It comes from [OpenSky Network](https://opensky-network.org) (ADS-B, no key: 400 calls a day, cached 90 s). In the 3D app the "LIVE ADS-B" button draws them at their real position and altitude (gold = matched to a MIA arrival or departure) and "Sky (live)" zooms out to see approaches. Aircraft on the ground are still simulated from the airport's flight display.
