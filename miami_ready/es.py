"""Spanish wording for what the system itself generates (FAA status, NWS alert names, flight states).

NWS uses Aviso (Warning), Vigilancia (Watch) and Advertencia (Advisory) in its Spanish products.
Free text from outside (NWS headlines, web pages, field agents' findings) is not translated here.
"""

from __future__ import annotations

import re

STATUS = {"ON TIME": "operando normal", "GROUND STOP": "parada en tierra", "GROUND DELAY": "programa de demoras en tierra",
          "DELAYED": "con demoras", "CLOSED": "cerrado"}

NWS_EVENTS = {
    "Severe Thunderstorm Warning": "Aviso de tormenta severa", "Severe Thunderstorm Watch": "Vigilancia de tormenta severa",
    "Tornado Warning": "Aviso de tornado", "Tornado Watch": "Vigilancia de tornado",
    "Hurricane Warning": "Aviso de huracán", "Hurricane Watch": "Vigilancia de huracán",
    "Tropical Storm Warning": "Aviso de tormenta tropical", "Tropical Storm Watch": "Vigilancia de tormenta tropical",
    "Storm Surge Warning": "Aviso de marejada ciclónica", "Storm Surge Watch": "Vigilancia de marejada ciclónica",
    "Flash Flood Warning": "Aviso de inundación repentina", "Flood Warning": "Aviso de inundación",
    "Flood Watch": "Vigilancia de inundación", "Flood Advisory": "Advertencia de inundación",
    "Coastal Flood Advisory": "Advertencia de inundación costera", "Coastal Flood Warning": "Aviso de inundación costera",
    "Heat Advisory": "Advertencia de calor", "Excessive Heat Warning": "Aviso de calor excesivo",
    "Extreme Heat Warning": "Aviso de calor extremo", "Extreme Heat Watch": "Vigilancia de calor extremo",
    "Wind Advisory": "Advertencia de viento", "High Wind Warning": "Aviso de vientos fuertes",
    "Rip Current Statement": "Comunicado de corrientes de resaca", "High Rip Current Risk": "Riesgo alto de corrientes de resaca",
    "Special Weather Statement": "Comunicado especial del tiempo", "Dense Fog Advisory": "Advertencia de niebla densa",
    "Small Craft Advisory": "Advertencia para embarcaciones pequeñas", "Beach Hazards Statement": "Comunicado de peligros en playas",
}


def event(name: str | None) -> str:
    """NWS event name in Spanish ("Severe Thunderstorm Warning (SIMULATED)" → "Aviso de tormenta severa (SIMULADA)")."""
    name = name or "Alerta"
    sim = "(SIMULATED)" in name
    base = name.replace("(SIMULATED)", "").strip()
    return NWS_EVENTS.get(base, base) + (" (SIMULADA)" if sim else "")


_FIDS = (("Departed", "salió"), ("Arrived", "llegó"), ("Cancelled", "cancelado"), ("Delayed", "demorado"),
         ("On Time", "a tiempo"), ("Now", "ahora"), ("Boarding", "abordando"))


def fids_status(text: str | None) -> str:
    """Airport flight display status ("Now 5:46P") in Spanish ("ahora 5:46P")."""
    out = text or ""
    for en, es in _FIDS:
        out = re.sub(rf"\b{en}\b", es, out, flags=re.I)
    return out
