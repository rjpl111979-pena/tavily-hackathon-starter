// Simulación del día de demo: de los vuelos sintéticos a "dónde está cada avión a la hora t".
// Todo es función pura del tiempo (minutos desde la medianoche local), así el slider puede ir adelante y atrás.
// Las trayectorias son sintéticas sobre geometría real: pista 07/25 (OurAirports) y rodajes de OSM.
import type { Airport, Filler, SceneData, SceneFlight, XY } from "./types";

export type Kind = "narrow" | "wide" | "turboprop";
type Dims = { len: number; span: number; kind: Kind };
const TYPES: Record<string, Dims> = {
  A318: { len: 31.4, span: 34.1, kind: "narrow" }, A319: { len: 33.8, span: 35.8, kind: "narrow" },
  A320: { len: 37.6, span: 35.8, kind: "narrow" }, A20N: { len: 37.6, span: 35.8, kind: "narrow" },
  A320N: { len: 37.6, span: 35.8, kind: "narrow" }, A321: { len: 44.5, span: 35.8, kind: "narrow" },
  A21N: { len: 44.5, span: 35.8, kind: "narrow" }, B737: { len: 33.6, span: 35.8, kind: "narrow" },
  B738: { len: 39.5, span: 35.8, kind: "narrow" }, B739: { len: 42.1, span: 35.8, kind: "narrow" },
  B38M: { len: 39.5, span: 35.9, kind: "narrow" }, B39M: { len: 42.2, span: 35.9, kind: "narrow" },
  E190: { len: 36.2, span: 28.7, kind: "narrow" }, E195: { len: 38.7, span: 28.7, kind: "narrow" },
  AT72: { len: 27.2, span: 27.1, kind: "turboprop" }, AT76: { len: 27.2, span: 27.1, kind: "turboprop" },
  ATR72: { len: 27.2, span: 27.1, kind: "turboprop" }, DH8D: { len: 32.8, span: 28.4, kind: "turboprop" },
  A332: { len: 58.8, span: 60.3, kind: "wide" }, A333: { len: 63.7, span: 60.3, kind: "wide" },
  A339: { len: 63.7, span: 64.0, kind: "wide" }, B788: { len: 56.7, span: 60.1, kind: "wide" },
  B789: { len: 62.8, span: 60.1, kind: "wide" }, B763: { len: 54.9, span: 47.6, kind: "wide" },
};
export const dimsOf = (t: string | null | undefined): Dims => TYPES[(t ?? "").toUpperCase()] ?? TYPES.A320;

// ---------- geometría ----------
export const toRad = (d: number) => (d * Math.PI) / 180;
/** Rumbo geográfico (rad, 0 = norte, horario) de un vector ENU. */
export const headingOf = (dx: number, dy: number) => Math.atan2(dx, dy);
export const fwd = (h: number): XY => [Math.sin(h), Math.cos(h)];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const smooth = (t: number) => t * t * (3 - 2 * t);
export function lerpAngle(a: number, b: number, t: number) {
  let d = ((b - a + Math.PI) % (2 * Math.PI)) - Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}

export class Path {
  pts: XY[];
  cum: number[];
  length: number;
  constructor(pts: XY[]) {
    this.pts = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.05);
    if (this.pts.length === 1) this.pts.push([this.pts[0][0] + 0.01, this.pts[0][1]]);
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.pts[i - 1], b = this.pts[i];
      this.cum.push(this.cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    this.length = this.cum[this.cum.length - 1];
  }
  at(s: number): XY {
    s = Math.max(0, Math.min(this.length, s));
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < s) i++;
    const a = this.pts[i - 1], b = this.pts[i];
    const seg = this.cum[i] - this.cum[i - 1] || 1;
    const t = (s - this.cum[i - 1]) / seg;
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  }
  /** Rumbo suavizado: dirección entre s-w y s+w (las esquinas se redondean al girar). */
  heading(s: number, w = 9): number {
    const a = this.at(s - w), b = this.at(s + w);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.01) {
      const p = this.pts, n = p.length;
      return headingOf(p[n - 1][0] - p[n - 2][0], p[n - 1][1] - p[n - 2][1]);
    }
    return headingOf(b[0] - a[0], b[1] - a[1]);
  }
}

