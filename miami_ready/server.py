"""Small HTTP server so voice front ends (Jarvis) and dashboards can use Miami Ready.

    uv run python -m miami_ready.server            # http://127.0.0.1:8787

    GET  /health                 → {"ok": true}
    GET  /airport                → live FAA status for MIA/FLL/PBI (no keys)
    GET  /alerts                 → live NWS alerts for Miami-Dade (no keys)
    POST /ask {"question": "...", "voice": true}
                                 → {"ok", "texto", "tool_calls", "seconds"}

With "voice": true the answer is written to be spoken: short, no URLs, sources named
out loud. Binds to localhost only; CORS is open so the Jarvis page on :8000 can call it.
"""

from __future__ import annotations

import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from dotenv import find_dotenv, load_dotenv

from miami_ready import live

VOICE_STYLE = (
    "\n\n(Your answer will be read aloud by a voice assistant. Use at most 4 short sentences, "
    "no URLs, no markdown, no lists. Name the agency you got each fact from, for example "
    "'according to the FAA'. Answer in the language of the question.)"
)


def voice_airport_text(status: dict) -> str:
    """Speakable one-liner from the FAA status, for the fast path that skips Claude."""
    mia = [e for e in status.get("events", []) if e.get("ARPT") == "MIA"]
    prefix = "Simulated demo data. " if status.get("simulated") else ""
    if not mia:
        return prefix + "According to the FAA, Miami International has no delays, ground stops or closures right now."
    parts = []
    for e in mia:
        reason = e.get("Reason", "").replace("OTHER:", "").strip().lower()
        if "Departure_Max" in e or "Arrival_Max" in e:
            kind = "Departure" if "Departure_Max" in e else "Arrival"
            parts.append(f"{kind.lower()} delays of {e.get(kind + '_Min', '?')} to {e.get(kind + '_Max', '?')}"
                         + (f", trend {e[kind + '_Trend'].lower()}" if e.get(kind + "_Trend") else "")
                         + (f", reason: {reason}" if reason else ""))
        elif e.get("Avg"):
            parts.append(f"a ground delay program averaging {e['Avg']}" + (f", reason: {reason}" if reason else ""))
        else:
            kind = e.get("type", "an FAA event").lower().rstrip("s")  # "Ground Stops" → "ground stop"
            parts.append(f"a {kind}" + (f" because of {reason}" if reason else "")
                         + (f" until {e['End_Time']}" if e.get("End_Time") else ""))
    return prefix + "According to the FAA, Miami International has " + "; ".join(parts) + "."


class Handler(BaseHTTPRequestHandler):
    server_version = "MiamiReady/0.1"

    def _send(self, code: int, body: dict) -> None:
        data = json.dumps(body, ensure_ascii=False, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):  # CORS preflight
        self._send(204, {})

    def do_GET(self):
        try:
            if self.path == "/":
                status = live.airport_status()
                return self._send(200, {
                    "service": "Miami Ready",
                    "mia_now": voice_airport_text(status),
                    "keys_configured": all(os.getenv(k) for k in ("ANTHROPIC_API_KEY", "TAVILY_API_KEY")),
                    "endpoints": {"GET /airport": "FAA status MIA/FLL/PBI", "GET /alerts": "NWS alerts Miami-Dade",
                                  "POST /ask": '{"question": "...", "voice": true}', "GET /health": "ok"},
                })
            if self.path == "/health":
                return self._send(200, {"ok": True})
            if self.path == "/airport":
                status = live.airport_status()
                return self._send(200, {"ok": True, "texto": voice_airport_text(status), **status})
            if self.path == "/alerts":
                return self._send(200, {"ok": True, **live.weather_alerts()})
            self._send(404, {"ok": False, "texto": "Not found."})
        except Exception as exc:
            self._send(502, {"ok": False, "texto": f"Source unavailable: {type(exc).__name__}"})

    def do_POST(self):
        if self.path != "/ask":
            return self._send(404, {"ok": False, "texto": "Not found."})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        except json.JSONDecodeError:
            return self._send(400, {"ok": False, "texto": "Body must be JSON."})
        question = str(body.get("question") or "").strip()
        if not question:
            return self._send(400, {"ok": False, "texto": "Missing 'question'."})
        missing = [k for k in ("ANTHROPIC_API_KEY", "TAVILY_API_KEY") if not os.getenv(k)]
        if missing:
            return self._send(503, {"ok": False, "texto": f"Miami Ready is missing {', '.join(missing)}."})
        from miami_ready.agent import ask  # imported here so /airport works without the SDKs configured

        try:
            answer = ask(question + (VOICE_STYLE if body.get("voice") else ""))
        except Exception as exc:
            return self._send(502, {"ok": False, "texto": f"Miami Ready failed: {type(exc).__name__}"})
        self._send(200, {"ok": True, "texto": answer.text, "tool_calls": answer.tool_calls,
                         "seconds": round(answer.seconds, 1)})

    def log_message(self, fmt, *args):
        print(f"[miami-ready] {self.address_string()} {fmt % args}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Miami Ready HTTP server.")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    load_dotenv(find_dotenv())
    print(f"Miami Ready on http://{args.host}:{args.port}  (GET /airport, /alerts · POST /ask)")
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
