"""Web front end for Miami Ready.

    uv run python -m miami_ready.web          # http://localhost:8000

Endpoints:
    GET  /            the page
    GET  /api/airport live FAA status for MIA/FLL/PBI
    GET  /api/alerts  live NWS alerts for Miami-Dade
    POST /api/ask     {"question": "..."} → NDJSON stream: one {"type":"tool"} line per tool call,
                      then {"type":"answer"} (or {"type":"error"})
"""

from __future__ import annotations

import json
import os
import queue
import threading
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from miami_ready import live
from miami_ready.agent import DEFAULT_MODEL, ask

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

STATIC = Path(__file__).parent / "static"
app = FastAPI(title="Miami Ready")


class Question(BaseModel):
    question: str = Field(min_length=2, max_length=500)


def tool_summary(result) -> str:
    """One short line about a tool result, for the live activity list."""
    if not isinstance(result, dict):
        return ""
    if result.get("error"):
        return f"error: {result['error']}"[:160]
    if result.get("summary"):
        return result["summary"]
    if "results" in result:
        return f"{len(result['results'])} result(s)"
    return ""


def tool_urls(result) -> list[str]:
    """The official URLs a tool looked at, so the page can list them as sources."""
    if not isinstance(result, dict):
        return []
    urls = [r.get("url") for r in result.get("results", []) if isinstance(r, dict)]
    if result.get("source"):
        urls.append(result["source"])
    return [u for u in urls if u]


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/api/airport")
def airport():
    try:
        return live.airport_status()
    except Exception as exc:
        raise HTTPException(502, f"FAA feed unavailable: {type(exc).__name__}")


@app.get("/api/alerts")
def alerts():
    try:
        return live.weather_alerts()
    except Exception as exc:
        raise HTTPException(502, f"NWS feed unavailable: {type(exc).__name__}")


@app.post("/api/ask")
def ask_stream(body: Question):
    missing = [k for k in ("ANTHROPIC_API_KEY", "TAVILY_API_KEY") if not os.getenv(k)]
    if missing:
        raise HTTPException(500, f"Missing in .env: {', '.join(missing)}")

    events: queue.Queue = queue.Queue()

    def on_tool(name, args, result):
        events.put({"type": "tool", "name": name, "args": args,
                    "summary": tool_summary(result), "urls": tool_urls(result)})

    def work():
        try:
            answer = ask(body.question, on_tool=on_tool)
            events.put({"type": "answer", "text": answer.text, "seconds": round(answer.seconds, 1),
                        "tool_calls": len(answer.tool_calls), "model": DEFAULT_MODEL})
        except Exception as exc:
            events.put({"type": "error", "message": f"{type(exc).__name__}: {exc}"[:300]})
        finally:
            events.put(None)

    threading.Thread(target=work, daemon=True).start()

    def stream():
        while (event := events.get()) is not None:
            yield json.dumps(event, ensure_ascii=False) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("PORT", "8000")))
