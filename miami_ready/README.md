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
- `server.py`: HTTP server for voice and dashboards

## Next

- Monitor: re-run every N minutes and alert only on what changed (Tavily `tavily-monitor` skill)
- WhatsApp alerts by ZIP code, with a human approving each alert before it goes out
- Map dashboard
