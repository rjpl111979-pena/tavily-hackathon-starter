"use client";
// /aeropuerto — "OCC en el aeropuerto": SAL (MSLP) en 3D con el plano real de OSM, los vuelos sintéticos del día
// animados con reloj acelerado, la sala del OCC con sus ocho agentes a la vista de la plataforma (seis en la fila de
// consolas y DESPACHO y REVENUE junto al Jefe) y cuatro agentes de campo donde se hace su oficio (Outposts.tsx).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, PerformanceMonitor, QuadraticBezierLine } from "@react-three/drei";
import * as THREE from "three";
type OrbitControlsImpl = { target: THREE.Vector3; update: () => void; getAzimuthalAngle: () => number };
import { Fleet, type SimClock } from "./Fleet";
import { Ground, OCC_HEADING, OCC_POS } from "./Ground";
import { agentWorld, Occ, OCC_FLOOR, occToWorld, preloadOcc, type AgentBubble } from "./Occ";
import { Outposts } from "./Outposts";
import { Weather, stormLevel } from "./Weather";
import { loadModelSet, type ModelSet } from "./models";
import { buildPlans, flightAt, flightStatus, hhmm, parseHHMM, STATUS_COLOR, sunAt, type Plan } from "./sim";
import { AGENTS, OUTPOSTS, TOPIC_AGENT, type AgentModule, type SceneData, type SceneEvent } from "./types";
import { VoiceSlot } from "./VoiceSlot";
import { LiveTraffic, useLiveFeed, type LiveFeed } from "./LiveTraffic";
import { FLAGSHIP_NAME, FLAGSHIP_TAG, flagshipId } from "./Flagship";
import "./escena.css";

const MIA_ORIGIN = { lat: 25.7959, lon: -80.287 };
const MAX_CAM_M = 26000; // far enough to see live traffic on approach (LiveTraffic draws 30 km)

const SPEEDS = [0, 1, 60, 300] as const; // x1 by default: flights are live, so the clock is real time
const DAY_MIN = 5 * 60, DAY_MAX = 23 * 60 + 59;
const MOD_URL: Record<string, string> = { faa: "/", vuelos: "/", clima: "/", pasajeros: "/" };
const BOARD_TOPIC = "web.notice_published"; // solo lo publicado llega a la pantalla pública (nunca lo propuesto)
/** Último aviso publicado hasta la hora t según el guion (para la pantalla pública al cargar o al mover el reloj). */
const boardAt = (beats: SceneEvent[], t: number) =>
  [...beats].reverse().find((b) => b.topic === BOARD_TOPIC && b.board && b.at && parseHHMM(b.at) <= t)?.board ?? null;
const MOD_LABEL = Object.fromEntries(AGENTS.map((a) => [a.module, a.label]));
const MOD_COLOR = Object.fromEntries(AGENTS.map((a) => [a.module, a.color]));

type View = { pos: THREE.Vector3; target: THREE.Vector3 };
function presets(): Record<string, View> {
  return {
    occ: { pos: occToWorld(3, OCC_FLOOR + 11, 25), target: occToWorld(-4, 0, -55) },
    plataforma: { pos: new THREE.Vector3(120, 150, -40), target: new THREE.Vector3(420, 0, -250) },
    pista: { pos: new THREE.Vector3(900, 110, -380), target: new THREE.Vector3(0, 10, -610) },
    aeropuerto: { pos: new THREE.Vector3(0, 2600, 2300), target: new THREE.Vector3(0, 0, -150) },
    // wide view for the live ADS-B traffic: approaches and departures 20–30 km out
    cielo: { pos: new THREE.Vector3(-9000, 9000, 15000), target: new THREE.Vector3(0, 300, -500) },
    alto: { pos: occToWorld(-600, 2600, 2400), target: new THREE.Vector3(OCC_POS[0], 0, -OCC_POS[1]) },
  };
}

