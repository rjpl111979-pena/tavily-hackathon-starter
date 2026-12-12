"""WhatsApp channel for the crisis office (used by ROLANDO), through LoroAPI (https://loroapi.com).

.env:
    LOROAPI_KEY       your LoroAPI key (sent as the x-api-key header; never hard-code it)
    WHATSAPP_TO       comma-separated recipients, digits with country code (+13055550123 or 13055550123)
    LOROAPI_BASE_URL  optional, default https://loroapi.com/api/v1

Without LOROAPI_KEY or WHATSAPP_TO every send() is a dry run: recorded in the office, not sent.

    client = LoroAPI()                                   # reads LOROAPI_KEY
    client.send_text("13055550123", "Hola")
    client.send_media("13055550123", "image", "https://.../foto.jpg", caption="opcional")
    client.send_document("13055550123", "https://.../plan.pdf", "plan.pdf")
    client.set_webhook("https://my-public-host/webhook/whatsapp")   # incoming messages → server.py
    client.download_media(message)                       # → {base64, mimetype, fileName}
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

DEFAULT_BASE_URL = "https://loroapi.com/api/v1"
TIMEOUT_S = 20
DOC_EXTENSIONS = {"pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "txt", "csv", "zip"}


class LoroAPIError(RuntimeError):
    """A LoroAPI call failed. `status` is the HTTP status (None if the request never got an answer)."""

    def __init__(self, message: str, status: int | None = None, body: dict | None = None):
        super().__init__(message)
        self.status = status
        self.body = body or {}


class LoroAPI:
    def __init__(self, api_key: str | None = None, base_url: str | None = None, timeout: float = TIMEOUT_S):
        self.api_key = api_key or os.getenv("LOROAPI_KEY", "")
        if not self.api_key:
            raise LoroAPIError("LOROAPI_KEY is not set. Add it to .env.")
        self.base_url = (base_url or os.getenv("LOROAPI_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self.timeout = timeout

    # ---------- transport ----------

    def _post(self, path: str, payload: dict) -> dict:
        req = urllib.request.Request(f"{self.base_url}/{path.lstrip('/')}", data=json.dumps(payload).encode(), method="POST")
        req.add_header("x-api-key", self.api_key)
        req.add_header("Content-Type", "application/json")
        req.add_header("Accept", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read()
        except (urllib.error.URLError, TimeoutError) as exc:
            raise LoroAPIError(f"Could not reach LoroAPI: {getattr(exc, 'reason', exc)}") from None
        try:
            body = json.loads(raw or b"{}")
        except json.JSONDecodeError:
            body = {"raw": raw.decode(errors="replace")[:300]}
        if not isinstance(body, dict):
            body = {"data": body}
        if status >= 400 or body.get("error"):
            err = body.get("error") or body.get("message") or body.get("raw") or "no details"
            if isinstance(err, dict):
                err = err.get("message") or json.dumps(err)[:300]
            raise LoroAPIError(f"LoroAPI {path} failed (HTTP {status}): {err}", status, body)
        return body

    @staticmethod
    def _number(number: str) -> str:
        digits = "".join(ch for ch in str(number) if ch.isdigit())
        if len(digits) < 8:
            raise LoroAPIError(f"Not a valid WhatsApp number: {number!r} (use the country code, digits only).")
        return digits

    # ---------- sending ----------

    def send_text(self, number: str, text: str) -> dict:
        return self._post("send", {"number": self._number(number), "type": "text", "text": text})

    def send_media(self, number: str, kind: str, media_url: str, caption: str | None = None) -> dict:
        """kind: "image" or "audio" (audio goes out as a voice note)."""
        if kind not in ("image", "audio"):
            raise LoroAPIError(f"Unsupported media type {kind!r}: use image, audio, or send_document().")
        payload = {"number": self._number(number), "type": kind, "media": media_url}
        if caption:
            payload["caption"] = caption
        return self._post("send", payload)

    def send_document(self, number: str, media_url: str, file_name: str, caption: str | None = None) -> dict:
        ext = file_name.rsplit(".", 1)[-1].lower() if "." in file_name else ""
        if ext not in DOC_EXTENSIONS:
            raise LoroAPIError(f"fileName {file_name!r} must end in one of: {', '.join(sorted(DOC_EXTENSIONS))}.")
        payload = {"number": self._number(number), "type": "document", "media": media_url, "fileName": file_name}
        if caption:
            payload["caption"] = caption
        return self._post("send", payload)

    # ---------- receiving ----------

    def set_webhook(self, url: str) -> dict:
        """Where LoroAPI POSTs incoming messages: {from, messageType, text, mediaUrl, instanceLabel, instanceNumber}."""
        return self._post("webhook", {"url": url})

    def download_media(self, message: dict) -> dict:
        """Decrypt incoming media: pass the received message object, get {base64, mimetype, fileName}."""
        return self._post("media", {"message": message})


# ---------- what the crisis office uses ----------

def recipients() -> list[str]:
    return [n.strip() for n in os.getenv("WHATSAPP_TO", "").split(",") if n.strip()]


def configured() -> bool:
    return bool(os.getenv("LOROAPI_KEY"))


def send(text: str) -> dict:
    """Send `text` to every recipient in WHATSAPP_TO. Never raises: each recipient gets its own result."""
    who = recipients()
    missing = [k for k, ok in (("LOROAPI_KEY", configured()), ("WHATSAPP_TO", bool(who))) if not ok]
    if missing:
        return {"sent": 0, "dry_run": True, "provider": "loroapi", "results": [],
                "note": f"Not sent (dry run): missing {' and '.join(missing)} in .env."}
    client = LoroAPI()
    results = []
    for to in who:
        try:
            results.append({"to": to, "ok": True, "response": client.send_text(to, text)})
        except LoroAPIError as exc:  # one bad number must not stop the others
            results.append({"to": to, "ok": False, "status": exc.status, "error": str(exc)})
    sent = sum(r["ok"] for r in results)
    failed = [r["error"] for r in results if not r["ok"]]
    note = f"Sent to {sent} of {len(results)} via LoroAPI." + (f" First error: {failed[0]}" if failed else "")
    return {"sent": sent, "dry_run": False, "provider": "loroapi", "results": results, "note": note}


def parse_incoming(body: dict) -> dict:
    """Normalize a LoroAPI webhook POST."""
    return {k: body.get(k) for k in ("from", "messageType", "text", "mediaUrl", "instanceLabel", "instanceNumber")}
