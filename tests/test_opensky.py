"""Offline tests for the OpenSky (ADS-B) layer. Run: uv run python -m unittest discover tests"""

from __future__ import annotations

import unittest
from unittest import mock

from miami_ready import opensky

# OpenSky state vector: icao24, callsign, country, time_position, last_contact, lon, lat, baro_alt,
# on_ground, velocity, true_track, vertical_rate, sensors, geo_alt, squawk, spi, position_source
SWA = ["a1b2c3", "SWA3449 ", "United States", 1, 1797106200, -80.255, 25.80, 40.0, False, 78.0, 268.0, -3.5, None, 38.0]
N_REG = ["a00001", "N192A   ", "United States", 1, 1797106200, -80.30, 25.83, 900.0, False, 33.0, 10.0, 0.0, None, None]
PARKED = ["a00002", "AAL100  ", "United States", 1, 1797106200, -80.28, 25.79, 0.0, True, 0.0, 90.0, 0.0, None, None]
FLIGHTS = {"arrivals": {"flights": [{"flight": "WN 3449", "city": "KANSAS CITY", "airline": "Southwest",
                                     "scheduled": "2026-12-12T15:10", "status": "On Time", "gate": "G12"}]},
           "departures": {"flights": []}}


class FlightNumberTests(unittest.TestCase):
    def test_airline_callsigns(self):
        self.assertEqual(opensky.flight_number("AAL2843"), "AA 2843")
        self.assertEqual(opensky.flight_number("AMX420 "), "AM 420")
        self.assertEqual(opensky.flight_number("DAL0077"), "DL 77")

    def test_private_and_unknown(self):
        self.assertIsNone(opensky.flight_number("N192A"))
        self.assertIsNone(opensky.flight_number("ZZZ123"))
        self.assertIsNone(opensky.flight_number(""))


class ParseTests(unittest.TestCase):
    def test_skips_parked_and_matches_board(self):
        out = opensky.parse_states({"time": 1797106213, "states": [N_REG, PARKED, SWA]}, FLIGHTS)
        self.assertEqual([a["callsign"] for a in out["aircraft"]], ["SWA3449", "N192A"])  # nearest first, no parked
        swa = out["aircraft"][0]
        self.assertEqual(swa["flight"], "WN 3449")
        self.assertEqual(swa["mia"]["city"], "KANSAS CITY")
        self.assertEqual(swa["mia"]["kind"], "arrival")
        self.assertEqual(swa["alt_m"], 38)  # geometric altitude preferred
        self.assertEqual(out["matched"], 1)
        self.assertIsNone(out["aircraft"][1]["mia"])

    def test_cache_and_stale_fallback(self):
        opensky._cache.update(t=0.0, data=None)
        with mock.patch.object(opensky, "_fetch", return_value=({"time": 1, "states": [SWA]}, "399")) as f:
            first = opensky.airborne()
            opensky.airborne()
        self.assertEqual(f.call_count, 1)  # second call served from cache
        self.assertTrue(first["ok"])
        self.assertEqual(first["credits_left"], "399")
        with mock.patch.object(opensky, "_fetch", side_effect=TimeoutError()):
            stale = opensky.airborne(max_age=0)
        self.assertTrue(stale["ok"])
        self.assertTrue(stale["stale"])
        self.assertEqual(len(stale["aircraft"]), 1)


if __name__ == "__main__":
    unittest.main()
