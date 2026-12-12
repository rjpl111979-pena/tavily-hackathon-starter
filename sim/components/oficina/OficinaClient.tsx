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
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** Room level, from what the agents are doing right now (no guessing about the outside world). */
type Level = "steady" | "active" | "action";
const LEVEL: Record<Level, { label: string; hint: string }> = {
  steady: { label: "Steady", hint: "All agents watching. Nothing new." },
  active: { label: "Active", hint: "Agents are working on new events." },
  action: { label: "Action needed", hint: "Proposals are waiting for a person to decide." },
};

function useMiamiClock() {
  const [now, setNow] = useState<string>("");
  useEffect(() => {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    const tick = () => setNow(f.format(new Date()));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  return now;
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
      <div className="ofi-pend-top"><span className="ofi-mod">{item.label}</span>{item.at && <small>{ago(item.at)}</small>}</div>
      <b>{item.title}</b>
      {item.detail && <p>{item.detail}</p>}
      {item.by && <small className="ofi-by">Proposed by {item.by}</small>}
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
    // deep link: /sim/oficina/?view=muro opens straight on the videowall (handy for demos)
    const v = new URLSearchParams(window.location.search).get("view");
    if (v && v in VIEW_LABEL) setView(v as View);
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
      if (!r.ok) throw new Error(typeof b.detail === "string" ? b.detail : `Could not confirm (${r.status})`);
      setNote({ ok: true, text: `Done: ${item.title}. ${item.label} logged it.` });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : "Could not confirm" });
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
  const working = state?.counts.working ?? 0;
  const level: Level = pending > 0 ? "action" : working > 0 ? "active" : "steady";
  const clock = useMiamiClock();

  return (
    <div className="ofi">
      <div className={`ofi-stage lv-${level}`}>
        {!webgl && <div className="ofi-msg">This browser has no WebGL, so the 3D room cannot be drawn. Agents and the inbox are still in the panel.</div>}
        {webgl && agents.length > 0 && (
          <Canvas dpr={[1, 1.75]} camera={{ fov: 45, near: 0.3, far: 200, position: [0, 22, 30] }} onPointerMissed={() => setSelected(null)}>
            <OficinaScene alert={level === "action"} agents={agents} selected={selected} onPick={pick} view={view} nonce={nonce} narrow={narrow} anchors={anchors} labelRoot={labelRoot} />
          </Canvas>
        )}
        {webgl && !agents.length && <div className="ofi-msg">{error ?? "Opening the room…"}</div>}
        {/* etiquetas de los agentes: DOM normal, colocadas cada cuadro por <Labels> de la escena */}
        {webgl && (
          <div className={`ofi-labels v-${selected ? "focus" : view}`} ref={labelRoot}>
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

        <div className={`ofi-head lv-${level}`} data-testid="ofi-head" title={LEVEL[level].hint}>
          <span className="ofi-level"><i />{LEVEL[level].label}</span>
          <b>Crisis office</b>
          <span className="ofi-live"><i />Live</span>
          {clock && <span className="ofi-clock">{clock} <small>MIAMI</small></span>}
          <span className="ofi-stats">
            <span><b>{fmtInt(agents.length || 13)}</b> agents</span>
            <span className={working ? "on" : ""}><b>{fmtInt(working)}</b> working</span>
            <span className={pending ? "hot" : ""}><b>{fmtInt(pending)}</b> {pending === 1 ? "decision" : "decisions"} waiting</span>
          </span>
        </div>

        <div className="ofi-views" role="group" aria-label="Room views">
          {(Object.keys(VIEW_LABEL) as View[]).map((v) => (
            <button key={v} type="button" className={!selected && view === v ? "on" : ""} onClick={() => go(v)}>{VIEW_LABEL[v]}</button>
          ))}
        </div>

        {sel && (
          <aside className="ofi-card" style={{ ["--c" as string]: colorOf(sel.module) }} aria-label={`${sel.label} details`} data-testid="ofi-card">
            <button type="button" className="x" onClick={() => setSelected(null)} aria-label="Close details">×</button>
            <div className="ofi-card-h"><span className="ofi-ico"><Icon name={sel.module} /></span><span className="ofi-mod">{sel.label}</span><span className={`ofi-st is-${sel.status}`}>{STATUS_LABEL[sel.status]}</span></div>
            <p className="role">{sel.role}.</p>
            <dl>
              <dt>Watches</dt><dd>{sel.watches}</dd>
              <dt>Latest</dt><dd>{sel.events[0] ? `${sel.events[0].text} · ${ago(sel.events[0].ts)}` : sel.loaded ? "Nothing new yet" : "No activity this session"}</dd>
            </dl>
            {sel.live_label && (
              <div className="ofi-live-list" data-testid="ofi-live">
                <h3>{sel.live_label} · {plural(sel.live_count ?? 0, "notice", "notices")}</h3>
                {sel.live?.length ? (
                  <ul>{sel.live.map((x) => <li key={x.id}><b>{x.title}</b>{x.at && <small>published {ago(x.at)}</small>}</li>)}</ul>
                ) : <p>Nothing published yet.</p>}
              </div>
            )}
            {selInbox.length > 0 && <ul className="ofi-list">{selInbox.map((i) => <Pending key={`${i.module}:${i.id}`} item={i} busy={busy === `${i.module}:${i.id}`} onConfirm={confirm} />)}</ul>}
            {sel.module === "voz"
              ? <a className="ofi-open" href={sel.href}>Open the voice desk →</a>
              : <Link className="ofi-open" href={sel.href}>Open {sel.module === "occ" ? "Jarvis voice" : "its panel"} →</Link>}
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
        <p className="ofi-credit">Jarvis core: <a href="https://sketchfab.com/3d-models/morphagespace-a52fb0b6ba574988a3a223346138625e" target="_blank" rel="noreferrer">“MorphageSpace”</a> by tamminen, <a href="http://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a> (simplified).</p>
      </section>
    </div>
  );
}
