import type { Metadata } from "next";
import SceneLoader from "@/components/escena/SceneLoader";

export const metadata: Metadata = {
  title: "SKY.AI — OCC en el aeropuerto",
  description: "MIA in 3D: real OpenStreetMap layout, live Miami International flights and the crisis-room agents.",
};

// Escena 3D "OCC en el aeropuerto". Datos: GET /scene/sal (base/api/scene.py) vía /api.
// Parámetros: ?from=intro (cámara alta que baja al OCC), ?t=15:00 (hora inicial), ?calidad=baja|alta,
// ?modelos=ia (aviones .glb de IA; por defecto los simples), ?vista=plataforma|pista|aeropuerto, ?puerta=9, ?puesto=fuel|carga|web|turista
// (cámara junto a un agente de campo).
export default function AeropuertoPage() {
  return <SceneLoader />;
}
