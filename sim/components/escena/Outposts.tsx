"use client";
// Puestos de campo de /aeropuerto: los agentes que no trabajan en la sala del OCC están donde se hace su oficio
// (types.ts → OUTPOSTS): COMBUSTIBLE junto al camión cisterna en la plataforma oeste, CARGA en la rampa de carga,
// WEB al pie de la pantalla pública de avisos y TURISTA en el módulo de información de llegadas. Cada uno es una caseta
// de vidrio con el mismo puesto que el OCC (consola, monitores, silla y personaje; Occ.tsx → AgentDesk) y la misma
// etiqueta con globo. Rendimiento: sin modelos nuevos ni luces; cajas fusionadas por material, geometrías y
// materiales compartidos, nada se dibuja si el puesto está lejos o fuera de pantalla, y en calidad reducida el
// personaje no se anima cada cuadro.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { AgentDesk, isOutpost, type AgentBubble } from "./Occ";
import { V } from "./Ground";
import { textTexture } from "./models";
import { AGENTS, OUTPOSTS, type AgentModule } from "./types";

type Field = (typeof AGENTS)[number] & { where: keyof typeof OUTPOSTS };
const FIELD = AGENTS.filter((a) => isOutpost(a.where)) as Field[];
const NEAR_M = { high: 600, low: 320 }; // la etiqueta se ve si el puesto está en pantalla y a menos de esto
const DRAW_M = { high: 750, low: 500 }; // más lejos (o fuera de pantalla) el puesto no se dibuja: ni mallas ni personaje

// Geometrías y materiales compartidos por todos los puestos (se crean una vez, al primer uso en el navegador). Las
// cajas de un mismo material van fusionadas en una sola malla: cada caseta con su utilería cuesta 6 a 8 llamadas de
// dibujo además del puesto del agente.
type P3 = [number, number, number];
const boxes = (list: [P3, P3][]) => mergeGeometries(list.map(([p, s]) => new THREE.BoxGeometry(...s).translate(...p)), false);
const BW = 5.2, BD = 4.6, BH = 3.0, BZ = 0.3; // caseta: el centro va 0,3 m detrás del agente (consola y silla quedan dentro)
const BOARD = { w: 12, h: (12 * 448) / 1024, y0: 3.2 };
let SHARED: ReturnType<typeof makeShared> | null = null;
function makeShared() {
  const std = (color: string, roughness = 0.8, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const { w, h, y0 } = BOARD;
  return {
    box: new THREE.BoxGeometry(1, 1, 1),
    plane: new THREE.PlaneGeometry(1, 1),
    tank: new THREE.CylinderGeometry(1.25, 1.25, 6.4, 14).rotateX(Math.PI / 2).translate(0, 2.25, 1.0),
    boothFrame: boxes([[[0, 0.15, BZ], [BW + 0.4, 0.3, BD + 0.4]],
      ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz]) => [[sx * BW / 2, 0.3 + BH / 2, BZ + sz * BD / 2], [0.12, BH, 0.12]] as [P3, P3])]),
    boothGlass: new THREE.BoxGeometry(BW, BH, BD).translate(0, 0.3 + BH / 2, BZ),
    boothRoof: new THREE.BoxGeometry(BW + 0.5, 0.24, BD + 0.5).translate(0, 0.3 + BH + 0.12, BZ),
    tankerDark: boxes([[[0, 0.85, 0], [2.4, 0.5, 9]], ...[-3, 0.6, 3].map((z) => [[0, 0.45, z], [2.6, 0.9, 1]] as [P3, P3])]),
    tankerCab: new THREE.BoxGeometry(2.4, 2.2, 2.2).translate(0, 2.05, -3.4),
    tankerStripe: new THREE.BoxGeometry(2.56, 0.3, 6.0).translate(0, 2.25, 1.0),
    dollies: boxes([0, 2.9, 5.8].map((x) => [[x, 0.4, 0], [2.5, 0.3, 2.2]] as [P3, P3])),
    ulds: boxes([0, 2.9, 5.8].map((x) => [[x, 1.4, 0], [2.2, 1.6, 2.0]] as [P3, P3])),
    tug: new THREE.BoxGeometry(1.6, 1.1, 2.6).translate(-1.8, 0.55, -2.8),
    boardFrame: boxes([...[-w / 2 + 0.8, w / 2 - 0.8].map((x) => [[x, y0 / 2, -0.2], [0.35, y0, 0.35]] as [P3, P3]),
      [[0, y0 + h / 2, -0.2], [w + 0.4, h + 0.4, 0.3]]]),
    totem: boxes([[[0, 2.2, 0], [0.9, 4.4, 0.5]], [[-1.8, 0.25, 1.6], [2.4, 0.5, 0.7]]]),
    glass: new THREE.MeshStandardMaterial({ color: "#bfe3ff", transparent: true, opacity: 0.1, roughness: 0.05, metalness: 0.2, depthWrite: false, side: THREE.DoubleSide }),
    // cubierta translúcida como la del OCC: desde arriba se ve al agente en su puesto
    roof: new THREE.MeshStandardMaterial({ color: "#cfd6de", transparent: true, opacity: 0.25, depthWrite: false }),
    frame: std("#2f3742", 0.85), white: std("#e6e8eb", 0.6), steel: std("#b9bdc3", 0.45, 0.4), dark: std("#23272e", 0.9),
    uld: std("#c3c8cf", 0.5, 0.35),
  };
}
const shared = () => (SHARED ??= makeShared());

