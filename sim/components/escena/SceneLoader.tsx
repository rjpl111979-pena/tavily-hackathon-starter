"use client";
// Carga perezosa y sin SSR de la escena 3D (three.js solo existe en el navegador).
import dynamic from "next/dynamic";

const AirportScene = dynamic(() => import("./AirportScene"), {
  ssr: false,
  loading: () => <div className="apt-loading static">Loading the MIA 3D scene…</div>,
});

export default function SceneLoader() {
  return <AirportScene />;
}
