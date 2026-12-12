"use client";
// Sala del OCC por dentro: trece puestos (uno por módulo) mirando al videowall y el Jefe de OCC al fondo. Cada agente
// refleja el estado real de su módulo (GET /oficina/state): monitores encendidos si acaba de publicar un evento y, si
// tiene una propuesta esperando a una persona, se levanta y camina a la mesa del Jefe hasta que alguien decide.
// Personajes, consola, silla y plantas son los mismos de /aeropuerto (components/escena/Occ.tsx).
import { Suspense, useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { ContactShadows, Environment, Lightformer, MeshReflectorMaterial, OrbitControls, useGLTF, useTexture } from "@react-three/drei";
import { Bloom, EffectComposer, SMAA } from "@react-three/postprocessing";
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

// ---------- painted textures (canvas, no files): soft floor glow and the approval line marking ----------
let glowTex: THREE.CanvasTexture | null = null;
function floorGlow() {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.45, "rgba(255,255,255,.45)"); g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}
function approvalLineTexture() {
  const c = document.createElement("canvas");
  c.width = 4096; c.height = 296;
  const x = c.getContext("2d")!;
  x.clearRect(0, 0, c.width, c.height);
  x.fillStyle = "rgba(255,176,0,.035)"; x.fillRect(0, 0, c.width, c.height);
  // hazard ticks along both edges
  x.fillStyle = "rgba(255,176,0,.4)";
  for (let i = 0; i < c.width; i += 64) { x.fillRect(i, 0, 30, 14); x.fillRect(i + 32, c.height - 14, 30, 14); }
  x.font = "700 64px ui-monospace, SFMono-Regular, Menlo, monospace";
  x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = "rgba(255,190,40,.3)";
  // readable from both sides: the outer two face the room, the middle one faces the chief's desk
  for (let k = 0; k < 3; k++) {
    x.save();
    x.translate(c.width * (k + 0.5) / 3, c.height / 2);
    if (k === 1) x.rotate(Math.PI);
    x.fillText("◆  AWAITING DECISION  ◆", 0, 0);
    x.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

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
  const under = useMemo(() => new THREE.MeshBasicMaterial({ map: floorGlow(), color: seat.color, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, toneMapped: false }), [seat.color]);
  const base = useMemo(() => new THREE.Color(seat.color), [seat.color]);
  const amber = useMemo(() => new THREE.Color("#ffb000"), []);
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    // floor light under the desk: the agent's colour, brighter and pulsing while it works, amber while it waits on you
    under.color.copy(status === "aprobacion" ? amber : base);
    under.opacity = status === "trabajando" ? 0.55 + 0.25 * Math.sin(t * 4) : status === "aprobacion" ? 0.45 + 0.2 * Math.sin(t * 3) : selected ? 0.5 : 0.22;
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
        <mesh position={[0, 0.025, -0.45]} rotation-x={-Math.PI / 2} material={under}><planeGeometry args={[3.4, 2.6]} /></mesh>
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

/** Jarvis as an AI core instead of a person: "MorphageSpace" by tamminen (CC BY 4.0,
 *  https://sketchfab.com/3d-models/morphagespace-a52fb0b6ba574988a3a223346138625e), simplified to 438 KB with
 *  gltf-transform (weld + simplify 15 % + Draco; normals rebuilt here, flat-shaded like the original).
 *  A glass sphere with glowing blue shapes that morph and turn inside; it hovers over the chief's desk. */
const ORB_R = 1.1;
function JarvisOrb({ position, anchors }: { position: [number, number, number]; anchors: Anchors }) {
  const gltf = useGLTF(`${ASSET}models/jarvis_orb.glb`, DRACO);
  const g = useRef<THREE.Group>(null);
  const { scene, mixer } = useMemo(() => {
    const scene = gltf.scene.clone(true);
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry = m.geometry.clone();
      m.geometry.computeVertexNormals();
      const mt = (m.material as THREE.MeshStandardMaterial).clone();
      mt.flatShading = true;
      if (mt.transparent) { mt.depthWrite = false; } // glass shell
      else { mt.toneMapped = false; } // glowing shapes: let bloom pick them up
      mt.needsUpdate = true;
      m.material = mt;
      m.frustumCulled = false;
    });
    const box = new THREE.Box3().setFromObject(scene);
    const r = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2;
    scene.scale.setScalar(ORB_R / Math.max(0.01, r));
    const mixer = new THREE.AnimationMixer(scene);
    gltf.animations.forEach((c) => mixer.clipAction(c).play());
    return { scene, mixer };
  }, [gltf]);
  useFrame((st, dt) => {
    const t = st.clock.elapsedTime;
    mixer.update(Math.min(dt, 0.1));
    if (g.current) { g.current.position.y = position[1] + Math.sin(t * 1.2) * 0.06; g.current.rotation.y += dt * 0.15; }
    const y = (g.current?.position.y ?? position[1]) + ORB_R + 0.35;
    const a = anchors.get("occ");
    if (a) a.set(position[0], y, position[2]); else anchors.set("occ", new THREE.Vector3(position[0], y, position[2]));
  });
  return (
    <group ref={g} position={position}>
      <primitive object={scene} />
      <pointLight color="#3d6bff" intensity={6} distance={6} decay={1.6} />
    </group>
  );
}

