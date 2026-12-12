"use client";
// Todos los aviones del día en 3 mallas instanciadas (una por familia: fuselaje estrecho, ancho, turbohélice),
// más aros de estado, sombras difusas y tractores de push-back también instanciados. Las etiquetas son <div>
// proyectados a mano en una capa encima del canvas (más barato que un <Html> por avión).
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { MutableRefObject } from "react";
import { blobTexture, proceduralAircraft, type ModelSet } from "./models";
import { FLAGSHIP_NAME, FLAGSHIP_TAG, flagshipId, liveryMaterial } from "./Flagship";
import { flightAt, flightStatus, stateAt, STATUS_COLOR, type Kind, type Plan, runwayFor } from "./sim";

export type SimClock = { t: number; speed: number; playing: boolean; positions: Map<string, THREE.Vector3> };
type Rwy = ReturnType<typeof runwayFor>;
const KINDS: Kind[] = ["narrow", "wide", "turboprop"];
const STATUS_TXT: Record<string, string> = { ok: "a tiempo", delayed: "retrasado", cancelled: "cancelado" };

export function Fleet({ plans, rwy, sim, models, selected, highlights, onSelect, labelRoot, low }: {
  plans: Plan[]; rwy: Rwy; sim: MutableRefObject<SimClock>; models: ModelSet; selected: string | null;
  highlights: { planId: string; color: string }[]; onSelect: (id: string) => void;
  labelRoot: HTMLDivElement | null; low: boolean;
}) {
  const geos = useMemo(() => {
    const out = {} as Record<Kind, THREE.BufferGeometry>;
    for (const k of KINDS) out[k] = models[k]?.geometry ?? proceduralAircraft(k);
    return out;
  }, [models]);
  const procMat = useMemo(() => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.15 }), []);
  // avión insignia (librea de surf): una malla propia, fuera de las instanciadas, con el material de su familia + librea
  const flagId = useMemo(() => flagshipId(plans), [plans]);
  const flagKind = plans.find((p) => p.id === flagId)?.dims.kind ?? "narrow";
  const flagMat = useMemo(() => liveryMaterial(models[flagKind]?.material ?? procMat, geos[flagKind], low),
    [models, flagKind, procMat, geos, low]);
  const flagMesh = useRef<THREE.Mesh>(null);
  const flagHover = useRef(false);
  const byKind = useMemo(() => {
    const m: Record<Kind, number> = { narrow: 0, wide: 0, turboprop: 0 };
    plans.forEach((p) => m[p.dims.kind]++);
    return m;
  }, [plans]);
  const meshes = useRef<Partial<Record<Kind, THREE.InstancedMesh | null>>>({});
  const ids = useRef<Record<Kind, string[]>>({ narrow: [], wide: [], turboprop: [] });
  const rings = useRef<THREE.InstancedMesh>(null);
  const blobs = useRef<THREE.InstancedMesh>(null);
  const tugs = useRef<THREE.InstancedMesh>(null);
  const hl = useRef<THREE.InstancedMesh>(null);
  const blobTex = useMemo(() => blobTexture(), []);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const color = useMemo(() => new THREE.Color(), []);
  const v = useMemo(() => new THREE.Vector3(), []);
  const labels = useRef(new Map<string, { el: HTMLDivElement; key: string }>());

  // capa de etiquetas: un <div> por avión, se crean una vez y se mueven en useFrame
  useEffect(() => {
    if (!labelRoot) return;
    const map = labels.current;
    for (const p of plans) {
      const el = document.createElement("div");
      el.className = "ac-label";
      el.style.display = "none";
      el.addEventListener("click", (e) => { e.stopPropagation(); onSelect(p.id); });
      labelRoot.appendChild(el);
      map.set(p.id, { el, key: "" });
    }
    return () => { map.forEach(({ el }) => el.remove()); map.clear(); };
  }, [plans, labelRoot, onSelect]);

  useFrame((state) => {
    const t = sim.current.t;
    const cam = state.camera;
    const { width, height } = state.size;
    const n: Record<Kind, number> = { narrow: 0, wide: 0, turboprop: 0 };
    let nr = 0, nt = 0, nh = 0, seenFlag = false;
    const hlMap = new Map(highlights.map((h) => [h.planId, h.color]));
    const pulse = 1 + 0.18 * Math.sin(state.clock.elapsedTime * 5);
    for (const p of plans) {
      const st = stateAt(p, t, rwy);
      const lab = labels.current.get(p.id);
      if (!st) {
        sim.current.positions.delete(p.id);
        if (lab) lab.el.style.display = "none";
        continue;
      }
      const k = p.dims.kind;
      const mesh = meshes.current[k];
      const L = p.dims.len;
      dummy.position.set(st.x, st.alt, -st.y);
      dummy.rotation.set(st.pitch, -st.h, 0, "YXZ");
      dummy.scale.setScalar(L);
      dummy.updateMatrix();
      if (p.id === flagId) {
        if (flagMesh.current) { flagMesh.current.matrix.copy(dummy.matrix); flagMesh.current.matrixWorldNeedsUpdate = true; flagMesh.current.visible = true; seenFlag = true; }
      } else {
        if (mesh) { mesh.setMatrixAt(n[k], dummy.matrix); ids.current[k][n[k]] = p.id; }
        n[k]++;
      }
      const pos = sim.current.positions.get(p.id) ?? new THREE.Vector3();
      pos.set(st.x, st.alt, -st.y);
      sim.current.positions.set(p.id, pos);
      const f = flightAt(p, t);
      const status = p.filler ? "ok" : flightStatus(f);
      if (st.alt < 40) {
        // aro de estado en el suelo (no en la librea) y sombra difusa
        dummy.position.set(st.x, 0.25, -st.y);
        dummy.rotation.set(-Math.PI / 2, 0, 0, "XYZ");
        dummy.scale.setScalar(p.dims.span * 0.62);
        dummy.updateMatrix();
        if (rings.current && !p.filler) {
          rings.current.setMatrixAt(nr, dummy.matrix);
          rings.current.setColorAt(nr, color.set(p.id === selected ? "#ffffff" : STATUS_COLOR[status]));
          nr++;
        }
        if (blobs.current) {
          dummy.position.set(st.x, 0.2, -st.y);
          dummy.rotation.set(-Math.PI / 2, -st.h, 0, "YXZ"); // plano tumbado y girado al rumbo
          dummy.scale.set(p.dims.span * 0.9, L * 1.05, 1);
          dummy.updateMatrix();
          blobs.current.setMatrixAt(nt, dummy.matrix);
          nt++;
        }
      }
      const hc = hlMap.get(p.id);
      if (hc && hl.current && nh < 8) {
        dummy.position.set(st.x, st.alt + 0.4, -st.y);
        dummy.rotation.set(-Math.PI / 2, 0, 0, "XYZ");
        dummy.scale.setScalar(p.dims.span * 0.85 * pulse);
        dummy.updateMatrix();
        hl.current.setMatrixAt(nh, dummy.matrix);
        hl.current.setColorAt(nh, color.set(hc));
        nh++;
      }
      // etiqueta
      if (lab) {
        v.set(st.x, st.alt + p.dims.len * 0.38, -st.y);
        const dist = v.distanceTo(cam.position);
        const moving = st.phase !== "parked";
        const isFlag = p.id === flagId, flagOn = isFlag && (flagHover.current || p.id === selected);
        const show = p.id === selected || !!hc || flagOn || (dist < (low ? 900 : 2600) && (moving || dist < (low ? 450 : 1500)));
        v.project(cam);
        if (!show || v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) {
          lab.el.style.display = "none";
        } else {
          const key = `${p.filler ? p.filler.registration : f?.flight_no ?? "?"}|${status}|${p.standRef}|${p.id === selected}|${!!hc}|${st.phase}|${flagOn}`;
          if (key !== lab.key) {
            lab.key = key;
            lab.el.className = `ac-label st-${status}${p.id === selected ? " sel" : ""}${hc ? " hl" : ""}${isFlag ? " flagship" : ""}`;
            lab.el.textContent = "";
            const b = document.createElement("b");
            b.textContent = p.filler ? p.filler.registration : f?.flight_no ?? "";
            const s = document.createElement("span");
            s.textContent = p.filler ? p.type : st.phase === "parked" ? (/^\d+$/.test(p.standRef) ? `P${p.standRef}` : p.standRef) : PHASE_TXT[st.phase] ?? "";
            lab.el.append(b, s);
            if (flagOn) { // al pasar el mouse (o al tocarlo en el celular, que lo selecciona)
              const em = document.createElement("em");
              em.textContent = FLAGSHIP_TAG;
              lab.el.append(em);
            }
            lab.el.title = p.filler ? `${p.filler.registration} · ${p.type} · estacionado (relleno)` :
              `${f?.flight_no} ${f?.origin}→${f?.dest} · ${STATUS_TXT[status]}${isFlag ? ` · ${FLAGSHIP_TAG} «${FLAGSHIP_NAME}»` : ""}`;
          }
          lab.el.style.display = "";
          lab.el.style.transform = `translate(${((v.x + 1) / 2) * width}px, ${((1 - v.y) / 2) * height}px) translate(-50%, -100%)`;
          lab.el.style.zIndex = String(10000 - Math.round(dist));
        }
      }
    }
    if (tugs.current) {
      // contamos de nuevo para no mezclar índices con las sombras
      let i = 0;
      for (const p of plans) {
        const st = stateAt(p, t, rwy);
        if (st?.phase !== "pushback" || i >= 12) continue;
        const fx = Math.sin(st.h), fy = Math.cos(st.h);
        dummy.position.set(st.x + fx * (p.dims.len / 2 + 2.5), 0, -(st.y + fy * (p.dims.len / 2 + 2.5)));
        dummy.rotation.set(0, -st.h, 0, "XYZ");
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        tugs.current.setMatrixAt(i++, dummy.matrix);
      }
      tugs.current.count = i;
      tugs.current.instanceMatrix.needsUpdate = true;
    }
    if (flagMesh.current && !seenFlag) flagMesh.current.visible = false;
    for (const k of KINDS) {
      const m = meshes.current[k];
      if (!m) continue;
      m.count = n[k];
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
    for (const [m, c] of [[rings.current, nr], [blobs.current, nt], [hl.current, nh]] as const) {
      if (!m) continue;
      m.count = c;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  });

  const total = plans.length || 1;
  return (
    <group>
      {KINDS.map((k) => byKind[k] > 0 && (
        <instancedMesh key={k + (models[k]?.source ?? "p")} ref={(m) => { meshes.current[k] = m; }}
          args={[geos[k], models[k]?.material ?? procMat, byKind[k]]} frustumCulled={false}
          onClick={(e) => { e.stopPropagation(); if (e.instanceId !== undefined) onSelect(ids.current[k][e.instanceId]); }}
          onPointerOver={() => { document.body.style.cursor = "pointer"; }}
          onPointerOut={() => { document.body.style.cursor = ""; }} />
      ))}
      {flagId && (
        <mesh ref={flagMesh} geometry={geos[flagKind]} material={flagMat} matrixAutoUpdate={false} visible={false}
          onClick={(e) => { e.stopPropagation(); onSelect(flagId); }}
          onPointerOver={(e) => { e.stopPropagation(); flagHover.current = true; document.body.style.cursor = "pointer"; }}
          onPointerOut={() => { flagHover.current = false; document.body.style.cursor = ""; }} />
      )}
      <instancedMesh ref={rings} args={[undefined, undefined, total]} frustumCulled={false}>
        <ringGeometry args={[0.92, 1, 48]} />
        <meshBasicMaterial toneMapped={false} transparent opacity={0.9} depthWrite={false} />
      </instancedMesh>
      <instancedMesh ref={blobs} args={[undefined, undefined, total]} frustumCulled={false} renderOrder={1}>
        <planeGeometry args={[1, 1]} />
        <meshBasicMaterial map={blobTex} transparent depthWrite={false} />
      </instancedMesh>
      <instancedMesh ref={hl} args={[undefined, undefined, 8]} frustumCulled={false}>
        <ringGeometry args={[0.8, 1, 48]} />
        <meshBasicMaterial toneMapped={false} transparent opacity={0.75} depthWrite={false} side={THREE.DoubleSide} />
      </instancedMesh>
      <instancedMesh ref={tugs} args={[undefined, undefined, 12]} frustumCulled={false}>
        <boxGeometry args={[2.6, 1.6, 6]} />
        <meshStandardMaterial color="#f2c230" roughness={0.6} />
      </instancedMesh>
    </group>
  );
}
const PHASE_TXT: Record<string, string> = {
  approach: "approach", rollout: "landing", taxi_in: "taxi in", pushback: "push-back", taxi_out: "taxi out",
  lineup: "line-up", takeoff: "takeoff", climb: "climb",
};
