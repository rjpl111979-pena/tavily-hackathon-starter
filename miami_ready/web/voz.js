// Miami Ready voice agent page. The ElevenLabs agent (miami_ready/voice.py) calls the client tools
// below; each one reads public data from this same server and returns it to the agent as text.
(() => {
  const $ = (id) => document.getElementById(id);
  const boton = $("boton"), botonTexto = $("boton-texto"), estado = $("estado"), chat = $("chat"), herr = $("herr");
  let conversacion = null;

  const NOMBRES = {
    estado_aeropuerto: "Estado de MIA (FAA)",
    alertas_clima: "Alertas del clima (NWS)",
    buscar_vuelos: "Vuelos de MIA",
    preguntar_miami_ready: "Fuentes oficiales (Claude + Tavily)",
  };

  // Tell the crisis office (VOICE desk) what is happening on this call. Best effort, never blocks the call.
  function avisarOficina(tipo, texto = "") {
    const body = JSON.stringify({ tipo, texto: String(texto).slice(0, 140) });
    if (!navigator.sendBeacon?.("/api/voz/evento", new Blob([body], { type: "application/json" }))) {
      fetch("/api/voz/evento", { method: "POST", headers: { "Content-Type": "application/json" }, body }).catch(() => {});
    }
  }

  async function pedir(url, opciones) {
    const r = await fetch(url, opciones);
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.texto || `HTTP ${r.status}`);
    return data;
  }

  // Every tool reports to the side panel and never throws: the agent gets a short, safe error instead.
  function herramienta(nombre, fn) {
    return async (params = {}) => {
      const li = agregar(herr, "herr-item cargando", `${NOMBRES[nombre]}…`);
      avisarOficina("herramienta", NOMBRES[nombre]);
      try {
        const resultado = await fn(params);
        li.className = "herr-item ok";
        li.textContent = NOMBRES[nombre];
        return typeof resultado === "string" ? resultado : JSON.stringify(resultado);
      } catch (err) {
        li.className = "herr-item error";
        li.textContent = `${NOMBRES[nombre]}: no disponible`;
        console.warn(nombre, err);
        return "ERROR: la fuente no respondió en este momento. Dilo al cliente y sugiere consultar la fuente oficial.";
      }
    };
  }

  const clientTools = {
    estado_aeropuerto: herramienta("estado_aeropuerto", async () => {
      const d = await pedir("/airport");
      return { resumen: d.texto, simulado: !!d.simulated, actualizado: d.updated, fuente: "FAA" };
    }),
    alertas_clima: herramienta("alertas_clima", async () => {
      const d = await pedir("/alerts");
      const alertas = (d.alerts || []).slice(0, 5).map((a) => ({
        evento: a.event, gravedad: a.severity, titular: a.headline, hasta: a.ends || a.expires,
        instrucciones: (a.instruction || "").slice(0, 400),
      }));
      return { fuente: "Servicio Nacional de Meteorología (NWS)", total: (d.alerts || []).length, alertas,
               nota: alertas.length ? undefined : "No hay alertas activas para Miami-Dade." };
    }),
    buscar_vuelos: herramienta("buscar_vuelos", async ({ numero_vuelo = "", tipo = "ambos", solo_problemas = false }) => {
      const q = new URLSearchParams({ tipo, numero_vuelo, solo_problemas: solo_problemas ? "1" : "0" });
      const { ok, ...d } = await pedir(`/api/voz/vuelos?${q}`);
      return d;
    }),
    preguntar_miami_ready: herramienta("preguntar_miami_ready", async ({ pregunta = "" }) => {
      const d = await pedir("/ask", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: pregunta, voice: true }),
      });
      return d.texto;
    }),
  };

  function agregar(lista, clase, texto) {
    lista.querySelector(".vacio")?.remove();
    const li = document.createElement("li");
    li.className = clase;
    li.textContent = texto;
    lista.append(li);
    lista.scrollTop = lista.scrollHeight;
    return li;
  }

  function ponerEstado(texto, modo) {
    estado.textContent = texto;
    document.body.dataset.modo = modo;
  }

  async function iniciar() {
    boton.disabled = true;
    ponerEstado("Pidiendo permiso para el micrófono…", "conectando");
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      boton.disabled = false;
      return ponerEstado("Sin acceso al micrófono. Permítelo en el navegador y vuelve a intentarlo.", "error");
    }
    ponerEstado("Conectando con el agente…", "conectando");
    try {
      const { token } = await pedir("/api/voz/token");
      conversacion = await ElevenLabsClient.Conversation.startSession({
        conversationToken: token,
        connectionType: "webrtc",
        clientTools,
        onConnect: () => {
          botonTexto.textContent = "Colgar";
          boton.setAttribute("aria-pressed", "true");
          ponerEstado("Conectado. Habla cuando quieras.", "escuchando");
        },
        onDisconnect: () => terminar("Conversación terminada."),
        onError: (mensaje) => { console.error(mensaje); ponerEstado("Hubo un problema con la conexión.", "error"); },
        onModeChange: ({ mode }) => ponerEstado(mode === "speaking" ? "El agente está hablando…" : "Te escucho…",
                                                mode === "speaking" ? "hablando" : "escuchando"),
        onMessage: ({ message, role }) => {
          agregar(chat, role === "user" ? "yo" : "agente", message);
          if (role === "user") avisarOficina("pregunta", message);
        },
      });
    } catch (err) {
      console.error(err);
      conversacion = null;
      ponerEstado(err.message.includes("not configured") ? "El agente de voz todavía no está configurado."
                  : "No se pudo conectar con el agente. Inténtalo de nuevo.", "error");
    } finally {
      boton.disabled = false;
    }
  }

  function terminar(texto) {
    if (conversacion) avisarOficina("fin");
    conversacion = null;
    botonTexto.textContent = "Hablar";
    boton.setAttribute("aria-pressed", "false");
    ponerEstado(texto, "inactivo");
  }

  boton.addEventListener("click", async () => {
    if (conversacion) {
      boton.disabled = true;
      await conversacion.endSession().catch(() => {});
      boton.disabled = false;
      return terminar("Conversación terminada.");
    }
    iniciar();
  });

  if (typeof ElevenLabsClient === "undefined") {
    boton.disabled = true;
    ponerEstado("No se pudo cargar la librería de voz. Revisa tu conexión a internet.", "error");
  }
})();
