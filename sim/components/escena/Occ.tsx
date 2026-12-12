"use client";
// El OCC: sala de vidrio sobre un podio junto al terminal, mirando a la fila de puertas. Seis agentes (personajes
// Quaternius CC0) sentados en consolas de sala de control con tres monitores, y detrás, junto al Jefe, la fila de
// operaciones (DESPACHO y REVENUE). Los agentes de campo (combustible, carga, web, turista) están en Outposts.tsx. La consola se hizo con Nano Banana →
// TRELLIS (Space de Hugging Face) → Blender (pitch/escenario/gen_models.py); silla, plantas y alfombra vienen de la
// oficina virtual de AgentesIA (mismo pipeline). Detrás de los agentes, un videowall con el estado de cada módulo.
// Cuando su módulo publica un evento (o llega su beat del guion) muestran un globo y sus monitores se encienden.
import { Component, Suspense, useMemo, useRef, useState, type ReactNode } from "react";
import { useFrame } from "@react-three/fiber";
import { Html, useGLTF, useTexture } from "@react-three/drei";
import * as THREE from "three";
import { clone as skeletonClone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { AGENTS, OUTPOSTS, type AgentModule, type AgentPlace, type XY } from "./types";
import { OCC_HEADING, OCC_POS, V } from "./Ground";
import { textTexture } from "./models";
import { FlagPole } from "./Flags";

const ASSET = "/escena/";
const DRACO = "/escena/draco/"; // los .glb de TRELLIS vienen con Draco: decodificador local, sin CDN
export const OCC_FLOOR = 8; // la sala está en un primer piso: vista sobre la plataforma
const ROOM = { w: 30, d: 16, h: 4.2 };
type AgentDef = (typeof AGENTS)[number];
/** Puestos en arco, mirando a la ventana (local -Z = rumbo del OCC); se reparten según cuántos agentes haya. */
const DESK_STEP = 4.6;
const ROW = AGENTS.filter((a) => a.where === "occ");
const OPS = AGENTS.filter((a) => a.where === "ops");
export const OCC_AGENTS = AGENTS.filter((a) => a.where === "occ" || a.where === "ops");
export const DESKS: [number, number][] = ROW.map((_, i) => {
  const x = (i - (ROW.length - 1) / 2) * DESK_STEP;
  return [x, -1.6 + Math.abs(x) * 0.14];
});
/** Fila de operaciones: a los lados de la tarima del Jefe, entre los puestos de la primera fila (no los tapa). */
const OPS_DESKS: [number, number][] = OPS.map((_, i) => [(i % 2 ? 1 : -1) * (9.2 + Math.floor(i / 2) * 4.6), 4.6]);
const deskOf = (module: string): [number, number] | null => {
  const i = ROW.findIndex((a) => a.module === module);
  if (i >= 0) return DESKS[i];
  const j = OPS.findIndex((a) => a.module === module);
  return j >= 0 ? OPS_DESKS[j] : null;
};
export const isOutpost = (w: AgentPlace): w is keyof typeof OUTPOSTS => w in OUTPOSTS;

/** Punto local del OCC (x derecha, y arriba, z atrás) → mundo. */
export function occToWorld(lx: number, ly: number, lz: number, out = new THREE.Vector3()) {
  const c = Math.cos(-OCC_HEADING), s = Math.sin(-OCC_HEADING);
  return out.set(OCC_POS[0] + lx * c + lz * s, ly, -OCC_POS[1] + (-lx * s + lz * c));
}
export const agentWorld = (module: AgentModule, out = new THREE.Vector3()) => {
  const a = AGENTS.find((x) => x.module === module);
  if (a && isOutpost(a.where)) return out.copy(V(OUTPOSTS[a.where].pos, 1.9));
  const [x, z] = deskOf(module) ?? DESKS[0];
  return occToWorld(x, OCC_FLOOR + 1.6, z, out);
};

export class Safe extends Component<{ children: ReactNode; fallback?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn("escena: modelo no cargó", e); }
  render() { return this.state.failed ? (this.props.fallback ?? null) : this.props.children; }
}

