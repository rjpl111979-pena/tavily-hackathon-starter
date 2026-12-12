"use client";
// Cielo, sol y clima. El sol sigue la hora de demo; la tormenta del guion (15:00-16:30 en el MANIFEST) pone el cielo
// gris, niebla, lluvia alrededor de la cámara y algún relámpago. Todo se actualiza en useFrame (sin re-render).
import { useMemo, useRef, type MutableRefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Sky } from "@react-three/drei";
import * as THREE from "three";
import { sunAt } from "./sim";
import type { SimClock } from "./Fleet";

/** 0..1: cuánto "pesa" la tormenta a la hora t (rampa de 12 min a cada lado). */
export function stormLevel(t: number, storm: { a: number; b: number } | null) {
  if (!storm) return 0;
  const r = 12;
  if (t < storm.a - r || t > storm.b + r) return 0;
  if (t < storm.a) return (t - (storm.a - r)) / r;
  if (t > storm.b) return 1 - (t - storm.b) / r;
  return 1;
}

export function Weather({ sim, storm, low }: { sim: MutableRefObject<SimClock>; storm: { a: number; b: number } | null; low: boolean }) {
  const { scene } = useThree();
  const sun = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const sky = useRef<THREE.Mesh>(null);
  const rain = useRef<THREE.LineSegments>(null);
  const flash = useRef(0);
  const N = low ? 900 : 4500;
  const BOX = 220;
  const rainGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) {
      const x = (Math.random() - 0.5) * BOX, y = Math.random() * BOX * 0.6, z = (Math.random() - 0.5) * BOX;
      p.set([x, y, z, x + 0.4, y + 3.2, z], i * 6);
    }
    g.setAttribute("position", new THREE.BufferAttribute(p, 3));
    return g;
  }, [N]);
  const clear = useMemo(() => new THREE.Color("#a9c4dc"), []);
  const grey = useMemo(() => new THREE.Color("#5d656e"), []);
  const nightC = useMemo(() => new THREE.Color("#0b1220"), []);
  const fogC = useMemo(() => new THREE.Color(), []);
  const sunV = useMemo(() => new THREE.Vector3(), []);
  if (!scene.fog) scene.fog = new THREE.Fog("#a9c4dc", 3000, 14000);

  useFrame((st, dt) => {
    const t = sim.current.t;
    const k = stormLevel(t, storm);
    const s = sunAt(t);
    sunV.set(Math.sin(s.az) * Math.cos(s.elev), Math.sin(s.elev), -Math.cos(s.az) * Math.cos(s.elev));
    const day = s.daylight;
    // relámpagos: en tormenta, de vez en cuando
    if (k > 0.7 && Math.random() < dt * 0.25) flash.current = 1;
    flash.current = Math.max(0, flash.current - dt * 3.5);
    const fl = flash.current > 0.5 || (flash.current > 0.2 && flash.current < 0.35) ? 1 : 0;
    if (sun.current) {
      sun.current.position.copy(sunV).multiplyScalar(3000).add(st.camera.position);
      sun.current.intensity = (0.2 + 2.6 * day) * (1 - 0.75 * k);
    }
    if (hemi.current) hemi.current.intensity = (0.25 + 1.2 * day) * (1 - 0.35 * k) + fl * 2.5;
    if (sky.current) {
      sky.current.visible = k < 0.6;
      const u = (sky.current.material as THREE.ShaderMaterial).uniforms;
      u.sunPosition.value.copy(sunV);
      u.turbidity.value = 6 + 10 * k;
      u.rayleigh.value = 1.2 + 2 * k;
    }
    fogC.copy(clear).lerp(nightC, 1 - day).lerp(grey, k * (0.4 + 0.6 * day));
    if (fl) fogC.lerp(new THREE.Color("#c9d3e6"), 0.6);
    const fog = scene.fog as THREE.Fog;
    fog.color.copy(fogC);
    fog.near = THREE.MathUtils.lerp(3000, 160, k);
    fog.far = THREE.MathUtils.lerp(14000, 2400, k);
    scene.background = k >= 0.6 || day < 0.08 ? fogC : null;
    if (rain.current) {
      rain.current.visible = k > 0.05;
      if (rain.current.visible) {
        const c = st.camera.position;
        rain.current.position.set(c.x, Math.max(0, c.y - BOX * 0.35), c.z);
        const p = rainGeo.getAttribute("position") as THREE.BufferAttribute;
        const a = p.array as Float32Array;
        const fall = dt * 55;
        for (let i = 0; i < N; i++) {
          const o = i * 6;
          a[o + 1] -= fall; a[o + 4] -= fall;
          if (a[o + 1] < 0) { a[o + 1] += BOX * 0.6; a[o + 4] += BOX * 0.6; }
        }
        p.needsUpdate = true;
        (rain.current.material as THREE.LineBasicMaterial).opacity = 0.35 * k;
      }
    }
  });
  return (
    <>
      <Sky ref={sky as never} distance={45000} sunPosition={[0.3, 0.6, -0.4]} turbidity={6} rayleigh={1.2} mieCoefficient={0.004} mieDirectionalG={0.8} />
      <hemisphereLight ref={hemi} args={["#dfeaff", "#5a6b3f", 1]} />
      <directionalLight ref={sun} intensity={2} color="#fff4e0" />
      <ambientLight intensity={0.12} />
      <lineSegments ref={rain} geometry={rainGeo} frustumCulled={false} visible={false}>
        <lineBasicMaterial color="#c8d4e2" transparent opacity={0.3} depthWrite={false} />
      </lineSegments>
    </>
  );
}
