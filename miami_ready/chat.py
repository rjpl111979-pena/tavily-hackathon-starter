"""ROLANDO on WhatsApp: people write to the number, Rolando answers with official, cited information.

LoroAPI webhook → server.py POST /webhook/whatsapp → handle_async(body) → agent.ask() → LoroAPI send_text().

The agent uses the same official sources the MCP server exposes (FAA, NWS, Tavily on Miami-Dade domains).
Each person keeps a short conversation (last turns, 30 min), so follow-up questions work.

.env:
    ANTHROPIC_API_KEY, TAVILY_API_KEY   required for answers
    LOROAPI_KEY                         required to reply
    WHATSAPP_ALLOW                      who Rolando answers: "*" = anyone; or a comma list of numbers.
                                        Default: only the WHATSAPP_TO numbers (safe while testing).
"""

from __future__ import annotations

import os
import threading
import time
from collections import defaultdict

from miami_ready import crisis, whatsapp

HISTORY_TURNS = 6        # messages kept per person (3 questions + 3 answers)
HISTORY_TTL_S = 30 * 60  # forget a conversation after 30 min of silence
MAX_REPLY_CHARS = 3500   # WhatsApp allows 4096

WHATSAPP_STYLE = """You are answering on WhatsApp as Rolando, from the Miami Ready crisis office.
- Keep it short: at most 8 short lines. Plain text; *single asterisks* for bold. No headings, tables or markdown links.
- Put the official source links at the end, one per line.
- This is a conversation: use the earlier messages to understand follow-up questions."""

_histories: dict[str, list[dict]] = {}
_last_seen: dict[str, float] = {}
_locks: defaultdict[str, threading.Lock] = defaultdict(threading.Lock)


def _digits(value) -> str:
    return "".join(ch for ch in str(value or "").split("@")[0] if ch.isdigit())


def allowed(sender: str) -> bool:
    raw = os.getenv("WHATSAPP_ALLOW", "").strip()
    if raw == "*":
        return True
    allow = {_digits(n) for n in (raw.split(",") if raw else whatsapp.recipients())}
    return _digits(sender) in allow


def missing_keys() -> list[str]:
    return [k for k in ("ANTHROPIC_API_KEY", "TAVILY_API_KEY", "LOROAPI_KEY") if not os.getenv(k)]


def _history(sender: str) -> list[dict]:
    if time.time() - _last_seen.get(sender, 0) > HISTORY_TTL_S:
        _histories.pop(sender, None)
    return _histories.setdefault(sender, [])


def _reply(sender: str, text: str) -> None:
    whatsapp.LoroAPI().send_text(sender, text[:MAX_REPLY_CHARS])


def handle(body: dict, ask=None) -> str:
    """Answer one incoming message. Returns what happened (also shown in the crisis office)."""
    msg = whatsapp.parse_incoming(body)
    sender = _digits(msg.get("from"))
    if not sender or sender == _digits(msg.get("instanceNumber")):
        return "ignored: no sender or our own number"
    if not allowed(sender):
        crisis.publish("rolando", "rolando.chat", {"title": f"Not answered: +{sender} is not in WHATSAPP_ALLOW"})
        return "ignored: not allowed"
    missing = missing_keys()
    if missing:
        crisis.publish("rolando", "rolando.chat", {"title": f"Can't answer +{sender}: missing {', '.join(missing)} in .env"})
        return "skipped: missing " + ", ".join(missing)
    question = (msg.get("text") or "").strip()
    with _locks[sender]:  # one answer at a time per person, in order
        try:
            if not question:
                _reply(sender, "Por ahora solo puedo leer mensajes de texto. Escríbeme tu pregunta. / "
                               "For now I can only read text messages. Please type your question.")
                return "asked for text"
            if ask is None:
                from miami_ready.agent import ask  # imported late: needs the SDKs configured
            history = _history(sender)
            answer = ask(question, history=list(history), style=WHATSAPP_STYLE)
            text = answer.text or "No pude encontrar una respuesta confiable ahora. Si hay peligro, llama al 911."
            _reply(sender, text)
            history += [{"role": "user", "content": question}, {"role": "assistant", "content": text}]
            del history[:-HISTORY_TURNS]
            _last_seen[sender] = time.time()
            crisis.publish("rolando", "rolando.chat", {"title": f"Answered +{sender} on WhatsApp "
                                                                f"({len(answer.tool_calls)} official lookups, {answer.seconds:.0f}s)"})
            return "answered"
        except Exception as exc:
            crisis.publish("rolando", "rolando.chat", {"title": f"Could not answer +{sender}: {type(exc).__name__}: {exc}"[:200]})
            try:
                _reply(sender, "No pude responder ahora. Intenta de nuevo en un momento. Si hay peligro, llama al 911.")
            except Exception:
                pass
            return f"error: {type(exc).__name__}"


def handle_async(body: dict) -> None:
    """The webhook must answer LoroAPI fast; the agent can take 10-40 s, so it runs in the background."""
    threading.Thread(target=handle, args=(body,), daemon=True).start()
