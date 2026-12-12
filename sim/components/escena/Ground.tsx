"use client";
// Suelo real de SAL desde OSM (airport_SAL.json): pista 07/25 con marcas, rodajes, plataformas, terminal extruido,
// hangares, mangas y torre. Todo se fusiona en pocas mallas (una por material) para que pinte rápido.
import { useMemo } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Airport, XY } from "./types";
import { textTexture } from "./models";

/** ENU (x este, y norte) → three (x, y arriba, z = -norte). */
export const V = (p: XY, h = 0) => new THREE.Vector3(p[0], h, -p[1]);

function shapeOf(poly: XY[]) {
  const pts = poly.slice(0, poly.length > 2 && poly[0][0] === poly[poly.length - 1][0] && poly[0][1] === poly[poly.length - 1][1] ? -1 : undefined);
  return new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
}
/** Polígono plano a la altura h (forma en XY → plano XZ). */
function flat(poly: XY[], h: number) {
  const g = new THREE.ShapeGeometry(shapeOf(poly));
  g.rotateX(-Math.PI / 2);
  g.translate(0, h, 0);
  return g;
}
function extrude(poly: XY[], h0: number, h1: number) {
  const g = new THREE.ExtrudeGeometry(shapeOf(poly), { depth: h1 - h0, bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  g.translate(0, h0, 0);
  return g;
}
/** Cinta a lo largo de una polilínea (rodajes, líneas pintadas). */
function ribbon(line: XY[], width: number, h: number) {
  const n = line.length;
  if (n < 2) return null;
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const nx = -dy * width / 2, ny = dx * width / 2;
    pos.push(line[i][0] + nx, h, -(line[i][1] + ny), line[i][0] - nx, h, -(line[i][1] - ny));
    if (i < n - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
/** Rectángulo plano centrado en c, con rumbo h (rad, geo), largo l y ancho w. */
function rect(c: XY, h: number, l: number, w: number, y: number) {
  const g = new THREE.PlaneGeometry(w, l);
  g.rotateX(-Math.PI / 2);
  g.rotateY(-h);
  g.translate(c[0], y, -c[1]);
  return g;
}
function box(c: XY, h: number, l: number, w: number, hgt: number, y: number) {
  const g = new THREE.BoxGeometry(w, hgt, l);
  g.rotateY(-h);
  g.translate(c[0], y + hgt / 2, -c[1]);
  return g;
}
const merge = (gs: (THREE.BufferGeometry | null)[]) => {
  const ok = gs.filter(Boolean).map((g) => (g!.index ? g!.toNonIndexed() : g!)) as THREE.BufferGeometry[];
  ok.forEach((g) => { for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal") g.deleteAttribute(k); });
  return ok.length ? mergeGeometries(ok, false) : null;
};

export const OCC_POS: XY = [-330, 235]; // MIA: west of the central apron, facing concourse D
export const OCC_HEADING = (95 * Math.PI) / 180; // mira a lo largo de la fila de puertas
export const TOWER_POS: XY = [-395, 275];

export function Ground({ ap, night }: { ap: Airport; night: number }) {
  const g = useMemo(() => {
    const rw = ap.runways.find((r) => r.main) ?? ap.runways[0];
    const le = rw.le ?? rw.line[0], he = rw.he ?? rw.line[1];
    const L = Math.hypot(he[0] - le[0], he[1] - le[1]);
    const u: XY = [(he[0] - le[0]) / L, (he[1] - le[1]) / L];
    const hdg = Math.atan2(u[0], u[1]);
    const W = rw.width_m;
    const at = (s: number, off = 0): XY => [le[0] + u[0] * s + u[1] * off, le[1] + u[1] * s - u[0] * off];

    // pista + marcas (blancas)
    const runway: THREE.BufferGeometry[] = [rect(at(L / 2), hdg, L + 60, W, 0.12)];
    for (const r of ap.runways.filter((r) => r !== rw)) runway.push(ribbon(r.line, r.width_m, 0.1)!);
    const marks: THREE.BufferGeometry[] = [];
    for (let s = 120; s < L - 120; s += 50) marks.push(rect(at(s + 15), hdg, 30, 0.9, 0.16)); // eje
    for (const off of [-W / 2 + 1, W / 2 - 1]) marks.push(rect(at(L / 2, off), hdg, L, 0.9, 0.16)); // bordes
    for (const [s0, dir] of [[6, 1], [L - 6, -1]] as const) {
      for (let i = 0; i < 6; i++) for (const sg of [1, -1]) // umbral (teclas de piano)
        marks.push(rect(at(s0 + dir * 30, sg * (3 + i * 3.6)), hdg, 30, 1.8, 0.16));
      for (const sg of [1, -1]) marks.push(rect(at(s0 + dir * 400, sg * 9), hdg, 45, 6, 0.16)); // punto de visada
      for (const d of [150, 300, 600]) for (const sg of [1, -1]) // zona de toma
        for (let k = 0; k < (d === 150 ? 3 : 2); k++) marks.push(rect(at(s0 + dir * d, sg * (4.5 + k * 3)), hdg, 22, 1.8, 0.16));
    }
    // rodajes y su eje amarillo
    const taxi = ap.taxiways.map((t) => ribbon(t.line, Math.min(t.width_m || 23, 23), 0.08));
    const taxiLine = ap.taxiways.map((t) => ribbon(t.line, 0.5, 0.11));
    // guías de las posiciones (amarillo) hasta la nariz
    for (const gt of ap.gates) {
      const st = ap.taxi?.stands?.[gt.ref]?.tail as unknown as XY | undefined;
      if (st) taxiLine.push(ribbon([st, gt.stop], 0.45, 0.11));
    }
    const aprons = ap.aprons.map((a) => flat(a.poly, 0.05));
    // terminal: base de hormigón, muro cortina de vidrio y cubierta
    const term = ap.terminals.flatMap((t) => [extrude(t.poly, 0, 5)]);
    const glass = ap.terminals.map((t) => extrude(t.poly, 5, 12.5));
    const roofs = [...ap.terminals.map((t) => extrude(t.poly, 12.5, 14)), ...ap.hangars.map((h) => extrude(h.poly, (h.height_m ?? 20) - 1.5, h.height_m ?? 20))];
    const hangar = ap.hangars.map((h) => extrude(h.poly, 0, (h.height_m ?? 20) - 1.5));
    // mangas: tubo sobre pilares, por tramo de la línea de OSM
    const bridges: THREE.BufferGeometry[] = [], piers: THREE.BufferGeometry[] = [];
    for (const jb of ap.jet_bridges) {
      for (let i = 0; i < jb.line.length - 1; i++) {
        const a = jb.line[i], b = jb.line[i + 1];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l < 0.5) continue;
        const c: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        bridges.push(box(c, Math.atan2(b[0] - a[0], b[1] - a[1]), l, 3.3, 3.1, 3.4));
        piers.push(box(b, 0, 0.8, 0.8, 3.4, 0));
      }
    }
    // torre de control (genérica; posición de escena, no real) y OCC: su podio lo pinta <Occ/>
    const tower = [new THREE.CylinderGeometry(3.2, 4.2, 42, 12).translate(TOWER_POS[0], 21, -TOWER_POS[1]),
      new THREE.CylinderGeometry(7.5, 6, 1.2, 8).translate(TOWER_POS[0], 42.6, -TOWER_POS[1]),
      new THREE.CylinderGeometry(6.2, 7.5, 1.2, 8).translate(TOWER_POS[0], 49.6, -TOWER_POS[1]),
      new THREE.ConeGeometry(2, 4, 8).translate(TOWER_POS[0], 52, -TOWER_POS[1])];
    const towerGlass = new THREE.CylinderGeometry(7.2, 6.4, 5.8, 8).translate(TOWER_POS[0], 46.1, -TOWER_POS[1]);
    // luces de borde de pista (se encienden de noche y con tormenta)
    const lights: THREE.BufferGeometry[] = [];
    for (let s = 0; s <= L; s += 60) for (const off of [-W / 2 - 1.5, W / 2 + 1.5]) {
      const p = at(s, off);
      lights.push(new THREE.BoxGeometry(0.9, 0.6, 0.9).translate(p[0], 0.3, -p[1]));
    }
    // manga de viento
    const sock = ap.windsocks.flatMap((w) => [new THREE.CylinderGeometry(0.15, 0.15, 7, 6).translate(w.pos[0], 3.5, -w.pos[1]),
      new THREE.ConeGeometry(0.7, 3.5, 8).rotateZ(Math.PI / 2).translate(w.pos[0] + 1.8, 6.6, -w.pos[1])]);
    const cx = (ap.bbox_m[0] + ap.bbox_m[2]) / 2, cy = (ap.bbox_m[1] + ap.bbox_m[3]) / 2;
    const designators = [
      { text: "07", pos: at(80), rot: hdg },
      { text: "25", pos: at(L - 80), rot: hdg + Math.PI },
    ];
    return {
      runway: merge(runway), marks: merge(marks), taxi: merge(taxi), taxiLine: merge(taxiLine), aprons: merge(aprons),
      term: merge(term), glass: merge(glass), roofs: merge(roofs), hangar: merge(hangar), bridges: merge(bridges),
      piers: merge(piers), tower: merge(tower), towerGlass, lights: merge(lights), sock: merge(sock),
      grass: [cx, cy] as XY, designators,
    };
  }, [ap]);
  const tex = useMemo(() => g.designators.map((d) => textTexture(d.text, { w: 256, h: 192 })), [g]);
  const mro = ap.hangars.filter((h) => h.mro);
  const mroC: XY | null = mro.length ? [mro.reduce((s, h) => s + (h.center?.[0] ?? 0), 0) / mro.length,
    mro.reduce((s, h) => s + (h.center?.[1] ?? 0), 0) / mro.length] : null;
  const mroTex = useMemo(() => textTexture("HANGAR MRO", { w: 512, h: 96, color: "#1d2a3d" }), []);

  return (
    <group>
      <mesh position={[g.grass[0], -0.05, -g.grass[1]]} rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[16000, 12000]} />
        <meshLambertMaterial color="#62743f" />
      </mesh>
      {g.aprons && <mesh geometry={g.aprons}><meshLambertMaterial color="#a3a6aa" polygonOffset polygonOffsetFactor={-1} /></mesh>}
      {g.taxi && <mesh geometry={g.taxi}><meshLambertMaterial color="#4a4d52" polygonOffset polygonOffsetFactor={-2} /></mesh>}
      {g.runway && <mesh geometry={g.runway}><meshLambertMaterial color="#2c2e33" polygonOffset polygonOffsetFactor={-3} /></mesh>}
      {g.taxiLine && <mesh geometry={g.taxiLine}><meshBasicMaterial color="#e8b923" polygonOffset polygonOffsetFactor={-4} /></mesh>}
      {g.marks && <mesh geometry={g.marks}><meshBasicMaterial color="#eef0f2" polygonOffset polygonOffsetFactor={-5} /></mesh>}
      {g.designators.map((d, i) => (
        <mesh key={d.text} position={[d.pos[0], 0.17, -d.pos[1]]} rotation={[-Math.PI / 2, 0, -d.rot]}>
          <planeGeometry args={[30, 22]} />
          <meshBasicMaterial map={tex[i]} transparent polygonOffset polygonOffsetFactor={-6} />
        </mesh>
      ))}
      {g.term && <mesh geometry={g.term}><meshStandardMaterial color="#c9ccd1" roughness={0.9} /></mesh>}
      {g.glass && <mesh geometry={g.glass}><meshStandardMaterial color="#5d7d9c" roughness={0.15} metalness={0.6} emissive="#ffd9a0" emissiveIntensity={0.25 * night} /></mesh>}
      {g.roofs && <mesh geometry={g.roofs}><meshStandardMaterial color="#dfe2e6" roughness={0.8} /></mesh>}
      {g.hangar && <mesh geometry={g.hangar}><meshStandardMaterial color="#e6e8eb" roughness={0.85} /></mesh>}
      {g.bridges && <mesh geometry={g.bridges}><meshStandardMaterial color="#c3c8cf" roughness={0.6} metalness={0.2} /></mesh>}
      {g.piers && <mesh geometry={g.piers}><meshStandardMaterial color="#6d737b" /></mesh>}
      {g.tower && <mesh geometry={g.tower}><meshStandardMaterial color="#d4d7db" roughness={0.8} /></mesh>}
      <mesh geometry={g.towerGlass}><meshStandardMaterial color="#2c4a66" roughness={0.1} metalness={0.7} emissive="#9fd3ff" emissiveIntensity={0.4 * night} /></mesh>
      {g.lights && <mesh geometry={g.lights}><meshStandardMaterial color="#fff6d0" emissive="#ffe9a8" emissiveIntensity={0.2 + 2.5 * night} /></mesh>}
      {g.sock && <mesh geometry={g.sock}><meshStandardMaterial color="#ff7a1a" /></mesh>}
      {mroC && (
        <mesh position={[mroC[0], 34, -mroC[1]]}>
          <planeGeometry args={[60, 11]} />
          <meshBasicMaterial map={mroTex} transparent side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  );
}
