"""Small HTTP server so voice front ends (Jarvis) and dashboards can use Miami Ready.

    uv run python -m miami_ready.server            # http://127.0.0.1:8787

    GET  /                       → dashboard (miami_ready/web/)
    GET  /api/state?since=N      → monitor snapshot (airports, flights, alerts, weather) + new events
    GET  /sim/aeropuerto/        → 3D MIA simulation (sim/, adapted from SkyAI) · /sim/oficina/ → crisis office
    GET  /api/scene/mia · /api/scene/events · /api/oficina/state · POST /api/oficina/inbox/confirm
    GET /api/intel  field agents' latest briefs (Tavily + Claude)
    GET|POST /api/storm {"on": true}  → simulated thunderstorm over MIA (marked simulated everywhere)
    POST /webhook/whatsapp       → incoming WhatsApp messages from LoroAPI; Rolando answers them (miami_ready/chat.py)
                                   (?token=WHATSAPP_WEBHOOK_TOKEN if set)
    GET  /api                    → service status
    GET  /health                 → {"ok": true}
    GET  /api/air                → real aircraft in the air near MIA (OpenSky ADS-B, cached 90 s)
    GET  /voz                    → voice customer-service page (ElevenLabs agent, see voice.py)
    GET  /api/voz/token          → short-lived ElevenLabs conversation token for that page
    POST /api/voz/evento {"tipo": "pregunta|herramienta|fin", "texto": "..."}
                                 → shows the call on the VOICE desk of the crisis office
    GET  /api/voz/vuelos?tipo=salidas|llegadas|ambos&numero_vuelo=AA1028&solo_problemas=1
                                 → MIA flights trimmed for the voice agent
    GET  /airport                → live FAA status for MIA/FLL/PBI (no keys)
    GET  /alerts                 → live NWS alerts for Miami-Dade (no keys)
    POST /ask/stream {"question": "..."}
                                 → NDJSON, one line per event as it happens: {"type": "tool", ...}
                                   for each source checked, then {"type": "answer"} or {"type": "error"}
    POST /ask {"question": "...", "voice": true}
                                 → {"ok", "texto", "tool_calls", "seconds"}

With "voice": true the answer is written to be spoken: short, no URLs, sources named
out loud. Binds to localhost only; CORS is open so the Jarvis page on :8000 can call it.
"""

from __future__ import annotations

import argparse
import json
import os
import threading
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from dotenv import find_dotenv, load_dotenv

from miami_ready import chat, crisis, intel, live, monitor, storm, voice
from miami_ready.monitor import Monitor, tavily_if_configured

WEB = Path(__file__).resolve().parent / "web"
SIM = Path(__file__).resolve().parent.parent / "sim" / "out"  # `npm run build` in sim/
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript", ".json": "application/json",
         ".glb": "model/gltf-binary", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".woff2": "font/woff2",
         ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon"}
MONITOR: Monitor | None = None  # started by main(); tests leave it off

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


def tool_summary(result) -> str:
    """One short line about a tool result, for the live list of steps."""
    if not isinstance(result, dict):
        return ""
    if result.get("error"):
        return f"error: {result['error']}"[:160]
    if result.get("summary"):
        return str(result["summary"])
    if "results" in result:
        return f"{len(result['results'])} result(s)"
    return ""


def tool_urls(name: str, result) -> list[str]:
    """Official pages a step actually read (not every search hit), listed on the page as sources."""
    if not isinstance(result, dict) or name == "search_official":
        return []
    urls = [r.get("url") for r in result.get("results", []) if isinstance(r, dict)]
    urls.append(result.get("source"))
    return [u for u in urls if u]


VOZ_EVENTOS = {"pregunta": "Caller asks", "herramienta": "Checking", "fin": "Call ended"}


def voz_evento(body: dict) -> dict | None:
    """Voice page activity → crisis office bus, so the VOICE desk shows live calls. Free text is cut short."""
    tipo = str(body.get("tipo") or "")
    if tipo not in VOZ_EVENTOS:
        return None
    texto = " ".join(str(body.get("texto") or "").split())[:140]
    return crisis.publish("voz", f"voz.{tipo}", {"title": f"{VOZ_EVENTOS[tipo]}: {texto}" if texto else VOZ_EVENTOS[tipo]})


FLIGHT_FIELDS = ("flight", "airline", "city", "scheduled", "status", "state", "delay_min", "terminal", "gate")


