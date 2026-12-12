# Backlog · Miami Ready

**Track:** 3 · Ready for Anything (Build Day Miami, Claude + Tavily)
**Producto:** asistente con respuestas citadas y de fuentes oficiales sobre tormentas, calor, cortes de luz, cierres de vías, refugios y el aeropuerto MIA, en inglés, español y criollo haitiano.
**Última actualización:** 2026-12-12

**Estados:** `[ ]` pendiente · `[~]` en curso · `[x]` hecho · `[-]` descartado
**Prioridad:** **P0** = sin esto no hay demo · **P1** = suma puntos con el jurado · **P2** = si sobra tiempo

---

## Resumen

| Épica | Hechas | Total | Estado |
|---|---|---|---|
| E0 · Setup y llaves | 4 | 5 | 🟡 |
| E1 · Núcleo del agente | 7 | 9 | 🟡 |
| E2 · Fuentes oficiales | 6 | 9 | 🟡 |
| E3 · Monitor y alertas | 2 | 6 | 🟡 |
| E4 · Interfaz web y mapa | 5 | 6 | 🟡 |
| E5 · Canales (WhatsApp / voz) | 0 | 4 | ⚪ |
| E6 · Calidad y pruebas | 3 | 6 | 🟡 |
| E7 · Pitch y entrega | 0 | 7 | ⚪ |
| E8 · Extras del equipo | 5 | 5 | 🟢 |

---

## E0 · Setup y llaves

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| S-01 | Clonar el starter e instalar dependencias (`uv sync`) | P0 | [x] | `.venv` creado |
| S-02 | Esqueleto `miami_ready/` (agente, feeds, fuentes, CLI) | P0 | [x] | commit `2060966` |
| S-03 | Crear `.env` con `ANTHROPIC_API_KEY` y `TAVILY_API_KEY` | P0 | [x] | Ambas probadas 2026-12-12 |
| S-04 | Prueba de humo: `uv run quickstart/claude.py "What shipped in AI this week?"` | P0 | [x] | 4 herramientas · 18 s |
| S-05 | Repo propio en GitHub (fork o remoto nuevo) para entregar | P0 | [ ] | Necesario para el envío final |

## E1 · Núcleo del agente

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| A-01 | Loop de herramientas Claude + Tavily (`ask()`) | P0 | [x] | `agent.py` |
| A-02 | Herramienta `search_official` restringida por tema a dominios oficiales | P0 | [x] | |
| A-03 | Herramienta `read_page` (Tavily extract, máx. 5 URLs) | P0 | [x] | |
| A-04 | Herramientas en vivo `mia_airport_status` (FAA) y `weather_alerts` (NWS) | P0 | [x] | sin llave |
| A-05 | Prompt de sistema: idioma del usuario, citar fuentes, "qué hacer ahora" primero, 911 | P0 | [x] | |
| A-06 | CLI con `--airport`, `--alerts` y pregunta libre | P0 | [x] | |
| A-07 | Probar con llaves reales las 3 preguntas de la demo (EN / ES / Kreyòl) y ajustar prompt | P0 | [x] | `demo/en.txt` 11 s · `demo/es.txt` 24 s · `demo/ht.txt` 41 s |
| A-08 | Respuesta estructurada (acción, hechos, fuentes, frescura) para que la web la pinte | P1 | [ ] | JSON además del texto |
| A-09 | Usar `tavily.research()` para preguntas amplias ("¿cómo me preparo para la temporada?") | P2 | [ ] | skill `tavily-research` |