/** Rótulo de dos caras en una sola malla (el dorso girado, para que se lea bien desde atrás). */
function Sign({ text, color, w, h, y, z = 0 }: { text: string; color: string; w: number; h: number; y: number; z?: number }) {
  const { geo, mat } = useMemo(() => {
    const ph = Math.round((1024 * h) / w);
    const mat = new THREE.MeshBasicMaterial({
      map: textTexture(text, { w: 1024, h: ph, color: "#0b0f14", bg: color, font: `bold ${Math.round(ph * 0.6)}px system-ui, sans-serif` }),
      toneMapped: false,
    });
    const front = new THREE.PlaneGeometry(w, h).translate(0, 0, 0.03);
    const back = new THREE.PlaneGeometry(w, h).rotateY(Math.PI).translate(0, 0, -0.03);
    return { geo: mergeGeometries([front, back], false), mat };
  }, [text, color, w, h]);
  return <mesh geometry={geo} material={mat} position={[0, y, z]} />;
}

/** Caseta de vidrio de 5,2 × 4,6 m con el agente dentro mirando a −Z (hacia su trabajo). */
function Booth({ sign, color }: { sign: string; color: string }) {
  const M = shared();
  return (
    <>
      <mesh geometry={M.boothFrame} material={M.frame} />
      <mesh geometry={M.boothGlass} material={M.glass} />
      <mesh geometry={M.boothRoof} material={M.roof} />
      <Sign text={sign} color={color} w={Math.min(BW + 0.4, 0.55 * sign.length + 1)} h={0.8} y={0.3 + BH + 0.75} z={BZ} />
    </>
  );
}

/** Camión cisterna de plataforma (cabina, chasis, tanque y franja del color del agente). */
function Tanker({ color }: { color: string }) {
  const M = shared();
  const stripe = useMemo(() => new THREE.MeshBasicMaterial({ color, toneMapped: false }), [color]);
  return (
    <group position={[5.2, 0, -6.5]}>
      <mesh geometry={M.tankerDark} material={M.dark} />
      <mesh geometry={M.tankerCab} material={M.white} />
      <mesh geometry={M.tank} material={M.steel} />
      <mesh geometry={M.tankerStripe} material={stripe} />
    </group>
  );
}

/** Contenedores de bodega (ULD) en carretillas, con su tractor, listos para subir al avión. */
function Uld() {
  const M = shared();
  return (
    <group position={[5.4, 0, -7.5]}>
      <mesh geometry={M.dollies} material={M.dark} />
      <mesh geometry={M.ulds} material={M.uld} />
      <mesh geometry={M.tug} material={M.white} />
    </group>
  );
}

/** Pantalla pública de avisos: muestra el último aviso PUBLICADO en la web (evento web.notice_published o el beat del
 *  guion); nunca uno solo propuesto. Pintada en canvas, sin fuentes externas. */