/** Cámara: vuelo suave a una vista (presets, intro) y seguimiento del avión seleccionado. */
// Navegación tipo mapa: arrastrar mueve sobre el suelo, clic derecho (o Ctrl/⌘ + arrastrar) gira, la rueda acerca hacia
// donde apunta el cursor, doble clic vuela a ese punto y el teclado también sirve (WASD/flechas mueven, Q/E giran,
// +/− acercan). En el celular: un dedo mueve, dos dedos giran y acercan. Tocar los controles corta el vuelo automático
// y el seguimiento de un avión, y el punto de mira no puede salirse del aeropuerto ni meterse bajo el suelo.
const BOUNDS = { cx: -150, cz: -200, r: 2600, maxY: 120 };
const MOUSE = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
const TOUCH = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
function CameraRig({ view, follow, sim, intro, gates, onUser }: { view: { v: View; dur: number; n: number } | null; follow: string | null;
  sim: React.MutableRefObject<SimClock>; intro: boolean; gates: SceneData["airport"]["gates"]; onUser: () => void }) {
  const { camera, gl } = useThree();
  const keys = useRef(new Set<string>());
  const ctl = useRef<OrbitControlsImpl>(null);
  const fly = useRef<{ from: View; to: View; t: number; dur: number } | null>(null);
  const last = useRef(new THREE.Vector3());
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      const p = presets();
      const v = new URLSearchParams(window.location.search).get("vista") as keyof typeof p | null;
      let start = intro ? p.alto : (v && p[v]) || p.occ;
      const pg = new URLSearchParams(window.location.search).get("puerta");
      const g = pg ? gates.find((x) => x.ref === pg) : undefined;
      if (g) { // ?puerta=9: de cerca, desde la plataforma hacia el terminal
        const h = (g.nose_heading_deg * Math.PI) / 180;
        const tgt = new THREE.Vector3(g.stop[0] - Math.sin(h) * 20, 0, -(g.stop[1] - Math.cos(h) * 20));
        start = { pos: tgt.clone().add(new THREE.Vector3(-Math.sin(h) * 70 + 40, 45, Math.cos(h) * 70)), target: tgt };
      }
      const pp = new URLSearchParams(window.location.search).get("puesto") as keyof typeof OUTPOSTS | null;
      const o = pp && OUTPOSTS[pp];
      if (o) { // ?puesto=fuel|carga|web|turista: el agente de campo, desde atrás y arriba, mirando lo que él mira
        const h = (o.heading * Math.PI) / 180, fx = Math.sin(h), fy = Math.cos(h);
        const tgt = new THREE.Vector3(o.pos[0] + fx * 5, 2, -(o.pos[1] + fy * 5));
        start = { pos: tgt.clone().add(new THREE.Vector3(-fx * 30 + fy * 8, 16, fy * 30 + fx * 8)), target: tgt };
      }
      // pantalla vertical (celular): alejar la cámara para que entren los seis puestos de la fila
      if (!intro && start === p.occ && (camera as THREE.PerspectiveCamera).aspect < 0.9) {
        start = { pos: occToWorld(2, OCC_FLOOR + 19, 44), target: p.occ.target };
      }
      camera.position.copy(start.pos);
      ctl.current?.target.copy(start.target);
      ctl.current?.update();
      if (intro) fly.current = { from: start, to: (camera as THREE.PerspectiveCamera).aspect < 0.9 ? { pos: occToWorld(2, OCC_FLOOR + 19, 44), target: p.occ.target } : p.occ, t: 0, dur: 6 };
      return;
    }
  }, [camera, intro]);
  useEffect(() => {
    if (!view || !ctl.current) return;
    fly.current = { from: { pos: camera.position.clone(), target: ctl.current.target.clone() }, to: view.v, t: 0, dur: view.dur };
  }, [view, camera]);
  useEffect(() => { if (follow) last.current.copy(sim.current.positions.get(follow) ?? last.current); }, [follow, sim]);
  // doble clic: volar al punto del suelo bajo el cursor (misma distancia y ángulo)
  useEffect(() => {
    const el = gl.domElement;
    const ray = new THREE.Raycaster(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3();
    const onDbl = (e: MouseEvent) => {
      const c = ctl.current;
      if (!c) return;
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      if (!ray.ray.intersectPlane(ground, hit)) return;
      const off = camera.position.clone().sub(c.target);
      const len = off.length();
      if (len > 260) off.multiplyScalar(260 / len); // acercarse un poco si se estaba muy lejos
      onUser();
      fly.current = { from: { pos: camera.position.clone(), target: c.target.clone() }, to: { pos: hit.clone().add(off), target: hit.clone() }, t: 0, dur: 1.2 };
    };
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target as HTMLElement)?.isContentEditable;
    const NAV = ["w", "a", "s", "d", "q", "e", "+", "=", "-", "arrowup", "arrowdown", "arrowleft", "arrowright"];
    const down = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || !NAV.includes(k)) return;
      if (k.startsWith("arrow")) e.preventDefault(); // que las flechas no desplacen la página
      if (!keys.current.size) onUser();
      fly.current = null;
      keys.current.add(k);
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.key.toLowerCase());
    const blur = () => keys.current.clear();
    el.addEventListener("dblclick", onDbl);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      el.removeEventListener("dblclick", onDbl);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [gl, camera, onUser]);
  const tmp = useMemo(() => ({ fwd: new THREE.Vector3(), right: new THREE.Vector3(), off: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) }), []);
  /** Teclado: mueve el punto de mira y la cámara juntos, a una velocidad proporcional a la distancia. */
  const keyNav = (c: OrbitControlsImpl, dt: number) => {
    const k = keys.current;
    if (!k.size) return false;
    const has = (...a: string[]) => a.some((x) => k.has(x));
    const dist = camera.position.distanceTo(c.target);
    const step = Math.max(20, dist * 0.9) * dt;
    camera.getWorldDirection(tmp.fwd).setY(0);
    if (tmp.fwd.lengthSq() < 1e-6) tmp.fwd.set(0, 0, -1);
    tmp.fwd.normalize();
    tmp.right.crossVectors(tmp.fwd, tmp.up).normalize();
    const mv = new THREE.Vector3();
    if (has("w", "arrowup")) mv.add(tmp.fwd);
    if (has("s", "arrowdown")) mv.sub(tmp.fwd);
    if (has("d", "arrowright")) mv.add(tmp.right);
    if (has("a", "arrowleft")) mv.sub(tmp.right);
    if (mv.lengthSq()) { mv.normalize().multiplyScalar(step); camera.position.add(mv); c.target.add(mv); }
    const rot = (has("q") ? 1 : 0) - (has("e") ? 1 : 0);
    if (rot) {
      tmp.off.copy(camera.position).sub(c.target).applyAxisAngle(tmp.up, rot * 1.2 * dt);
      camera.position.copy(c.target).add(tmp.off);
    }
    const z = (has("-") ? 1 : 0) - (has("+", "=") ? 1 : 0);
    if (z) {
      tmp.off.copy(camera.position).sub(c.target).multiplyScalar(1 + z * 1.4 * dt);
      const l = tmp.off.length();
      if (l > 6 && l < MAX_CAM_M) camera.position.copy(c.target).add(tmp.off);
    }
    return true;
  };
  /** El punto de mira se queda sobre el aeropuerto: ni bajo el suelo ni a kilómetros (la cámara lo acompaña). */
  const clampTarget = (c: OrbitControlsImpl) => {
    const t = c.target;
    const d = tmp.off.set(t.x - BOUNDS.cx, 0, t.z - BOUNDS.cz);
    const fix = new THREE.Vector3();
    const l = d.length();
    if (l > BOUNDS.r) fix.copy(d).multiplyScalar((BOUNDS.r - l) / l);
    if (t.y < 0) fix.y = -t.y;
    else if (t.y > BOUNDS.maxY) fix.y = BOUNDS.maxY - t.y;
    if (fix.lengthSq()) { t.add(fix); camera.position.add(fix); }
    if (camera.position.y < 3) camera.position.y = 3;
  };
  useFrame((_, dt) => {
    const c = ctl.current;
    if (!c) return;
    const f = fly.current;
    if (f) {
      f.t += dt / f.dur;
      const u = f.t >= 1 ? 1 : f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
      camera.position.lerpVectors(f.from.pos, f.to.pos, u);
      c.target.lerpVectors(f.from.target, f.to.target, u);
      if (f.t >= 1) fly.current = null;
      c.update();
      return;
    }
    if (keyNav(c, Math.min(dt, 0.05))) { clampTarget(c); c.update(); return; }
    if (follow) {
      const p = sim.current.positions.get(follow);
      if (p) {
        const d = p.clone().sub(last.current);
        if (d.lengthSq() < 1e6) { camera.position.add(d); c.target.add(d); }
        last.current.copy(p);
        c.update();
      }
    }
  });
  return <OrbitControls ref={ctl as never} makeDefault enableDamping dampingFactor={0.1} maxPolarAngle={Math.PI * 0.47}
    minDistance={6} maxDistance={MAX_CAM_M} screenSpacePanning={false} zoomToCursor zoomSpeed={1.2} rotateSpeed={0.6} panSpeed={1}
    mouseButtons={MOUSE} touches={TOUCH}
    onStart={() => { fly.current = null; onUser(); }}
    onChange={() => { if (ctl.current && !fly.current) clampTarget(ctl.current); }} />;
}