// ---------- tiempo ----------
/** "2027-01-23T15:05:00-06:00" → minutos locales desde la medianoche del día de demo (día siguiente: +1440). */
export function minOf(iso: string | null | undefined, day: string): number | null {
  if (!iso || iso.length < 16) return null;
  const m = Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
  const d = iso.slice(0, 10);
  return d === day ? m : d > day ? m + 1440 : m - 1440;
}
export const hhmm = (m: number) => {
  const x = ((Math.floor(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};
export const parseHHMM = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

// ---------- plan por rotación ----------
export type Phase = "approach" | "rollout" | "taxi_in" | "parked" | "pushback" | "taxi_out" | "lineup" | "takeoff" | "climb";
export type Plan = {
  id: string; arr?: SceneFlight; dep?: SceneFlight; type: string; dims: Dims; standRef: string; remote: boolean;
  center: XY; nose: number; // posición y rumbo en la puerta
  tArrStart: number | null; tTouch: number | null; tRollEnd: number | null; tInBlock: number | null;
  tOffBlock: number | null; tPushEnd: number | null; tTaxiStart: number | null; tLineUp: number | null;
  tRoll: number | null; tAirborne: number | null; tGone: number | null;
  arrPath: Path | null; depPath: Path | null; rollLen: number; tail: XY; filler?: Filler;
};
export type AcState = { x: number; y: number; alt: number; h: number; phase: Phase; pitch: number };

export const APPROACH_KM = 11;
const APPROACH_MIN = (APPROACH_KM * 1000) / 75 / 60; // a 75 m/s (~145 kt)
const GLIDE = Math.tan(toRad(3));

type Rwy = { thr: XY; u: XY; h: number; len: number; ident: string };
export function runwayFor(ap: Airport, ident: string): Rwy {
  const r = ap.runways.find((x) => x.main) ?? ap.runways[0];
  const le = r.le ?? r.line[0], he = r.he ?? r.line[r.line.length - 1];
  const len = Math.hypot(he[0] - le[0], he[1] - le[1]);
  const u07: XY = [(he[0] - le[0]) / len, (he[1] - le[1]) / len];
  return ident === "25"
    ? { thr: he, u: [-u07[0], -u07[1]], h: headingOf(-u07[0], -u07[1]), len, ident }
    : { thr: le, u: u07, h: headingOf(u07[0], u07[1]), len, ident };
}

export const flightStatus = (f?: SceneFlight) => {
  if (!f) return "ok";
  if (f.status === "cancelled") return "cancelled";
  if (f.status === "delayed" || (f.delay_min ?? 0) >= 15) return "delayed";
  return "ok";
};
export const STATUS_COLOR: Record<string, string> = { ok: "#3ddc84", delayed: "#ffb000", cancelled: "#ff4d4f" };

export function buildPlans(d: SceneData): { plans: Plan[]; rwy: Rwy } {
  const ap = d.airport;
  const ident = d.runway_in_use?.ident ?? "07";
  const rwy = runwayFor(ap, ident);
  const stands = new Map<string, { stop: XY; nose: number; remote: boolean }>();
  for (const g of ap.gates) stands.set(String(g.ref), { stop: g.stop, nose: toRad(g.nose_heading_deg), remote: false });
  for (const r of ap.remote_stands) stands.set(r.ref, { stop: r.stop, nose: toRad(r.nose_heading_deg), remote: true });

  // Rotaciones: llegada + salida del mismo avión (rotation_id); el resto, sueltas.
  const rot = new Map<string, { arr?: SceneFlight; dep?: SceneFlight }>();
  for (const f of d.flights) {
    if (f.diverted_to) continue;
    const k = f.rotation_id || f.flight_id || f.flight_no;
    const r = rot.get(k) ?? {};
    if (f.direction === "ARR") r.arr = f; else r.dep = f;
    rot.set(k, r);
  }
  const occupancy = new Map<string, [number, number][]>();
  const free = (ref: string, a: number, b: number) =>
    !(occupancy.get(ref) ?? []).some(([x, y]) => a < y + 4 && x < b + 4);
  const take = (ref: string, a: number, b: number) => occupancy.set(ref, [...(occupancy.get(ref) ?? []), [a, b]]);

  const raw = [...rot.entries()].map(([id, r]) => {
    const arrOk = r.arr && r.arr.status !== "cancelled";
    const depOk = r.dep && r.dep.status !== "cancelled";
    const tInBlock = arrOk ? minOf(r.arr!.est_arr, d.day) : null;
    const tOffBlock = depOk ? minOf(r.dep!.est_dep, d.day) : null;
    const start = tInBlock ?? 0; // sin llegada en los datos: pernoctó en la puerta
    const end = tOffBlock ?? 24 * 60 + 60; // sin salida (o cancelada): se queda
    return { id, ...r, arrOk, depOk, tInBlock, tOffBlock, start, end };
  }).filter((r) => (r.arr || r.dep) && (r.arrOk || r.dep) && r.end > r.start)
    .sort((a, b) => a.start - b.start);

  const plans: Plan[] = [];
  for (const r of raw) {
    const f = r.dep ?? r.arr!;
    const type = (r.dep?.aircraft_type || r.arr?.aircraft_type || "A320").toUpperCase();
    const dims = dimsOf(type);
    // Puerta: la de la salida (o la de la llegada); si está ocupada o no existe, una remota libre.
    let standRef = String(r.dep?.gate ?? r.arr?.gate ?? "");
    if (!stands.has(standRef) || !free(standRef, r.start, r.end)) {
      const alt = [...stands.keys()].sort((a, b) => Number(stands.get(b)!.remote) - Number(stands.get(a)!.remote))
        .find((k) => free(k, r.start, r.end));
      if (!alt) continue;
      standRef = alt;
    }
    take(standRef, r.start, r.end);
    const st = stands.get(standRef)!;
    const fv = fwd(st.nose);
    const center: XY = [st.stop[0] - fv[0] * (dims.len / 2 + 1), st.stop[1] - fv[1] * (dims.len / 2 + 1)];
    const routes = ap.taxi?.stands?.[standRef] ?? {};
    const tail: XY = (routes.tail as unknown as XY) ?? [center[0] - fv[0] * 60, center[1] - fv[1] * 60];

    const p: Plan = {
      id: r.id, arr: r.arr, dep: r.dep, type, dims, standRef, remote: st.remote, center, nose: st.nose, tail,
      tArrStart: null, tTouch: null, tRollEnd: null, tInBlock: r.tInBlock, tOffBlock: r.tOffBlock, tPushEnd: null,
      tTaxiStart: null, tLineUp: null, tRoll: null, tAirborne: null, tGone: null, arrPath: null, depPath: null,
      rollLen: 0,
    };
    // Llegada: aproximación por la cabecera en uso, toma a 350 m del umbral, salida rápida real, rodaje a la puerta.
    if (r.arrOk && r.tInBlock !== null) {
      const route = routes[`arr_${ident}`];
      const touch: XY = [rwy.thr[0] + rwy.u[0] * 350, rwy.thr[1] + rwy.u[1] * 350];
      const exit = ap.taxi?.runway_heads?.[ident]?.exit ?? [rwy.thr[0] + rwy.u[0] * 1800, rwy.thr[1] + rwy.u[1] * 1800];
      const pts: XY[] = [touch, exit, ...(route ?? [tail]), center];
      p.arrPath = new Path(pts);
      p.rollLen = Math.hypot(exit[0] - touch[0], exit[1] - touch[1]);
      const taxiIn = Math.max(3, r.arr?.taxi_in_min ?? 6);
      p.tTouch = r.tInBlock - taxiIn;
      p.tRollEnd = p.tTouch + 0.75;
      p.tArrStart = p.tTouch - APPROACH_MIN;
    }
    // Salida: push-back hasta la calle, giro, rodaje real a la cabecera, alineación, carrera y ascenso.
    if (r.depOk && r.tOffBlock !== null) {
      const route = routes[`dep_${ident}`];
      const entry = ap.taxi?.runway_heads?.[ident]?.entry ?? rwy.thr;
      p.depPath = new Path([...(route ?? [tail]), entry]);
      const taxiOut = Math.max(6, r.dep?.taxi_out_min ?? 12);
      p.tPushEnd = r.tOffBlock + 2.2;
      p.tTaxiStart = p.tPushEnd + 0.6;
      p.tLineUp = r.tOffBlock + taxiOut - 1.1;
      if (p.tLineUp < p.tTaxiStart + 2) p.tLineUp = p.tTaxiStart + 2;
      p.tRoll = p.tLineUp + 0.5;
      p.tAirborne = p.tRoll + 0.7;
      p.tGone = p.tAirborne + 2.2;
    }
    plans.push(p);
  }
  // Relleno: turbohélices estacionados todo el día en remotas libres (en los vuelos del día no hay ATR).
  for (const f of d.fillers ?? []) {
    const ref = [...stands.keys()].filter((k) => stands.get(k)!.remote).find((k) => free(k, 0, 1500));
    if (!ref) break;
    take(ref, 0, 1500);
    const st = stands.get(ref)!, dims = dimsOf(f.aircraft_type), fv = fwd(st.nose);
    plans.push({
      id: f.id, type: f.aircraft_type, dims, standRef: ref, remote: true, nose: st.nose, filler: f,
      center: [st.stop[0] - fv[0] * (dims.len / 2 + 1), st.stop[1] - fv[1] * (dims.len / 2 + 1)], tail: st.stop,
      tArrStart: null, tTouch: null, tRollEnd: null, tInBlock: null, tOffBlock: null, tPushEnd: null, tTaxiStart: null,
      tLineUp: null, tRoll: null, tAirborne: null, tGone: null, arrPath: null, depPath: null, rollLen: 0,
    });
  }
  return { plans, rwy };
}

/** Estado de un avión a la hora t (min). null = no está en la escena. */
export function stateAt(p: Plan, t: number, rwy: Rwy): AcState | null {
  const parked = (): AcState => ({ x: p.center[0], y: p.center[1], alt: 0, h: p.nose, phase: "parked", pitch: 0 });
  // antes de llegar
  if (p.tArrStart !== null && t < p.tInBlock!) {
    if (t < p.tArrStart) return null;
    if (t < p.tTouch!) { // aproximación final con senda de 3°
      const k = (p.tTouch! - t) / (p.tTouch! - p.tArrStart); // 1 → 0
      const d = 350 + k * APPROACH_KM * 1000;
      const flare = Math.max(0, d - 350);
      return { x: rwy.thr[0] + rwy.u[0] * (350 - k * APPROACH_KM * 1000), y: rwy.thr[1] + rwy.u[1] * (350 - k * APPROACH_KM * 1000),
        alt: flare * GLIDE + 0.5, h: rwy.h, phase: "approach", pitch: toRad(-1) };
    }
    const path = p.arrPath!;
    let s: number, phase: Phase;
    if (t < p.tRollEnd!) { // frenada: de 70 m/s a 10 m/s
      const u = (t - p.tTouch!) / (p.tRollEnd! - p.tTouch!);
      s = p.rollLen * (1 - (1 - u) * (1 - u)); phase = "rollout";
    } else {
      const u = clamp01((t - p.tRollEnd!) / (p.tInBlock! - p.tRollEnd!));
      s = p.rollLen + (path.length - p.rollLen) * (u < 0.92 ? u / 0.92 * 0.97 : 0.97 + 0.03 * smooth((u - 0.92) / 0.08));
      phase = "taxi_in";
    }
    const [x, y] = path.at(s);
    let h = path.heading(s);
    // los últimos metros entran de frente a la puerta
    const left = path.length - s;
    if (left < 25) h = lerpAngle(h, p.nose, 1 - left / 25);
    return { x, y, alt: 0, h, phase, pitch: 0 };
  }
  if (p.tArrStart === null && p.tOffBlock === null) return parked();
  if (p.tOffBlock === null || t < p.tOffBlock) {
    if (p.tInBlock === null && p.tOffBlock !== null && t < p.tOffBlock - 24 * 60) return null;
    return parked();
  }
  // salida
  if (t < p.tPushEnd!) { // push-back marcha atrás hasta la calle de rodaje
    const u = smooth(clamp01((t - p.tOffBlock) / (p.tPushEnd! - p.tOffBlock)));
    const x = lerp(p.center[0], p.tail[0], u), y = lerp(p.center[1], p.tail[1], u);
    return { x, y, alt: 0, h: p.nose, phase: "pushback", pitch: 0 };
  }
  const path = p.depPath!;
  if (t < p.tTaxiStart!) {
    const u = smooth(clamp01((t - p.tPushEnd!) / (p.tTaxiStart! - p.tPushEnd!)));
    return { x: p.tail[0], y: p.tail[1], alt: 0, h: lerpAngle(p.nose, path.heading(10), u), phase: "pushback", pitch: 0 };
  }
  if (t < p.tLineUp!) {
    const u = clamp01((t - p.tTaxiStart!) / (p.tLineUp! - p.tTaxiStart!));
    const s = path.length * (u < 0.08 ? 0.5 * u * u / 0.08 : u - 0.04) / 0.96;
    const [x, y] = path.at(s);
    return { x, y, alt: 0, h: path.heading(s), phase: "taxi_out", pitch: 0 };
  }
  const entry = path.at(path.length);
  if (t < p.tRoll!) { // alinear en el eje
    const u = smooth(clamp01((t - p.tLineUp!) / (p.tRoll! - p.tLineUp!)));
    return { x: entry[0], y: entry[1], alt: 0, h: lerpAngle(path.heading(path.length), rwy.h, u), phase: "lineup", pitch: 0 };
  }
  const tr = (t - p.tRoll!) * 60; // s
  const rollS = (p.tAirborne! - p.tRoll!) * 60;
  if (t < p.tAirborne!) { // carrera: aceleración constante hasta 80 m/s
    const a = 80 / rollS;
    const d = 0.5 * a * tr * tr;
    return { x: entry[0] + rwy.u[0] * d, y: entry[1] + rwy.u[1] * d, alt: 0, h: rwy.h, phase: "takeoff", pitch: tr > rollS - 6 ? toRad(4) : 0 };
  }
  if (t > p.tGone!) return null;
  const d0 = 40 * rollS; // distancia de la carrera (0.5·80·T)
  const tc = (t - p.tAirborne!) * 60;
  const d = d0 + 85 * tc;
  return { x: entry[0] + rwy.u[0] * d, y: entry[1] + rwy.u[1] * d, alt: Math.min(2500, tc * 9 + tc * tc * 0.05),
    h: rwy.h, phase: "climb", pitch: toRad(9) };
}

/** Vuelo "de cara" del avión a la hora t: la llegada hasta calzos, después la salida. */
export function flightAt(p: Plan, t: number): SceneFlight | undefined {
  if (p.arr && p.tInBlock !== null && t < p.tInBlock) return p.arr;
  return p.dep ?? p.arr;
}

/** Simple sun for Miami in December. Elevation in rad. */
export function sunAt(min: number) {
  const h = min / 60;
  const day = (h - 7.0) / (17.6 - 7.0); // Miami in December: sunrise ~07:00, sunset ~17:35
  const elev = Math.sin(Math.PI * day) * toRad(41);
  const az = toRad(lerp(110, 250, clamp01(day))); // del este-sureste al oeste-suroeste
  return { elev, az, daylight: clamp01(Math.sin(Math.PI * day) * 3 + 0.15) };
}
