"use client";
// Sala del OCC por dentro: doce puestos (uno por módulo) mirando al videowall y el Jefe de OCC al fondo. Cada agente
// refleja el estado real de su módulo (GET /oficina/state): monitores encendidos si acaba de publicar un evento y, si
// tiene una propuesta esperando a una persona, se levanta y camina a la mesa del Jefe hasta que alguien decide.
// Personajes, consola, silla y plantas son los mismos de /aeropuerto (components/escena/Occ.tsx).
import { Suspense, useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, useGLTF, useTexture } from "@react-three/drei";
import * as THREE from "three";
import { clone as skeletonClone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { Furniture, Monitors, Safe } from "../escena/Occ";
import { FlagPole } from "../escena/Flags";
import { JEFE_COLOR, JEFE_POS, SEATS, type OfiAgent, type Seat, type View } from "./types";

/** Posición en el mundo de cada agente (la actualiza su personaje); la capa de etiquetas DOM la proyecta a pantalla. */
export type Anchors = Map<string, THREE.Vector3>;
const TAG_Y = 2.15;

const ASSET = "/escena/";
const DRACO = "/escena/draco/";
const ROOM = { w: 28, d: 21, h: 4.4, z0: -8.6 }; // z0 = muro del videowall
const CONSOLE_Z = -0.78;
const WALK = 1.7; // m/s
const CLIP = {
  sit: /(^|\|)(SitIdle|Sitting|Man_Sitting|Female_Sitting)$/i,
  idle: /(^|\|)(Idle|Man_Idle|Female_Idle)$/i,
  walk: /(^|\|)(Walking|Walk|Man_Walk|Female_Walk)$/i,
};
type Anim = keyof typeof CLIP;

function useRig(human: string, color: string) {
  const gltf = useGLTF(`${ASSET}humans/${human}.glb`);
  return useMemo(() => {
    const scene = skeletonClone(gltf.scene) as THREE.Object3D;
    const shirt = new THREE.Color(color).multiplyScalar(0.72);
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.frustumCulled = false;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const out = mats.map((mt) => {
        if (!/^(Shirt|Jacket|Top|Dress)$/i.test(mt.name)) return mt;
        const n = (mt as THREE.MeshStandardMaterial).clone();
        n.color.copy(shirt);
        return n;
      });
      m.material = Array.isArray(m.material) ? out : out[0];
    });
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene, true);
    const sc = 1.72 / Math.max(0.01, box.max.y - box.min.y);
    scene.scale.setScalar(sc);
    scene.position.y = -box.min.y * sc;
    const holder = new THREE.Group();
    holder.add(scene);
    const mixer = new THREE.AnimationMixer(scene);
    const actions: Partial<Record<Anim, THREE.AnimationAction>> = {};
    (Object.keys(CLIP) as Anim[]).forEach((k) => {
      const c = gltf.animations.find((x) => CLIP[k].test(x.name));
      if (c) actions[k] = mixer.clipAction(c);
    });
    // dónde queda la cadera al sentarse, para apoyarla en la silla (mismo cálculo que Person en Occ.tsx)
    let hipZ = 0, hipY = 0.5;
    const sit = actions.sit;
    if (sit) {
      sit.play();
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
      sit.stop();
    }
    const seatY = Math.max(-0.15, Math.min(0.35, 0.5 - (hipY - 0.1)));
    return { holder, mixer, actions, seatY, seatZ: -hipZ, cur: "" as Anim | "" };
  }, [gltf, color]);
}
type Rig = ReturnType<typeof useRig>;

function play(rig: Rig, name: Anim) {
  if (rig.cur === name) return;
  const next = rig.actions[name];
  if (!next) return;
  const prev = rig.cur ? rig.actions[rig.cur] : undefined;
  next.reset().fadeIn(prev ? 0.25 : 0).play();
  prev?.fadeOut(0.25);
  rig.cur = name;
}

const turn = (from: number, to: number, k: number) => {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return from + d * k;
};

type FigProps = { human: string; color: string; seat: [number, number]; spot?: [number, number]; away: boolean; y0?: number; id: string; anchors: Anchors };

