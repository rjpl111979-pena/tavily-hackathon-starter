"""ROLANDO answering on WhatsApp (miami_ready/chat.py) and the agent loop. Offline: no Claude, Tavily or LoroAPI calls."""

import json
import os
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from types import SimpleNamespace as NS
from unittest import mock

from miami_ready import agent, chat, crisis, server
from miami_ready.agent import Answer

ENV = {"ANTHROPIC_API_KEY": "a", "TAVILY_API_KEY": "t", "LOROAPI_KEY": "l", "WHATSAPP_TO": "+593959299875",
       "WHATSAPP_ALLOW": ""}
ME = "593959299875@s.whatsapp.net"


class FakeAsk:
    def __init__(self, text="Según la FAA, MIA opera normal.\nhttps://nasstatus.faa.gov", exc=None):
        self.text, self.exc, self.calls = text, exc, []

    def __call__(self, question, history=None, style=""):
        self.calls.append({"question": question, "history": history, "style": style})
        if self.exc:
            raise self.exc
        return Answer(text=self.text, tool_calls=[{"name": "mia_airport_status"}], seconds=3.2)


class ChatTest(unittest.TestCase):
    def setUp(self):
        chat._histories.clear(); chat._last_seen.clear(); crisis.BUS.clear()
        self.sent = []
        self.env = mock.patch.dict(os.environ, ENV)
        self.env.start()
        self.loro = mock.patch.object(chat.whatsapp.LoroAPI, "send_text", lambda _s, to, text: self.sent.append((to, text)))
        self.loro.start()

    def tearDown(self):
        self.env.stop(); self.loro.stop()

    def last_office_event(self):
        return crisis.bus_events(1)[0]["payload"]["title"]

    def test_answers_and_remembers_the_conversation(self):
        ask = FakeAsk()
        self.assertEqual(chat.handle({"from": ME, "messageType": "text", "text": "¿Está retrasado MIA?"}, ask=ask), "answered")
        self.assertEqual(self.sent, [("593959299875", ask.text)])
        self.assertIn("WhatsApp", ask.calls[0]["style"])
        self.assertEqual(ask.calls[0]["history"], [])
        chat.handle({"from": ME, "text": "¿y en Fort Lauderdale?"}, ask=ask)
        self.assertEqual([m["content"] for m in ask.calls[1]["history"]], ["¿Está retrasado MIA?", ask.text])
        self.assertIn("Answered +593959299875", self.last_office_event())

    def test_only_allowed_numbers_get_answers(self):
        ask = FakeAsk()
        self.assertEqual(chat.handle({"from": "13055550000", "text": "hola"}, ask=ask), "ignored: not allowed")
        self.assertEqual((ask.calls, self.sent), ([], []))
        with mock.patch.dict(os.environ, {"WHATSAPP_ALLOW": "*"}):
            self.assertEqual(chat.handle({"from": "13055550000", "text": "hola"}, ask=ask), "answered")

    def test_missing_keys_are_reported_in_the_office_not_to_the_person(self):
        with mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": ""}):
            self.assertEqual(chat.handle({"from": ME, "text": "hola"}, ask=FakeAsk()), "skipped: missing ANTHROPIC_API_KEY")
        self.assertEqual(self.sent, [])
        self.assertIn("missing ANTHROPIC_API_KEY", self.last_office_event())

    def test_own_number_media_and_errors(self):
        self.assertTrue(chat.handle({"from": ME, "instanceNumber": "593959299875", "text": "eco"}, ask=FakeAsk()).startswith("ignored"))
        self.assertEqual(chat.handle({"from": ME, "messageType": "audio", "mediaUrl": "x"}, ask=FakeAsk()), "asked for text")
        self.assertIn("solo puedo leer mensajes de texto", self.sent[-1][1])
        self.assertEqual(chat.handle({"from": ME, "text": "hola"}, ask=FakeAsk(exc=RuntimeError("boom"))), "error: RuntimeError")
        self.assertIn("911", self.sent[-1][1])
        self.assertIn("Could not answer", self.last_office_event())

    def test_webhook_answers_in_background(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        done = threading.Event()
        with mock.patch.object(chat, "handle_async", lambda body: (chat.handle(body, ask=FakeAsk()), done.set())):
            req = urllib.request.Request(f"http://127.0.0.1:{httpd.server_address[1]}/webhook/whatsapp", method="POST",
                                         data=json.dumps({"from": ME, "text": "¿hay refugios?"}).encode())
            with urllib.request.urlopen(req) as r:
                self.assertEqual(json.loads(r.read()), {"ok": True})
        httpd.shutdown()
        self.assertTrue(done.wait(5))
        self.assertEqual(self.sent[0][0], "593959299875")


class AgentLoopTest(unittest.TestCase):
    def test_history_is_sent_and_last_turn_keeps_tools_but_forbids_calls(self):
        calls = []

        def create(**kw):
            calls.append(kw)
            last = kw.get("tool_choice") == {"type": "none"}
            block = NS(type="text", text="final") if last else NS(type="tool_use", id=f"t{len(calls)}", name="mia_airport_status", input={})
            return NS(content=[block], stop_reason="end_turn" if last else "tool_use")

        client = NS(messages=NS(create=create))
        with mock.patch.object(agent.live, "airport_status", return_value={"events": []}):
            ans = agent.ask("¿y FLL?", client=client, tavily=object(), max_turns=3,
                            history=[{"role": "user", "content": "¿MIA?"}, {"role": "assistant", "content": "Normal."}],
                            style="WHATSAPP RULES")
        self.assertEqual(ans.text, "final")
        self.assertTrue(all(c["tools"] == agent.TOOLS for c in calls))
        self.assertEqual([c.get("tool_choice") for c in calls], [None, None, {"type": "none"}])
        self.assertEqual(calls[0]["messages"][0]["content"], "¿MIA?")
        self.assertIn("WHATSAPP RULES", calls[0]["system"])
        self.assertEqual(calls[0]["max_tokens"], 16000)


if __name__ == "__main__":
    unittest.main()