const TINT: Record<string, Record<string, string>> = {
  rebook: { Shirt: "#2f5d8a", Jacket: "#2f5d8a" }, maleta: { Shirt: "#c9862b" }, turno: { Shirt: "#3f6b45" },
  bitacora: { Shirt: "#5b4a7a" }, sms: { Shirt: "#7a2f2f" }, tripula: { Shirt: "#1f7a6e", Jacket: "#1f5a54" },
  despacho: { Shirt: "#1f6f7d" }, revenue: { Shirt: "#4b4f8f" }, fuel: { Shirt: "#c4621f" },
  carga: { Shirt: "#5f7a2a", Jacket: "#4d6322" }, web: { Shirt: "#8a94a3", Top: "#8a94a3" }, turista: { Shirt: "#a3466f", Top: "#a3466f" },
};
const SIT = /(^|\|)(Sitting|SitIdle|Man_Sitting|Female_Sitting)$/i;

/** `still`: queda en la pose de sentado sin animar cada cuadro (puestos de campo en calidad reducida). */
function Person({ human, module, still = false }: { human: string; module: string; still?: boolean }) {
  const gltf = useGLTF(`${ASSET}humans/${human}.glb`);
  const rig = useMemo(() => {
    const scene = skeletonClone(gltf.scene) as THREE.Object3D;
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.frustumCulled = false;
      const tint = TINT[module];
      if (tint) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        const out = mats.map((mt) => {
          const c = tint[mt.name];
          if (!c) return mt;
          const n = (mt as THREE.MeshStandardMaterial).clone();
          n.color.set(c);
          return n;
        });
        m.material = Array.isArray(m.material) ? out : out[0];
      }
    });
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene, true);
    const sc = 1.72 / Math.max(0.01, box.max.y - box.min.y);
    scene.scale.setScalar(sc);
    scene.position.y = -box.min.y * sc;
    const holder = new THREE.Group();
    holder.add(scene);
    const mixer = new THREE.AnimationMixer(scene);
    const clip = gltf.animations.find((c) => SIT.test(c.name)) ?? gltf.animations[0];
    let hipZ = 0, hipY = 0.5;
    if (clip) {
      const a = mixer.clipAction(clip);
      a.play();
      mixer.update(0.8);
      holder.updateMatrixWorld(true);
      let hip: THREE.Object3D | null = null;
      scene.traverse((o) => { if (!hip && (o as THREE.Bone).isBone && /^(hips|body|pelvis)$/i.test(o.name)) hip = o; });
      if (hip) {
        const v = new THREE.Vector3();
        (hip as THREE.Object3D).getWorldPosition(v);
        holder.worldToLocal(v);
        hipZ = v.z; hipY = v.y;
      }
    }
    return { holder, mixer, hipZ, hipY };
  }, [gltf, module]);
  useFrame((_, dt) => { if (!still) rig.mixer.update(Math.min(dt, 0.1)); });
  const seat = 0.5; // altura del asiento de la silla
  return <primitive object={rig.holder} position={[0, Math.max(-0.15, Math.min(0.35, seat - (rig.hipY - 0.1))), -rig.hipZ]} />;
}

export function Furniture({ file, h, pos, rot = 0, tint }: { file: string; h: number; pos: [number, number, number]; rot?: number; tint?: number }) {
  const { scene } = useGLTF(file.includes("/") ? `${ASSET}${file}.glb` : `${ASSET}furniture/${file}.glb`, DRACO);
  const obj = useMemo(() => {
    const c = scene.clone(true);
    if (tint !== undefined) c.traverse((o) => { // TRELLIS deja texturas lavadas: oscurecer y quitar brillo metálico
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mt = (m.material as THREE.MeshStandardMaterial).clone();
      mt.color.multiplyScalar(tint);
      mt.metalness = Math.min(mt.metalness, 0.2);
      mt.roughness = Math.max(mt.roughness, 0.55);
      m.material = mt;
    });
    c.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(c);
    const s = h / Math.max(0.01, box.max.y - box.min.y);
    c.scale.setScalar(s);
    c.updateMatrixWorld(true);
    const b2 = new THREE.Box3().setFromObject(c);
    const ctr = b2.getCenter(new THREE.Vector3());
    c.position.set(-ctr.x, -b2.min.y, -ctr.z);
    const g = new THREE.Group();
    g.add(c);
    return g;
  }, [scene, h, tint]);
  return <primitive object={obj} position={pos} rotation-y={rot} />;
}

export type AgentBubble = { text: string; flight_no?: string | null; until: number };

// ---------- pantallas pintadas en canvas (sin fuentes externas: funciona sin internet) ----------
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** Monitor de un puesto: cabecera con el color del módulo, filas tipo lista de vuelos y una curva. Interfaz
 *  genérica de la demo: no muestra datos reales. */
