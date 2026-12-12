"""Offline tests for Miami Ready. Run: uv run python -m unittest discover tests"""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest import mock

from miami_ready import agent, demo, live

FAA_XML = b"""<AIRPORT_STATUS_INFORMATION><Update_Time>Sat Dec 12 18:39:40 2026 GMT</Update_Time>
<Delay_type><Name>Ground Delay Programs</Name><Ground_Delay_List><Ground_Delay><ARPT>EWR</ARPT>
<Reason>other</Reason><Avg>38 minutes</Avg><Max>9 hours</Max></Ground_Delay></Ground_Delay_List></Delay_type>
<Delay_type><Name>General Arrival/Departure Delay Info</Name><Arrival_Departure_Delay_List><Delay>
<ARPT>MIA</ARPT><Reason>OTHER:SECURITY G20</Reason><Arrival_Departure Type="Departure"><Min>31 minutes</Min>
<Max>45 minutes</Max><Trend>Increasing</Trend></Arrival_Departure></Delay></Arrival_Departure_Delay_List></Delay_type>
<Delay_type><Name>Airport Closures</Name><Airport_Closure_List><Airport><ARPT>FLL</ARPT><Reason>transient GA</Reason>
<Start>Dec 11 at 12:36 UTC.</Start><Reopen>Dec 15 at 23:59 UTC.</Reopen></Airport></Airport_Closure_List></Delay_type>
</AIRPORT_STATUS_INFORMATION>"""


class FaaTests(unittest.TestCase):
    def test_keeps_only_south_florida_airports(self):
        status = live.parse_faa(FAA_XML)
        self.assertEqual([e["ARPT"] for e in status["events"]], ["MIA", "FLL"])

    def test_mia_departure_delay_is_flattened(self):
        mia = live.parse_faa(FAA_XML, ["MIA"])["events"][0]
        self.assertEqual(mia["type"], "General Arrival/Departure Delay Info")
        self.assertEqual(mia["Departure_Max"], "45 minutes")
        self.assertEqual(mia["Departure_Trend"], "Increasing")

    def test_no_events(self):
        status = live.parse_faa(FAA_XML, ["PBI"])
        self.assertEqual(status["events"], [])
        self.assertIn("No FAA delays", status["summary"])


class DemoTests(unittest.TestCase):
    def test_demo_ground_stop_at_mia(self):
        with mock.patch.object(live, "DEMO", True), mock.patch.object(live, "_get") as get:
            status = live.airport_status()
        get.assert_not_called()  # demo mode never touches the network
        self.assertTrue(status["simulated"])
        self.assertTrue(status["summary"].startswith("SIMULATED"))
        stop = status["events"][0]
        self.assertEqual((stop["type"], stop["ARPT"], stop["Reason"]), ("Ground Stops", "MIA", "thunderstorms"))
        self.assertEqual({e["ARPT"] for e in status["events"]}, {"MIA", "FLL", "PBI"})

    def test_live_mode_is_not_simulated(self):
        with mock.patch.object(live, "DEMO", False), mock.patch.object(live, "_get", return_value=FAA_XML):
            self.assertNotIn("simulated", live.airport_status())


class NwsTests(unittest.TestCase):
    def test_parses_alerts(self):
        payload = {"features": [{"properties": {"event": "Hurricane Warning", "severity": "Extreme",
                                                "headline": "Hurricane Warning for Miami-Dade"}}]}
        out = live.parse_nws(payload)
        self.assertEqual(out["alerts"][0]["event"], "Hurricane Warning")
        self.assertEqual(out["zone"], "FLC086")


def _block(**kw):
    return SimpleNamespace(**kw)


class AgentLoopTests(unittest.TestCase):
    def test_airport_question_calls_faa_then_answers(self):
        claude = mock.Mock()
        claude.messages.create.side_effect = [
            SimpleNamespace(content=[_block(type="tool_use", id="t1", name="mia_airport_status", input={})]),
            SimpleNamespace(content=[_block(type="tool_use", id="t2", name="search_official",
                                            input={"query": "MIA security delay", "topic": "airport", "time_range": "day"})]),
            SimpleNamespace(content=[_block(type="text", text="MIA departures are delayed 31-45 min.")]),
        ]
        tavily = mock.Mock()
        tavily.search.return_value = {"results": []}
        with mock.patch.object(live, "_get", return_value=FAA_XML):
            answer = agent.ask("Is MIA delayed?", client=claude, tavily=tavily)

        self.assertEqual(answer.text, "MIA departures are delayed 31-45 min.")
        self.assertEqual([c["name"] for c in answer.tool_calls], ["mia_airport_status", "search_official"])
        kwargs = tavily.search.call_args.kwargs
        self.assertIn("miami-airport.com", kwargs["include_domains"])
        self.assertEqual(kwargs["time_range"], "day")

    def test_failed_source_becomes_error_result(self):
        claude = mock.Mock()
        claude.messages.create.side_effect = [
            SimpleNamespace(content=[_block(type="tool_use", id="t1", name="weather_alerts", input={})]),
            SimpleNamespace(content=[_block(type="text", text="Could not confirm alerts.")]),
        ]
        with mock.patch.object(live, "_get", side_effect=TimeoutError("NWS down")):
            answer = agent.ask("Storm?", client=claude, tavily=mock.Mock())
        # messages: [user question, assistant tool_use, user tool_result, assistant answer]
        sent = claude.messages.create.call_args.kwargs["messages"][2]["content"][0]["content"]
        self.assertIn("NWS down", sent)
        self.assertEqual(answer.text, "Could not confirm alerts.")


if __name__ == "__main__":
    unittest.main()
