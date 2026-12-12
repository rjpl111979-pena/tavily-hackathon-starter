// Miami Ready: no flagship livery (the SkyAI version painted a branded airline livery). Same API, always off.
import type * as THREE from "three";
import type { Plan } from "./sim";

export const FLAGSHIP_NAME = "";
export const FLAGSHIP_TAG = "";
export function flagshipId(_plans: Plan[]): string | null { return null; }
export function liveryMaterial(base: THREE.Material, _geo: THREE.BufferGeometry, _low: boolean): THREE.Material { return base; }
