"use client";
// /oficina — la sala del OCC con sus catorce agentes (trece módulos y Jarvis) y una sola bandeja de aprobaciones. Datos: GET /oficina/state cada
// 3 s (base/api/oficina.py). Confirmar aquí es el paso 2 de una propuesta hecha en el panel del módulo o por voz.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { Icon } from "../shell/icons";
import { fmtInt, plural } from "@/lib/format";
import { OficinaScene, preloadOficina, type Anchors } from "./OficinaScene";
import { STATUS_LABEL, colorOf, type InboxItem, type OfiAgent, type OfiState, type View } from "./types";
import "./oficina.css";

const VIEW_LABEL: Record<View, string> = { sala: "Full room", muro: "Videowall", jefe: "Chief's desk" };
const POLL_MS = 3000;

function ago(ts?: string | null) {
  if (!ts) return "";
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (!Number.isFinite(s)) return String(ts).slice(0, 5);
  if (s < 60) return "ahora";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
}

/** Recorte por palabra con «…» para los globos (nunca a media palabra). */
function short(t: string | null | undefined, max = 90): string | null {
  if (!t) return null;
  const s = t.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const head = s.slice(0, max - 1);
  const sp = head.lastIndexOf(" ");
  return `${(sp > max / 2 ? head.slice(0, sp) : head).replace(/[\s,;:·(—-]+$/, "")}…`;
}

function Pending({ item, busy, onConfirm }: { item: InboxItem; busy: boolean; onConfirm: (i: InboxItem) => void }) {
  return (
    <li className="ofi-pend" style={{ ["--c" as string]: colorOf(item.module) }} data-testid="ofi-pend">
      <div className="ofi-pend-top"><span className="ofi-mod">{item.label}</span>{item.by && <small>proposed by: {item.by}</small>}</div>
      <b>{item.title}</b>
      {item.detail && <p>{item.detail}</p>}
      <div className="ofi-pend-act">
        <button type="button" className="ofi-yes" disabled={busy} onClick={() => onConfirm(item)}>
          {busy ? "Approving…" : item.action === "approve" ? "Approve" : "Confirm"}
        </button>
        {/^https?:/.test(item.href)
          ? <a href={item.href} target="_blank" rel="noopener noreferrer">Read the source</a>
          : <Link href={item.href}>Open its panel</Link>}
      </div>
    </li>
  );
}

