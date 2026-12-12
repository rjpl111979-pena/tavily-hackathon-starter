// Contract of GET /api/scene/mia (miami_ready/scene.py), adapted from SkyAI. Coordenadas ENU en metros: x = este, y = norte.
export type XY = [number, number];

export type Runway = {
  ref: string; width_m: number; line: XY[]; main?: boolean; disused?: boolean;
  le?: XY; he?: XY; length_m?: number; heading_deg?: number; le_ident?: string; he_ident?: string;
};
export type Gate = { ref: string; pos: XY; stop: XY; nose_heading_deg: number; bridge_end?: XY };
export type RemoteStand = { ref: string; stop: XY; nose_heading_deg: number; added?: string };
export type Poly = { poly: XY[]; center?: XY; name?: string; height_m?: number; mro?: boolean };
export type Airport = {
  icao: string; name: string; bbox_m: [number, number, number, number]; attribution: string[];
  origin?: { lat: number; lon: number }; // lat/lon of the ENU origin (x = 0, y = 0)
  runways: Runway[];
  taxiways: { ref: string | null; width_m: number; line: XY[] }[];
  aprons: Poly[]; terminals: Poly[]; hangars: Poly[]; helipads: Poly[];
  gates: Gate[]; remote_stands: RemoteStand[];
  jet_bridges: { line: XY[] }[];
  windsocks: { pos: XY }[];
  taxi: {
    runway_heads: Record<string, { exit: XY | null; entry: XY }>;
    stands: Record<string, Record<string, XY[]>>;
  };
};
export type SceneFlight = {
  flight_id: string; flight_no: string; direction: "ARR" | "DEP"; origin: string; dest: string;
  sched_dep: string; sched_arr: string; est_dep: string; est_arr: string; status: string;
  gate: string | null; delay_min: number | null; delay_cause: string | null; rotation_id: string | null;
  aircraft_type: string | null; aircraft_model?: string | null; registration: string | null;
  taxi_in_min?: number | null; taxi_out_min?: number | null; turnaround_min?: number | null;
  diverted_to?: string | null; seats?: number | null; synthetic: boolean;
};
export type SceneEvent = {
  id?: string; ts?: string; at?: string; topic: string; module: string; text: string;
  flight_no?: string | null; gate?: string | null; live?: boolean; simulated?: boolean;
  /** Solo web.notice_published: título del aviso que muestra la pantalla pública de la escena. */
  board?: string | null;
};
export type Weather = {
  raw: string; wind_dir_deg: number | string | null; wind_kt: number | null; flight_category: string;
  visibility?: string | null; temp_c?: number | null; synthetic?: boolean; source?: string;
};
export type SceneData = {
  airport: Airport; now: string; clock_start: string; day: string; demo: boolean;
  storm: { from: string; to: string; label: string } | null;
  weather: Weather | null;
  runway_in_use: { ident: "07" | "25"; reason: string };
  flights_source: string; synthetic: boolean;
  flights: SceneFlight[]; events: SceneEvent[]; beats: SceneEvent[]; attribution: string[];
  fillers?: Filler[];
};
/** Turbohélice estacionado de relleno (matrícula sintética, sin vuelo ni marca). */
export type Filler = { id: string; registration: string; aircraft_type: string; aircraft_model?: string | null; note: string };

/** Dónde trabaja cada agente en /aeropuerto. "occ": fila de consolas del OCC frente a la ventana; "ops": segunda fila
 *  del OCC (despacho y revenue: el centro de operaciones); el resto, un puesto de campo (Outposts.tsx) en el lugar
 *  del aeropuerto donde se hace ese oficio. */
export type AgentPlace = "occ" | "ops" | "fuel" | "carga" | "web" | "turista";
export const AGENTS = [
  { module: "faa", label: "FAA · TOWER", color: "#4ea1ff", human: "man_suit", where: "occ" },
  { module: "clima", label: "WEATHER", color: "#22d3ee", human: "woman", where: "occ" },
  { module: "vuelos", label: "FLIGHTS", color: "#3ddc84", human: "man", where: "occ" },
  { module: "refugios", label: "SHELTERS", color: "#c04dff", human: "woman_casual", where: "occ" },
  { module: "energia", label: "POWER", color: "#ffb000", human: "woman_a", where: "occ" },
  { module: "vias", label: "ROADS", color: "#ff4d4f", human: "man_suit", where: "occ" },
  { module: "alertas", label: "ALERTS", color: "#2dd4bf", human: "woman_a", where: "ops" },
  { module: "ayudas", label: "AID", color: "#818cf8", human: "man", where: "ops" },
  { module: "rampa", label: "RAMP", color: "#f97316", human: "man", where: "fuel" },
  { module: "carga", label: "CARGO", color: "#a3e635", human: "man_suit", where: "carga" },
  { module: "web", label: "NOTICES", color: "#e2e8f0", human: "woman", where: "web" },
  { module: "pasajeros", label: "PASSENGERS", color: "#f472b6", human: "woman_casual", where: "turista" },
] as const;
export type AgentModule = (typeof AGENTS)[number]["module"];

/** Puestos de campo (ENU, metros, plano de SAL; `heading`: hacia dónde mira el agente, grados geográficos). Ubicación
 *  ilustrativa, como la torre y el OCC:
 *  - fuel: caseta de rampa FUERA del pavimento, pegada al borde de la plataforma oeste y mirando hacia ella; el camión
 *    cisterna queda sobre la plataforma, cerca de la posición remota R6. Nunca una oficina en medio de la plataforma.
 *  - carga: caseta al borde de la rampa de carga (fuera del pavimento), con contenedores (ULD) sobre carretillas.
 *  - web: pantalla pública de avisos del lado público del terminal, junto a LLEGADAS (TURISTA): la ven los pasajeros, no la rampa.
 *  - turista: módulo de información en la salida de llegadas, del lado ciudad del edificio principal. */
export const OUTPOSTS: Record<Exclude<AgentPlace, "occ" | "ops">, { pos: XY; heading: number; sign: string }> = {
  fuel: { pos: [30, 178], heading: 180, sign: "RAMP · REMOTE STANDS" },
  carga: { pos: [-1190, -300], heading: 90, sign: "CARGO RAMP" },
  web: { pos: [1150, -190], heading: 270, sign: "PASSENGER NOTICES" },
  turista: { pos: [1168, -178], heading: 270, sign: "ARRIVALS" },
};

/** Tópico del bus → agente de la escena (crew.* es TRIPULA; flight.landed lo sigue TURNO). */
export const TOPIC_AGENT: Record<string, AgentModule> = {
  faa: "faa", flight: "vuelos", vuelos: "vuelos", clima: "clima", nws: "clima", refugios: "refugios", energia: "energia",
  vias: "vias", alertas: "alertas", ayudas: "ayudas", rampa: "rampa", carga: "carga", web: "web", pasajeros: "pasajeros",
};