/** Línea luminosa del agente que habla al avión (o puerta) afectado. */
function Links({ links, sim }: { links: { module: AgentModule; planId: string; color: string }[]; sim: React.MutableRefObject<SimClock> }) {
  return <>{links.map((l) => <Link3 key={l.module + l.planId} {...l} sim={sim} />)}</>;
}
function Link3({ module, planId, color, sim }: { module: AgentModule; planId: string; color: string; sim: React.MutableRefObject<SimClock> }) {
  const ref = useRef<{ setPoints: (a: THREE.Vector3, b: THREE.Vector3, m: THREE.Vector3) => void } | null>(null);
  const a = useMemo(() => agentWorld(module), [module]);
  const mid = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const b = sim.current.positions.get(planId);
    if (!b || !ref.current) return;
    mid.copy(a).add(b).multiplyScalar(0.5);
    mid.y = Math.max(a.y, b.y) + a.distanceTo(b) * 0.25;
    ref.current.setPoints(a, b, mid);
  });
  return <QuadraticBezierLine ref={ref as never} start={a} end={a} color={color} lineWidth={2.5} transparent opacity={0.9} dashed={false} />;
}

/** Corre el reloj de demo dentro del bucle de render (sin re-render de React). */
function ClockTick({ sim }: { sim: React.MutableRefObject<SimClock> }) {
  useFrame((_, dt) => {
    const s = sim.current;
    if (s.playing && s.speed > 0) s.t = Math.min(DAY_MAX, s.t + (Math.min(dt, 0.1) * s.speed) / 60);
  });
  return null;
}