function NoticeBoard({ color, text }: { color: string; text: string | null }) {
  const M = shared();
  const { canvas, tex, mat } = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024; canvas.height = 448;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return { canvas, tex, mat: new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }) };
  }, []);
  useEffect(() => {
    const x = canvas.getContext("2d")!;
    const W = canvas.width, H = canvas.height;
    x.fillStyle = "#0b1626"; x.fillRect(0, 0, W, H);
    x.fillStyle = color; x.fillRect(0, 0, W, 86);
    x.fillStyle = "#0b0f14"; x.textBaseline = "middle"; x.font = "bold 46px system-ui, sans-serif";
    x.fillText("AVISOS AL PASAJERO", 28, 46);
    x.textAlign = "right"; x.font = "26px system-ui, sans-serif"; x.fillText("Miami International", W - 28, 46); x.textAlign = "left";
    x.fillStyle = text ? "#ffffff" : "#8fa1b6"; x.font = `${text ? "bold " : ""}48px system-ui, sans-serif`;
    const words = (text ?? "No new notices. Check your flight status with your airline.").split(" ");
    let line = "", y = 150;
    for (const w of words) {
      if (x.measureText(`${line} ${w}`).width > W - 60 && line) { x.fillText(line, 30, y); line = w; y += 60; if (y > H - 80) break; }
      else line = line ? `${line} ${w}` : w;
    }
    if (y <= H - 80) x.fillText(line, 30, y);
    x.fillStyle = "#8fa1b6"; x.font = "22px system-ui, sans-serif";
    x.fillText("Miami Ready demo · notices approved in the crisis office", 30, H - 28);
    tex.needsUpdate = true;
  }, [text, color, canvas, tex]);
  const { w, h, y0 } = BOARD;
  return (
    <group position={[0, 0, -9]}>
      <mesh geometry={M.boardFrame} material={M.dark} />
      <mesh geometry={M.plane} material={mat} position={[0, y0 + h / 2, -0.04]} scale={[w, h, 1]} />
    </group>
  );
}

/** Tótem de información (la «i» del aeropuerto) y una banca, junto al módulo de llegadas. */
function InfoTotem({ color }: { color: string }) {
  const M = shared();
  return (
    <group position={[3.6, 0, -1.6]}>
      <mesh geometry={M.totem} material={M.dark} />
      <Sign text="i" color={color} w={0.8} h={0.8} y={3.9} z={0.26} />
    </group>
  );
}

function Outpost({ a, bubble, draw, low, board }: {
  a: Field; bubble?: AgentBubble; draw: boolean; low: boolean; board: string | null;
}) {
  const o = OUTPOSTS[a.where];
  const pos = useMemo(() => V(o.pos), [o]);
  const active = !!bubble && bubble.until > Date.now();
  return (
    <group position={pos} rotation-y={-(o.heading * Math.PI) / 180} visible={draw}>
      <Booth sign={o.sign} color={a.color} />
      {/* del lado público la caseta va sobre una acera, no sobre el césped */}
      {(a.where === "web" || a.where === "turista") && (
        <mesh geometry={shared().box} material={shared().uld} position={[1, 0.06, -3]} scale={[20, 0.12, 20]} />
      )}
      <group position={[0, 0.3, 0]}>
        {/* el personaje (esqueleto de ~70 huesos) solo existe mientras el puesto se dibuja: oculto, three.js igual
            recorrería sus huesos cada cuadro */}
        {draw && <AgentDesk a={a} active={active} low={low} still={low} />}
      </group>
      {a.where === "fuel" && <Tanker color={a.color} />}
      {a.where === "carga" && <Uld />}
      {a.where === "web" && <NoticeBoard color={a.color} text={board} />}
      {a.where === "turista" && <InfoTotem color={a.color} />}
    </group>
  );
}

const TAG_Y = 5.2; // sobre el rótulo de la caseta

/** Etiqueta DOM de un puesto de campo (mismas clases que las del OCC: agent-tag y agent-bubble). Va en la capa
 *  .apt-labels como las de los aviones, sin un <Html> de drei por puesto (cada uno es una raíz de React aparte). */
function tagNode(root: HTMLDivElement, color: string, label: string) {
  const wrap = document.createElement("div");
  wrap.className = "apt-ftag";
  wrap.style.display = "none";
  const tag = document.createElement("div");
  tag.className = "agent-tag";
  tag.style.setProperty("--c", color);
  const bubble = document.createElement("div");
  bubble.className = "agent-bubble";
  bubble.style.display = "none";
  const name = document.createElement("span");
  name.textContent = label;
  tag.append(bubble, name);
  wrap.append(tag);
  root.appendChild(wrap);
  return { wrap, tag, bubble, x: NaN, y: NaN };
}

