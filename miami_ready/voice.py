"""Miami Ready voice agent on ElevenLabs (customer service by voice, Spanish and English).

    uv run python -m miami_ready.voice setup     # creates the tools and the agent, saves ELEVENLABS_AGENT_ID in .env
    uv run python -m miami_ready.voice update    # pushes prompt, voice and tools to the existing agent
    uv run python -m miami_ready.server          # then open http://localhost:8787/voz

ElevenLabs runs speech, turn taking and the conversation LLM. The agent answers through four
client tools that run in the browser page (miami_ready/web/voz.*) and call this same server:
airport status, weather alerts, flights, and the full Claude + Tavily agent (POST /ask).
They only read public information, so running them on the visitor's device is safe.

The agent requires auth: the page gets a short-lived conversation token from GET /api/voz/token,
so ELEVENLABS_API_KEY never leaves the server.
"""

from __future__ import annotations

import argparse
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from dotenv import find_dotenv, load_dotenv

API = os.getenv("ELEVENLABS_API_BASE", "https://api.elevenlabs.io")
AGENT_NAME = "Miami Ready - Atención al cliente"
LLM = "claude-sonnet-5-5"
TTS_MODEL = "eleven_v4_turbo"
DEFAULT_VOICE = "cjVigY5qzO86Huf0OWal"  # ElevenLabs' default agent voice; set ELEVENLABS_VOICE_ID to change it

FIRST_MESSAGE = ("Hola, soy Miami Ready, tu asistente para el aeropuerto de Miami y emergencias en Miami-Dade. "
                 "¿En qué te puedo ayudar? You can also talk to me in English.")

PROMPT = """# Rol
Eres Miami Ready, el agente de atención al cliente por voz para viajeros y residentes de Miami-Dade.
Ayudas con: el estado del Aeropuerto Internacional de Miami (MIA), vuelos de MIA, alertas del
tiempo y tormentas, huracanes, refugios, cortes de luz, cierres de carreteras y ayuda de emergencia.

# Idioma
Responde siempre en el idioma del cliente: español o inglés. Si cambia de idioma, cambia tú también
usando la herramienta language_detection.

# Estilo (esto se escucha, no se lee)
- Frases cortas y naturales. Como máximo 3 o 4 frases por turno.
- Nada de URLs, listas, viñetas ni markdown.
- Di siempre de qué agencia viene cada dato: "según la FAA", "según el Servicio Nacional de Meteorología".
- Di los números de vuelo de forma clara, por ejemplo "American 1028".
- Si el cliente no te da un dato que necesitas (por ejemplo, el número de vuelo), pregúntalo.

# Herramientas
- estado_aeropuerto: retrasos, paradas en tierra o cierres en MIA (también FLL y PBI). Úsala para
  "¿cómo está el aeropuerto?", "¿hay retrasos?".
- alertas_clima: alertas del Servicio Nacional de Meteorología para Miami-Dade. Úsala para tormentas,
  calor, inundaciones, avisos de huracán.
- buscar_vuelos: salidas y llegadas de MIA. Con numero_vuelo busca un vuelo concreto; con
  solo_problemas lista los vuelos retrasados o cancelados.
- preguntar_miami_ready: para todo lo demás (refugios abiertos, cortes de luz de FPL, carreteras,
  evacuaciones, ayuda de FEMA, reglas de la TSA). Busca en fuentes oficiales y tarda unos segundos:
  antes de usarla dile al cliente que vas a consultarlo. Pásale la pregunta completa en el idioma del cliente.
Si una herramienta da un error o no responde, dilo con honestidad y sugiere consultar la fuente oficial
(la FAA, el Servicio Nacional de Meteorología o miamidade.gov).

# Límites
- Usa solo lo que devuelven las herramientas. No inventes horarios, puertas, refugios ni cifras.
- Si un dato dice "simulated" o "simulado", avisa al cliente de que es una simulación de demostración.
- Si hay peligro para la vida (incendio, herido, inundación dentro de casa), di que llame al 911 de inmediato.
- No puedes cambiar reservas, reembolsar boletos ni hacer trámites: indica que lo haga con su aerolínea.
- Temas fuera de Miami, viajes o emergencias: explica amablemente que solo ayudas con eso.
- Cuando el cliente se despida o no necesite nada más, despídete y usa end_call.
"""

# Client tools: names and parameters must match the handlers in miami_ready/web/voz.js.
CLIENT_TOOLS = [
    {
        "type": "client",
        "name": "estado_aeropuerto",
        "description": "Estado oficial de la FAA ahora mismo para el aeropuerto de Miami (MIA), Fort Lauderdale (FLL) "
                       "y West Palm Beach (PBI): retrasos, paradas en tierra (ground stops) y cierres. Sin parámetros.",
        "expects_response": True,
        "response_timeout_secs": 20,
    },
    {
        "type": "client",
        "name": "alertas_clima",
        "description": "Alertas activas del Servicio Nacional de Meteorología (NWS) para Miami-Dade: tormentas, "
                       "huracanes, calor, inundaciones. Sin parámetros.",
        "expects_response": True,
        "response_timeout_secs": 20,
    },
    {
        "type": "client",
        "name": "buscar_vuelos",
        "description": "Salidas y llegadas del aeropuerto de Miami (MIA) desde el panel oficial del aeropuerto, con hora "
                       "programada, estado, retraso, terminal y puerta. Horas en hora local de Miami.",
        "expects_response": True,
        "response_timeout_secs": 30,
        "parameters": {
            "type": "object",
            "properties": {
                "numero_vuelo": {"type": "string", "description": "Número de vuelo si el cliente lo dio, por ejemplo "
                                 "'AA 1028' o 'AA1028'. Vacío para ver el resumen general."},
                "tipo": {"type": "string", "enum": ["salidas", "llegadas", "ambos"],
                         "description": "Salidas, llegadas o ambos. Usa 'ambos' si no está claro."},
                "solo_problemas": {"type": "boolean",
                                   "description": "true para listar solo vuelos retrasados o cancelados."},
            },
            "required": ["tipo"],
        },
    },
    {
        "type": "client",
        "name": "preguntar_miami_ready",
        "description": "Agente de Miami Ready (Claude + búsqueda Tavily en fuentes oficiales): refugios, cortes de luz, "
                       "carreteras, evacuaciones, huracanes, ayuda de FEMA, reglas de TSA y cualquier pregunta de Miami "
                       "que las otras herramientas no cubren. Devuelve una respuesta corta lista para decir en voz alta. "
                       "Tarda entre 10 y 60 segundos.",
        "expects_response": True,
        "response_timeout_secs": 90,
        "pre_tool_speech": "force",
        "parameters": {
            "type": "object",
            "properties": {
                "pregunta": {"type": "string", "description": "La pregunta completa del cliente, en su idioma, con "
                             "todos los datos que dio (barrio, fecha, número de vuelo)."},
            },
            "required": ["pregunta"],
        },
    },
]