function drawPanel(x: CanvasRenderingContext2D, color: string, label: string, kind: 0 | 1 | 2) {
  const c = { width: 384, height: 216 };
  x.fillStyle = "#070b11"; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = color; x.fillRect(0, 0, c.width, 26);
  x.fillStyle = "#000"; x.font = `bold 17px ${MONO}`; x.textBaseline = "middle";
  x.fillText(kind === 1 ? label : kind === 0 ? "VUELOS" : "ALERTAS", 10, 14);
  if (kind === 1) {
    // panel central: mapa de rutas abstracto
    x.strokeStyle = "rgba(255,255,255,0.10)"; x.lineWidth = 1;
    for (let i = 0; i < 9; i++) { x.beginPath(); x.moveTo(i * 48, 26); x.lineTo(i * 48, 216); x.stroke(); }
    for (let j = 0; j < 5; j++) { x.beginPath(); x.moveTo(0, 40 + j * 40); x.lineTo(384, 40 + j * 40); x.stroke(); }
    const hub: [number, number] = [190, 140];
    const dests: [number, number][] = [[40, 60], [90, 190], [330, 70], [350, 180], [250, 45], [140, 50]];
    x.strokeStyle = color; x.lineWidth = 2;
    for (const [dx, dy] of dests) {
      x.beginPath(); x.moveTo(hub[0], hub[1]);
      x.quadraticCurveTo((hub[0] + dx) / 2, Math.min(hub[1], dy) - 40, dx, dy); x.stroke();
      x.fillStyle = "#fff"; x.beginPath(); x.arc(dx, dy, 3, 0, Math.PI * 2); x.fill();
    }
    x.fillStyle = color; x.beginPath(); x.arc(hub[0], hub[1], 7, 0, Math.PI * 2); x.fill();
    x.fillStyle = "#fff"; x.font = `bold 15px ${MONO}`; x.fillText("MIA", hub[0] + 11, hub[1] + 2);
  } else {
    for (let r = 0; r < 7; r++) {
      const y = 44 + r * 24;
      x.fillStyle = r % 2 ? "rgba(255,255,255,0.04)" : "rgba(255,255,255,0.08)"; x.fillRect(6, y - 10, 372, 21);
      x.fillStyle = "#cfd8e3"; x.font = `14px ${MONO}`;
      x.fillRect(14, y - 3, 46 + ((r * 37) % 30), 6);
      x.fillRect(100, y - 3, 70 + ((r * 53) % 60), 6);
      x.fillStyle = kind === 2 && r < 2 ? "#ff4d4f" : r === 3 ? color : "#3ddc84";
      x.fillRect(320, y - 6, 48, 12);
    }
  }
}

/** Los tres monitores de un puesto en un solo canvas (uno al lado del otro): una textura y una llamada de dibujo por
 *  puesto en vez de tres. */
