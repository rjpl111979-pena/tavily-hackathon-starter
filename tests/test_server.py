"""Offline tests for the Miami Ready HTTP server. Run: uv run python -m unittest discover tests"""

from __future__ import annotations

import json
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

from miami_ready import live, server

MIA_DELAY = {"events": [{"type": "General Arrival/Departure Delay Info", "ARPT": "MIA", "Reason": "OTHER:SECURITY G20",
                         "Departure_Min": "31 minutes", "Departure_Max": "45 minutes", "Departure_Trend": "Increasing"}]}
MIA_GROUND_STOP = {"simulated": True, "events": [{"type": "Ground Stops", "ARPT": "MIA", "Reason": "thunderstorms",
                                                  "End_Time": "2:59 PM EST"}]}


class VoiceTextTests(unittest.TestCase):
    def test_departure_delay(self):
        text = server.voice_airport_text(MIA_DELAY)
        self.assertIn("departure delays of 31 minutes to 45 minutes", text)
        self.assertIn("security g20", text)

    def test_simulated_ground_stop_is_announced(self):
        text = server.voice_airport_text(MIA_GROUND_STOP)
        self.assertTrue(text.startswith("Simulated demo data."))
        self.assertIn("a ground stop because of thunderstorms until 2:59 PM EST", text)

    def test_no_events(self):
        self.assertIn("no delays", server.voice_airport_text({"events": []}))


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def _get(self, path):
        with urllib.request.urlopen(self.base + path) as r:
            return r.headers, json.loads(r.read())

    def test_airport_has_speakable_text_and_cors(self):
        with mock.patch.object(live, "airport_status", return_value=MIA_DELAY):
            headers, body = self._get("/airport")
        self.assertEqual(headers["Access-Control-Allow-Origin"], "*")
        self.assertTrue(body["ok"])
        self.assertIn("Miami International", body["texto"])

    def test_ask_without_keys_says_what_is_missing(self):
        req = urllib.request.Request(self.base + "/ask", data=b'{"question": "Is MIA delayed?"}', method="POST")
        with mock.patch.dict("os.environ", {"ANTHROPIC_API_KEY": "", "TAVILY_API_KEY": ""}):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req)
        self.assertEqual(ctx.exception.code, 503)
        self.assertIn("ANTHROPIC_API_KEY", json.loads(ctx.exception.read())["texto"])

    def test_ask_stream_sends_each_step_then_the_answer(self):
        from miami_ready import agent

        def fake_ask(question, on_tool=None, **_):
            on_tool("mia_airport_status", {}, {"summary": "1 active FAA event(s).",
                                               "source": "https://nasstatus.faa.gov/api/airport-status-information"})
            on_tool("search_official", {"query": "MIA", "topic": "airport"}, {"results": [{"url": "https://x.gov/a"}]})
            on_tool("read_page", {"urls": ["https://x.gov/a"]}, {"results": [{"url": "https://x.gov/a"}]})
            return agent.Answer(text="MIA has delays.", tool_calls=[{}, {}, {}], seconds=1.23)

        req = urllib.request.Request(self.base + "/ask/stream", data=b'{"question": "Is MIA delayed?"}', method="POST")
        with mock.patch.dict("os.environ", {"ANTHROPIC_API_KEY": "x", "TAVILY_API_KEY": "y"}), \
                mock.patch.object(agent, "ask", fake_ask):
            with urllib.request.urlopen(req) as r:
                self.assertIn("ndjson", r.headers["Content-Type"])
                events = [json.loads(line) for line in r.read().decode().splitlines()]
        self.assertEqual([e["type"] for e in events], ["tool", "tool", "tool", "answer"])
        self.assertEqual(events[0]["urls"], ["https://nasstatus.faa.gov/api/airport-status-information"])
        self.assertEqual(events[1]["summary"], "1 result(s)")
        self.assertEqual(events[1]["urls"], [])  # search hits are not listed as pages read
        self.assertEqual(events[2]["urls"], ["https://x.gov/a"])
        self.assertEqual(events[3]["text"], "MIA has delays.")


if __name__ == "__main__":
    unittest.main()
