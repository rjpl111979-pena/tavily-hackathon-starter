// Geometrías de la escena: aviones procedurales (sin marca, siempre disponibles) y carga perezosa de los .glb de
// public/escena/models/ (sizes.json). Convención de los .glb: +Y arriba, morro hacia -Z, base en y = 0.
// Todas las geometrías de avión quedan con LONGITUD 1 (se escalan por instancia con la longitud real del tipo).
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Kind } from "./sim";

const C = {
  body: new THREE.Color("#f3f5f8"), belly: new THREE.Color("#d9dde3"), wing: new THREE.Color("#c4c9d1"),
  engine: new THREE.Color("#aeb4bd"), dark: new THREE.Color("#30353d"), fin: new THREE.Color("#1d2a3d"),
  stripe: new THREE.Color("#ffb000"), glass: new THREE.Color("#141a22"), prop: new THREE.Color("#2a2d33"),
};

function paint(g: THREE.BufferGeometry, c: THREE.Color) {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.deleteAttribute("uv");
  const n = ng.getAttribute("position").count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  ng.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return ng;
}

/** Ala en planta: raíz en x0, punta en x0+half (signo = lado), borde de ataque en zLE (morro hacia -Z). */
function wing(x0: number, half: number, zLE: number, c0: number, c1: number, sweep: number, th: number, y: number, side: 1 | -1, dihedral = 0.06) {
  const s = new THREE.Shape();
  s.moveTo(side * x0, zLE);
  s.lineTo(side * (x0 + half), zLE + sweep);
  s.lineTo(side * (x0 + half), zLE + sweep + c1);
  s.lineTo(side * x0, zLE + c0);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: th, bevelEnabled: false });
  g.rotateX(Math.PI / 2); // forma (x, z) → planta; el espesor hacia abajo
  g.translate(0, y + th, 0);
  // diedro: subir la punta
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + Math.abs(p.getX(i)) * dihedral);
  return g;
}

function fin(zRoot: number, root: number, tip: number, h: number, sweep: number, th: number, y: number) {
  const s = new THREE.Shape(); // (u = z, v = altura)
  s.moveTo(zRoot, 0);
  s.lineTo(zRoot + sweep, h);
  s.lineTo(zRoot + sweep + tip, h);
  s.lineTo(zRoot + root, 0);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: th, bevelEnabled: false });
  g.rotateY(-Math.PI / 2); // u → z, espesor → x
  g.translate(th / 2, y, 0);
  return g;
}

function cyl(r1: number, r2: number, len: number, seg = 14) {
  const g = new THREE.CylinderGeometry(r1, r2, len, seg, 1, false);
  g.rotateX(-Math.PI / 2); // eje a lo largo de Z; r1 (radio superior) queda en -Z, adelante
  return g;
}

type Spec = {
  len: number; r: number; yAxis: number; span: number; wingZ: number; c0: number; c1: number; sweep: number;
  wingY: number; engines: number[]; engR: number; engLen: number; tailSpan: number; finH: number; prop?: boolean;
};
const SPECS: Record<Kind, Spec> = {
  narrow: { len: 37.6, r: 1.98, yAxis: 3.3, span: 35.8, wingZ: -3.5, c0: 7.0, c1: 1.6, sweep: 7.2, wingY: 2.0,
    engines: [5.75], engR: 1.05, engLen: 4.2, tailSpan: 12.4, finH: 6.3 },
  wide: { len: 58.8, r: 2.82, yAxis: 4.6, span: 60.3, wingZ: -6.5, c0: 10.5, c1: 2.4, sweep: 13.0, wingY: 2.9,
    engines: [9.4], engR: 1.6, engLen: 6.0, tailSpan: 19.4, finH: 9.3 },
  turboprop: { len: 27.2, r: 1.4, yAxis: 2.0, span: 27.1, wingZ: -2.2, c0: 2.6, c1: 1.4, sweep: 0.4, wingY: 3.15,
    engines: [4.1], engR: 0.6, engLen: 3.6, tailSpan: 7.3, finH: 5.0, prop: true },
};