class ElevenLabsError(RuntimeError):
    pass


def _key() -> str:
    key = os.getenv("ELEVENLABS_API_KEY", "").strip()
    if not key:
        raise ElevenLabsError("Falta ELEVENLABS_API_KEY en .env")
    return key


def _call(method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(API + path, method=method, headers={"xi-api-key": _key(), "Content-Type": "application/json"},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")[:800]
        raise ElevenLabsError(f"ElevenLabs {method} {path} → {exc.code}: {detail}") from None


def conversation_token(agent_id: str | None = None) -> str:
    """Short-lived WebRTC token so the browser can talk to the private agent without the API key."""
    agent_id = agent_id or os.getenv("ELEVENLABS_AGENT_ID", "").strip()
    if not agent_id:
        raise ElevenLabsError("Falta ELEVENLABS_AGENT_ID en .env: corre `uv run python -m miami_ready.voice setup`")
    return _call("GET", "/v1/convai/conversation/token?" + urllib.parse.urlencode({"agent_id": agent_id}))["token"]


def agent_config(tool_ids: list[str], voice_id: str) -> dict:
    return {
        "name": AGENT_NAME,
        "tags": ["miami-ready"],
        "conversation_config": {
            "agent": {
                "first_message": FIRST_MESSAGE,
                "language": "es",
                "prompt": {
                    "prompt": PROMPT,
                    "llm": LLM,
                    "temperature": 0.2,
                    "tool_ids": tool_ids,
                    "built_in_tools": {
                        "language_detection": {"type": "system", "name": "language_detection",
                                               "params": {"system_tool_type": "language_detection"}},
                        "end_call": {"type": "system", "name": "end_call", "params": {"system_tool_type": "end_call"}},
                    },
                },
            },
            "language_presets": {"en": {"overrides": {"agent": {"language": "en"}}}},
            "tts": {"model_id": TTS_MODEL, "voice_id": voice_id},
        },
        "platform_settings": {"auth": {"enable_auth": True}},
    }


def _sync_tools() -> list[str]:
    """Create the client tools, or update the ones that already exist with the same name."""
    existing = {t["tool_config"]["name"]: t["id"] for t in _call("GET", "/v1/convai/tools").get("tools", [])
                if t.get("tool_config", {}).get("type") == "client"}
    ids = []
    for tool in CLIENT_TOOLS:
        if tool["name"] in existing:
            _call("PATCH", f"/v1/convai/tools/{existing[tool['name']]}", {"tool_config": tool})
            ids.append(existing[tool["name"]])
        else:
            ids.append(_call("POST", "/v1/convai/tools", {"tool_config": tool})["id"])
        print(f"  herramienta {tool['name']}: {ids[-1]}")
    return ids


def _save_env(name: str, value: str) -> Path:
    path = Path(find_dotenv(usecwd=True) or ".env")
    lines = path.read_text().splitlines() if path.exists() else []
    lines = [ln for ln in lines if not ln.startswith(f"{name}=")] + [f"{name}={value}"]
    path.write_text("\n".join(lines) + "\n")
    return path


def setup(update_only: bool = False) -> str:
    voice_id = os.getenv("ELEVENLABS_VOICE_ID", "").strip() or DEFAULT_VOICE
    tool_ids = _sync_tools()
    config = agent_config(tool_ids, voice_id)
    agent_id = os.getenv("ELEVENLABS_AGENT_ID", "").strip()
    if agent_id:
        _call("PATCH", f"/v1/convai/agents/{agent_id}", config)
        print(f"Agente actualizado: {agent_id}")
    elif update_only:
        raise ElevenLabsError("No hay ELEVENLABS_AGENT_ID en .env: usa `setup` primero")
    else:
        agent_id = _call("POST", "/v1/convai/agents/create", config)["agent_id"]
        print(f"Agente creado: {agent_id}  (guardado en {_save_env('ELEVENLABS_AGENT_ID', agent_id)})")
    return agent_id


def main() -> None:
    parser = argparse.ArgumentParser(description="Miami Ready voice agent on ElevenLabs.")
    parser.add_argument("action", choices=["setup", "update", "token"])
    args = parser.parse_args()
    load_dotenv(find_dotenv(usecwd=True))
    try:
        if args.action == "token":
            print("Token OK" if conversation_token() else "Sin token")
        else:
            setup(update_only=args.action == "update")
            print("Listo. Arranca `uv run python -m miami_ready.server` y abre http://localhost:8787/voz")
    except ElevenLabsError as exc:
        raise SystemExit(str(exc))


if __name__ == "__main__":
    main()
