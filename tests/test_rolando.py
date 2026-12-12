"""ROLANDO (WhatsApp agent of the crisis office) and the LoroAPI client. Offline: urllib is faked."""

import io
import json
import os
import unittest
import urllib.error
from unittest import mock

from miami_ready import crisis, monitor, whatsapp
from miami_ready.whatsapp import LoroAPI, LoroAPIError


class FakeResponse(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def fake_urlopen(captured, body=b'{"ok": true, "id": "msg_1"}'):
    def _open(req, timeout=None):
        captured.append({"url": req.full_url, "headers": dict(req.header_items()), "body": json.loads(req.data)})
        return FakeResponse(body)
    return _open


def http_error(code, body):
    return urllib.error.HTTPError("https://loroapi.com/api/v1/send", code, "err", {}, io.BytesIO(body))


ENV = {"LOROAPI_KEY": "test-key", "WHATSAPP_TO": "+1 305 555 0123, 573001234567", "ROLANDO_LANG": "es"}


class LoroClientTest(unittest.TestCase):
    def test_send_text_uses_base_url_key_header_and_digits(self):
        sent = []
        with mock.patch.dict(os.environ, ENV), mock.patch("urllib.request.urlopen", fake_urlopen(sent)):
            LoroAPI().send_text("+1 (305) 555-0123", "Hola")
        self.assertEqual(sent[0]["url"], "https://loroapi.com/api/v1/send")
        self.assertEqual(sent[0]["headers"]["X-api-key"], "test-key")
        self.assertEqual(sent[0]["body"], {"number": "13055550123", "type": "text", "text": "Hola"})

    def test_media_document_webhook_and_download_payloads(self):
        sent = []
        with mock.patch.dict(os.environ, ENV), mock.patch("urllib.request.urlopen", fake_urlopen(sent)):
            c = LoroAPI()
            c.send_media("13055550123", "image", "https://x.test/a.jpg", caption="mapa")
            c.send_media("13055550123", "audio", "https://x.test/a.ogg")
            c.send_document("13055550123", "https://x.test/plan.pdf", "plan.pdf")
            c.set_webhook("https://host.test/webhook/whatsapp")
            c.download_media({"id": "m1"})
        self.assertEqual(sent[0]["body"]["caption"], "mapa")
        self.assertEqual(sent[1]["body"]["type"], "audio")
        self.assertEqual(sent[2]["body"]["fileName"], "plan.pdf")
        self.assertEqual([s["url"].rsplit("/", 1)[1] for s in sent[3:]], ["webhook", "media"])
        self.assertEqual(sent[4]["body"], {"message": {"id": "m1"}})

    def test_errors_are_clear(self):
        with mock.patch.dict(os.environ, ENV):
            c = LoroAPI()
            with mock.patch("urllib.request.urlopen", side_effect=http_error(401, b'{"error": "Invalid API key"}')):
                with self.assertRaises(LoroAPIError) as ctx:
                    c.send_text("13055550123", "x")
            self.assertEqual(ctx.exception.status, 401)
            self.assertIn("Invalid API key", str(ctx.exception))
            with mock.patch("urllib.request.urlopen", fake_urlopen([], b'{"error": "instance disconnected"}')):
                with self.assertRaisesRegex(LoroAPIError, "instance disconnected"):
                    c.send_text("13055550123", "x")
            with self.assertRaisesRegex(LoroAPIError, "fileName"):
                c.send_document("13055550123", "https://x.test/a.exe", "a.exe")
        with mock.patch.dict(os.environ, {"LOROAPI_KEY": ""}):
            with self.assertRaisesRegex(LoroAPIError, "LOROAPI_KEY"):
                LoroAPI()

    def test_send_is_dry_run_without_config_and_reports_each_number(self):
        with mock.patch.dict(os.environ, {"LOROAPI_KEY": "", "WHATSAPP_TO": ""}):
            res = whatsapp.send("hola")
        self.assertTrue(res["dry_run"])
        self.assertIn("LOROAPI_KEY and WHATSAPP_TO", res["note"])
        calls = []

        def flaky(req, timeout=None):
            calls.append(1)
            if len(calls) == 2:
                raise http_error(400, b'{"error": "number not on WhatsApp"}')
            return FakeResponse(b'{"ok": true}')

        with mock.patch.dict(os.environ, ENV), mock.patch("urllib.request.urlopen", flaky):
            res = whatsapp.send("hola")
        self.assertEqual((res["sent"], len(res["results"])), (1, 2))
        self.assertIn("number not on WhatsApp", res["note"])


class RolandoTest(unittest.TestCase):
    def setUp(self):
        crisis.BUS.clear(); crisis.APPROVED.clear(); crisis.SENT.clear(); crisis.NOTICES.clear()
        crisis._rolando_seen[0] = crisis._seq[0]

    def pending(self, snap):
        return [p for p in crisis.proposals(snap) if p["module"] == "rolando"]

    def test_proposes_update_when_something_happens_and_sends_on_approval(self):
        snap = {"airports": {"MIA": {"status": "GROUND STOP"}}, "simulated": True, "storm": {"to": "15:30"},
                "flights": {"departures": {"summary": {"delayed": 7, "cancelled": 2}},
                            "arrivals": {"summary": {"delayed": 4, "cancelled": 1}}},
                "alerts": [{"event": "Severe Thunderstorm Warning", "severity": "Severe"}]}
        self.assertEqual(self.pending(snap), [])
        crisis.publish("faa", "faa.storm", {"title": "SIMULATED thunderstorm over MIA: ground stop until 15:30"})
        [p] = self.pending(snap)
        self.assertIn("🔴", p["detail"])
        self.assertIn("parada en tierra hasta 15:30", p["detail"])
        self.assertIn("7 salidas y 4 llegadas demoradas, 3 canceladas", p["detail"])
        self.assertIn("FAA: SIMULATED thunderstorm", p["detail"])
        with mock.patch.dict(os.environ, ENV), mock.patch("urllib.request.urlopen", fake_urlopen(sent := [])):
            res = crisis.confirm("rolando", p["id"], snap)
        self.assertEqual(res["whatsapp"]["sent"], 2)
        self.assertEqual(sent[0]["body"]["text"], p["detail"])
        self.assertEqual(self.pending(snap), [], "his own 'sent' event must not trigger another update")
        crisis.publish("vuelos", "flight.cancelled", {"title": "AA 123 to Bogota cancelled"})
        [p2] = self.pending(snap)
        self.assertIn("AA 123", p2["detail"])
        self.assertNotIn("thunderstorm", p2["detail"], "only news since the last update")

    def test_weather_and_faa_come_first_and_flight_changes_are_counted(self):
        for n in range(9):
            crisis.publish("vuelos", "flight.delayed", {"title": f"XX {n} now 1h late"})
        crisis.publish("clima", "clima.alert", {"title": "Severe Thunderstorm Warning"})
        [p] = self.pending({"airports": {}})
        self.assertIn("CLIMA: Severe Thunderstorm Warning", p["detail"])
        self.assertIn("+4 cambios más de vuelos", p["detail"])

    def test_dry_run_is_recorded_and_shown(self):
        crisis.publish("clima", "clima.alert", {"title": "Heat advisory"})
        snap = {"airports": {"MIA": {"status": "ON TIME"}}}
        [p] = self.pending(snap)
        self.assertIn("🟢", p["detail"])
        with mock.patch.dict(os.environ, {"LOROAPI_KEY": "", "WHATSAPP_TO": ""}):
            res = crisis.confirm("rolando", p["id"], snap)
        self.assertTrue(res["whatsapp"]["dry_run"])
        agent = next(a for a in crisis.office({})["agents"] if a["module"] == "rolando")
        self.assertEqual(agent["live_label"], "sent on WhatsApp")
        self.assertIn("dry run", agent["live"][0]["title"])

    def test_approved_alert_goes_out_through_rolando_in_english(self):
        snap = {"alerts": [{"event": "Hurricane Warning", "severity": "Extreme", "headline": "Hurricane warning for Miami-Dade",
                            "url": "https://nws.test/1"}]}
        alert = next(p for p in crisis.proposals(snap) if p["module"] == "alertas")
        with mock.patch.dict(os.environ, dict(ENV, ROLANDO_LANG="en")), mock.patch("urllib.request.urlopen", fake_urlopen(sent := [])):
            res = crisis.confirm("alertas", alert["id"], snap)
        self.assertEqual(res["whatsapp"]["sent"], 2)
        self.assertIn("Hurricane Warning", sent[0]["body"]["text"])

    def test_voice_desk_calls_are_not_broadcast(self):
        crisis.publish("voz", "voz.pregunta", {"title": "Caller asks: my flight to Lima?"})
        self.assertEqual(self.pending({"airports": {}}), [])

    def test_incoming_reply_shows_in_office_but_is_not_rebroadcast(self):
        crisis.whatsapp_incoming({"from": "573001234567@s.whatsapp.net", "messageType": "text", "text": "Recibido, voy al aeropuerto"})
        agent = next(a for a in crisis.office({})["agents"] if a["module"] == "rolando")
        self.assertIn("WhatsApp from +573001234567: Recibido", agent["events"][0]["text"])
        self.assertEqual(self.pending({"airports": {}}), [])


class SpanishMessageTest(unittest.TestCase):
    """The WhatsApp update reads in one language and never says a live alert has ended."""

    def setUp(self):
        crisis.BUS.clear(); crisis.APPROVED.clear(); crisis.SENT.clear(); crisis.NOTICES.clear()
        crisis._rolando_seen[0] = crisis._seq[0]

    def test_replaced_alert_is_not_reported_as_ended(self):
        a1 = {"event": "Severe Thunderstorm Warning (SIMULATED)", "url": "simulated-1", "severity": "Severe"}
        a2 = dict(a1, url="simulated-2")
        events = monitor.diff({"alerts": [a1]}, {"alerts": [a2]})
        self.assertFalse([e for e in events if e["status"] == "ENDED"])
        gone = monitor.diff({"alerts": [a1]}, {"alerts": []})
        self.assertEqual(gone[0]["text_es"], "Aviso de tormenta severa (SIMULADA): ya no está activa.")

    def test_system_events_carry_spanish_text(self):
        f = {"flight": "AA 123", "scheduled": "10:00", "city": "BOGOTA", "gate": "D5", "status": "Delayed 11:30"}
        before = {"departures": {"flights": [dict(f, state="ON TIME", delay_min=0)]}}
        now = {"departures": {"flights": [dict(f, state="DELAYED", delay_min=90)]}}
        [e] = monitor.diff({"flights": before}, {"flights": now})
        self.assertEqual(e["text_es"], "AA 123 salida a Bogota: 1h30 de retraso (demorado 11:30), puerta D5.")
        [a] = monitor.diff({}, {"alerts": [{"event": "Flood Watch", "url": "u1"}]})
        self.assertIn("Vigilancia de inundación", a["text_es"])

    def test_message_uses_spanish_titles_and_labels(self):
        snap = {"airports": {"MIA": {"status": "GROUND STOP"}}, "storm": {"to": "15:30"}, "simulated": True,
                "alerts": [{"event": "Severe Thunderstorm Warning (SIMULATED)", "severity": "Severe"}]}
        crisis.publish("faa", "faa.storm", {"title": "SIMULATED thunderstorm over MIA: ground stop until 15:30",
                                            "title_es": "SIMULADO: tormenta sobre MIA, parada en tierra hasta 15:30"})
        crisis.on_monitor_event({"source": "MIA", "status": "CANCELLED", "flight": "AA 9",
                                 "text": "AA 9 departure to Lima is cancelled.", "text_es": "AA 9 salida a Lima: cancelado."})
        with mock.patch.dict(os.environ, {"ROLANDO_LANG": "es", "ANTHROPIC_API_KEY": ""}):
            [p] = [x for x in crisis.proposals(snap) if x["module"] == "rolando"]
        d = p["detail"]
        self.assertIn("FAA: SIMULADO: tormenta sobre MIA", d)
        self.assertIn("VUELOS: AA 9 salida a Lima: cancelado.", d)
        self.assertIn("Aviso de tormenta severa (SIMULADA)", d)
        for english in ("thunderstorm", "cancelled", "WEATHER", "FLIGHTS", "Warning"):
            self.assertNotIn(english, d)

    def test_approved_alert_goes_out_in_spanish(self):
        snap = {"alerts": [{"event": "Hurricane Warning", "severity": "Extreme", "headline": "Hurricane warning for Miami-Dade",
                            "url": "https://nws.test/1"}]}
        alert = next(p for p in crisis.proposals(snap) if p["module"] == "alertas")
        self.assertEqual(alert["title_es"], "Enviar alerta de WhatsApp: Aviso de huracán")
        with mock.patch.dict(os.environ, dict(ENV, ROLANDO_LANG="es")), \
                mock.patch("urllib.request.urlopen", fake_urlopen(sent := [])):
            crisis.confirm("alertas", alert["id"], snap)
        self.assertTrue(sent[0]["body"]["text"].startswith("⚠️ *Miami Ready · Aviso de huracán*"))


if __name__ == "__main__":
    unittest.main()