/** Avión procedural genérico (fuselaje, alas en flecha, motores, cola en librea neutra SKY.AI) con longitud 1. */
export function proceduralAircraft(kind: Kind): THREE.BufferGeometry {
  const s = SPECS[kind];
  const parts: THREE.BufferGeometry[] = [];
  const L = s.len, r = s.r, y = s.yAxis;
  const noseL = r * 2.2, tailL = r * 4.2, bodyL = L - noseL - tailL;
  const z0 = -L / 2; // morro
  const body = cyl(r, r, bodyL, 18); body.translate(0, y, z0 + noseL + bodyL / 2); parts.push(paint(body, C.body));
  const belly = cyl(r * 0.985, r * 0.985, bodyL * 0.98, 18); belly.scale(1, 0.98, 1);
  belly.translate(0, y - 0.06 * r, z0 + noseL + bodyL / 2); parts.push(paint(belly, C.belly));
  const nose = new THREE.SphereGeometry(r, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  nose.rotateX(-Math.PI / 2); nose.scale(1, 1, noseL / r); nose.translate(0, y, z0 + noseL); parts.push(paint(nose, C.body));
  const cockpit = new THREE.BoxGeometry(r * 1.3, r * 0.32, noseL * 0.35);
  cockpit.translate(0, y + r * 0.55, z0 + noseL * 0.62); parts.push(paint(cockpit, C.glass));
  const tail = cyl(r, r * 0.25, tailL, 18); tail.translate(0, y + r * 0.35, z0 + noseL + bodyL + tailL / 2);
  // levantar el cono de cola (barrido hacia arriba)
  const tp = tail.getAttribute("position");
  for (let i = 0; i < tp.count; i++) {
    const k = (tp.getZ(i) - (z0 + noseL + bodyL)) / tailL;
    tp.setY(i, tp.getY(i) - r * 0.35 * (1 - k));
  }
  parts.push(paint(tail, C.body));
  // alas y estabilizadores
  const half = s.span / 2 - r * 0.8;
  for (const side of [1, -1] as const) {
    parts.push(paint(wing(r * 0.8, half, s.wingZ, s.c0, s.c1, s.sweep, kind === "wide" ? 0.6 : 0.4,
      s.prop ? y + r * 0.85 : s.wingY, side, s.prop ? 0.0 : 0.06), C.wing));
    const tz = z0 + L - tailL * 0.95;
    parts.push(paint(wing(r * 0.3, s.tailSpan / 2 - r * 0.3, s.prop ? tz + tailL * 0.55 : tz, tailL * 0.45, tailL * 0.18,
      tailL * 0.32, 0.25, s.prop ? y + r + s.finH - 0.4 : y + r * 0.2, side, 0.02), C.wing));
  }
  const f = fin(z0 + L - tailL * 1.05, tailL * 0.8, tailL * 0.32, s.finH, tailL * 0.55, 0.35, y + r * 0.6);
  parts.push(paint(f, C.fin));
  const stripe = new THREE.BoxGeometry(0.4, s.finH * 0.08, tailL * 0.5);
  stripe.translate(0, y + r * 0.6 + s.finH * 0.45, z0 + L - tailL * 0.45); parts.push(paint(stripe, C.stripe));
  // motores
  for (const ex of s.engines) {
    for (const side of [1, -1]) {
      const zE = s.wingZ + (ex / half) * s.sweep - (s.prop ? 1.2 : s.engLen * 0.55);
      const yE = s.prop ? y + r * 0.6 : s.wingY - s.engR * 0.8;
      const e = cyl(s.engR, s.engR * 0.8, s.engLen); e.translate(side * ex, yE, zE + s.engLen / 2); parts.push(paint(e, C.engine));
      const intake = new THREE.CircleGeometry(s.engR * 0.85, 14); intake.rotateY(Math.PI);
      intake.translate(side * ex, yE, zE - 0.01); parts.push(paint(intake, C.dark));
      if (s.prop) {
        const blade = new THREE.BoxGeometry(0.25, 3.9, 0.08); blade.translate(side * ex, yE, zE - 0.15); parts.push(paint(blade, C.prop));
        const b2 = new THREE.BoxGeometry(3.9, 0.25, 0.08); b2.translate(side * ex, yE, zE - 0.15); parts.push(paint(b2, C.prop));
      }
    }
  }
  // tren de aterrizaje
  const gearH = y - r;
  for (const [gx, gz] of [[0, z0 + noseL * 1.3], [r * 0.9, s.wingZ + s.c0 * 0.8], [-r * 0.9, s.wingZ + s.c0 * 0.8]]) {
    const leg = new THREE.CylinderGeometry(0.12, 0.12, gearH, 6); leg.translate(gx, gearH / 2, gz); parts.push(paint(leg, C.dark));
    const wheel = new THREE.CylinderGeometry(0.5, 0.5, 0.5, 10); wheel.rotateZ(Math.PI / 2);
    wheel.translate(gx, 0.5, gz); parts.push(paint(wheel, C.dark));
  }
  const g = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return normalizeUnit(g);
}

/** Escala a longitud 1 en Z, centro en x/z = 0 y base en y = 0. */
export function normalizeUnit(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const len = b.max.z - b.min.z || 1;
  g.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
  g.scale(1 / len, 1 / len, 1 / len);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

// ---------- .glb opcionales (otro agente los genera: pitch/escenario/gen_models.py) ----------
export type ModelSet = Partial<Record<Kind, { geometry: THREE.BufferGeometry; material: THREE.Material; source: string }>>;
const FILES: Record<Kind, string[]> = { narrow: ["narrowbody"], wide: ["widebody"], turboprop: ["turboprop"] };
type SizeEntry = { file: string; length_m: number; width_m: number; height_m: number; tint?: number[];
  target?: { length_m: number; width_m: number; height_m: number }; scene?: boolean };

/** Carga los .glb que existan y pasen un control de proporciones (un modelo con alas rotas o escala
 *  disparatada no entra: se queda el procedural). Nunca lanza: lo que falla se ignora. */
export async function loadModelSet(base = "/escena/models/"): Promise<{ set: ModelSet; notes: string[] }> {
  const notes: string[] = [];
  let sizes: Record<string, SizeEntry> = {};
  try {
    const r = await fetch(`${base}sizes.json`, { cache: "no-cache" });
    if (!r.ok) return { set: {}, notes: ["sin sizes.json: aviones procedurales"] };
    sizes = await r.json();
  } catch {
    return { set: {}, notes: ["sin sizes.json: aviones procedurales"] };
  }
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const { DRACOLoader } = await import("three/examples/jsm/loaders/DRACOLoader.js");
  const draco = new DRACOLoader().setDecoderPath("/escena/draco/");
  const loader = new GLTFLoader().setDRACOLoader(draco);
  const set: ModelSet = {};
  for (const kind of Object.keys(FILES) as Kind[]) {
    const name = FILES[kind].find((n) => sizes[n]);
    if (!name) continue;
    const e = sizes[name];
    if (e.scene === false) { notes.push(`${name}: marcado scene=false`); continue; }
    const t = e.target;
    if (t && (Math.abs(e.width_m / e.length_m - t.width_m / t.length_m) > 0.35 * (t.width_m / t.length_m)
      || e.height_m > t.height_m * 1.5)) {
      notes.push(`${name}: proporciones fuera de rango (${e.width_m}×${e.length_m} m), uso el procedural`);
      continue;
    }
    try {
      const ver = `${(e as { faces?: number }).faces ?? ""}-${(e as { mb?: number }).mb ?? ""}`; // el .glb puede regenerarse
      const gltf = await loader.loadAsync(`${base}${e.file}?v=${ver}`);
      gltf.scene.updateMatrixWorld(true);
      const geos: THREE.BufferGeometry[] = [];
      let material: THREE.Material | null = null;
      gltf.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
        for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(k)) g.deleteAttribute(k);
        geos.push(g);
        material ??= (Array.isArray(m.material) ? m.material[0] : m.material).clone();
      });
      if (!geos.length || !material) continue;
      const geometry = normalizeUnit(geos.length === 1 ? geos[0] : mergeGeometries(geos, false)!);
      const mat = material as THREE.MeshStandardMaterial;
      if (e.tint && mat.color) mat.color.multiply(new THREE.Color(e.tint[0], e.tint[1], e.tint[2]));
      set[kind] = { geometry, material: mat, source: `${e.file} (IA, sintético)` };
    } catch (err) {
      notes.push(`${name}: no cargó (${String(err).slice(0, 60)})`);
    }
  }
  draco.dispose();
  return { set, notes };
}

/** Textura de sombra difusa (mancha bajo cada avión: sombras baratas sin shadow map). */
export function blobTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, "rgba(0,0,0,0.55)");
  g.addColorStop(0.6, "rgba(0,0,0,0.25)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Texto pintado en un canvas (designadores de pista, rótulos): sin fuentes externas, funciona sin internet. */
export function textTexture(text: string, opts: { w?: number; h?: number; color?: string; bg?: string; font?: string } = {}) {
  const c = document.createElement("canvas");
  c.width = opts.w ?? 256;
  c.height = opts.h ?? 128;
  const x = c.getContext("2d")!;
  if (opts.bg) { x.fillStyle = opts.bg; x.fillRect(0, 0, c.width, c.height); }
  x.fillStyle = opts.color ?? "#fff";
  x.font = opts.font ?? `bold ${Math.floor(c.height * 0.8)}px system-ui, sans-serif`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillText(text, c.width / 2, c.height / 2 + c.height * 0.04);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
