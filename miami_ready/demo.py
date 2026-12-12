"""Simulated FAA scenario for live demos: a thunderstorm ground stop at MIA.

The XML follows the real nasstatus.faa.gov format, so it goes through the same parser
as the live feed. Times are relative to now, so the scenario always looks current.
Every result is marked `simulated: true` and the agent is told to say so.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

MIAMI_TZ = ZoneInfo("America/New_York")
DEMO_SOURCE = "SIMULATED demo scenario (not real FAA data)"


def _fmt(t: datetime) -> str:
    return t.strftime("%-I:%M %p %Z")


def faa_xml(now: datetime | None = None) -> bytes:
    now = (now or datetime.now(MIAMI_TZ)).astimezone(MIAMI_TZ)
    gs_end = now + timedelta(minutes=75)
    gdp_end = now + timedelta(hours=4)
    return f"""<AIRPORT_STATUS_INFORMATION>
<Update_Time>{now.astimezone(ZoneInfo("UTC")).strftime("%a %b %d %H:%M:%S %Y GMT")}</Update_Time>
<Delay_type><Name>Ground Stops</Name><Ground_Stop_List><Program>
<ARPT>MIA</ARPT><Reason>thunderstorms</Reason><End_Time>{_fmt(gs_end)}</End_Time>
</Program></Ground_Stop_List></Delay_type>
<Delay_type><Name>Ground Delay Programs</Name><Ground_Delay_List><Ground_Delay>
<ARPT>FLL</ARPT><Reason>volume / MIA diversions</Reason><Avg>52 minutes</Avg><Max>2 hours 10 minutes</Max>
<End_Time>{_fmt(gdp_end)}</End_Time>
</Ground_Delay></Ground_Delay_List></Delay_type>
<Delay_type><Name>General Arrival/Departure Delay Info</Name><Arrival_Departure_Delay_List>
<Delay><ARPT>MIA</ARPT><Reason>TSTMS</Reason><Arrival_Departure Type="Departure"><Min>1 hour 15 minutes</Min>
<Max>1 hour 45 minutes</Max><Trend>Increasing</Trend></Arrival_Departure></Delay>
<Delay><ARPT>PBI</ARPT><Reason>VOL:Diversions from MIA</Reason><Arrival_Departure Type="Arrival"><Min>16 minutes</Min>
<Max>30 minutes</Max><Trend>Increasing</Trend></Arrival_Departure></Delay>
</Arrival_Departure_Delay_List></Delay_type>
</AIRPORT_STATUS_INFORMATION>""".encode()


def mark_simulated(status: dict) -> dict:
    return {
        **status,
        "source": DEMO_SOURCE,
        "simulated": True,
        "summary": "SIMULATED: " + status["summary"],
        "note": "Demo scenario. Tell the user clearly that this airport status is simulated, not live.",
    }
