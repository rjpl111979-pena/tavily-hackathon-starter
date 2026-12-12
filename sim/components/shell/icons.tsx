// Íconos de línea (24×24, trazo) del menú lateral. Sin dependencias.
import type { ReactNode } from "react";

const P: Record<string, ReactNode> = {
  tablero: <><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></>,
  aeropuerto: <><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5M12 13v8" /></>,
  oficina: <><circle cx="12" cy="7" r="3" /><circle cx="5" cy="10" r="2" /><circle cx="19" cy="10" r="2" /><path d="M7 20v-1a5 5 0 0 1 10 0v1M2 19v-.5A3 3 0 0 1 5 15.5M22 19v-.5a3 3 0 0 0-3-3" /></>,
  invitados: <><path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" /><circle cx="9" cy="10.5" r="1.6" /><path d="M13 9.5h5M13 12h3.5" /></>,
  voz: <><rect x="9" y="2.5" width="6" height="11" rx="3" /><path d="M5 10.5a7 7 0 0 0 14 0M12 17.5V21" /></>,
  rebook: <><path d="m17 3 4 4-4 4" /><path d="M3 7h18" /><path d="m7 21-4-4 4-4" /><path d="M21 17H3" /></>,
  bitacora: <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z" />,
  turno: <><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2M9.5 2h5" /></>,
  maleta: <><rect x="5.5" y="7" width="13" height="13" rx="2" /><path d="M9 7V4h6v3M9.5 20v1.5M14.5 20v1.5M10 11v5M14 11v5" /></>,
  sms: <><path d="M12 3 4.5 6v6c0 4.6 3.2 7.8 7.5 9 4.3-1.2 7.5-4.4 7.5-9V6z" /><path d="m9 12 2 2 4-4" /></>,
  tripula: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
  turista: <><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></>,
  fuel: <><path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h12M7 7h4v4H7z" /><path d="M14 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-3-3" /></>,
  carga: <><rect x="4" y="4" width="7" height="7" rx="1" /><rect x="13" y="4" width="7" height="7" rx="1" /><rect x="8.5" y="11" width="7" height="6" rx="1" /><path d="M2 20h20M5 17v3M19 17v3" /></>,
  revenue: <><path d="M3 3v18h18" /><path d="m7 15 4-4 3 3 6-7" /><path d="M16 7h4v4" /></>,
  despacho: <><path d="M12 4v16M8 20h8" /><path d="M5 7h14" /><path d="m5 7-2.5 6a2.7 2.7 0 0 0 5 0zM19 7l-2.5 6a2.7 2.7 0 0 0 5 0z" /></>,
  web: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  rolando: <><path d="M3.5 20.5l1.3-4.2A8.5 8.5 0 1 1 8 19.3z" /><path d="M9 9.5c.3 2.2 2.3 4.4 5.5 5.2l1-1.2-1.8-1-.8.8c-1-.4-2-1.4-2.4-2.4l.8-.8-1-1.8z" /></>,
  occ: <><path d="M3.5 14v-2a8.5 8.5 0 0 1 17 0v2" /><path d="M20.5 15.5a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2zM3.5 15.5a2 2 0 0 0 2 2h1v-6h-1a2 2 0 0 0-2 2zM18.5 17.5c0 2-2 3.5-5 3.5" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  cerrar: <path d="M6 6l12 12M18 6 6 18" />,
  chevron: <path d="m9 6 6 6-6 6" />,
};

export function Icon({ name }: { name: keyof typeof P | string }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{P[name] ?? P.tablero}</svg>;
}
