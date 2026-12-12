"use client";
// Hueco para <OccVoiceButton/> ("Hablar con Jarvis" por voz), que construye otro agente en components/voz/.
// require.context no falla si el archivo no existe: el contexto queda vacío y aquí no se pinta nada. Así el build
// de /aeropuerto nunca depende de que la pieza de voz esté lista.
import { Component, lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";

type Ctx = { keys(): string[]; (id: string): Promise<Record<string, unknown>> };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx: Ctx | null = (() => { try { return (require as any).context("../voz", false, /^\.\/OccVoiceButton\.(tsx|jsx|ts|js)$/, "lazy"); } catch { return null; } })();
const key = ctx?.keys()[0];
const Voice = key && ctx
  ? lazy(async () => {
    const m = await ctx(key);
    return { default: (m.OccVoiceButton ?? m.default) as ComponentType<Record<string, unknown>> };
  })
  : null;

class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}

export function VoiceSlot(props: Record<string, unknown>) {
  // Si la cabecera global ya trae el botón de voz (layout.tsx), no lo duplicamos dentro de la escena.
  const [dup, setDup] = useState(true);
  useEffect(() => {
    setDup(/hablar con (jarvis|el occ)/i.test(document.querySelector("header")?.textContent ?? ""));
  }, []);
  if (!Voice || dup) return null;
  return (
    <Quiet>
      <Suspense fallback={null}>
        <Voice {...props} />
      </Suspense>
    </Quiet>
  );
}