function consoleTexture(color: string, label: string) {
  const c = document.createElement("canvas");
  c.width = 384 * 3; c.height = 216;
  const x = c.getContext("2d")!;
  for (const k of [0, 1, 2] as const) {
    x.save();
    x.translate(k * 384, 0);
    x.beginPath(); x.rect(0, 0, 384, 216); x.clip();
    drawPanel(x, color, label, k);
    x.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Geometría de los tres monitores fusionada (cada uno con su tercio del canvas), compartida por todos los puestos. */
let MONITOR_GEO: THREE.BufferGeometry | null = null;
function monitorGeo() {
  if (MONITOR_GEO) return MONITOR_GEO;
  const y = 1.13, w = 0.6, h = 0.35;
  const parts = ([[-0.62, -0.13, 0.32], [0, -0.22, 0], [0.62, -0.13, -0.32]] as const).map(([px, pz, ry], k) => {
    const g = new THREE.PlaneGeometry(w, h);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, (k + uv.getX(i)) / 3);
    return g.rotateY(ry).translate(px, y, pz);
  });
  MONITOR_GEO = mergeGeometries(parts, false);
  return MONITOR_GEO;
}

/** Videowall 7×2: un panel por agente (los del OCC y los de campo) con su estado, más el radar de SAL y la
 *  ocupación. Se repinta cuando cambian los agentes activos. */
const WALL_COLS = 7;
function drawWall(c: HTMLCanvasElement, active: Set<string>) {
  const x = c.getContext("2d")!;
  const W = c.width, H = c.height, cw = W / WALL_COLS, ch = H / 2;
  x.fillStyle = "#04070b"; x.fillRect(0, 0, W, H);
  const tiles: { title: string; color: string; on?: boolean; body: "status" | "radar" | "bars" | "brand" }[] = [
    ...AGENTS.map((a) => ({ title: a.label, color: a.color, on: active.has(a.module), body: "status" as const })),
    { title: "RADAR · MIA", color: "#3ddc84", body: "radar" },
    { title: "MIAMI READY · EOC", color: "#ffb000", body: "brand" },
  ];
  tiles.forEach((t, i) => {
    const ox = (i % WALL_COLS) * cw, oy = Math.floor(i / WALL_COLS) * ch;
    x.save();
    x.translate(ox, oy);
    x.fillStyle = t.on ? "#0e1824" : "#090f17"; x.fillRect(6, 6, cw - 12, ch - 12);
    x.fillStyle = t.color; x.fillRect(6, 6, cw - 12, 40);
    x.fillStyle = "#000"; x.font = `bold 28px ${MONO}`; x.textBaseline = "middle"; x.fillText(t.title, 20, 27);
    if (t.body === "status") {
      x.fillStyle = t.on ? t.color : "#2d3a48";
      x.beginPath(); x.arc(48, ch / 2 + 22, 20, 0, Math.PI * 2); x.fill();
      x.fillStyle = t.on ? "#fff" : "#7f8c99"; x.font = `bold 34px ${MONO}`;
      x.fillText(t.on ? "WORKING" : "STANDING BY", 80, ch / 2 + 24);
      x.fillStyle = "rgba(255,255,255,0.12)";
      for (let k = 0; k < 3; k++) x.fillRect(24, ch / 2 + 70 + k * 22, cw - 60 - k * 70, 8);
    } else if (t.body === "radar") {
      const cx = cw / 2, cy = ch / 2 + 24, r = ch / 2 - 40;
      x.strokeStyle = "rgba(61,220,132,0.5)"; x.lineWidth = 2;
      for (const k of [1, 0.66, 0.33]) { x.beginPath(); x.arc(cx, cy, r * k, 0, Math.PI * 2); x.stroke(); }
      x.beginPath(); x.moveTo(cx - r, cy); x.lineTo(cx + r, cy); x.moveTo(cx, cy - r); x.lineTo(cx, cy + r); x.stroke();
      x.fillStyle = "#3ddc84";
      for (const [a, d] of [[0.6, 0.7], [2.2, 0.45], [3.9, 0.85], [5.1, 0.3], [1.4, 0.9]]) {
        x.beginPath(); x.arc(cx + Math.cos(a) * r * d, cy + Math.sin(a) * r * d, 6, 0, Math.PI * 2); x.fill();
      }
    } else if (t.body === "bars") {
      for (let k = 0; k < 8; k++) {
        const h = 30 + ((k * 47) % 110);
        x.fillStyle = k === 3 ? "#ffb000" : "#4ea1ff";
        x.fillRect(30 + k * ((cw - 60) / 8), ch - 24 - h, (cw - 60) / 8 - 10, h);
      }
    } else {
      x.fillStyle = "#ffb000"; x.font = `bold 56px ${MONO}`; x.textAlign = "center";
      x.fillText("MIAMI READY", cw / 2, ch / 2 + 10);
      x.fillStyle = "#7f8c99"; x.font = `20px ${MONO}`;
      x.fillText(`${active.size} of ${AGENTS.length} agents active`, cw / 2, ch / 2 + 62);
      x.textAlign = "left";
    }
    x.restore();
  });
}

function VideoWall({ active, night, hanging = false }: { active: string; night: number; hanging?: boolean }) {
  const { canvas, tex } = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2560; canvas.height = 640;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return { canvas, tex };
  }, []);
  useMemo(() => {
    drawWall(canvas, new Set(active ? active.split(",") : []));
    tex.needsUpdate = true;
  }, [active, canvas, tex]);
  const W = hanging ? 8.4 : 9.6, H = hanging ? 1.8 : 3.0;
  return (
    <group position-y={hanging ? -0.55 : 0}>
      {/* bastidor negro (patas solo si va de pie, como el concepto de Nano Banana); la pantalla mira a +Z */}
      <mesh position={[0, 0.55 + H / 2, 0.08]}>
        <boxGeometry args={[W + 0.3, H + 0.3, 0.12]} />
        <meshStandardMaterial color="#111418" roughness={0.6} metalness={0.4} />
      </mesh>
      {hanging && [-W / 2 + 0.6, W / 2 - 0.6].map((px) => (
        <mesh key={px} position={[px, 0.55 + H + 0.6, 0.08]}>
          <boxGeometry args={[0.05, 1.2, 0.05]} />
          <meshStandardMaterial color="#111418" metalness={0.5} />
        </mesh>
      ))}
      {!hanging && [-W / 2 + 0.4, W / 2 - 0.4].map((px) => (
        <mesh key={px} position={[px, 0.35, 0.2]}>
          <boxGeometry args={[0.12, 0.7, 0.6]} />
          <meshStandardMaterial color="#111418" metalness={0.4} />
        </mesh>
      ))}
      <mesh position={[0, 0.55 + H / 2, 0.15]}>
        <planeGeometry args={[W, H]} />
        <meshBasicMaterial map={tex} toneMapped={false} color={new THREE.Color().setScalar(0.85 + 0.15 * night)} />
      </mesh>
      {/* las juntas entre pantallas van pintadas en el canvas (margen oscuro de cada panel): ninguna malla extra */}
    </group>
  );
}

