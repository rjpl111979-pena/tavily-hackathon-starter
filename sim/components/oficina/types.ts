// Contrato de GET /oficina/state (base/api/oficina.py, ADR-048) y disposición de la sala.
export type AgentStatus = "vigilando" | "trabajando" | "aprobacion";
export type OfiEvent = { id?: string; ts?: string; topic: string; module: string; text: string; flight_no?: string | null };
export type InboxItem = {
  module: string; label: string; id: string; option_id?: string | null; title: string; detail?: string;
  by?: string | null; at?: string | null; action: "confirm" | "approve"; href: string; flight_no?: string | null;
};
/** Lo que el agente ya dejó hecho y sigue vigente (WEB: avisos que el pasajero ve ahora). No se aprueba. */
export type LiveItem = { id: string; title: string; at?: string | null; severity?: string | null };
export type OfiAgent = {
  module: string; label: string; role: string; watches: string; href: string; status: AgentStatus; pending: number;
  events: OfiEvent[]; last_event_age_s: number | null; loaded: boolean; error: string | null;
  live?: LiveItem[]; live_count?: number; live_label?: string | null;
};
export type OfiState = {
  now: string; demo: boolean; agents: OfiAgent[]; inbox: InboxItem[]; events: OfiEvent[];
  counts: { agents: number; pending: number; working: number }; synthetic: boolean;
};

/** Personaje (Quaternius CC0, public/escena/humans), color y puesto de cada agente. Sala centrada en el origen:
 *  el videowall está en -Z, los puestos miran hacia él y el Jefe de OCC queda al fondo (+Z) viéndolos a todos.
 *  Doce puestos en dos filas al tresbolillo (6 adelante, 6 atrás, cada 4 m, corridas 2 m entre sí y centradas en la
 *  sala): cada agente de la fila A sale por el hueco entre dos puestos de la fila B. En la mesa del Jefe cada uno tiene
 *  su lugar frente a su propio puesto (cada 2 m, de -11 a 11), así las etiquetas no se encimen aunque todos esperen a
 *  la vez. WEB va al final de la fila B, junto a TURISTA: los dos son la cara de la aerolínea hacia el pasajero. */
export type Seat = { module: string; color: string; human: string; seat: [number, number]; spot: [number, number] };
const ROW_A = -2.4, ROW_B = 2.4, MEET_A = 5.7, MEET_B = 5.0;
export const JEFE_POS: [number, number] = [0, 10]; // atrás de la mesa de pie: su burbuja no tapa a quien espera
const A = (x: number): Pick<Seat, "seat" | "spot"> => ({ seat: [x, ROW_A], spot: [x, MEET_A] });
const B = (x: number): Pick<Seat, "seat" | "spot"> => ({ seat: [x, ROW_B], spot: [x, MEET_B] });
export const SEATS: Seat[] = [
  { module: "faa", color: "#4ea1ff", human: "man_suit", ...A(-11) },
  { module: "clima", color: "#22d3ee", human: "woman", ...A(-7) },
  { module: "vuelos", color: "#3ddc84", human: "man", ...A(-3) },
  { module: "refugios", color: "#c04dff", human: "woman_casual", ...A(1) },
  { module: "energia", color: "#ffb000", human: "woman_a", ...A(5) },
  { module: "vias", color: "#ff6b6b", human: "woman", ...A(9) },
  { module: "rampa", color: "#f97316", human: "man", ...B(-9) },
  { module: "carga", color: "#a3e635", human: "man_suit", ...B(-5) },
  { module: "alertas", color: "#2dd4bf", human: "woman_a", ...B(-1) },
  { module: "ayudas", color: "#818cf8", human: "man", ...B(3) },
  { module: "pasajeros", color: "#f472b6", human: "woman_casual", ...B(7) },
  { module: "web", color: "#e2e8f0", human: "man_suit", ...B(11) },
  // VOZ: atención al cliente por voz (página /voz). Cierra la fila A junto a WEB: los dos hablan con el pasajero.
  { module: "voz", color: "#d9b86a", human: "woman", ...A(13) },
  // ROLANDO: puesto de comunicaciones en la esquina del fondo, cerca del Jefe; manda los WhatsApp que el Jefe aprueba.
  { module: "rolando", color: "#25d366", human: "man_suit", seat: [-12, 8.6], spot: [-13, 5.6] },
];
export const JEFE_COLOR = "#ffd166";
export const colorOf = (module: string) => (module === "occ" ? JEFE_COLOR : SEATS.find((s) => s.module === module)?.color ?? "#9aa7b5");

export const STATUS_LABEL: Record<AgentStatus, string> = { vigilando: "Watching", trabajando: "Working", aprobacion: "Needs your OK" };

export type View = "sala" | "muro" | "jefe";
