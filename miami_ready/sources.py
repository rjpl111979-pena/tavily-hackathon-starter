"""Official Miami sources the agent is allowed to search, grouped by topic.

Each topic maps to the domains Tavily search is restricted to, so answers come from
agencies, not from random blogs. Add or remove domains here; nothing else changes.
"""

from __future__ import annotations

TOPICS: dict[str, dict] = {
    "storms": {
        "label": "Hurricanes, tropical storms, heat and flood forecasts",
        "domains": ["nhc.noaa.gov", "weather.gov", "noaa.gov"],
    },
    "county": {
        "label": "Miami-Dade and city emergency orders, evacuation zones, closures",
        "domains": ["miamidade.gov", "miami.gov", "miamibeachfl.gov", "cityofdoral.com", "floridadisaster.org"],
    },
    "shelters": {
        "label": "Open shelters, cooling centers, sandbag and food distribution sites",
        "domains": ["miamidade.gov", "floridadisaster.org", "redcross.org"],
    },
    "outages": {
        "label": "Power outages and restoration estimates",
        "domains": ["fpl.com"],
    },
    "roads": {
        "label": "Road, bridge and causeway closures, traffic incidents",
        "domains": ["floridasturnpike.com", "fdot.gov", "fl511.com", "miamidade.gov"],
    },
    "airport": {
        "label": "Miami International Airport (MIA): flights, terminals, ground stops, TSA",
        "domains": ["miami-airport.com", "faa.gov", "tsa.gov", "flightaware.com"],
    },
    "help": {
        "label": "Where to get help: FEMA, SBA disaster loans, Red Cross, 311",
        "domains": ["fema.gov", "disasterassistance.gov", "sba.gov", "redcross.org", "miamidade.gov"],
    },
}

# Miami International Airport, and the nearby airports people divert to.
AIRPORTS = {"MIA": "Miami International", "FLL": "Fort Lauderdale-Hollywood", "PBI": "Palm Beach"}

# National Weather Service county zone for Miami-Dade (FIPS 12086).
NWS_ZONE = "FLC086"