/** Personaje con tres estados: sentado en su puesto, caminando y de pie frente al Jefe. */
function Figure({ human, color, seat, spot, away, y0 = 0, id, anchors }: FigProps) {
  const rig = useRig(human, color);
  const g = useRef<THREE.Group>(null);
  const inner = useRef<THREE.Group>(null);
  const st = useRef({ x: seat[0], z: seat[1], yaw: Math.PI, phase: "sit" as "sit" | "go" | "stand" | "back", path: [] as [number, number][], init: false });
  useEffect(() => {
    const s = st.current;
    const side: [number, number] = [seat[0] + 0.95, seat[1] + 0.55]; // sale por un lado de la silla
    if (!s.init) { // primera vez: aparece ya en su sitio, sin recorrer la sala
      s.init = true;
      if (away && spot) { s.x = spot[0]; s.z = spot[1]; s.phase = "stand"; }
      return;
    }
    if (away && spot && s.phase !== "stand" && s.phase !== "go") { s.path = [side, spot]; s.phase = "go"; }
    if (!away && s.phase !== "sit" && s.phase !== "back") { s.path = [side, seat]; s.phase = "back"; }
  }, [away, seat, spot]);
  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.1);
    const s = st.current;
    if (s.phase === "go" || s.phase === "back") {
      play(rig, "walk");
      const [tx, tz] = s.path[0];
      const dx = tx - s.x, dz = tz - s.z, dist = Math.hypot(dx, dz);
      const step = WALK * dt;
      if (dist <= step) {
        s.x = tx; s.z = tz;
        s.path.shift();
        if (!s.path.length) s.phase = s.phase === "go" ? "stand" : "sit";
      } else {
        s.x += (dx / dist) * step; s.z += (dz / dist) * step;
        s.yaw = turn(s.yaw, Math.atan2(dx, dz), Math.min(1, dt * 10));
      }
    } else if (s.phase === "stand") {
      play(rig, "idle");
      s.yaw = turn(s.yaw, Math.atan2(JEFE_POS[0] - s.x, JEFE_POS[1] - s.z), Math.min(1, dt * 6));
    } else {
      play(rig, "sit");
      s.yaw = turn(s.yaw, Math.PI, Math.min(1, dt * 8));
    }
    rig.mixer.update(dt);
    if (g.current) { g.current.position.set(s.x, y0, s.z); g.current.rotation.y = s.yaw; }
    const a = anchors.get(id);
    if (a) a.set(s.x, y0 + TAG_Y, s.z); else anchors.set(id, new THREE.Vector3(s.x, y0 + TAG_Y, s.z));
    if (inner.current) {
      const sitting = s.phase === "sit";
      inner.current.position.set(0, sitting ? rig.seatY : 0, sitting ? rig.seatZ : 0);
    }
  });
  return (
    <group ref={g} position={[seat[0], y0, seat[1]]} rotation-y={Math.PI}>
      <group ref={inner}><primitive object={rig.holder} /></group>
    </group>
  );
}

function Station({ seat, agent, selected, onPick, anchors }: { seat: Seat; agent: OfiAgent; selected: boolean; onPick: () => void; anchors: Anchors }) {
  const mats = useMemo(() => [0, 1, 2].map(() => new THREE.MeshBasicMaterial({ toneMapped: false })), []);
  const ring = useRef<THREE.Mesh>(null);
  const glow = useRef<THREE.PointLight>(null);
  const status = agent.status;
  const c = status === "aprobacion" ? "#ffb000" : seat.color;
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    const k = status === "trabajando" ? 0.85 + 0.15 * Math.sin(t * 6) : status === "aprobacion" ? 0.7 : 0.5;
    for (const m of mats) m.color.setScalar(k);
    if (glow.current) glow.current.intensity = status === "trabajando" ? 2.2 + Math.sin(t * 6) : 0;
    if (ring.current) {
      ring.current.visible = status !== "vigilando" || selected;
      ring.current.scale.setScalar(1 + (status === "vigilando" ? 0 : 0.12 * Math.sin(t * 4)));
    }
  });
  const [x, z] = seat.seat;
  const away = status === "aprobacion";
  return (
    <>
      <group position={[x, 0, z]}>
        <group position={[0, 0, CONSOLE_Z]}>
          <Safe><Suspense fallback={null}><Furniture file="models/occ_console" h={1.35} pos={[0, 0, 0]} tint={0.4} /></Suspense></Safe>
          <Monitors color={seat.color} label={agent.label} mat={mats} />
          <pointLight ref={glow} position={[0, 1.1, 0.25]} color={seat.color} intensity={0} distance={3} decay={2} />
        </group>
        <Safe><Suspense fallback={null}><Furniture file="occ_chair" h={1.1} pos={[0, 0, 0.12]} rot={Math.PI} /></Suspense></Safe>
        <mesh ref={ring} position={[0, 0.03, -0.3]} rotation-x={-Math.PI / 2} visible={false}>
          <ringGeometry args={[1.05, 1.22, 44]} />
          <meshBasicMaterial color={selected && status === "vigilando" ? "#ffffff" : c} transparent opacity={0.8} toneMapped={false} />
        </mesh>
        {/* área de clic del puesto */}
        <mesh position={[0, 0.9, -0.3]} onClick={(e) => { e.stopPropagation(); onPick(); }}
          onPointerOver={() => { document.body.style.cursor = "pointer"; }} onPointerOut={() => { document.body.style.cursor = ""; }}>
          <boxGeometry args={[2.2, 1.8, 2.0]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      </group>
      <Safe>
        <Suspense fallback={null}>
          <Figure human={seat.human} color={seat.color} seat={seat.seat} spot={seat.spot} away={away} id={seat.module} anchors={anchors} />
        </Suspense>
      </Safe>
    </>
  );
}

