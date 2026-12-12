import type { Metadata } from "next";
import OficinaLoader from "@/components/oficina/OficinaLoader";

export const metadata: Metadata = {
  title: "Miami Ready — Crisis office",
  description: "The crisis room in 3D: what each agent watches, what it just did and what is waiting for approval.",
};

// Sala 3D de los agentes y bandeja única de aprobaciones. Datos: GET /oficina/state (base/api/oficina.py, ADR-048).
export default function OficinaPage() {
  return <OficinaLoader />;
}
