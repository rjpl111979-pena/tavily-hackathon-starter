"use client";
// US flags for the MIA scene and the crisis office. The cloth is a subdivided plane waving in the vertex shader.
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";

export const SV_BLUE = "#3c3b6e";

let TEX: THREE.CanvasTexture | null = null;
/** United States flag painted on a canvas (13 stripes, blue canton with a simplified star field). */
export function svFlagTexture() {
  if (TEX) return TEX;
  const c = document.createElement("canvas");
  c.width = 380; c.height = 200;
  const x = c.getContext("2d")!;
  const sh = 200 / 13;
  for (let i = 0; i < 13; i++) { x.fillStyle = i % 2 ? "#ffffff" : "#b22234"; x.fillRect(0, i * sh, 380, sh + 0.5); }
  x.fillStyle = "#3c3b6e"; x.fillRect(0, 0, 152, sh * 7);
  x.fillStyle = "#ffffff";
  for (let r = 0; r < 9; r++) for (let k = 0; k < (r % 2 ? 5 : 6); k++) {
    x.beginPath(); x.arc(12.6 + k * 25.3 + (r % 2 ? 12.6 : 0), 10 + r * 9.6, 3.2, 0, Math.PI * 2); x.fill();
  }
  TEX = new THREE.CanvasTexture(c);
  TEX.colorSpace = THREE.SRGBColorSpace;
  TEX.anisotropy = 4;
  return TEX;
}

/** Reloj compartido por todas las banderas (una sola uniforme; cada lienzo 3D la pone al día). */
const WAVE = { uTime: { value: 0 } };

let MAT: THREE.MeshStandardMaterial | null = null;
/** Material de tela: desplaza en Z según uv.x (0 en el asta, 1 en el borde libre) y ajusta la normal para que la luz
 *  marque los pliegues. */
function flagMaterial() {
  if (MAT) return MAT;
  const m = new THREE.MeshStandardMaterial({ map: svFlagTexture(), side: THREE.DoubleSide, roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = WAVE.uTime;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nfloat svPh(vec2 q){ return q.x * 7.0 - uTime * 3.2 + q.y * 1.3; }")
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
        float svA = 0.09 * uv.x;
        float svD = 0.09 * sin(svPh(uv)) + svA * 7.0 * cos(svPh(uv));
        objectNormal = normalize(vec3(-svD * 0.35, 0.0, 1.0));`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        transformed.z += svA * sin(svPh(uv)) * 1.6;
        transformed.y -= uv.x * uv.x * 0.04;`);
  };
  m.customProgramCacheKey = () => "sv-flag-wave";
  MAT = m;
  return m;
}

function useWaveClock() {
  useFrame((st) => { WAVE.uTime.value = st.clock.elapsedTime; });
}

const GEO: Partial<Record<"hi" | "lo", THREE.PlaneGeometry>> = {};
/** Tela de ancho 1 colgada desde su esquina superior izquierda (el asta) hacia +X; se escala por bandera, así la
 *  ondulación es proporcional al tamaño (igual de viva en un asta de 12 m que en una de escritorio). */
function clothGeo(low: boolean) {
  const k = low ? "lo" : "hi";
  if (!GEO[k]) {
    const g = new THREE.PlaneGeometry(1, 0.564, low ? 8 : 18, low ? 2 : 4);
    g.translate(0.5, -0.282, 0);
    GEO[k] = g;
  }
  return GEO[k]!;
}

/** Tela de la bandera, `w` metros de ancho, desde el punto `position` (arriba, junto al asta). */
export function FlagCloth({ w, low = false, position = [0, 0, 0] as [number, number, number] }: {
  w: number; low?: boolean; position?: [number, number, number];
}) {
  useWaveClock();
  return <mesh geometry={clothGeo(low)} material={flagMaterial()} position={position} scale={w} />;
}

/** Asta con remate dorado y la bandera arriba. `height` en metros desde el suelo del grupo. */
export function FlagPole({ height, flagW, low = false, position, rotY = 0, base = true }: {
  height: number; flagW: number; low?: boolean; position: [number, number, number]; rotY?: number; base?: boolean;
}) {
  const r = Math.max(0.025, height * 0.009);
  return (
    <group position={position} rotation-y={rotY}>
      <mesh position={[0, height / 2, 0]}>
        <cylinderGeometry args={[r * 0.8, r, height, low ? 6 : 10]} />
        <meshStandardMaterial color="#c8ccd2" roughness={0.35} metalness={0.7} />
      </mesh>
      <mesh position={[0, height + r * 1.6, 0]}>
        <sphereGeometry args={[r * 2.2, low ? 6 : 10, low ? 4 : 8]} />
        <meshStandardMaterial color="#d4af37" roughness={0.3} metalness={0.8} />
      </mesh>
      {base && (
        <mesh position={[0, r * 2, 0]}>
          <cylinderGeometry args={[r * 4, r * 5, r * 4, low ? 6 : 12]} />
          <meshStandardMaterial color="#3a414b" roughness={0.8} />
        </mesh>
      )}
      <FlagCloth w={flagW} low={low} position={[r, height - r * 2, 0]} />
    </group>
  );
}