/** Tres monitores sobre la consola de TRELLIS (medidos del .glb: brazo a z ≈ −0,2 del centro de la consola,
 *  pantallas entre y = 0,92 y 1,34). Si la consola no carga, las pantallas siguen ahí. */
export function Monitors({ color, label, mat }: { color: string; label: string; mat: THREE.MeshBasicMaterial[] }) {
  // un solo material (mat[0]) para los tres: quien anima el brillo puede seguir pasando tres
  const tex = useMemo(() => consoleTexture(color, label), [color, label]);
  useMemo(() => { mat[0].map = tex; mat[0].needsUpdate = true; }, [tex, mat]);
  return <mesh geometry={monitorGeo()} material={mat[0]} />;
}

const CONSOLE_Z = -0.78; // centro de la consola respecto al agente (el operador queda en su lado +Z)

/** Un puesto de agente: consola con tres monitores, silla, el personaje sentado y el halo que se enciende cuando habla.
 *  Lo usan la sala del OCC y los puestos de campo (Outposts.tsx). En calidad reducida no lleva luz propia (cada luz
 *  puntual encarece todos los materiales de la escena): la actividad se ve en los monitores y el halo. */
export function AgentDesk({ a, active, low, still = false }: { a: AgentDef; active: boolean; low: boolean; still?: boolean }) {
  const mats = useMemo(() => [0, 1, 2].map(() => new THREE.MeshBasicMaterial({ toneMapped: false })), []);
  const halo = useRef<THREE.Mesh>(null);
  const glow = useRef<THREE.PointLight>(null);
  useFrame((st) => {
    const t = st.clock.elapsedTime;
    const k = active ? 0.85 + 0.15 * Math.sin(t * 6) : 0.55;
    for (const m of mats) m.color.setScalar(k);
    if (glow.current) glow.current.intensity = active ? 2.5 + Math.sin(t * 6) : 0;
    if (halo.current) {
      halo.current.visible = active;
      halo.current.scale.setScalar(1 + 0.15 * Math.sin(t * 4));
    }
  });
  return (
    <>
      <group position={[0, 0, CONSOLE_Z]}>
        <Safe>
          <Suspense fallback={null}>
            <Furniture file="models/occ_console" h={1.35} pos={[0, 0, 0]} tint={0.4} />
          </Suspense>
        </Safe>
        <Monitors color={a.color} label={a.label} mat={mats} />
        {!low && <pointLight ref={glow} position={[0, 1.1, 0.25]} color={a.color} intensity={0} distance={3} decay={2} />}
      </group>
      <Safe>
        <Suspense fallback={null}>
          <Furniture file="occ_chair" h={1.1} pos={[0, 0, 0.12]} rot={Math.PI} />
        </Suspense>
      </Safe>
      <mesh ref={halo} position={[0, 0.03, -0.3]} rotation-x={-Math.PI / 2} visible={false}>
        <ringGeometry args={[1.0, 1.2, 40]} />
        <meshBasicMaterial color={a.color} transparent opacity={0.8} toneMapped={false} />
      </mesh>
      <group rotation-y={Math.PI}>
        <Safe>
          <Suspense fallback={<mesh position={[0, 0.9, 0]}><capsuleGeometry args={[0.25, 0.9, 4, 8]} /><meshStandardMaterial color={a.color} /></mesh>}>
            <Person human={a.human} module={a.module} still={still} />
          </Suspense>
        </Safe>
      </group>
    </>
  );
}