function Jefe({ onPick, anchors }: { onPick: () => void; anchors: Anchors }) {
  const mats = useMemo(() => [0, 1, 2].map(() => new THREE.MeshBasicMaterial({ toneMapped: false, color: new THREE.Color().setScalar(0.7) })), []);
  const [x, z] = JEFE_POS;
  const H = 0.3; // tarima
  return (
    <>
      <group position={[x, 0, z]}>
        <mesh position={[0, H / 2, -0.3]} onClick={(e) => { e.stopPropagation(); onPick(); }}>
          <boxGeometry args={[5.4, H, 3.2]} />
          <meshStandardMaterial color="#2c333d" roughness={0.8} />
        </mesh>
        <group position={[0, H, CONSOLE_Z]}>
          <Safe><Suspense fallback={null}><Furniture file="models/occ_console" h={1.35} pos={[0, 0, 0]} tint={0.4} /></Suspense></Safe>
          <Monitors color={JEFE_COLOR} label="JARVIS" mat={mats} />
        </group>
        <Safe><Suspense fallback={null}><Furniture file="occ_chair" h={1.1} pos={[0, H, 0.12]} rot={Math.PI} /></Suspense></Safe>
        {/* US flag next to the chief's desk */}
        <FlagPole height={2.6} flagW={1.05} position={[3.3, 0, 0.7]} rotY={-0.45} />
      </group>
      <Safe>
        <Suspense fallback={null}>
          <Figure human="man_suit" color="#3a4a66" seat={JEFE_POS} away={false} y0={H} id="occ" anchors={anchors} />
        </Suspense>
      </Safe>
    </>
  );
}

/** Proyecta cada ancla a la pantalla y mueve su etiqueta DOM (data-agent) dentro de `root`. Sin <Html> de drei: sus
 *  raíces de React se desmontaban a mitad de render y alguna etiqueta desaparecía. Con doce puestos, dos agentes
 *  vecinos de pie frente al Jefe (o la sala vista en un celular) pueden caer en el mismo lugar de la pantalla: las
 *  etiquetas se colocan de la más cercana a la más lejana y, si una pisa a otra ya colocada, sube lo justo. */
