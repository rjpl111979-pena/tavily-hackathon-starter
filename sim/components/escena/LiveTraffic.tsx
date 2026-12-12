"use client";
// Real aircraft in the air around MIA (OpenSky Network, ADS-B) on top of the simulated fleet.
// GET /api/air every 30 s (the server caches OpenSky for 90 s). Between updates each aircraft is moved
// along its heading at its ground speed (dead reckoning), always on the wall clock: this layer shows
// *now*, whatever speed the simulation clock is running at. Positions are the real lat/lon/altitude,
// converted to the scene's ENU frame (x = east, y = north, metres; three.js position = (x, alt, -y)).
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { proceduralAircraft } from "./models";

export type LiveAircraft = {
  icao24: string; callsign: string; flight: string | null; lat: number; lon: number; alt_m: number; alt_ft: number;
  speed_kt: number; heading: number; vrate_fpm: number; distance_km: number;
  mia: { kind: "arrival" | "departure"; city: string | null; status: string | null } | null;
};
export type LiveFeed = { ok: boolean; aircraft: LiveAircraft[]; fetched?: number; stale?: boolean; texto?: string; summary?: string };

const MAX = 90;
const RANGE_M = 30000;      // draw what is within 30 km of the airport
const LEN_M = 37.6;         // narrow-body length; every live aircraft uses the same marker
const R = 6378137;
const COLOR = new THREE.Color("#35d0ff");
const COLOR_MIA = new THREE.Color("#ffd166");

/** Polls /api/air while `on`. Returns the latest feed through `onFeed` (for the HUD count). */
export function useLiveFeed(on: boolean, onFeed: (f: LiveFeed | null) => void) {
  useEffect(() => {
    if (!on) { onFeed(null); return; }
    let alive = true;
    const load = () => fetch("/api/air", { cache: "no-store" }).then((r) => r.json())
      .then((d: LiveFeed) => { if (alive) onFeed({ ...d, fetched: Date.now() / 1000 }); })
      .catch(() => { if (alive) onFeed({ ok: false, aircraft: [], texto: "Live traffic unavailable" }); });
    load();
    const id = setInterval(load, 30000);
    return () => { alive = false; clearInterval(id); };
  }, [on, onFeed]);
}

export function LiveTraffic({ feed, origin, labelRoot }: {
  feed: LiveFeed | null; origin: { lat: number; lon: number }; labelRoot: HTMLDivElement | null;
}) {
  const geo = useMemo(() => proceduralAircraft("narrow"), []);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ color: "#ffffff", fog: false, toneMapped: false }), []);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const stalks = useRef<THREE.LineSegments>(null);
  const stalkGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX * 6), 3));
    return g;
  }, []);
  const labels = useRef(new Map<string, HTMLDivElement>());
  const tmp = useMemo(() => ({ o: new THREE.Object3D(), v: new THREE.Vector3() }), []);

  // ENU of every aircraft at the moment the feed was fetched
  const base = useMemo(() => {
    const cosLat = Math.cos((origin.lat * Math.PI) / 180);
    return (feed?.aircraft ?? []).slice(0, MAX).map((a) => ({
      a,
      x: R * cosLat * (((a.lon - origin.lon) * Math.PI) / 180),
      y: R * (((a.lat - origin.lat) * Math.PI) / 180),
      h: (a.heading * Math.PI) / 180,
      mps: a.speed_kt / 1.944,
      vz: a.vrate_fpm / 196.85,
    }));
  }, [feed, origin]);
  const t0 = feed?.fetched ?? 0;

  // one label per aircraft, in the same overlay the simulated fleet uses
  useEffect(() => {
    if (!labelRoot) return;
    const map = labels.current;
    const keep = new Set(base.map((b) => b.a.icao24));
    map.forEach((el, id) => { if (!keep.has(id)) { el.remove(); map.delete(id); } });
    for (const { a } of base) {
      let el = map.get(a.icao24);
      if (!el) { el = document.createElement("div"); labelRoot.appendChild(el); map.set(a.icao24, el); }
      el.className = `ac-label live${a.mia ? " mia" : ""}`;
      el.textContent = "";
      const b = document.createElement("b"); b.textContent = a.flight ?? a.callsign;
      const s = document.createElement("span");
      s.textContent = `${a.alt_ft.toLocaleString("en-US")} ft${a.mia ? ` · ${a.mia.kind === "arrival" ? "from" : "to"} ${titleCase(a.mia.city)}` : ""}`;
      el.append(b, s);
      el.title = `LIVE (OpenSky ADS-B) · ${a.callsign}${a.flight ? ` = ${a.flight}` : ""} · ${a.alt_ft} ft · ${a.speed_kt} kt · `
        + `heading ${a.heading}° · ${a.distance_km} km from MIA${a.mia ? ` · MIA ${a.mia.kind} ${a.mia.city ?? ""} (${a.mia.status ?? ""})` : ""}`;
      el.style.display = "none";
    }
  }, [base, labelRoot]);
  useEffect(() => () => { labels.current.forEach((el) => el.remove()); labels.current.clear(); }, []);

  useFrame((state) => {
    const m = mesh.current; if (!m) return;
    const cam = state.camera, { width, height } = state.size;
    const dt = Math.min(Math.max(Date.now() / 1000 - t0, 0), 90); // never extrapolate more than 90 s
    const pos = stalkGeo.getAttribute("position") as THREE.BufferAttribute;
    let n = 0;
    for (const b of base) {
      const x = b.x + Math.sin(b.h) * b.mps * dt, y = b.y + Math.cos(b.h) * b.mps * dt;
      const alt = Math.max(b.a.alt_m + b.vz * dt, 15);
      const lab = labels.current.get(b.a.icao24);
      if (Math.hypot(x, y) > RANGE_M) { if (lab) lab.style.display = "none"; continue; }
      tmp.v.set(x, alt, -y);
      // grow with distance so far traffic stays visible (a real A320 is a speck at 15 km)
      const k = THREE.MathUtils.clamp(tmp.v.distanceTo(cam.position) / 700, 1, 14);
      tmp.o.position.copy(tmp.v);
      tmp.o.rotation.set(0, -b.h, 0, "YXZ");
      tmp.o.scale.setScalar(LEN_M * k);
      tmp.o.updateMatrix();
      m.setMatrixAt(n, tmp.o.matrix);
      m.setColorAt(n, b.a.mia ? COLOR_MIA : COLOR);
      pos.setXYZ(n * 2, x, alt, -y); pos.setXYZ(n * 2 + 1, x, 0, -y);
      if (lab) {
        tmp.v.set(x, alt + 10 * k, -y).project(cam);
        if (tmp.v.z > 1 || Math.abs(tmp.v.x) > 1.1 || Math.abs(tmp.v.y) > 1.1) lab.style.display = "none";
        else {
          lab.style.display = "";
          lab.style.transform = `translate(${((tmp.v.x + 1) / 2) * width}px, ${((1 - tmp.v.y) / 2) * height}px) translate(-50%, -100%)`;
        }
      }
      n++;
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    stalkGeo.setDrawRange(0, n * 2);
    pos.needsUpdate = true;
  });

  return (
    <group>
      <instancedMesh ref={mesh} args={[geo, mat, MAX]} frustumCulled={false} />
      <lineSegments ref={stalks} geometry={stalkGeo} frustumCulled={false}>
        <lineBasicMaterial color="#35d0ff" transparent opacity={0.35} fog={false} />
      </lineSegments>
    </group>
  );
}

function titleCase(s: string | null) {
  return (s ?? "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}
