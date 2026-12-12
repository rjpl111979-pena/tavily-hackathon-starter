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
| E2 · Fuentes oficiales | 4 | 8 | 🟡 |
| E3 · Monitor y alertas | 0 | 6 | ⚪ |
| E4 · Interfaz web y mapa | 0 | 6 | ⚪ |
| E5 · Canales (WhatsApp / voz) | 0 | 4 | ⚪ |
| E6 · Calidad y pruebas | 2 | 6 | 🟡 |
| E7 · Pitch y entrega | 0 | 7 | ⚪ |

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
| F-04 | Validar que cada dominio devuelve resultados útiles en Tavily | P0 | [ ] | `roads` devolvió 0 resultados; el agente halló `floridasturnpike.com/g20` por otro lado → agregarlo a `roads` |
| F-05 | Pronóstico NWS por punto (calor / índice de calor) además de alertas | P1 | [ ] | `api.weather.gov/points/...` |
| F-06 | Cortes de luz FPL: buscar feed o mapa con datos por ZIP | P1 | [ ] | Si no hay API, Tavily extract del mapa |
| F-07 | Zonas de evacuación por dirección/ZIP (Miami-Dade GIS) | P1 | [ ] | Muy fuerte para la demo |
| F-08 | Cierres de vías: FL511 / FDOT incidentes | P2 | [ ] | |

## E3 · Monitor y alertas

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| M-01 | Comando `--watch N` que repite consultas cada N minutos | P1 | [ ] | skill `tavily-monitor` |
| M-02 | Línea base en JSON local y diff: avisar solo lo que cambió | P1 | [ ] | |
| M-03 | Suscripción por ZIP e idioma (archivo o SQLite) | P2 | [ ] | |
| M-04 | Redacción de alerta corta con Claude a partir del diff | P1 | [ ] | |
| M-05 | Aprobación humana antes de enviar cada alerta | P1 | [ ] | Punto de confianza para el jurado |
| M-06 | Historial de alertas enviadas | P2 | [ ] | |

## E4 · Interfaz web y mapa

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| W-01 | API FastAPI: `POST /ask`, `GET /airport`, `GET /alerts` | P0 | [ ] | Envuelve `ask()` y `live` |
| W-02 | Página única: caja de pregunta, respuesta en markdown, fuentes como enlaces | P0 | [ ] | |
| W-03 | Mostrar en vivo las herramientas que llama el agente (`on_tool` → SSE) | P1 | [ ] | Se ve "pensando" en la demo |
| W-04 | Tablero: estado MIA + alertas NWS arriba, siempre visible | P1 | [ ] | |
| W-05 | Selector de idioma EN / ES / HT | P1 | [ ] | |
| W-06 | Mapa con refugios abiertos y zonas de evacuación | P2 | [ ] | Leaflet |

## E5 · Canales

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| C-01 | Bot de WhatsApp: pregunta → respuesta citada | P2 | [ ] | |
| C-02 | Alertas por WhatsApp a suscriptores aprobadas por un humano (M-05) | P2 | [ ] | |
| C-03 | Entrada por voz en la web (Web Speech API) | P2 | [ ] | |
| C-04 | Respuesta hablada (TTS) | P2 | [ ] | |

## E6 · Calidad y pruebas

| ID | Tarea | Prio | Estado | Notas |
|---|---|---|---|---|
| Q-01 | Pruebas offline de parsers FAA y NWS | P0 | [x] | 6 pruebas, pasan |
| Q-02 | Pruebas del loop con cliente falso (FAA y fuente que falla) | P0 | [x] | |
| Q-03 | Pruebas de la API FastAPI | P1 | [ ] | |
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

**Ahora:** F-04 → W-01 → W-02
**Luego:** W-01 → W-02 → W-03 → W-04
**Después:** M-01 → M-02 → M-04 → M-05
**Al final:** Q-06 → P-01 → P-03 → P-06 → P-02 → P-07

## Bitácora

| Fecha | Qué pasó |
|---|---|
| 2026-12-12 | Esqueleto de Miami Ready: agente, feeds FAA/NWS, fuentes oficiales, CLI y 6 pruebas offline |
| 2026-12-12 | Backlog creado |
| 2026-12-12 | `.env` creado; llave de Claude probada y funcionando |
| 2026-12-12 | Llave de Tavily OK. Prueba de humo y 3 preguntas de demo (EN/ES/HT) funcionando con datos reales: retrasos en MIA y cierres de vías por la cumbre del G20 (14–15 dic, Doral) |
| 2026-12-12 | Servidor MCP (`miami_ready/mcp_server.py`, stdio + HTTP con token) para conectar otros agentes; 8 herramientas, probado en vivo |