const GAP = 3;
function Labels({ anchors, root }: { anchors: Anchors; root: React.RefObject<HTMLDivElement | null> }) {
  const { camera, size } = useThree();
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    const el = root.current;
    if (!el) return;
    const items: { node: HTMLElement; x: number; y: number; w: number; h: number }[] = [];
    for (const node of Array.from(el.children) as HTMLElement[]) { // primero se lee todo (tamaños), después se escribe
      const id = node.dataset.agent ?? "";
      let a = anchors.get(id);
      if (!a) { // el personaje aún no cargó: la etiqueta va sobre su puesto
        const p = id === "occ" ? JEFE_POS : SEATS.find((s) => s.module === id)?.seat;
        if (!p) continue;
        a = new THREE.Vector3(p[0], TAG_Y + (id === "occ" ? 0.3 : 0), p[1]);
        anchors.set(id, a);
      }
      v.copy(a).project(camera);
      if (v.z > 1 || v.z < -1) { node.style.visibility = "hidden"; continue; }
      const pill = node.firstElementChild as HTMLElement | null;
      items.push({ node, x: (v.x + 1) / 2 * size.width, y: (1 - v.y) / 2 * size.height, w: pill?.offsetWidth ?? 40, h: pill?.offsetHeight ?? 20 });
    }
    items.sort((p, q) => q.y - p.y);
    const placed: { l: number; r: number; t: number; b: number }[] = [];
    for (const it of items) {
      let y = it.y;
      for (let k = 0; k < items.length; k++) { // sube hasta que no pise ninguna ya colocada
        const l = it.x - it.w / 2, r = it.x + it.w / 2, t = y - it.h;
        const hit = placed.find((o) => l < o.r + GAP && r > o.l - GAP && t < o.b + GAP && y > o.t - GAP);
        if (!hit) break;
        y = hit.t - GAP;
      }
      placed.push({ l: it.x - it.w / 2, r: it.x + it.w / 2, t: y - it.h, b: y });
      it.node.style.visibility = "visible";
      it.node.style.transform = `translate(-50%, -100%) translate(${it.x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
  });
  return null;
}

// ---------- videowall: un panel por agente, pintado en canvas (sin fuentes externas) ----------
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
function drawWall(c: HTMLCanvasElement, agents: OfiAgent[]) {
  const x = c.getContext("2d")!;
  const W = c.width, H = c.height, cols = Math.ceil(agents.length / 2), cw = W / cols, ch = H / 2;
  x.fillStyle = "#04070b"; x.fillRect(0, 0, W, H);
  const order = [...agents.filter((a) => a.module !== "occ"), ...agents.filter((a) => a.module === "occ")];
  order.forEach((a, i) => {
    const color = a.module === "occ" ? JEFE_COLOR : SEATS.find((s) => s.module === a.module)?.color ?? "#9aa7b5";
    const ox = (i % cols) * cw, oy = Math.floor(i / cols) * ch;
    const hot = a.status === "aprobacion", on = a.status === "trabajando";
    x.save();
    x.translate(ox, oy);
    x.fillStyle = hot ? "#1f1705" : on ? "#0e1824" : "#090f17"; x.fillRect(6, 6, cw - 12, ch - 12);
    x.fillStyle = color; x.fillRect(6, 6, cw - 12, 44);
    x.fillStyle = "#000"; x.font = `bold 28px ${MONO}`; x.textBaseline = "middle"; x.fillText(a.label, 20, 29);
    x.fillStyle = hot ? "#ffb000" : on ? color : "#2d3a48";
    x.beginPath(); x.arc(44, 100, 16, 0, Math.PI * 2); x.fill();
    x.fillStyle = hot ? "#ffb000" : on ? "#fff" : "#7f8c99"; x.font = `bold 30px ${MONO}`;
    x.fillText(hot ? `ESPERA TU SÍ · ${a.pending}` : on ? "TRABAJANDO" : "VIGILANDO", 74, 102);
    x.fillStyle = "#9fb0c2"; x.font = `22px system-ui, sans-serif`;
    const text = a.events[0]?.text ?? a.watches;
    const words = text.split(" ");
    let line = "", ly = 150;
    for (const w of words) {
      if (x.measureText(`${line} ${w}`).width > cw - 44 && line) { x.fillText(line, 22, ly); line = w; ly += 28; if (ly > ch - 24) break; }
      else line = line ? `${line} ${w}` : w;
    }
    if (ly <= ch - 24) x.fillText(line, 22, ly);
    x.restore();
  });
}

function VideoWall({ agents }: { agents: OfiAgent[] }) {
  const { canvas, tex } = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2560; canvas.height = 640;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return { canvas, tex };
  }, []);
  const key = agents.map((a) => `${a.module}:${a.status}:${a.pending}:${a.events[0]?.id ?? ""}`).join("|");
  useEffect(() => { drawWall(canvas, agents); tex.needsUpdate = true; }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const W = 16, H = 4;
  return (
    <group position={[0, 0, ROOM.z0 + 0.25]}>
      <mesh position={[0, 0.5 + H / 2, 0]}>
        <boxGeometry args={[W + 0.3, H + 0.3, 0.14]} />
        <meshStandardMaterial color="#111418" roughness={0.6} metalness={0.4} />
      </mesh>
      <mesh position={[0, 0.5 + H / 2, 0.08]}>
        <planeGeometry args={[W, H]} />
        <meshBasicMaterial map={tex} toneMapped={false} />
      </mesh>
    </group>
  );
}

function Carpet() {
  const t = useTexture(`${ASSET}tex/carpet_grey.jpg`);
  const map = useMemo(() => {
    const m = t.clone();
    m.wrapS = m.wrapT = THREE.RepeatWrapping;
    m.repeat.set(ROOM.w / 3, ROOM.d / 3);
    m.colorSpace = THREE.SRGBColorSpace;
    m.anisotropy = 8;
    m.needsUpdate = true;
    return m;
  }, [t]);
  return (
    <mesh position={[0, 0.012, ROOM.z0 + ROOM.d / 2]} rotation-x={-Math.PI / 2}>
      <planeGeometry args={[ROOM.w - 0.3, ROOM.d - 0.3]} />
      <meshStandardMaterial map={map} color="#dfe5ec" roughness={0.95} />
    </mesh>
  );
}

function Room() {
  const { w, d, h, z0 } = ROOM;
  const zc = z0 + d / 2;
  const glass = useMemo(() => new THREE.MeshStandardMaterial({ color: "#bfe3ff", transparent: true, opacity: 0.08, roughness: 0.05, metalness: 0.2, depthWrite: false, side: THREE.DoubleSide }), []);
  const posts: [number, number][] = [];
  for (let z = z0; z <= z0 + d + 0.01; z += 3.5) { posts.push([-w / 2, z]); posts.push([w / 2, z]); }
  return (
    <group>
      <mesh position={[0, -0.2, zc]}><boxGeometry args={[w + 1, 0.4, d + 1]} /><meshStandardMaterial color="#2a313b" /></mesh>
      <mesh position={[0, 0.005, zc]} rotation-x={-Math.PI / 2}><planeGeometry args={[w, d]} /><meshStandardMaterial color="#4a525d" roughness={0.9} /></mesh>
      <Safe><Suspense fallback={null}><Carpet /></Suspense></Safe>
      {/* muro del videowall */}
      <mesh position={[0, h / 2, z0 - 0.1]}><boxGeometry args={[w, h, 0.2]} /><meshStandardMaterial color="#1b222c" roughness={0.9} /></mesh>
      {/* laterales de vidrio con montantes */}
      {[-w / 2, w / 2].map((x) => <mesh key={x} position={[x, h / 2, zc]} material={glass}><boxGeometry args={[0.06, h, d]} /></mesh>)}
      {posts.map(([x, z], i) => <mesh key={i} position={[x, h / 2, z]}><boxGeometry args={[0.12, h, 0.12]} /><meshStandardMaterial color="#2a3340" /></mesh>)}
      {/* mesa de pie frente al Jefe: aquí esperan los agentes con algo por aprobar */}
      <mesh position={[0, 0.02, 5.4]} rotation-x={-Math.PI / 2}><planeGeometry args={[23.6, 1.7]} /><meshBasicMaterial color="#ffb000" transparent opacity={0.1} toneMapped={false} /></mesh>
      <mesh position={[0, 0.022, 4.5]} rotation-x={-Math.PI / 2}><planeGeometry args={[23.6, 0.07]} /><meshBasicMaterial color="#ffb000" transparent opacity={0.6} toneMapped={false} /></mesh>
      <Safe>
        <Suspense fallback={null}>
          {([[-13, z0 + 1, 1.9, "occ_plant_tall"], [13, z0 + 1, 1.9, "occ_plant_tall"], [-13, z0 + d - 1, 1.2, "occ_plant"], [13, z0 + d - 1, 1.2, "occ_plant"]] as [number, number, number, string][])
            .map(([x, z, ph, f], i) => <Furniture key={i} file={f} h={ph} pos={[x, 0, z]} rot={i * 1.3} />)}
        </Suspense>
      </Safe>
    </group>
  );
}

// ---------- cámara: vistas fijas y enfoque al agente elegido; después el usuario orbita libre ----------
type Ctl = { target: THREE.Vector3; update: () => void };
const VIEWS: Record<View, { pos: [number, number, number]; target: [number, number, number] }> = {
  sala: { pos: [0, 18.2, 25.8], target: [0, 0.8, 1.4] }, // con doce puestos (de -11 a 11 m) entran los de las puntas
  muro: { pos: [0, 4.6, 7.5], target: [0, 2.6, ROOM.z0] },
  jefe: { pos: [0, 5.8, -3.2], target: [0, 1.3, 8] },
};
function CameraRig({ view, focus, nonce, narrow }: { view: View; focus: [number, number] | null; nonce: number; narrow: boolean }) {
  const { camera } = useThree();
  const ctl = useRef<Ctl>(null);
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  useEffect(() => {
    const v = VIEWS[view];
    const k = narrow && !focus ? 1.6 : 1; // pantalla angosta: más lejos para que quepan los doce puestos
    goal.current = focus
      ? { pos: new THREE.Vector3(focus[0] + (narrow ? 0 : 0.6), 3.6, focus[1] + 6.4), target: new THREE.Vector3(focus[0] - (narrow ? 0 : 1.5), narrow ? 0.2 : 1.1, focus[1] - 0.4) }
      : { pos: new THREE.Vector3(v.pos[0] * k, v.pos[1] * k, v.target[2] + (v.pos[2] - v.target[2]) * k), target: new THREE.Vector3(...v.target) };
  }, [view, focus?.[0], focus?.[1], nonce, narrow]); // eslint-disable-line react-hooks/exhaustive-deps -- por coordenadas: el sondeo no debe mover la cámara
  useFrame((_, dt) => {
    const c = ctl.current, gl = goal.current;
    if (!c || !gl) return;
    const k = 1 - Math.exp(-dt * 3.2);
    camera.position.lerp(gl.pos, k);
    c.target.lerp(gl.target, k);
    c.update();
    if (camera.position.distanceTo(gl.pos) < 0.05) goal.current = null;
  });
  // la rueda acerca hacia el cursor, el paneo va sobre el piso y el punto de mira no sale de la sala
  const clamp = () => {
    const t = ctl.current?.target;
    if (!t) return;
    const x = THREE.MathUtils.clamp(t.x, -ROOM.w / 2, ROOM.w / 2), y = THREE.MathUtils.clamp(t.y, 0, ROOM.h);
    const z = THREE.MathUtils.clamp(t.z, ROOM.z0, ROOM.z0 + ROOM.d);
    if (x !== t.x || y !== t.y || z !== t.z) { camera.position.add(new THREE.Vector3(x - t.x, y - t.y, z - t.z)); t.set(x, y, z); }
  };
  return <OrbitControls ref={ctl as never} makeDefault enableDamping dampingFactor={0.1} maxPolarAngle={Math.PI * 0.48}
    minDistance={3} maxDistance={48} zoomToCursor screenSpacePanning={false} rotateSpeed={0.6}
    onStart={() => { goal.current = null; }} onChange={() => { if (!goal.current) clamp(); }} />;
}

export function OficinaScene({ agents, selected, onPick, view, nonce, narrow, anchors, labelRoot }: {
  agents: OfiAgent[]; selected: string | null; onPick: (m: string) => void; view: View; nonce: number; narrow: boolean;
  anchors: Anchors; labelRoot: React.RefObject<HTMLDivElement | null>;
}) {
  const by = useMemo(() => Object.fromEntries(agents.map((a) => [a.module, a])), [agents]);
  const focus = useMemo<[number, number] | null>(() => {
    if (!selected) return null;
    if (selected === "occ") return JEFE_POS;
    const s = SEATS.find((x) => x.module === selected);
    if (!s) return null;
    return by[selected]?.status === "aprobacion" ? s.spot : s.seat; // si está con el Jefe, la cámara va allá
  }, [selected, by]);
  return (
    <>
      <color attach="background" args={["#0a0e14"]} />
      <fog attach="fog" args={["#0a0e14", 38, 80]} />
      <ambientLight intensity={0.75} />
      <hemisphereLight args={["#dbe7ff", "#1b222c", 0.6]} />
      <directionalLight position={[8, 16, 10]} intensity={1.1} />
      {[-9, -3, 3, 9].map((x) => <pointLight key={x} position={[x, 3.8, 1]} intensity={22} distance={16} decay={1.5} color="#ffe9c8" />)}
      <CameraRig view={view} focus={focus} nonce={nonce} narrow={narrow} />
      <Room />
      <VideoWall agents={agents} />
      {SEATS.map((s) => by[s.module] && (
        <Station key={s.module} seat={s} agent={by[s.module]} selected={selected === s.module} onPick={() => onPick(s.module)} anchors={anchors} />
      ))}
      {by.occ && <Jefe onPick={() => onPick("occ")} anchors={anchors} />}
      <Labels anchors={anchors} root={labelRoot} />
    </>
  );
}

export function preloadOficina() {
  ["man", "man_suit", "woman", "woman_a", "woman_casual"].forEach((h) => useGLTF.preload(`${ASSET}humans/${h}.glb`));
  useGLTF.preload(`${ASSET}models/occ_console.glb`, DRACO);
  ["occ_chair", "occ_plant", "occ_plant_tall"].forEach((f) => useGLTF.preload(`${ASSET}furniture/${f}.glb`, DRACO));
}
