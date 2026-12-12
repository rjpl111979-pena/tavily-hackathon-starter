"use client";
// Carga perezosa y sin SSR de la sala (three.js solo existe en el navegador).
import dynamic from "next/dynamic";

const OficinaClient = dynamic(() => import("./OficinaClient"), {
  ssr: false,
  loading: () => <div className="ofi-msg static">Abriendo la sala…</div>,
});

export default function OficinaLoader() {
  return <OficinaClient />;
}