/** Same idea from plain geometry: shown while the model loads, or if it cannot load. */
function JarvisOrbFallback({ position, anchors }: { position: [number, number, number]; anchors: Anchors }) {
  const g = useRef<THREE.Group>(null);
  const parts = useRef<THREE.Object3D[]>([]);
  const R = ORB_R;
  const glow = useMemo(() => new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 0.45, 1.6), toneMapped: false }), []);
  const edge = useMemo(() => new THREE.LineBasicMaterial({ color: new THREE.Color(0.35, 0.6, 1.8), toneMapped: false, transparent: true, opacity: 0.9 }), []);
  const facets = useMemo(() => new THREE.MeshStandardMaterial({ color: "#05112a", emissive: new THREE.Color(0.06, 0.1, 1), emissiveIntensity: 1.6,
    roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.55, side: THREE.DoubleSide, flatShading: true }), []);
  const ico = useMemo(() => new THREE.IcosahedronGeometry(R * 0.55, 1), []);
  const icoEdges = useMemo(() => new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(R * 0.62, 1)), []);
  const ribbons = useMemo(() => [0, 1, 2, 3].map((i) => new THREE.TorusGeometry(R * (0.6 + i * 0.07), 0.012, 8, 96)), []);
  useFrame((st, dt) => {
    const t = st.clock.elapsedTime;
    if (g.current) g.current.position.y = position[1] + Math.sin(t * 1.2) * 0.06; // slow hover
    parts.current.forEach((o, i) => {
      if (!o) return;
      const k = (i % 2 ? -1 : 1) * (0.35 + i * 0.12);
      o.rotation.x += dt * k * 0.7;
      o.rotation.y += dt * k;
    });
    glow.color.setRGB(0.25, 0.45, 1.4 + 0.4 * Math.sin(t * 2));
    const y = (g.current?.position.y ?? position[1]) + R + 0.35;
    const a = anchors.get("occ");
    if (a) a.set(position[0], y, position[2]); else anchors.set("occ", new THREE.Vector3(position[0], y, position[2]));
  });
  const keep = (i: number) => (o: THREE.Object3D | null) => { if (o) parts.current[i] = o; };
  return (
    <group ref={g} position={position}>
      {/* glass shell */}
      <mesh>
        <sphereGeometry args={[R, 64, 48]} />
        <meshPhysicalMaterial color="#0b1730" transmission={0.96} thickness={0.4} roughness={0.02} ior={1.45} clearcoat={1} clearcoatRoughness={0.02}
          transparent opacity={0.35} side={THREE.DoubleSide} />
      </mesh>
      {/* glowing core */}
      <mesh><sphereGeometry args={[R * 0.12, 24, 16]} /><primitive object={glow} attach="material" /></mesh>
      <mesh ref={keep(0)} geometry={ico} material={facets} />
      <lineSegments ref={keep(1)} geometry={icoEdges} material={edge} />
      {ribbons.map((geo, i) => (
        <mesh key={i} ref={keep(i + 2)} geometry={geo} material={glow} rotation={[i * 0.8, i * 1.3, 0]} />
      ))}
      <pointLight color="#3d6bff" intensity={6} distance={6} decay={1.6} />
    </group>
  );
}