def voice_flights(data: dict, tipo: str = "ambos", numero: str = "", solo_problemas: bool = False, limit: int = 8) -> dict:
    """MIA flights cut down to what a voice agent can read out: a summary plus a few matching flights."""
    kinds = {"salidas": ["departures"], "llegadas": ["arrivals"]}.get(tipo, ["departures", "arrivals"])
    needle = numero.replace(" ", "").upper()
    out: dict = {"fuente": "Panel oficial de vuelos del aeropuerto de Miami (MIA)", "hora": "hora local de Miami"}
    for k in kinds:
        rows = data[k]["flights"]
        if needle:
            rows = [f for f in rows if needle in f["flight"].replace(" ", "").upper()]
        if solo_problemas:
            rows = [f for f in rows if f["state"] in ("DELAYED", "CANCELLED")]
        summary = {s: data[k]["summary"][s] for s in ("window_hours", "scheduled", "delayed", "cancelled", "on_time")}
        out[k] = {"resumen_proximas_horas": summary, "coincidencias": len(rows),
                  "vuelos": [{f_: r.get(f_) for f_ in FLIGHT_FIELDS} for r in rows[:limit]]}
    if needle and not any(out[k]["coincidencias"] for k in kinds):
        out["nota"] = f"No hay ningún vuelo {numero} en el panel de hoy de MIA."
    return out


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

    def _file(self, rel: str, root: Path = WEB) -> None:
        path = (root / rel).resolve()
        if path.is_dir():
            path = path / "index.html"
        if root.resolve() not in path.parents or not path.is_file():
            return self._send(404, {"ok": False, "texto": "Not found."})
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", TYPES.get(path.suffix, "application/octet-stream"))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlparse(self.path)
        try:
            if url.path == "/":
                return self._file("index.html")
            if url.path.startswith("/web/"):
                return self._file(url.path[len("/web/"):])
            if url.path.startswith("/sim/") or url.path == "/sim":
                if not SIM.exists():
                    return self._send(503, {"ok": False, "texto": "3D app not built: run `npm install && npm run build` in sim/."})
                return self._file(url.path[len("/sim/"):] or "index.html", SIM)
            if url.path.startswith("/escena/"):
                return self._file(url.path[1:], SIM)
            snap = MONITOR.state()["snapshot"] if MONITOR else None
            if url.path == "/api/scene/mia":
                return self._send(200, crisis.scene(snap))
            if url.path == "/api/scene/events":
                limit = int((parse_qs(url.query).get("limit") or ["15"])[0] or 15)
                return self._send(200, crisis.bus_events(limit))
            if url.path == "/api/oficina/state":
                return self._send(200, crisis.office(snap))
            if url.path == "/api/air":
                from miami_ready import opensky

                snap = MONITOR.state()["snapshot"] if MONITOR else None
                return self._send(200, opensky.airborne((snap or {}).get("flights")))
            if url.path == "/api/storm":
                return self._send(200, {"ok": True, **storm.status()})
            if url.path == "/api/intel":
                return self._send(200, {"ok": True, **intel.state()})
            if url.path == "/api/state":
                if MONITOR is None:
                    return self._send(503, {"ok": False, "texto": "Monitor is not running."})
                since = int((parse_qs(url.query).get("since") or ["0"])[0] or 0)
                return self._send(200, {"ok": True, **MONITOR.state(since)})
            if url.path == "/api":
                status = live.airport_status()
                return self._send(200, {
                    "service": "Miami Ready",
                    "mia_now": voice_airport_text(status),
                    "keys_configured": all(os.getenv(k) for k in ("ANTHROPIC_API_KEY", "TAVILY_API_KEY")),
                    "endpoints": {"GET /airport": "FAA status MIA/FLL/PBI", "GET /alerts": "NWS alerts Miami-Dade",
                                  "POST /ask": '{"question": "...", "voice": true}', "GET /health": "ok"},
                })
            if url.path == "/health":
                return self._send(200, {"ok": True})
            if url.path in ("/voz", "/voz/"):
                return self._file("voz.html")
            if url.path == "/api/voz/token":
                try:
                    token = voice.conversation_token()
                    crisis.publish("voz", "voz.llamada", {"title": "New customer call on the voice desk"})
                    return self._send(200, {"ok": True, "token": token})
                except voice.ElevenLabsError as exc:
                    print(f"[voz] {exc}")
                    return self._send(503, {"ok": False, "texto": "The voice agent is not configured yet."})
            if url.path == "/api/voz/vuelos":
                q = {k: v[0] for k, v in parse_qs(url.query).items()}
                return self._send(200, {"ok": True, **voice_flights(
                    monitor._flights_cached(), q.get("tipo", "ambos"), q.get("numero_vuelo", "")[:12],
                    q.get("solo_problemas", "") in ("1", "true"))})
            if url.path == "/airport":
                status = live.airport_status()
                return self._send(200, {"ok": True, "texto": voice_airport_text(status), **status})
            if url.path == "/alerts":
                return self._send(200, {"ok": True, **live.weather_alerts()})
            self._send(404, {"ok": False, "texto": "Not found."})
        except Exception as exc:
            self._send(502, {"ok": False, "texto": f"Source unavailable: {type(exc).__name__}"})

    def _json_body(self) -> dict:
        return json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")

    def do_POST(self):
        url = urlparse(self.path)
        if url.path == "/webhook/whatsapp":
            token = os.getenv("WHATSAPP_WEBHOOK_TOKEN")
            if token and (parse_qs(url.query).get("token") or [""])[0] != token:
                return self._send(403, {"ok": False, "texto": "Bad webhook token."})
            try:
                body = self._json_body()
            except json.JSONDecodeError:
                return self._send(400, {"ok": False, "texto": "Body must be JSON."})
            crisis.whatsapp_incoming(body)
            chat.handle_async(body)  # Rolando answers in the background
            return self._send(200, {"ok": True})
        if self.path == "/api/storm":
            on = bool(self._json_body().get("on"))
            st = storm.start() if on else storm.stop()
            crisis.publish("faa", "faa.storm", {"title": ("SIMULATED thunderstorm over MIA: ground stop until " + st["to"])
                                                if on else "Simulated storm ended: back to live data",
                                                "title_es": ("SIMULADO: tormenta sobre MIA, parada en tierra hasta " + st["to"])
                                                if on else "Tormenta simulada terminada: de vuelta a datos en vivo"})
            if MONITOR:
                def _after_storm():
                    MONITOR.tick(None)
                    intel.kick()  # field agents re-read their sources with the new situation
                threading.Thread(target=_after_storm, daemon=True).start()
            return self._send(200, {"ok": True, **st})
        if self.path == "/api/voz/evento":
            try:
                ok = voz_evento(self._json_body())
            except (json.JSONDecodeError, ValueError):
                ok = None
            return self._send(200 if ok else 400, {"ok": bool(ok)})
        if self.path == "/api/oficina/inbox/confirm":
            body = self._json_body()
            try:
                snap = MONITOR.state()["snapshot"] if MONITOR else None
                return self._send(200, crisis.confirm(str(body.get("module")), str(body.get("id")), snap))
            except KeyError as exc:
                return self._send(409, {"ok": False, "detail": str(exc.args[0])})
        if self.path not in ("/ask", "/ask/stream"):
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

        if self.path == "/ask/stream":
            return self._stream_ask(ask, question)
        try:
            answer = ask(question + (VOICE_STYLE if body.get("voice") else ""))
        except Exception as exc:
            return self._send(502, {"ok": False, "texto": f"Miami Ready failed: {type(exc).__name__}"})
        self._send(200, {"ok": True, "texto": answer.text, "tool_calls": answer.tool_calls,
                         "seconds": round(answer.seconds, 1)})

    def _stream_ask(self, ask, question: str) -> None:
        """Send each tool call as it happens, then the answer, as newline-delimited JSON."""
        from miami_ready.agent import DEFAULT_MODEL

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

        def emit(event: dict) -> None:
            self.wfile.write((json.dumps(event, ensure_ascii=False, default=str) + "\n").encode())
            self.wfile.flush()

        def on_tool(name, args, result):
            emit({"type": "tool", "name": name, "args": args,
                  "summary": tool_summary(result), "urls": tool_urls(name, result)})

        try:
            answer = ask(question, on_tool=on_tool)
            emit({"type": "answer", "text": answer.text, "seconds": round(answer.seconds, 1),
                  "tool_calls": len(answer.tool_calls), "model": DEFAULT_MODEL})
        except (BrokenPipeError, ConnectionResetError):
            pass  # the browser went away
        except Exception as exc:
            try:
                emit({"type": "error", "texto": f"Miami Ready failed: {type(exc).__name__}"})
            except (BrokenPipeError, ConnectionResetError):
                pass

    def log_message(self, fmt, *args):
        print(f"[miami-ready] {self.address_string()} {fmt % args}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Miami Ready HTTP server.")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--interval", type=int, default=60, help="Monitor: seconds between checks.")
    args = parser.parse_args()
    load_dotenv(find_dotenv())
    global MONITOR
    MONITOR = Monitor(interval=args.interval)
    MONITOR.on_event.append(lambda e: print(f"[monitor] {e['source']} {e['status']}: {e['text']}"))
    MONITOR.on_event.append(crisis.on_monitor_event)
    MONITOR.start(tavily_if_configured())
    intel.start(lambda: MONITOR.state()["snapshot"])
    print(f"Miami Ready on http://{args.host}:{args.port}  (dashboard / · GET /api/state, /airport, /alerts · POST /ask)")
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