## E2 · Fuentes oficiales

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| F-01 | Mapa de temas → dominios (`sources.py`) | P0 | [x] | storms, county, shelters, outages, roads, airport, help |
| F-02 | Feed FAA NAS status para MIA/FLL/PBI | P0 | [x] | |
| F-03 | Feed NWS alertas zona FLC086 (Miami-Dade) | P0 | [x] | |
| F-04 | Validar que cada dominio devuelve resultados útiles en Tavily | P0 | [x] | 7 temas con resultados; se agregó `floridasturnpike.com` (vías) y `cityofdoral.com` (condado) |
| F-05 | Pronóstico NWS por punto (calor / índice de calor) además de alertas | P1 | [ ] | `api.weather.gov/points/...` |
| F-06 | Cortes de luz FPL: buscar feed o mapa con datos por ZIP | P1 | [ ] | Si no hay API, Tavily extract del mapa |
| F-07 | Zonas de evacuación por dirección/ZIP (Miami-Dade GIS) | P1 | [ ] | Muy fuerte para la demo |
| F-08 | Cierres de vías: FL511 / FDOT incidentes | P2 | [ ] | |
| F-09 | Aviones reales en el aire cerca de MIA (OpenSky ADS-B, sin llave, 400 consultas/día, caché 90 s) | P1 | [x] | `opensky.py`, `GET /api/air`; capa "LIVE ADS-B" y vista "Sky (live)" en el 3D |

## E3 · Monitor y alertas

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| M-01 | Monitor que revisa cada 60 s | P1 | [x] | `miami_ready/monitor.py` |
| M-02 | Avisar solo lo que cambió (FAA, NWS, clima, páginas nuevas vía Tavily) | P1 | [x] | |
| M-03 | Suscripción por ZIP e idioma (archivo o SQLite) | P2 | [ ] | |
| M-04 | Redacción de alerta corta con Claude a partir del diff | P1 | [ ] | |
| M-05 | Aprobación humana antes de enviar cada alerta | P1 | [~] | Bandeja de la oficina de crisis: se aprueba y registra; el envío real no está conectado |
| M-06 | Historial de alertas enviadas | P2 | [ ] | |

## E4 · Interfaz web y mapa

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| W-01 | Servidor del tablero: `/api/state`, `/airport`, `/alerts`, `/ask` | P0 | [x] | `python -m miami_ready.server` → :8787 |
| W-02 | Tablero: MIA ahora, salidas/llegadas, clima, caja de preguntas | P0 | [x] | `miami_ready/web/` |
| W-03 | Mostrar en vivo cada fuente que consulta el agente y las páginas oficiales leídas | P1 | [x] | `POST /ask/stream` (NDJSON) + prueba |
| W-04 | MIA/FLL/PBI + alertas NWS siempre visibles | P1 | [x] | |
| W-05 | Ejemplos en EN / ES / HT y respuesta con formato (títulos, listas) | P1 | [x] | El agente ya responde en el idioma de la pregunta |
| W-06 | Mapa con refugios abiertos y zonas de evacuación | P2 | [ ] | Leaflet |

## E5 · Canales

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| C-01 | Bot de WhatsApp: pregunta → respuesta citada | P2 | [ ] | |
| C-02 | Alertas por WhatsApp a suscriptores aprobadas por un humano (M-05) | P2 | [ ] | |
| C-03 | Entrada por voz | P2 | [~] | Jarvis llama a `/ask` con `"voice": true` |
| C-04 | Respuesta hablada (TTS) | P2 | [ ] | |

## E6 · Calidad y pruebas

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| Q-01 | Pruebas offline de parsers FAA y NWS | P0 | [x] | 6 pruebas, pasan |
| Q-02 | Pruebas del loop con cliente falso (FAA y fuente que falla) | P0 | [x] | |
| Q-03 | Pruebas del servidor del tablero | P1 | [x] | `tests/test_server.py`; 27 pruebas offline pasan en total |
| Q-04 | Set de 10 preguntas de evaluación con respuesta esperada y fuente esperada | P1 | [ ] | Correr antes del pitch |
| Q-05 | Manejo de feeds caídos o lentos (timeout, mensaje claro, sin inventar) | P1 | [ ] | |
| Q-06 | Respuestas de respaldo grabadas por si falla el wifi en la demo | P0 | [~] | Primeras 3 en `demo/` (texto); falta grabar en video |