function FpsProbe({ out }: { out: React.MutableRefObject<number> }) {
  const acc = useRef({ n: 0, t: 0 });
  useFrame((_, dt) => {
    acc.current.n++; acc.current.t += dt;
    if (acc.current.t > 1) { out.current = acc.current.n / acc.current.t; acc.current = { n: 0, t: 0 }; }
  });
  return null;
}

const gateTxt = (g: string) => (/^\d+$/.test(g) ? `P${g}` : g);
const statusTxt = (s: string) => ({ ok: "ON TIME", delayed: "DELAYED", cancelled: "CANCELLED" }[s] ?? s);

export default function AirportScene() {
  const [data, setData] = useState<SceneData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<ModelSet>({});
  const [modelNotes, setModelNotes] = useState<string[]>([]);
  // Por defecto los aviones simples (procedurales): de cerca se ven limpios; los .glb generados por IA tienen las
  // alas rasgadas. Se pueden ver con ?modelos=ia o con el enlace del pie.
  const [useGlb, setUseGlb] = useState(false);
  const [clock, setClock] = useState(14 * 60 + 30);
  const [speedIx, setSpeedIx] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [follow, setFollow] = useState(false);
  const [navHelp, setNavHelp] = useState(true);
  useEffect(() => { const id = setTimeout(() => setNavHelp(false), 20000); return () => clearTimeout(id); }, []);
  const [view, setView] = useState<{ v: View; dur: number; n: number } | null>(null);
  const [bubbles, setBubbles] = useState<Partial<Record<AgentModule, AgentBubble>>>({});
  const [log, setLog] = useState<SceneEvent[]>([]);
  const [board, setBoard] = useState<string | null>(null);
  const [highlights, setHighlights] = useState<{ planId: string; color: string; module: AgentModule; until: number }[]>([]);
  const [labelRoot, setLabelRoot] = useState<HTMLDivElement | null>(null);
  // real aircraft in the air (OpenSky ADS-B), drawn on top of the simulated fleet
  const [liveOn, setLiveOn] = useState(true);
  const [liveFeed, setLiveFeed] = useState<LiveFeed | null>(null);
  useLiveFeed(liveOn, setLiveFeed);
  const [dpr, setDpr] = useState<number>(1.5);
  const [fps, setFps] = useState(0);
  const fpsRef = useRef(0);
  const [low, setLow] = useState(false);
  const [intro, setIntro] = useState(false);
  const [webgl, setWebgl] = useState(true);
  const sim = useRef<SimClock>({ t: 14 * 60 + 30, speed: 1, playing: true, positions: new Map() });
  const lastT = useRef(sim.current.t);
  const seenLive = useRef<Set<string>>(new Set());

  // calidad: celular o equipo modesto → reducida
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    try {
      const c = document.createElement("canvas");
      setWebgl(!!(c.getContext("webgl2") || c.getContext("webgl")));
    } catch { setWebgl(false); }
    const isLow = q.get("calidad") === "baja" || (q.get("calidad") !== "alta" &&
      (window.matchMedia("(max-width: 760px)").matches || (navigator.hardwareConcurrency ?? 8) <= 4));
    setLow(isLow);
    setDpr(isLow ? 1 : Math.min(1.75, window.devicePixelRatio || 1));
    setIntro(q.get("from") === "intro");
    if (q.get("modelos") === "ia") setUseGlb(true);
    const tq = q.get("t");
    if (tq && /^\d{1,2}:\d{2}$/.test(tq)) sim.current.t = parseHHMM(tq.padStart(5, "0"));
    preloadOcc();
  }, []);

  useEffect(() => {
    let on = true;
    fetch("/api/scene/mia", { cache: "no-store" })
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${(await r.text()).slice(0, 120)}`))))
      .then((d: SceneData) => {
        if (!on) return;
        setData(d);
        const q = new URLSearchParams(window.location.search);
        if (!q.get("t")) sim.current.t = parseHHMM(d.clock_start || "14:30");
        lastT.current = sim.current.t;
        setClock(sim.current.t);
        d.events.forEach((e) => e.id && seenLive.current.add(e.id));
        setLog(d.beats.filter((b) => b.at && parseHHMM(b.at) <= sim.current.t).slice(-6).reverse());
        setBoard(boardAt(d.beats, sim.current.t));
      })
      .catch((e) => on && setError(String(e.message ?? e)));
    return () => { on = false; };
  }, []);

  useEffect(() => {
    if (!useGlb) { setModels({}); return; }
    let on = true;
    loadModelSet().then(({ set, notes }) => { if (on) { setModels(set); setModelNotes(notes); } });
    return () => { on = false; };
  }, [useGlb]);

  const built = useMemo(() => (data ? buildPlans(data) : null), [data]);
  const plans = built?.plans ?? [];
  const flagId = useMemo(() => flagshipId(plans), [plans]);
  const storm = useMemo(() => (data?.storm ? { a: parseHHMM(data.storm.from), b: parseHHMM(data.storm.to) } : null), [data]);
  const planByFlight = useMemo(() => {
    const m = new Map<string, Plan>();
    plans.forEach((p) => { if (p.arr) m.set(p.arr.flight_no, p); if (p.dep) m.set(p.dep.flight_no, p); });
    return m;
  }, [plans]);
  const planByGate = useCallback((gate: string | null | undefined, t: number) =>
    gate ? plans.find((p) => p.standRef === gate && (p.tInBlock ?? 0) <= t && (p.tOffBlock ?? 1e9) >= t) : undefined, [plans]);

  const trigger = useCallback((ev: SceneEvent) => {
    const mod = ev.module as AgentModule;
    if (!MOD_LABEL[mod]) return;
    const until = Date.now() + 7000;
    setBubbles((b) => ({ ...b, [mod]: { text: ev.text, flight_no: ev.flight_no, until } }));
    if (ev.topic === BOARD_TOPIC && ev.board) setBoard(ev.board);
    setLog((l) => [ev, ...l].slice(0, 30));
    const p = (ev.flight_no && planByFlight.get(ev.flight_no)) || planByGate(ev.gate, sim.current.t);
    if (p) setHighlights((h) => [...h.filter((x) => x.module !== mod && x.until > Date.now()), { planId: p.id, color: MOD_COLOR[mod], module: mod, until }]);
  }, [planByFlight, planByGate]);

  // tic de la interfaz (4 por s): reloj visible, beats del guion que se cruzan, caducidad de globos
  useEffect(() => {
    if (!data) return;
    const id = setInterval(() => {
      const t = sim.current.t, prev = lastT.current;
      setClock(t);
      setFps(Math.round(fpsRef.current));
      if (t > prev && t - prev < 30) {
        const crossed = data.beats.filter((b) => b.at && parseHHMM(b.at) > prev && parseHHMM(b.at) <= t);
        crossed.slice(-2).forEach(trigger);
      }
      lastT.current = t;
      const now = Date.now();
      setHighlights((h) => (h.some((x) => x.until <= now) ? h.filter((x) => x.until > now) : h));
    }, 250);
    return () => clearInterval(id);
  }, [data, trigger]);

  // eventos reales del bus (/events/recent): los nuevos hacen hablar al agente al instante
  useEffect(() => {
    if (!data) return;
    const poll = async () => {
      try {
        const r = await fetch("/api/scene/events?limit=15", { cache: "no-store" });
        if (!r.ok) return;
        const evs = (await r.json()) as { id: string; topic: string; source?: string; payload?: Record<string, unknown> }[];
        for (const e of evs.reverse()) {
          if (seenLive.current.has(e.id)) continue;
          seenLive.current.add(e.id);
          const p = e.payload ?? {};
          const mod = TOPIC_AGENT[e.topic.split(".")[0]] ?? e.topic.split(".")[0];
          const old = (p.old_outbound ?? {}) as { flight_no?: string };
          // texto llano: nunca el nombre técnico del tópico (p. ej. web.notice_published)
          const text = p.title_es ? `Notice published on airport screens: ${p.title_es}` : p.label ?? p.reason ?? p.title ?? p.summary
            ?? (p.tobt_new ? `TOBT ${p.flight_no} → ${p.tobt_new}` : `Update from ${MOD_LABEL[mod] ?? "operations"}`);
          trigger({ id: e.id, topic: e.topic, module: mod, live: true, board: p.title_es ? String(p.title_es) : null,
            text: String(text).slice(0, 120),
            flight_no: (p.flight_no ?? p.new_flight_no ?? old.flight_no ?? null) as string | null, gate: (p.gate ?? null) as string | null });
        }
      } catch { /* sin API: la escena sigue con el guion */ }
    };
    const id = setInterval(poll, 6000);
    return () => clearInterval(id);
  }, [data, trigger]);

  const setSpeed = (i: number) => {
    setSpeedIx(i);
    sim.current.speed = SPEEDS[i];
    sim.current.playing = SPEEDS[i] > 0;
  };
  const jump = (t: number) => {
    sim.current.t = t;
    lastT.current = t;
    setClock(t);
    setLog(data ? data.beats.filter((b) => parseHHMM(b.at!) <= t).slice(-6).reverse() : []);
    setBoard(data ? boardAt(data.beats, t) : null);
  };
  const go = (k: keyof ReturnType<typeof presets>) => { setFollow(false); setView({ v: presets()[k], dur: 2.2, n: Date.now() }); };
  const focusPlan = (p: Plan) => {
    setSelected(p.id);
    const pos = sim.current.positions.get(p.id) ?? new THREE.Vector3(p.center[0], 0, -p.center[1]);
    const back = new THREE.Vector3(Math.sin(OCC_HEADING) * -1, 0, Math.cos(OCC_HEADING)).multiplyScalar(110);
    setView({ v: { pos: pos.clone().add(back).add(new THREE.Vector3(0, 55 + pos.y, 0)), target: pos.clone() }, dur: 1.8, n: Date.now() });
  };
  const onSelect = useCallback((id: string) => setSelected(id), []);
  const onUser = useCallback(() => { setFollow(false); setNavHelp(false); }, []);

  const t = clock;
  const k = stormLevel(t, storm);
  const sun = sunAt(t);
  const night = Math.round((1 - sun.daylight) * 10) / 10;
  const sel = plans.find((p) => p.id === selected) ?? null;
  const selFlight = sel ? flightAt(sel, t) : undefined;
  const upcoming = useMemo(() => {
    if (!built) return [];
    const rows: { p: Plan; at: number; kind: "LLEGA" | "SALE"; f: NonNullable<Plan["arr"]> }[] = [];
    for (const p of plans) {
      if (p.arr && p.tTouch !== null && p.tTouch >= t) rows.push({ p, at: p.tTouch, kind: "LLEGA", f: p.arr });
      if (p.dep && p.tOffBlock !== null && p.tOffBlock >= t) rows.push({ p, at: p.tOffBlock, kind: "SALE", f: p.dep });
    }
    return rows.sort((a, b) => a.at - b.at).slice(0, low ? 5 : 8);
  }, [plans, built, t, low]);
  const onGround = useMemo(() => plans.filter((p) => (p.tInBlock ?? -1) <= t && (p.tOffBlock ?? 1e9) > t).length, [plans, t]);

  if (error) return <div className="synthetic bad">No pude cargar la escena: {error}</div>;

  return (
    <div className={`apt${low ? " low" : ""}`}>
      <div className="apt-stage">
        {!webgl && (
          <div className="apt-loading">
            Este navegador no tiene WebGL: la escena 3D no puede dibujarse. Los vuelos y los eventos siguen en el panel.
          </div>
        )}
        {webgl && <Canvas dpr={dpr} gl={{ antialias: !low, logarithmicDepthBuffer: true, powerPreference: "high-performance" }}
          camera={{ fov: 50, near: 0.5, far: 60000, position: [-700, 30, -300] }}
          onPointerMissed={() => { setSelected(null); setFollow(false); }}>
          <PerformanceMonitor onDecline={() => setDpr(1)} onIncline={() => !low && setDpr((d) => Math.min(1.75, d + 0.25))} />
          <ClockTick sim={sim} />
          <FpsProbe out={fpsRef} />
          {data && built && (
            <>
              <Weather sim={sim} storm={storm} low={low} />
              <Ground ap={data.airport} night={Math.max(night, k * 0.6)} />
              <Fleet plans={plans} rwy={built.rwy} sim={sim} models={useGlb ? models : {}} selected={selected}
                highlights={highlights} onSelect={onSelect} labelRoot={labelRoot} low={low} />
              <Occ bubbles={bubbles} night={Math.max(night, k * 0.5)} low={low} />
              <Outposts bubbles={bubbles} low={low} board={board} labelRoot={labelRoot} />
              {liveOn && <LiveTraffic feed={liveFeed} origin={data.airport.origin ?? MIA_ORIGIN} labelRoot={labelRoot} />}
              <Links links={highlights} sim={sim} />
              <CameraRig view={view} follow={follow ? selected : null} sim={sim} intro={intro} gates={data.airport.gates} onUser={onUser} />
            </>
          )}
        </Canvas>}
        <div className="apt-labels" ref={setLabelRoot} />
        {!data && <div className="apt-loading">Loading MIA…</div>}

        {/* reloj y controles */}
        <div className="apt-hud">
          <div className="apt-clock">
            <span className="t">{hhmm(t)}</span>
            <span className="d">{data?.day ?? ""} · Miami time</span>
          </div>
          <div className="apt-ctrls">
            {SPEEDS.map((s, i) => (
              <button key={s} className={i === speedIx ? "on" : ""} onClick={() => setSpeed(i)} aria-label={s ? `speed x${s}` : "pause"}>
                {s === 0 ? "❚❚" : `x${s}`}
              </button>
            ))}
            <button onClick={() => data && jump(parseHHMM(data.clock_start))} title="Back to now">{data?.clock_start ?? "14:30"}</button>
            <button className={`live-btn${liveOn ? " on" : ""}`} onClick={() => setLiveOn((v) => !v)} aria-pressed={liveOn}
              title={liveOn ? (liveFeed?.ok ? `${liveFeed.summary ?? ""}${liveFeed.stale ? " (last good data)" : ""} Source: OpenSky Network.` : liveFeed?.texto ?? "Loading…")
                : "Show real aircraft in the air (OpenSky ADS-B)"}>
              LIVE ADS-B{liveOn && liveFeed?.ok ? ` · ${liveFeed.aircraft.length}` : ""}
            </button>
          </div>
          <input className="apt-slider" type="range" min={DAY_MIN} max={DAY_MAX} step={1} value={Math.round(t)}
            onChange={(e) => jump(Number(e.target.value))} aria-label="Time of day" />
          <div className="apt-wx">
            {k > 0.05 ? <b className="storm">STORM {data?.storm?.from}–{data?.storm?.to}</b> : <b>{data?.weather?.flight_category ?? "—"}</b>}
            <span> RWY {data ? ((data.runway_in_use.ident === "25" ? data.airport.runways[0]?.he_ident : data.airport.runways[0]?.le_ident) ?? data.runway_in_use.ident) : "—"} · {onGround} ON GROUND</span>
          </div>
        </div>

        {navHelp && webgl && data && (
          <button className="apt-navhelp" onClick={() => setNavHelp(false)} aria-label="Close navigation help">
            <span className="desk">Drag: pan · Right-click: rotate · Wheel: zoom · Double-click: go there · WASD / Q E</span>
            <span className="mob">One finger: pan · Two fingers: rotate and zoom</span>
          </button>
        )}
        <div className="apt-views">
          {(["occ", "plataforma", "pista", "aeropuerto", "cielo"] as const).map((v) => (
            <button key={v} onClick={() => go(v)}>{({ occ: "Crisis room", plataforma: "Ramp", pista: "Runway", aeropuerto: "Airport", cielo: "Sky (live)" } as const)[v]}</button>
          ))}
        </div>

        {sel && (
          <div className="apt-card">
            <button className="x" onClick={() => { setSelected(null); setFollow(false); }} aria-label="Close">×</button>
            {sel.filler ? (
              <>
                <div className="fno">{sel.filler.registration}</div>
                <div className="muted small">{sel.type} · {sel.filler.aircraft_model ?? ""} · stand {sel.standRef}</div>
                <p className="small">Parked filler aircraft, no flight today. Synthetic registration.</p>
              </>
            ) : selFlight && (
              <>
                <div className="fno">{selFlight.flight_no} <span className={`pill st-${flightStatus(selFlight)}`}>{statusTxt(flightStatus(selFlight))}</span></div>
                <div className="route">{selFlight.origin} → {selFlight.dest}</div>
                {sel.id === flagId && (
                  <div className="apt-flagship"><i aria-hidden /> <b>{FLAGSHIP_TAG}</b><span>«{FLAGSHIP_NAME}» · olas, tabla y los azules de la bandera</span></div>
                )}
                <dl>
                  <dt>Type</dt><dd>{selFlight.aircraft_type ?? "—"}</dd>
                  <dt>Registration</dt><dd>{selFlight.registration ?? "—"}</dd>
                  <dt>Gate</dt><dd>{sel.standRef}{sel.standRef !== String(selFlight.gate ?? "") && selFlight.gate ? ` (plan ${selFlight.gate})` : ""}</dd>
                  <dt>{selFlight.direction === "ARR" ? "Arrival" : "Departure"}</dt>
                  <dd>{(selFlight.direction === "ARR" ? selFlight.sched_arr : selFlight.sched_dep)?.slice(11, 16)} → {(selFlight.direction === "ARR" ? selFlight.est_arr : selFlight.est_dep)?.slice(11, 16)}
                    {(selFlight.delay_min ?? 0) > 0 ? ` (+${selFlight.delay_min})` : ""}</dd>
                  {selFlight.delay_cause && (<><dt>Cause</dt><dd>{selFlight.delay_cause}</dd></>)}
                </dl>
                <div className="links">
                  {(["faa", "vuelos", "clima", "pasajeros"] as const).map((m) => (
                    <a key={m} href={MOD_URL[m]} style={{ borderColor: MOD_COLOR[m] }}>{MOD_LABEL[m]}</a>
                  ))}
                </div>
              </>
            )}
            <button className="follow" onClick={() => setFollow((f) => !f)}>{follow ? "Stop following" : "Follow with camera"}</button>
          </div>
        )}
        <div className="apt-voice"><VoiceSlot context="aeropuerto" /></div>
      </div>

      <aside className="apt-panel">
        <h3>NEXT FLIGHTS</h3>
        <ul className="apt-list">
          {upcoming.map((r) => (
            <li key={r.kind + r.f.flight_no} onClick={() => focusPlan(r.p)}>
              <i style={{ background: STATUS_COLOR[flightStatus(r.f)] }} />
              <span className="tm">{hhmm(r.at)}</span>
              <b>{r.f.flight_no}</b>
              <span className="muted">{r.kind === "LLEGA" ? `from ${r.f.origin}` : `to ${r.f.dest}`}</span>
              <span className="gt">{gateTxt(r.p.standRef)}</span>
            </li>
          ))}
          {!upcoming.length && <li className="muted">No more flights today</li>}
        </ul>
        <h3>CRISIS ROOM EVENTS</h3>
        <ul className="apt-events">
          {log.slice(0, low ? 5 : 9).map((e, i) => (
            <li key={(e.id ?? e.at ?? "") + e.text + i}
              onClick={() => { const p = e.flight_no ? planByFlight.get(e.flight_no) : undefined; if (p) focusPlan(p); }}>
              <span className="mod" style={{ color: MOD_COLOR[e.module] }}>{MOD_LABEL[e.module] ?? e.module}</span>
              <span className="when">{e.live ? "LIVE" : e.at ? `${e.at} · scripted` : ""}</span>
              <div>{e.text}</div>
            </li>
          ))}
          {!log.length && <li className="muted">Agents speak up when the monitor sees a change (try the storm button on the dashboard)</li>}
        </ul>
        <div className="apt-legend">
          {(["ok", "delayed", "cancelled"] as const).map((s) => <span key={s}><i style={{ background: STATUS_COLOR[s] }} />{statusTxt(s).toLowerCase()}</span>)}
        </div>
        <div className="muted small apt-tech">
          {plans.length} aircraft · {fps ? `${fps} fps` : ""} · {low ? "low" : "high"} quality · models{" "}
          <button className="linkish" onClick={() => setUseGlb((u) => !u)}>{useGlb && Object.keys(models).length ? "AI (.glb)" : "simple"}</button>
          {modelNotes.length > 0 && <span title={modelNotes.join("\n")}> ⓘ</span>}
        </div>
      </aside>

      <footer className="apt-foot">
        {data?.storm ? <span className="synthetic">SIMULATED THUNDERSTORM</span> : <span className="synthetic">LIVE FLIGHTS · SIMULATED MOVEMENT</span>}{" "}
        Flights: Miami International Airport flight display (live times, gates, status); aircraft types estimated ·
        Map: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>, ODbL ·
        Runways: OurAirports (public domain) · Characters: Quaternius (CC0) · Furniture: Kenney (CC0) ·
        Ground movement is simulated on the real 08R/26L and taxiways · {liveOn ? <>Aircraft in the air (cyan, gold = MIA flight): real positions from <a href="https://opensky-network.org" target="_blank" rel="noreferrer">OpenSky Network</a> (ADS-B), shown in real time ·</> : null} Crisis room and tower: illustrative location.
      </footer>
    </div>
  );
}
