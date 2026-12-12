"""Offline tests for the monitor and the MIA flight board parser. Run: uv run python -m unittest discover tests"""

from __future__ import annotations

import copy
import unittest
from datetime import datetime

from miami_ready import flights, monitor

FIDS = """
<tr class="flightData1" id="AA 1028_2026-12-12T12:51:00_ARUBA_row">
<td class="flightData" id="American Airlines"><img title="American Airlines" alt="American Airlines"></td>
<td class="flightData">1028</td><td class="flightData">ARUBA</td><td class="flightData">12:51P&nbsp;12-12-26</td>
<td class="flightData" id="AA 1028_2026-12-12T12:51:00_status"><font class="delayed"> Departed 12:43P </td>
<td class="flightData" id="AA 1028_2026-12-12T12:51:00_gate">E7</td><td class="flightData" id="AA 1028_2026-12-12T12:51:00_terminal">E</td></tr>
<tr class="flightData2" id="AA 327_2026-12-12T10:10:00_SAN SALVADOR_row">
<td class="flightData" id="American Airlines"><img title="American Airlines"></td>
<td class="flightData">327</td><td class="flightData">SAN SALVADOR</td><td class="flightData">10:10A</td>
<td class="flightData" id="AA 327_2026-12-12T10:10:00_status"><font class="now"> Now 1:06P </td>
<td class="flightData" id="AA 327_2026-12-12T10:10:00_gate">D2</td><td class="flightData" id="AA 327_2026-12-12T10:10:00_terminal">D</td></tr>
<tr class="flightData1" id="G6 614_2026-12-12T23:50:00_CAP HAITIEN_row">
<td class="flightData" id="Sunrise"><img title="Sunrise Airways"></td>
<td class="flightData">614</td><td class="flightData">CAP HAITIEN</td><td class="flightData">11:50P</td>
<td class="flightData"><font class="now"> Now 12:20A </font></td></tr>
"""


class FlightsTests(unittest.TestCase):
    def setUp(self):
        self.rows = {f["flight"]: f for f in flights.parse_fids(FIDS, "departure")}

    def test_parses_row(self):
        f = self.rows["AA 327"]
        self.assertEqual((f["city"], f["gate"], f["terminal"], f["airline"]), ("SAN SALVADOR", "D2", "D", "American Airlines"))

    def test_new_estimate_is_a_delay(self):
        self.assertEqual(self.rows["AA 327"]["state"], "DELAYED")
        self.assertEqual(self.rows["AA 327"]["delay_min"], 176)

    def test_departed_early_has_no_delay(self):
        self.assertEqual(self.rows["AA 1028"]["state"], "DEPARTED")
        self.assertEqual(self.rows["AA 1028"]["delay_min"], 0)

    def test_estimate_past_midnight(self):
        self.assertEqual(self.rows["G6 614"]["delay_min"], 30)

    def test_summary_window(self):
        s = flights.summarize(list(self.rows.values()), now=datetime(2026, 12, 12, 11, 0), window_h=3)
        self.assertEqual(s["scheduled"], 2)  # 10:10 (within the hour before) and 12:51
        self.assertEqual(s["worst"][0]["flight"], "AA 327")


def snap(mia="ON TIME", flight_state="ON TIME", delay=0, alerts=()):
    return {
        "airports": {"MIA": {"code": "MIA", "name": "Miami International", "status": mia,
                             "level": monitor.LEVEL[monitor.SEVERITY[mia]], "details": []}},
        "alerts": list(alerts),
        "flights": {"departures": {"flights": [{"flight": "AA 1", "scheduled": "2026-12-12T14:00", "city": "BOGOTA",
                                                "state": flight_state, "delay_min": delay, "status": "Now 3:30P", "gate": "D4"}]},
                    "arrivals": {"flights": []}},
    }


class DiffTests(unittest.TestCase):
    def test_quiet_first_run_reports_nothing(self):
        self.assertEqual(monitor.diff(None, snap()), [])

    def test_ground_stop_and_recovery(self):
        stop = monitor.diff(snap(), snap(mia="GROUND STOP"))
        self.assertEqual((stop[0]["status"], stop[0]["level"]), ("GROUND STOP", "urgent"))
        back = monitor.diff(snap(mia="GROUND STOP"), snap())
        self.assertIn("back to normal", back[0]["text"])

    def test_flight_crosses_one_hour_delay_once(self):
        e = monitor.diff(snap(delay=20), snap(flight_state="DELAYED", delay=90))
        self.assertEqual(e[0]["status"], "DELAYED")
        self.assertIn("1h30", e[0]["text"])
        self.assertEqual(monitor.diff(snap(delay=90), snap(delay=95)), [])

    def test_new_and_ended_alerts(self):
        hw = {"event": "Hurricane Warning", "severity": "Extreme", "headline": "Hurricane Warning", "url": "u1"}
        new = monitor.diff(snap(), snap(alerts=[hw]))
        self.assertEqual((new[0]["source"], new[0]["level"]), ("NWS", "urgent"))
        ended = monitor.diff(snap(alerts=[hw]), snap())
        self.assertEqual(ended[0]["status"], "ENDED")

    def test_cancellation(self):
        e = monitor.diff(snap(), copy.deepcopy(snap(flight_state="CANCELLED")))
        self.assertEqual((e[0]["status"], e[0]["level"]), ("CANCELLED", "urgent"))


if __name__ == "__main__":
    unittest.main()