/** Etiqueta del agente con su globo (mismo DOM en el OCC y en los puestos de campo). */
export function AgentTag({ a, bubble, active, show, showBubble, up, y = 2.25 }: {
  a: AgentDef; bubble?: AgentBubble; active: boolean; show: boolean; showBubble: boolean; up: boolean; y?: number;
}) {
  return (
    <Html position={[0, y, 0]} center zIndexRange={[60, 50]} style={{ pointerEvents: "none", display: show ? "" : "none" }}>
      <div className={`agent-tag${active ? " on" : ""}`} style={{ ["--c" as string]: a.color }} data-agent={a.module}>
        {active && showBubble && <div className={`agent-bubble${up ? " up" : ""}`}>{bubble!.text}</div>}
        <span>{a.label}</span>
      </div>
    </Html>
  );
}

function Station({ a, desk, up, bubble, near, showBubble, low }: {
  a: AgentDef; desk: [number, number]; up: boolean; bubble?: AgentBubble; near: boolean; showBubble: boolean; low: boolean;
}) {
  const [x, z] = desk;
  const active = !!bubble && bubble.until > Date.now();
  return (
    <group position={[x, OCC_FLOOR, z]} rotation-y={Math.atan2(-x, 14) * 0.6}>
      {/* en calidad reducida (celular) los agentes quedan sentados sin animar cada cuadro: la animación de reposo
          casi no se nota a esa distancia y cada esqueleto animado cuesta CPU */}
      <AgentDesk a={a} active={active} low={low} still={low} />
      <AgentTag a={a} bubble={bubble} active={active} show={near} showBubble={showBubble} up={up} />
    </group>
  );
}

/** Puesto del Jefe de OCC (el agente de voz): tarima al fondo, detrás de la fila de consolas y entre DESPACHO y
 *  REVENUE, viendo sus pantallas y el videowall. */
function Supervisor() {
  const mats = useMemo(() => [0, 1, 2].map(() => new THREE.MeshBasicMaterial({ toneMapped: false, color: new THREE.Color().setScalar(0.7) })), []);
  return (
    <group position={[0, OCC_FLOOR, 4.2]}>
      <mesh position={[0, 0.15, -0.3]}>
        <boxGeometry args={[5, 0.3, 3]} />
        <meshStandardMaterial color="#3a414b" roughness={0.8} />
      </mesh>
      <group position={[0, 0.3, 0]}>
        <group position={[0, 0, CONSOLE_Z]}>
          <Safe><Suspense fallback={null}><Furniture file="models/occ_console" h={1.35} pos={[0, 0, 0]} tint={0.4} /></Suspense></Safe>
          <Monitors color="#ffb000" label="JEFE OCC" mat={mats} />
        </group>
        <Safe><Suspense fallback={null}><Furniture file="occ_chair" h={1.1} pos={[0, 0, 0.12]} rot={Math.PI} /></Suspense></Safe>
        <group rotation-y={Math.PI}>
          <Safe><Suspense fallback={null}><Person human="man" module="jefe" /></Suspense></Safe>
        </group>
      </group>
    </group>
  );
}

function Carpet({ w, d }: { w: number; d: number }) {
  const t = useTexture(`${ASSET}tex/carpet_grey.jpg`);
  const map = useMemo(() => {
    const m = t.clone();
    m.wrapS = m.wrapT = THREE.RepeatWrapping;
    m.repeat.set(w / 3, d / 3);
    m.colorSpace = THREE.SRGBColorSpace;
    m.anisotropy = 8;
    m.needsUpdate = true;
    return m;
  }, [t, w, d]);
  return (
    <mesh position={[0, OCC_FLOOR + 0.012, 0]} rotation-x={-Math.PI / 2}>
      <planeGeometry args={[w, d]} />
      <meshStandardMaterial map={map} color="#e4e9ee" roughness={0.95} />
    </mesh>
  );
}

const PLANTS: { file: string; h: number; p: [number, number] }[] = [
  { file: "occ_plant_tall", h: 1.9, p: [-14.2, 7.2] }, { file: "occ_plant_tall", h: 1.9, p: [14.2, 7.2] },
  { file: "occ_plant", h: 1.2, p: [-14.2, -7.2] }, { file: "occ_plant", h: 1.2, p: [14.2, -7.2] },
  { file: "occ_plant", h: 1.1, p: [-6.3, 7.0] }, { file: "occ_plant", h: 1.1, p: [6.3, 7.0] },
];