function Jefe({ onPick, anchors }: { onPick: () => void; anchors: Anchors }) {
  const [x, z] = JEFE_POS;
  const H = 0.3; // old podium height: kept so the orb stays exactly where it was
  return (
    <>
      <group position={[x, 0, z]}>
        {/* no desk and no podium: Jarvis is the orb. Invisible click area where the podium was. */}
        <mesh position={[0, 1.2, -0.3]} onClick={(e) => { e.stopPropagation(); onPick(); }}>
          <boxGeometry args={[2.4, 2.4, 2.4]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
        {/* US flag next to the chief's desk */}
        <FlagPole height={2.6} flagW={1.05} position={[3.3, 0, 0.7]} rotY={-0.45} />
      </group>
      <Safe fallback={<JarvisOrbFallback position={[x, H + 2.0, z - 0.2]} anchors={anchors} />}>
        <Suspense fallback={<JarvisOrbFallback position={[x, H + 2.0, z - 0.2]} anchors={anchors} />}>
          <JarvisOrb position={[x, H + 2.0, z - 0.2]} anchors={anchors} />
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
const SANS = "system-ui, -apple-system, 'Segoe UI', sans-serif";
function rrect(x: CanvasRenderingContext2D, X: number, Y: number, w: number, h: number, r: number) {
  x.beginPath();
  if (typeof x.roundRect === "function") x.roundRect(X, Y, w, h, r); else x.rect(X, Y, w, h);
}
/** Wrap text into at most `max` lines that fit `width`; the last line ends in «…» if text was cut. */
function wrap(x: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const out: string[] = [];
  let line = "";
  for (let i = 0; i < words.length; i++) {
    const tryLine = line ? `${line} ${words[i]}` : words[i];
    if (x.measureText(tryLine).width <= width || !line) { line = tryLine; continue; }
    out.push(line); line = words[i];
    if (out.length === max) { line = ""; break; }
  }
  if (line && out.length < max) out.push(line);
  const cut = out.join(" ").length < words.join(" ").length;
  if (cut && out.length) {
    let last = out[out.length - 1];
    while (last && x.measureText(`${last}…`).width > width) last = last.slice(0, -1);
    out[out.length - 1] = `${last.replace(/[\s,;:·—-]+$/, "")}…`;
  }
  return out;
}
function drawWall(c: HTMLCanvasElement, agents: OfiAgent[]) {
  const x = c.getContext("2d")!;
  const W = c.width, H = c.height, HEAD = 78, PAD = 14, GAP = 12;
  const order = [...agents.filter((a) => a.module !== "occ"), ...agents.filter((a) => a.module === "occ")];
  const pending = agents.find((a) => a.module === "occ")?.pending ?? agents.reduce((n, a) => n + a.pending, 0);
  const working = agents.filter((a) => a.status === "trabajando").length;
  const level = pending > 0 ? { t: "ACTION NEEDED", bg: "#ffb000", fg: "#111" } : working > 0 ? { t: "ACTIVE", bg: "#4ea1ff", fg: "#061018" } : { t: "STEADY", bg: "#3ddc84", fg: "#04130a" };

  x.fillStyle = "#03060a"; x.fillRect(0, 0, W, H);
  // header band
  x.fillStyle = "#0a1018"; x.fillRect(0, 0, W, HEAD);
  x.fillStyle = "#1c2633"; x.fillRect(0, HEAD - 2, W, 2);
  x.textBaseline = "middle";
  x.fillStyle = "#f1d99c"; x.font = `700 30px ${MONO}`; x.fillText("MIAMI READY", PAD + 10, HEAD / 2);
  const brandW = x.measureText("MIAMI READY").width;
  x.fillStyle = "#8b97a6"; x.font = `500 26px ${MONO}`; x.fillText("·  CRISIS OPERATIONS  ·  MIAMI-DADE / MIA", PAD + 30 + brandW, HEAD / 2);
  x.font = `700 26px ${MONO}`;
  const lw = x.measureText(level.t).width + 64;
  const stats = `${pending} ${pending === 1 ? "DECISION" : "DECISIONS"} WAITING   ${working} WORKING   ${agents.length} AGENTS`;
  x.font = `500 24px ${MONO}`;
  const sw = x.measureText(stats).width;
  x.fillStyle = "#c4ccda"; x.fillText(stats, W - PAD - 10 - sw, HEAD / 2);
  const lx = W - PAD - 34 - sw - lw;
  rrect(x, lx, 16, lw, HEAD - 32, 10); x.fillStyle = level.bg; x.fill();
  x.fillStyle = level.fg; x.beginPath(); x.arc(lx + 24, HEAD / 2, 7, 0, Math.PI * 2); x.fill();
  x.font = `700 26px ${MONO}`; x.fillText(level.t, lx + 42, HEAD / 2 + 1);

  // tiles: two rows
  const cols = Math.ceil(order.length / 2);
  const tw = (W - PAD * 2 - GAP * (cols - 1)) / cols;
  const th = (H - HEAD - PAD * 2 - GAP) / 2;
  order.forEach((a, i) => {
    const color = a.module === "occ" ? JEFE_COLOR : SEATS.find((s) => s.module === a.module)?.color ?? "#9aa7b5";
    const hot = a.status === "aprobacion", on = a.status === "trabajando";
    const X = PAD + (i % cols) * (tw + GAP), Y = HEAD + PAD + Math.floor(i / cols) * (th + GAP);
    rrect(x, X, Y, tw, th, 12); x.fillStyle = hot ? "#1c1404" : on ? "#0c1724" : "#0a1119"; x.fill();
    x.lineWidth = 2; x.strokeStyle = hot ? "#ffb000" : on ? color : "#1c2633"; x.stroke();
    x.save(); rrect(x, X, Y, tw, th, 12); x.clip(); x.fillStyle = color; x.fillRect(X, Y, tw, 6); x.restore();
    // name
    x.fillStyle = color; x.font = `700 24px ${MONO}`; x.textBaseline = "alphabetic";
    const name = wrap(x, a.label, tw - 32, 1)[0] ?? a.label;
    x.fillText(name, X + 16, Y + 42);
    // status
    const st = hot ? `NEEDS YOUR OK · ${a.pending}` : on ? "WORKING" : "WATCHING";
    const sc = hot ? "#ffb000" : on ? "#e6edf3" : "#6b7888";
    x.fillStyle = hot ? "#ffb000" : on ? color : "#33404f";
    x.beginPath(); x.arc(X + 24, Y + 72, 7, 0, Math.PI * 2); x.fill();
    x.fillStyle = sc; x.font = `600 21px ${MONO}`; x.fillText(st, X + 40, Y + 79);
    // latest event (or what it watches)
    x.fillStyle = a.events[0] ? "#c4ccda" : "#7f8c99"; x.font = `400 20px ${SANS}`;
    const lines = wrap(x, a.events[0]?.text ?? a.watches, tw - 32, Math.max(1, Math.floor((th - 104) / 25)));
    lines.forEach((l, k) => x.fillText(l, X + 16, Y + 112 + k * 25));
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

/** Polished dark floor that mirrors the videowall, the screens and the alert lights (desktop only: it renders the room twice). */
function Floor() {
  return (
    <mesh position={[0, 0.012, ROOM.z0 + ROOM.d / 2]} rotation-x={-Math.PI / 2}>
      <planeGeometry args={[ROOM.w - 0.3, ROOM.d - 0.3]} />
      <MeshReflectorMaterial resolution={512} blur={[240, 60]} mixBlur={0.8} mixStrength={7} mixContrast={1.15} depthScale={0.5}
        minDepthThreshold={0.3} maxDepthThreshold={1.4} mirror={0.35} color="#161b22" roughness={0.6} metalness={0.55} />
    </mesh>
  );
}

function Room({ fx }: { fx: boolean }) {
  const { w, d, h, z0 } = ROOM;
  const zc = z0 + d / 2;
  const approvalTex = useMemo(() => approvalLineTexture(), []);
  const glass = useMemo(() => new THREE.MeshStandardMaterial({ color: "#bfe3ff", transparent: true, opacity: 0.08, roughness: 0.05, metalness: 0.2, depthWrite: false, side: THREE.DoubleSide }), []);
  const posts: [number, number][] = [];
  for (let z = z0; z <= z0 + d + 0.01; z += 3.5) { posts.push([-w / 2, z]); posts.push([w / 2, z]); }
  return (
    <group>
      <mesh position={[0, -0.2, zc]}><boxGeometry args={[w + 1, 0.4, d + 1]} /><meshStandardMaterial color="#2a313b" /></mesh>
      <mesh position={[0, 0.005, zc]} rotation-x={-Math.PI / 2}><planeGeometry args={[w, d]} /><meshStandardMaterial color="#4a525d" roughness={0.9} /></mesh>
      {fx ? <Floor /> : <Safe><Suspense fallback={null}><Carpet /></Suspense></Safe>}
      {/* muro del videowall */}
      <mesh position={[0, h / 2, z0 - 0.1]}><boxGeometry args={[w, h, 0.2]} /><meshStandardMaterial color="#1b222c" roughness={0.9} /></mesh>
      {/* laterales de vidrio con montantes */}
      {[-w / 2, w / 2].map((x) => <mesh key={x} position={[x, h / 2, zc]} material={glass}><boxGeometry args={[0.06, h, d]} /></mesh>)}
      {posts.map(([x, z], i) => <mesh key={i} position={[x, h / 2, z]}><boxGeometry args={[0.12, h, 0.12]} /><meshStandardMaterial color="#2a3340" /></mesh>)}
      {/* mesa de pie frente al Jefe: aquí esperan los agentes con algo por aprobar */}
      <mesh position={[0, 0.02, 5.4]} rotation-x={-Math.PI / 2}><planeGeometry args={[23.6, 1.7]} /><meshBasicMaterial map={approvalTex} transparent depthWrite={false} toneMapped={false} /></mesh>
      {[4.53, 6.27].map((z) => (
        <mesh key={z} position={[0, 0.024, z]} rotation-x={-Math.PI / 2}><planeGeometry args={[23.6, 0.05]} /><meshBasicMaterial color="#ffb000" toneMapped={false} /></mesh>
      ))}
      <Safe>
        <Suspense fallback={null}>
          {([[-13, z0 + 1, 1.9, "occ_plant_tall"], [13, z0 + 1, 1.9, "occ_plant_tall"], [-13, z0 + d - 1, 1.2, "occ_plant"], [13, z0 + d - 1, 1.2, "occ_plant"]] as [number, number, number, string][])
            .map(([x, z, ph, f], i) => <Furniture key={i} file={f} h={ph} pos={[x, 0, z]} rot={i * 1.3} />)}
        </Suspense>
      </Safe>
    </group>
  );
}

// ---------- alert lighting: beacons on the videowall and an LED strip that turn amber while a decision waits ----------
function AlertLights({ alert }: { alert: boolean }) {
  const { w, h, z0 } = ROOM;
  const strip = useMemo(() => new THREE.MeshBasicMaterial({ color: "#2b6cb0", toneMapped: false }), []);
  const lamp = useMemo(() => new THREE.MeshBasicMaterial({ color: "#3a4452", toneMapped: false }), []);
  const wash = useRef<THREE.PointLight>(null);
  const beams = useRef<THREE.Group[]>([]);
  const amber = useMemo(() => new THREE.Color("#ffb000"), []);
  const calm = useMemo(() => new THREE.Color("#2b6cb0"), []);
  useFrame((st, dt) => {
    const t = st.clock.elapsedTime;
    const pulse = alert ? 0.55 + 0.45 * Math.max(0, Math.sin(t * 3.2)) : 0.35;
    strip.color.copy(alert ? amber : calm).multiplyScalar(pulse);
    lamp.color.copy(alert ? amber : calm).multiplyScalar(alert ? 0.6 + 0.4 * Math.sin(t * 6.4) : 0.25);
    if (wash.current) wash.current.intensity = alert ? 10 + 8 * Math.max(0, Math.sin(t * 3.2)) : 0;
    beams.current.forEach((b, i) => { if (b) { b.visible = alert; b.rotation.y += dt * (i ? -3 : 3); } });
  });
  return (
    <group>
      {/* LED strip along the base and top of the videowall wall */}
      {[0.06, h - 0.08].map((y) => (
        <mesh key={y} position={[0, y, z0 + 0.02]} material={strip}><boxGeometry args={[w - 0.4, 0.06, 0.04]} /></mesh>
      ))}
      {/* two beacons at the wall corners; their beams only turn while a decision waits */}
      {[-w / 2 + 1.2, w / 2 - 1.2].map((x, i) => (
        <group key={x} position={[x, h - 0.45, z0 + 0.3]}>
          <mesh position={[0, -0.12, 0]}><cylinderGeometry args={[0.16, 0.2, 0.08, 20]} /><meshStandardMaterial color="#1b222c" /></mesh>
          <mesh material={lamp}><cylinderGeometry args={[0.13, 0.13, 0.22, 20]} /></mesh>
          <group ref={(g) => { if (g) beams.current[i] = g; }} visible={false}>
            <mesh position={[0.9, 0, 0]} rotation-z={Math.PI / 2}>
              <coneGeometry args={[0.35, 1.8, 20, 1, true]} />
              <meshBasicMaterial color="#ffc94d" transparent opacity={0.09} depthWrite={false} side={THREE.DoubleSide} toneMapped={false} blending={THREE.AdditiveBlending} />
            </mesh>
          </group>
        </group>
      ))}
      <pointLight ref={wash} position={[0, h - 0.6, z0 + 2]} color="#ffb000" intensity={0} distance={18} decay={1.6} />
    </group>
  );
}

// ---------- cámara: vistas fijas y enfoque al agente elegido; después el usuario orbita libre ----------
type Ctl = { target: THREE.Vector3; update: () => void };
const VIEWS: Record<View, { pos: [number, number, number]; target: [number, number, number] }> = {
  sala: { pos: [0, 15.2, 22.6], target: [0, 0.4, 1.6] }, // thirteen stations (-11 to 13 m); CameraRig fits the width to the canvas
  muro: { pos: [0, 3.4, 6.4], target: [0, 2.5, ROOM.z0] },
  jefe: { pos: [0, 5.8, -3.2], target: [0, 1.3, 8] },
};
/** Half the room width (stations from -11 to 13 m, tags and walls around them) that the full-room view must keep on screen. */
const FIT_HALF_W: Partial<Record<View, number>> = { sala: 15.5, muro: 8.7 }; // sala: stations reach x = 13 m (VOZ) // muro: the 16 m videowall plus its frame
function CameraRig({ view, focus, nonce, narrow }: { view: View; focus: [number, number] | null; nonce: number; narrow: boolean }) {
  const { camera, size } = useThree();
  const ctl = useRef<Ctl>(null);
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  useEffect(() => {
    const v = VIEWS[view];
    let k = narrow && !focus ? 1.6 : 1; // pantalla angosta: más lejos para que quepan los doce puestos
    const fit = FIT_HALF_W[view];
    if (fit && !focus) {
      // full room: fit the room's width to the canvas, whatever its shape (wide desktop, small window, phone)
      const aspect = size.width / Math.max(1, size.height);
      const tanH = Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov / 2)) * aspect;
      const base = Math.hypot(v.pos[0] - v.target[0], v.pos[1] - v.target[1], v.pos[2] - v.target[2]);
      k = THREE.MathUtils.clamp(fit / tanH / base, 0.6, 2.4);
    }
    goal.current = focus
      ? { pos: new THREE.Vector3(focus[0] + (narrow ? 0 : 0.6), 3.6, focus[1] + 6.4), target: new THREE.Vector3(focus[0] - (narrow ? 0 : 1.5), narrow ? 0.2 : 1.1, focus[1] - 0.4) }
      : { pos: new THREE.Vector3(v.pos[0] * k, v.pos[1] * k, v.target[2] + (v.pos[2] - v.target[2]) * k), target: new THREE.Vector3(...v.target) };
  }, [view, focus?.[0], focus?.[1], nonce, narrow, size.width, size.height]); // eslint-disable-line react-hooks/exhaustive-deps -- por coordenadas: el sondeo no debe mover la cámara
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

/** Desktop polish: studio reflections (built in the scene, nothing downloaded) and a soft bloom on screens, LEDs and beacons. */
function Studio() {
  return (
    <>
      <Environment resolution={256} frames={1} environmentIntensity={0.55}>
        <Lightformer form="rect" intensity={2.2} color="#cfe0ff" position={[0, 4.2, -8]} scale={[16, 4, 1]} />
        <Lightformer form="rect" intensity={1.4} color="#ffe9c8" position={[0, 6, 2]} rotation-x={Math.PI / 2} scale={[24, 3, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#9fb6d8" position={[-14, 2.5, 2]} rotation-y={Math.PI / 2} scale={[18, 3, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#9fb6d8" position={[14, 2.5, 2]} rotation-y={-Math.PI / 2} scale={[18, 3, 1]} />
      </Environment>
      <EffectComposer multisampling={0}>
        <SMAA />
        <Bloom mipmapBlur luminanceThreshold={0.62} luminanceSmoothing={0.18} intensity={0.75} radius={0.7} />
      </EffectComposer>
    </>
  );
}

export function OficinaScene({ alert = false, agents, selected, onPick, view, nonce, narrow, anchors, labelRoot }: {
  alert?: boolean; agents: OfiAgent[]; selected: string | null; onPick: (m: string) => void; view: View; nonce: number; narrow: boolean;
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
      <ambientLight intensity={0.9} />
      <hemisphereLight args={["#dbe7ff", "#2a3340", 0.8]} />
      <directionalLight position={[8, 16, 10]} intensity={1.3} />
      {[-9, -3, 3, 9].map((x) => <pointLight key={x} position={[x, 3.8, 1]} intensity={22} distance={16} decay={1.5} color="#ffe9c8" />)}
      <CameraRig view={view} focus={focus} nonce={nonce} narrow={narrow} />
      <Room fx={!narrow} />
      <VideoWall agents={agents} />
      <AlertLights alert={alert} />
      {/* soft contact shadows ground the desks and people on the floor */}
      <ContactShadows position={[0, 0.03, ROOM.z0 + ROOM.d / 2]} scale={[ROOM.w, ROOM.d]} resolution={1024} far={2.2} blur={2.4} opacity={0.55} color="#000000" />
      {SEATS.map((s) => by[s.module] && (
        <Station key={s.module} seat={s} agent={by[s.module]} selected={selected === s.module} onPick={() => onPick(s.module)} anchors={anchors} />
      ))}
      {by.occ && <Jefe onPick={() => onPick("occ")} anchors={anchors} />}
      <Labels anchors={anchors} root={labelRoot} />
      {!narrow && <Studio />}
    </>
  );
}

export function preloadOficina() {
  ["man", "man_suit", "woman", "woman_a", "woman_casual"].forEach((h) => useGLTF.preload(`${ASSET}humans/${h}.glb`));
  useGLTF.preload(`${ASSET}models/occ_console.glb`, DRACO);
  useGLTF.preload(`${ASSET}models/jarvis_orb.glb`, DRACO);
  ["occ_chair", "occ_plant", "occ_plant_tall"].forEach((f) => useGLTF.preload(`${ASSET}furniture/${f}.glb`, DRACO));
}
