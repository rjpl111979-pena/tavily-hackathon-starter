"""Live feeds that need no API key: FAA airport status and NWS weather alerts.

These complement Tavily: the FAA and NWS feeds say *what is happening right now*,
Tavily finds the official pages that explain *what to do about it*.
"""

from __future__ import annotations

import json
import os
import urllib.request
import xml.etree.ElementTree as ET

from miami_ready import demo
from miami_ready.sources import AIRPORTS, NWS_ZONE

FAA_URL = "https://nasstatus.faa.gov/api/airport-status-information"
NWS_URL = "https://api.weather.gov/alerts/active?zone={zone}"
USER_AGENT = "miami-ready (hackathon demo)"

# Demo mode swaps the live FAA feed for a simulated MIA ground stop (see demo.py).
# Turn it on with --demo or MIAMI_READY_DEMO=1. NWS alerts and Tavily stay live.
DEMO = os.getenv("MIAMI_READY_DEMO") == "1"


def _get(url: str, timeout: int = 15) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _flatten(el: ET.Element) -> dict:
    """Turn one FAA delay entry into a flat dict, e.g. {'ARPT': 'MIA', 'Reason': ..., 'Departure_Max': ...}."""
    out: dict = {}
    for child in el:
        if len(child):
            prefix = child.get("Type") or child.tag
            for sub in child:
                out[f"{prefix}_{sub.tag}"] = (sub.text or "").strip()
        else:
            out[child.tag] = (child.text or "").strip()
    return out


def parse_faa(xml_bytes: bytes, airports: list[str] | None = None) -> dict:
    """Parse the FAA NAS status XML, keeping only the airports we care about."""
    wanted = set(airports or AIRPORTS)
    root = ET.fromstring(xml_bytes)
    events = []
    for delay_type in root.iter("Delay_type"):
        kind = (delay_type.findtext("Name") or "").strip()
        for entry in delay_type.iter():
            arpt = entry.findtext("ARPT")
            if arpt and entry.find("ARPT") is not None and arpt.strip() in wanted:
                events.append({"type": kind, **_flatten(entry)})
    return {
        "source": FAA_URL,
        "updated": (root.findtext("Update_Time") or "").strip(),
        "airports_checked": sorted(wanted),
        "events": events,
        "summary": "No FAA delays, ground stops or closures reported."
        if not events
        else f"{len(events)} active FAA event(s).",
    }


def airport_status(airports: list[str] | None = None) -> dict:
    """Live FAA status (delays, ground stops, closures) for MIA and nearby airports."""
    if DEMO:
        return demo.mark_simulated(parse_faa(demo.faa_xml(), airports))
    return parse_faa(_get(FAA_URL), airports)


def parse_nws(payload: dict, zone: str = NWS_ZONE) -> dict:
    alerts = []
    for feature in payload.get("features", []):
        p = feature.get("properties", {})
        alerts.append(
            {
                "event": p.get("event"),
                "severity": p.get("severity"),
                "headline": p.get("headline"),
                "instruction": p.get("instruction"),
                "expires": p.get("expires"),
                "ends": p.get("ends"),  # when the hazard ends; "expires" is when this message expires
                "url": p.get("@id"),
            }
        )
    return {
        "source": NWS_URL.format(zone=zone),
        "zone": zone,
        "alerts": alerts,
        "summary": "No active NWS alerts for Miami-Dade." if not alerts else f"{len(alerts)} active alert(s).",
    }


def weather_alerts(zone: str = NWS_ZONE) -> dict:
    """Active National Weather Service alerts for Miami-Dade County."""
    return parse_nws(json.loads(_get(NWS_URL.format(zone=zone))), zone)