export default function OficinaClient() {
  const [state, setState] = useState<OfiState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>("sala");
  const [nonce, setNonce] = useState(0);
  const [webgl, setWebgl] = useState(true);
  const [narrow, setNarrow] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const anchors = useMemo<Anchors>(() => new Map(), []);
  const labelRoot = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/oficina/state", { cache: "no-store" });
      if (!r.ok) throw new Error(`${r.status}`);
      setState((await r.json()) as OfiState);
      setError(null);
    } catch {
      setError("No connection to the API. The room refreshes on its own when it is back.");
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    try {
      const c = document.createElement("canvas");
      setWebgl(!!(c.getContext("webgl2") || c.getContext("webgl")));
    } catch { setWebgl(false); }
    preloadOficina();
    const mq = window.matchMedia("(max-width: 760px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const confirm = useCallback(async (item: InboxItem) => {
    const key = `${item.module}:${item.id}`;
    setBusy(key);
    setNote(null);
    try {
      const r = await fetch("/api/oficina/inbox/confirm", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ module: item.module, id: item.id, option_id: item.option_id }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof b.detail === "string" ? b.detail : `No se pudo confirmar (${r.status})`);
      setNote({ ok: true, text: `Done: ${item.title}. ${item.label} logged it.` });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : "No se pudo confirmar" });
    } finally {
      setBusy(null);
      load();
    }
  }, [load]);

  const agents = state?.agents ?? [];
  const inbox = state?.inbox ?? [];
  const sel: OfiAgent | null = useMemo(() => agents.find((a) => a.module === selected) ?? null, [agents, selected]);
  const selInbox = sel ? (sel.module === "occ" ? inbox : inbox.filter((i) => i.module === sel.module)) : [];
  const pick = useCallback((m: string) => { setSelected((cur) => (cur === m ? null : m)); setNonce((n) => n + 1); }, []);
  const go = (v: View) => { setSelected(null); setView(v); setNonce((n) => n + 1); };
  const pending = state?.counts.pending ?? 0;

  return (
    <div className="ofi">
      <div className="ofi-stage">
        {!webgl && <div className="ofi-msg">This browser has no WebGL, so the 3D room cannot be drawn. Agents and the inbox are still in the panel.</div>}
        {webgl && agents.length > 0 && (
          <Canvas dpr={[1, 1.75]} camera={{ fov: 45, near: 0.3, far: 200, position: [0, 22, 30] }} onPointerMissed={() => setSelected(null)}>
            <OficinaScene agents={agents} selected={selected} onPick={pick} view={view} nonce={nonce} narrow={narrow} anchors={anchors} labelRoot={labelRoot} />
          </Canvas>
        )}
        {webgl && !agents.length && <div className="ofi-msg">{error ?? "Abriendo la sala…"}</div>}
        {/* etiquetas de los agentes: DOM normal, colocadas cada cuadro por <Labels> de la escena */}
        {webgl && (
          <div className="ofi-labels" ref={labelRoot}>
            {agents.map((a) => {
              const bubble = a.module === "occ"
                ? (a.pending ? `${a.pending} ${a.pending === 1 ? "decision awaits" : "decisions await"} your OK` : null)
                : a.status === "trabajando" ? short(a.events[0]?.text) : null;
              return (
                <button key={a.module} type="button" data-agent={a.module} style={{ ["--c" as string]: colorOf(a.module) }}
                  className={`ofi-tag is-${a.status}${selected === a.module ? " sel" : ""}`} onClick={() => pick(a.module)}
                  aria-label={`${a.label}: ${STATUS_LABEL[a.status]}`}>
                  <span className="ofi-pill">
                    {bubble && <span className="ofi-bubble" title={a.events[0]?.text ?? undefined}>{bubble}</span>}
                    <i /><b>{a.label}</b>{a.pending > 0 && <em>{a.pending}</em>}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="ofi-head" data-testid="ofi-head">
          <b>Crisis office</b>
          <span className="ofi-live"><i />Live</span>
          <span>{fmtInt(agents.length || 13)} agents</span>
          <span className={pending ? "hot" : ""}>{pending ? `${pending} awaiting your OK` : "nada por aprobar"}</span>
        </div>

        <div className="ofi-views" role="group" aria-label="Vistas de la sala">
          {(Object.keys(VIEW_LABEL) as View[]).map((v) => (
            <button key={v} type="button" className={!selected && view === v ? "on" : ""} onClick={() => go(v)}>{VIEW_LABEL[v]}</button>
          ))}
        </div>

        {sel && (
          <aside className="ofi-card" style={{ ["--c" as string]: colorOf(sel.module) }} aria-label={`Ficha de ${sel.label}`} data-testid="ofi-card">
            <button type="button" className="x" onClick={() => setSelected(null)} aria-label="Cerrar ficha">×</button>
            <div className="ofi-card-h"><span className="ofi-ico"><Icon name={sel.module} /></span><span className="ofi-mod">{sel.label}</span><span className={`ofi-st is-${sel.status}`}>{STATUS_LABEL[sel.status]}</span></div>
            <p className="role">{sel.role}.</p>
            <dl>
              <dt>Vigila</dt><dd>{sel.watches}</dd>
              <dt>Último</dt><dd>{sel.events[0] ? `${sel.events[0].text} · ${ago(sel.events[0].ts)}` : sel.loaded ? "Nothing new yet" : "No activity this session"}</dd>
            </dl>
            {sel.live_label && (
              <div className="ofi-live-list" data-testid="ofi-live">
                <h3>{sel.live_label} · {plural(sel.live_count ?? 0, "aviso", "avisos")}</h3>
                {sel.live?.length ? (
                  <ul>{sel.live.map((x) => <li key={x.id}><b>{x.title}</b>{x.at && <small>publicado {ago(x.at)}</small>}</li>)}</ul>
                ) : <p>Nada publicado por ahora.</p>}
              </div>
            )}
            {selInbox.length > 0 && <ul className="ofi-list">{selInbox.map((i) => <Pending key={`${i.module}:${i.id}`} item={i} busy={busy === `${i.module}:${i.id}`} onConfirm={confirm} />)}</ul>}
            {sel.module === "voz"
              ? <a className="ofi-open" href={sel.href}>Open the voice desk →</a>
              : <Link className="ofi-open" href={sel.href}>Abrir {sel.module === "occ" ? "la voz de Jarvis" : "su panel"} →</Link>}
          </aside>
        )}
      </div>

      <section className="ofi-panel" aria-label="Inbox and activity">
        <h2>Approvals inbox {pending > 0 && <em>{pending}</em>}</h2>
        {note && <p className={`ofi-note ${note.ok ? "ok" : "bad"}`} role="status">{note.text}</p>}
        {error && <p className="ofi-note bad" role="status">{error}</p>}
        {inbox.length ? (
          <ul className="ofi-list">{inbox.map((i) => <Pending key={`${i.module}:${i.id}`} item={i} busy={busy === `${i.module}:${i.id}`} onConfirm={confirm} />)}</ul>
        ) : (
          <p className="ofi-empty">Nothing is waiting for approval. When an agent proposes an action it shows up here and the agent walks to the chief's desk.</p>
        )}

        <h2>Agents</h2>
        <ul className="ofi-agents">
          {agents.map((a) => (
            <li key={a.module}>
              <button type="button" className={selected === a.module ? "sel" : ""} onClick={() => pick(a.module)} style={{ ["--c" as string]: colorOf(a.module) }}>
                <Icon name={a.module} /><b>{a.label}</b><span className={`ofi-st is-${a.status}`}>{STATUS_LABEL[a.status]}{a.pending > 0 ? ` · ${a.pending}` : ""}</span>
              </button>
            </li>
          ))}
        </ul>

        <h2>Activity</h2>
        {state?.events.length ? (
          <ul className="ofi-events">
            {state.events.slice(0, 12).map((e, k) => (
              <li key={e.id ?? k} style={{ ["--c" as string]: colorOf(e.module) }}>
                <span className="ofi-mod">{agents.find((a) => a.module === e.module)?.label ?? e.module}</span>
                <span className="when">{ago(e.ts)}</span>
                <p>{e.text}</p>
              </li>
            ))}
          </ul>
        ) : <p className="ofi-empty">No events between modules yet.</p>}
        <p className="ofi-foot"><span className="synthetic">Live + simulated</span> Agents propose; a person confirms. Nothing goes out without that OK.</p>
      </section>
    </div>
  );
}