export function Occ({ bubbles, night, low }: { bubbles: Partial<Record<AgentModule, AgentBubble>>; night: number; low: boolean }) {
  const [near, setNear] = useState(true);
  const wp = useMemo(() => occToWorld(0, OCC_FLOOR, 0), []);
  const acc = useRef(0);
  useFrame((st, dt) => {
    acc.current += dt;
    if (acc.current < 0.3) return;
    acc.current = 0;
    const n = st.camera.position.distanceTo(wp) < (low ? 110 : 150); // más lejos las etiquetas de la sala se enciman: queda solo la del OCC
    if (n !== near) setNear(n);
  });
  const sign = useMemo(() => textTexture("MIAMI READY · CRISIS ROOM", { w: 1024, h: 160, color: "#ffb000", bg: "#0b0f14" }), []);
  const glassMat = useMemo(() => new THREE.MeshStandardMaterial({
    color: "#bfe3ff", transparent: true, opacity: 0.07, roughness: 0.05, metalness: 0.2, depthWrite: false, side: THREE.DoubleSide,
  }), []);
  const frame = "#2a3340";
  const { w, d, h } = ROOM;
  // montantes: en la fachada de vidrio caen entre puestos (no tapan a los agentes); laterales cada 4 m
  const posts: [number, number][] = [];
  // montantes de la fachada a medio camino entre puestos (y en las esquinas)
  for (const x of [-w / 2, ...DESKS.slice(1).map(([dx], i) => (dx + DESKS[i][0]) / 2), w / 2]) posts.push([x, -d / 2]);
  for (let z = -d / 2 + 4; z < d / 2; z += 4) { posts.push([-w / 2, z]); posts.push([w / 2, z]); }
  const live = Object.entries(bubbles).filter(([, b]) => b && b.until > Date.now()) as [AgentModule, AgentBubble][];
  const active = live.filter(([m]) => deskOf(m)).length;
  const activeKey = live.map(([m]) => m).sort().join(",");
  const latest = live.sort((a, b) => b[1].until - a[1].until)[0]?.[0];
  const lamp = 18 + 22 * night; // de día la sala ya recibe luz por el vidrio
  return (
    <group position={[OCC_POS[0], 0, -OCC_POS[1]]} rotation-y={-OCC_HEADING}>
      {/* podio de hormigón con rótulo */}
      <mesh position={[0, OCC_FLOOR / 2, 2]}>
        <boxGeometry args={[w - 4, OCC_FLOOR, d - 2]} />
        <meshStandardMaterial color="#b9bdc3" roughness={0.9} />
      </mesh>
      <mesh position={[0, OCC_FLOOR - 1.4, -d / 2 + 0.9]}>
        <planeGeometry args={[14, 2.2]} />
        <meshBasicMaterial map={sign} toneMapped={false} />
      </mesh>
      {/* losa, alfombra, muro del fondo, vidrio, montantes y cubierta translúcida */}
      <mesh position={[0, OCC_FLOOR - 0.2, 0]}>
        <boxGeometry args={[w + 1, 0.4, d + 1]} />
        <meshStandardMaterial color="#3a414b" />
      </mesh>
      <mesh position={[0, OCC_FLOOR + 0.01, 0]} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[w, d]} />
        <meshStandardMaterial color="#59616b" roughness={0.9} />
      </mesh>
      <Safe><Suspense fallback={null}><Carpet w={w - 0.4} d={d - 0.4} /></Suspense></Safe>
      {/* mueble bajo de madera al fondo (archivo / café del turno) */}
      <mesh position={[0, OCC_FLOOR + 0.45, d / 2 - 0.4]}>
        <boxGeometry args={[8, 0.9, 0.6]} />
        <meshStandardMaterial color="#6b4f37" roughness={0.7} />
      </mesh>
      <mesh position={[0, OCC_FLOOR + h / 2, -0.05]} material={glassMat}>
        <boxGeometry args={[w, h, d - 0.1]} />
      </mesh>
      {posts.map(([x, z], i) => (
        <mesh key={i} position={[x, OCC_FLOOR + h / 2, z]}>
          <boxGeometry args={[0.12, h, 0.12]} />
          <meshStandardMaterial color={frame} />
        </mesh>
      ))}
      {/* travesaño bajo de la fachada (barandal) */}
      <mesh position={[0, OCC_FLOOR + 0.95, -d / 2]}>
        <boxGeometry args={[w, 0.06, 0.08]} />
        <meshStandardMaterial color={frame} />
      </mesh>
      <mesh position={[0, OCC_FLOOR + h + 0.12, 0]}>
        <boxGeometry args={[w + 0.6, 0.24, d + 0.6]} />
        <meshStandardMaterial color="#cfd6de" transparent opacity={0.22} depthWrite={false} />
      </mesh>
      {/* luminarias lineales en el techo + luz de sala (más fuerte de noche) */}
      {[-9, -3, 3, 9].map((lx) => (
        <mesh key={lx} position={[lx, OCC_FLOOR + h - 0.04, 0]} rotation-x={Math.PI / 2}>
          {/* cara hacia abajo: desde la cámara (arriba) no se ven */}
          <planeGeometry args={[0.3, 8]} />
          <meshBasicMaterial color="#fff6e6" toneMapped={false} />
        </mesh>
      ))}
      {(low ? [0] : [-8, 0, 8]).map((lx) => (
        <pointLight key={lx} position={[lx, OCC_FLOOR + 3.6, -1]} intensity={low ? lamp * 2 : lamp} distance={16} decay={1.5} color="#ffe9c8" />
      ))}
      {/* videowall colgado del techo sobre la fachada, frente a los agentes: la cámara del OCC (detrás y arriba)
          lo ve por encima de sus hombros con la plataforma al fondo */}
      <group position={[0, OCC_FLOOR + h - 2.25, -d / 2 + 0.7]}>
        <VideoWall active={activeKey} night={night} hanging />
      </group>
      <Safe>
        <Suspense fallback={null}>
          {PLANTS.map((pl, i) => <Furniture key={i} file={pl.file} h={pl.h} pos={[pl.p[0], OCC_FLOOR, pl.p[1]]} rot={i * 1.3} />)}
        </Suspense>
      </Safe>
      <Supervisor />
      {/* US flag next to the chief's platform */}
      <FlagPole height={2.5} flagW={1.0} low={low} position={[3.1, OCC_FLOOR + 0.3, 5.1]} rotY={-0.5} />
      {/* par de astas frente al OCC, del lado de la plataforma: se ven desde la sala con las puertas al fondo */}
      <FlagPole height={11} flagW={3.8} low={low} position={[-11, 0, -14.5]} rotY={0.25} />
      <FlagPole height={11} flagW={3.8} low={low} position={[9.5, 0, -14.5]} rotY={-0.25} />
      {/* etiqueta del Jefe fuera de Supervisor: dentro, React la desmontaba a mitad de render (Html de drei) */}
      <Html position={[0, OCC_FLOOR + 0.3 + 2.25, 4.2]} center zIndexRange={[60, 50]} style={{ pointerEvents: "none", display: near ? "" : "none" }}>
        <div className="agent-tag" style={{ ["--c" as string]: "#ffb000" }}><span>JARVIS · CRISIS CHIEF</span></div>
      </Html>
      {ROW.map((a, i) => (
        <Station key={a.module} a={a} desk={DESKS[i]} up={i % 2 === 1} bubble={bubbles[a.module]} near={near} low={low}
          showBubble={!low || a.module === latest} />
      ))}
      {OPS.map((a, i) => (
        <Station key={a.module} a={a} desk={OPS_DESKS[i]} up={false} bubble={bubbles[a.module]} near={near} low={low}
          showBubble={!low || a.module === latest} />
      ))}
      <Html position={[0, OCC_FLOOR + h + 6, 0]} center zIndexRange={[60, 50]} style={{ pointerEvents: "none", display: near ? "none" : "" }}>
        <div className={`agent-tag occ${active ? " on" : ""}`} style={{ ["--c" as string]: "#ffb000" }}>
          <span>OCC · {active ? `${active} agent${active > 1 ? "s" : ""} working` : `${OCC_AGENTS.length} agents`}</span>
        </div>
      </Html>
    </group>
  );
}

export function preloadOcc() {
  AGENTS.forEach((a) => useGLTF.preload(`${ASSET}humans/${a.human}.glb`));
  useGLTF.preload(`${ASSET}models/occ_console.glb`, DRACO);
  ["occ_chair", "occ_plant", "occ_plant_tall"].forEach((f) => useGLTF.preload(`${ASSET}furniture/${f}.glb`, DRACO));
}
export type { XY };