export function Outposts({ bubbles, low, board, labelRoot }: {
  bubbles: Partial<Record<AgentModule, AgentBubble>>; low: boolean; board: string | null; labelRoot: HTMLDivElement | null;
}) {
  const [draw, setDraw] = useState<Record<string, boolean>>({});
  const pts = useMemo(() => FIELD.map((a) => [a.module, V(OUTPOSTS[a.where].pos)] as const), []);
  const tops = useMemo(() => FIELD.map((a) => V(OUTPOSTS[a.where].pos, TAG_Y)), []);
  const near = useRef<Record<string, boolean>>({});
  const tags = useRef<Record<string, ReturnType<typeof tagNode>>>({});
  const acc = useRef(0);
  const v = useMemo(() => new THREE.Vector3(), []);
  const { size } = useThree();

  useEffect(() => { // nodos DOM de las etiquetas (uno por puesto)
    if (!labelRoot) return;
    const made: Record<string, ReturnType<typeof tagNode>> = {};
    for (const a of FIELD) made[a.module] = tagNode(labelRoot, a.color, a.label);
    tags.current = made;
    return () => { Object.values(made).forEach((t) => t.wrap.remove()); tags.current = {}; };
  }, [labelRoot]);

  // globo y pulso: mismo criterio que el OCC (en calidad reducida, solo el del agente que habló último). Se revisa al
  // llegar un evento y cada 0,3 s (el globo caduca a los 7 s sin que cambie nada en React).
  const cur = useRef({ bubbles, low });
  cur.current = { bubbles, low };
  const paint = useCallback(() => {
    const { bubbles: bs, low: lo } = cur.current, now = Date.now();
    const live = (Object.entries(bs) as [AgentModule, AgentBubble | undefined][]).filter(([, b]) => b && b.until > now);
    const latest = live.sort((x, y) => y[1]!.until - x[1]!.until)[0]?.[0];
    for (const a of FIELD) {
      const t = tags.current[a.module];
      if (!t) continue;
      const b = bs[a.module];
      const active = !!b && b.until > now;
      const cls = `agent-tag${active ? " on" : ""}`;
      if (t.tag.className !== cls) t.tag.className = cls;
      const show = active && (!lo || a.module === latest);
      t.bubble.style.display = show ? "" : "none";
      if (show && t.bubble.textContent !== b!.text) t.bubble.textContent = b!.text;
    }
  }, []);
  useEffect(paint, [bubbles, low, labelRoot, paint]);

  useFrame((st, dt) => {
    // cada cuadro: solo mover las etiquetas visibles (proyección de un punto)
    FIELD.forEach((a, i) => {
      const t = tags.current[a.module];
      if (!t) return;
      if (!near.current[a.module]) { if (t.wrap.style.display !== "none") t.wrap.style.display = "none"; return; }
      v.copy(tops[i]).project(st.camera);
      const x = ((v.x + 1) / 2) * size.width, y = ((1 - v.y) / 2) * size.height;
      if (!(Math.abs(x - t.x) <= 0.5 && Math.abs(y - t.y) <= 0.5)) { // también la primera vez (t.x = NaN)
        t.x = x; t.y = y;
        t.wrap.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      }
      if (t.wrap.style.display === "none") t.wrap.style.display = "";
    });
    // cada 0,3 s: qué puestos se dibujan y cuáles muestran etiqueta (cerca y delante de la cámara)
    acc.current += dt;
    if (acc.current < 0.3) return;
    acc.current = 0;
    paint();
    const lim = low ? NEAR_M.low : NEAR_M.high, far = low ? DRAW_M.low : DRAW_M.high;
    let changed = false;
    const vis: Record<string, boolean> = {};
    for (const [m, p] of pts) {
      v.copy(p).project(st.camera);
      const d = st.camera.position.distanceTo(p), front = v.z < 1;
      near.current[m] = d < lim && front && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      vis[m] = d < far && front && Math.abs(v.x) < 1.3 && Math.abs(v.y) < 1.3; // margen: el camión o la pantalla asoman
      if (vis[m] !== !!draw[m]) changed = true;
    }
    if (changed) setDraw(vis);
  });
  return (
    <>
      {FIELD.map((a) => (
        <Outpost key={a.module} a={a} bubble={bubbles[a.module]} draw={!!draw[a.module]} low={low} board={board} />
      ))}
    </>
  );
}
