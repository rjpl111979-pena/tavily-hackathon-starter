"""Offline tests for the ElevenLabs voice agent. Run: uv run python -m unittest discover tests"""

from __future__ import annotations

import json
import re
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from miami_ready import crisis, monitor, server, voice

FLIGHTS = {
    k: {"summary": {"window_hours": 3, "scheduled": 2, "delayed": 1, "cancelled": 0, "on_time": 1, "worst": []},
        "flights": [
            {"flight": "AA 1028", "airline": "American", "city": "ARUBA", "scheduled": "2026-12-12T12:51",
             "status": "Dep 13:40", "state": "DELAYED", "delay_min": 49, "terminal": "D", "gate": "D30", "kind": k},
            {"flight": "DL 455", "airline": "Delta", "city": "ATLANTA", "scheduled": "2026-12-12T13:05",
             "status": "On Time", "state": "ON TIME", "delay_min": 0, "terminal": "S", "gate": "H5", "kind": k},
        ]}
    for k in ("departures", "arrivals")
}


class ConfigTests(unittest.TestCase):
    def test_page_registers_every_client_tool(self):
        js = (Path(voice.__file__).parent / "web" / "voz.js").read_text()
        for tool in voice.CLIENT_TOOLS:
            self.assertRegex(js, rf"\b{tool['name']}: herramienta\(")

    def test_agent_config(self):
        cfg = voice.agent_config(["t1"], "v1")
        agent = cfg["conversation_config"]["agent"]
        self.assertEqual(agent["prompt"]["tool_ids"], ["t1"])
        self.assertEqual(set(agent["prompt"]["built_in_tools"]), {"language_detection", "end_call"})
        self.assertIn("en", cfg["conversation_config"]["language_presets"])
        self.assertTrue(cfg["platform_settings"]["auth"]["enable_auth"])
        for tool in voice.CLIENT_TOOLS:
            self.assertTrue(tool["expects_response"])
            self.assertLessEqual(tool["response_timeout_secs"], 120)

    def test_no_key_is_a_clear_error(self):
        with mock.patch.dict("os.environ", {"ELEVENLABS_API_KEY": "", "ELEVENLABS_AGENT_ID": "agent_x"}):
            with self.assertRaisesRegex(voice.ElevenLabsError, "ELEVENLABS_API_KEY"):
                voice.conversation_token()


class FlightTests(unittest.TestCase):
    def test_filter_by_number_ignores_spaces(self):
        out = server.voice_flights(FLIGHTS, "salidas", "aa1028")
        self.assertNotIn("arrivals", out)
        self.assertEqual([f["flight"] for f in out["departures"]["vuelos"]], ["AA 1028"])
        self.assertNotIn("kind", out["departures"]["vuelos"][0])

    def test_only_problems(self):
        out = server.voice_flights(FLIGHTS, "ambos", solo_problemas=True)
        self.assertEqual(out["arrivals"]["coincidencias"], 1)

    def test_unknown_flight_says_so(self):
        self.assertIn("ZZ 9", server.voice_flights(FLIGHTS, "ambos", "ZZ 9")["nota"])


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def test_page_is_served(self):
        with urllib.request.urlopen(self.base + "/voz") as r:
            self.assertIn("voz.js", r.read().decode())

    def test_token_without_key_does_not_leak_details(self):
        with mock.patch.dict("os.environ", {"ELEVENLABS_API_KEY": "", "ELEVENLABS_AGENT_ID": ""}):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(self.base + "/api/voz/token")
        self.assertEqual(ctx.exception.code, 503)
        self.assertNotIn("ELEVENLABS", json.loads(ctx.exception.read())["texto"])

    def test_token_ok(self):
        with mock.patch.object(voice, "conversation_token", return_value="tok"):
            with urllib.request.urlopen(self.base + "/api/voz/token") as r:
                self.assertEqual(json.loads(r.read())["token"], "tok")

    def _post(self, path, body):
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status
        except urllib.error.HTTPError as exc:
            return exc.code

    def test_call_activity_reaches_the_office_voice_desk(self):
        self.assertEqual(self._post("/api/voz/evento", {"tipo": "pregunta", "texto": "¿Mi vuelo AA 1028 sale a tiempo?" * 20}), 200)
        ev = crisis.bus_events(1)[0]
        self.assertEqual(ev["module"], "voz")
        self.assertTrue(ev["payload"]["title"].startswith("Caller asks: ¿Mi vuelo AA 1028"))
        self.assertLessEqual(len(ev["payload"]["title"]), 160)
        desk = next(a for a in crisis.office(None)["agents"] if a["module"] == "voz")
        self.assertEqual(desk["status"], "trabajando")
        self.assertEqual(desk["href"], "/voz")

    def test_unknown_call_event_is_rejected(self):
        self.assertEqual(self._post("/api/voz/evento", {"tipo": "hack", "texto": "x"}), 400)

    def test_flights_endpoint(self):
        with mock.patch.object(monitor, "_flights_cached", return_value=FLIGHTS):
            with urllib.request.urlopen(self.base + "/api/voz/vuelos?tipo=llegadas&numero_vuelo=DL%20455") as r:
                body = json.loads(r.read())
        self.assertEqual(body["arrivals"]["vuelos"][0]["gate"], "H5")


if __name__ == "__main__":
    unittest.main()