## E7 · Pitch y entrega

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| P-01 | Guion de demo de 3 minutos (ver abajo) | P0 | [ ] | |
| P-02 | Ensayar la demo dos veces de punta a punta | P0 | [ ] | |
| P-03 | Slide o README con problema, solución, arquitectura y skills de Tavily usadas | P0 | [ ] | El jurado valora apilar 2–3 skills |
| P-04 | Diagrama de arquitectura (fuentes → Tavily/feeds → Claude → canales) | P1 | [ ] | |
| P-05 | Video corto de respaldo de la demo | P1 | [ ] | |
| P-06 | Actualizar `miami_ready/README.md` con lo construido | P0 | [ ] | |
| P-07 | Enviar el proyecto (repo + video + descripción) | P0 | [ ] | Confirmar hora límite con el host |

## E8 · Extras ya construidos (otra sesión del equipo)

| ID | Qué | Estado | Dónde |
|---|---|---|---|
| X-01 | Tablero de vuelos de MIA en vivo (WebFIDS del aeropuerto) | [x] | `flights.py` |
| X-02 | Botón "Simulate storm": tormenta simulada sobre MIA, marcada como simulación | [x] | `storm.py`, `demo.py` |
| X-03 | Servidor MCP para que otros agentes usen Miami Ready | [x] | `mcp_server.py` |
| X-04 | Réplica 3D de MIA y oficina de crisis con 12 agentes que proponen acciones | [x] | `sim/` (Next.js, :3710), `crisis.py` |
| X-05 | Versión hablada para Jarvis | [x] | `server.py` (`voice`) |

---

## Guion de demo (borrador)

1. **El problema (20 s):** en un huracán la información está repartida entre NHC, el condado, FPL, FDOT y el aeropuerto, y mucha gente no lee inglés.
2. **Pregunta en español (40 s):** "¿Hay refugios abiertos en Hialeah y está cerrada la 836?" → se ven las herramientas llamadas y las fuentes oficiales citadas.
3. **Aeropuerto (30 s):** "Is MIA delayed right now, and why?" → FAA en vivo + avisos de MIA/TSA.
4. **Criollo haitiano (30 s):** misma pregunta de refugios en Kreyòl.
5. **Monitor (40 s):** cambio detectado → alerta redactada → humano la aprueba.
6. **Cierre (20 s):** solo fuentes oficiales, siempre con enlace, en el idioma de la persona.

## Riesgos

| Riesgo | Mitigación |
|---|---|
| Sin créditos o llaves al inicio | Compartir una llave por equipo (S-03); usar `--airport` / `--alerts`, que no la necesitan |
| Día sin alertas reales en Miami | Respuestas y diffs grabados (Q-06); explicar que el sistema responde "no hay alertas" con la fuente |
| Feeds oficiales caídos o lentos | Timeouts y mensaje claro (Q-05) |
| Wifi del evento inestable | Video de respaldo (P-05) |

## Orden sugerido

**Ahora:** Q-04 → Q-05 → P-01 (guion con el G20 y el botón de tormenta)
**Luego:** F-05 → F-07 → M-04
**Después:** W-06 → C-01
**Al final:** Q-06 → P-01 → P-03 → P-06 → P-02 → P-07

## Bitácora

| Fecha | Qué pasó |
|---|---|
| 2026-12-12 | Esqueleto de Miami Ready: agente, feeds FAA/NWS, fuentes oficiales, CLI y 6 pruebas offline |
| 2026-12-12 | Backlog creado |
| 2026-12-12 | `.env` creado; llave de Claude probada y funcionando |
| 2026-12-12 | Llave de Tavily OK. Prueba de humo y 3 preguntas de demo (EN/ES/HT) funcionando con datos reales: retrasos en MIA y cierres de vías por la cumbre del G20 (14–15 dic, Doral) |
| 2026-12-12 | Servidor MCP (`miami_ready/mcp_server.py`, stdio + HTTP con token) para conectar otros agentes; 8 herramientas, probado en vivo |
| 2026-12-12 | Se borró la web FastAPI duplicada; sus mejoras (pasos en vivo, páginas leídas, formato, ejemplos EN/ES/HT) pasaron al tablero de :8787. Backlog al día con lo construido en paralelo |
| 2026-12-12 | OpenSky: ~50 aviones reales en el aire alrededor de MIA, ~10 cruzados con su vuelo del aeropuerto; en el 3D en celeste/dorado con vista "Sky (live)" |
