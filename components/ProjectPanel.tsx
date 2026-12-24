"use client";

import { Check, FileText, LoaderCircle, Pencil, Target, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { AppVideo, SmartSpace } from "@/lib/types";
import { sourceArtwork } from "./DiscoverViews";

type Suggestion = { videoId: string; reason: string };
async function call<T>(spaceId: string, body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/api/spaces/${spaceId}/project`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "No se pudo completar.");
  return data as T;
}

const SHOWN = 6;

// Cabecera de un espacio que es proyecto: de qué va, lo que LUMINA propone para él y las notas que hay dentro.
export function ProjectPanel({ space, videos, notes, editing, onEditing, onOpen, onChanged }: {
  space: SmartSpace; videos: AppVideo[]; notes: AppVideo[]; editing: boolean; onEditing: (editing: boolean) => void; onOpen: (id: string) => void; onChanged: () => Promise<void>;
}) {
  const active = space.projectStatus === "active";
  const [goal, setGoal] = useState(space.goal ?? "");
  const [found, setFound] = useState<Suggestion[] | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { const result = await call<{ suggestions: Suggestion[]; error: string }>(space.id); setFound(result.suggestions); setError(result.error); }
    catch (cause) { setFound([]); setError(cause instanceof Error ? cause.message : "No se pudo buscar."); }
  }, [space.id]);
  useEffect(() => { if (!active) return; const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [active, load, space.goal]);
  const act = async (key: string, body: Record<string, unknown>, after?: () => void) => {
    setBusy(key); setError("");
    try { await call(space.id, body); after?.(); await onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo completar."); }
    finally { setBusy(""); }
  };
  const drop = (id: string) => setFound((current) => (current ?? []).filter((item) => item.videoId !== id));

  if (editing) return <form className="lv-project" onSubmit={(event) => { event.preventDefault(); if (goal.trim()) void act("save", { action: "save", goal }, () => { setFound(null); onEditing(false); }); }}>
    <label htmlFor="lv-project-goal"><Target size={16} /> ¿De qué va «{space.name}»?</label>
    <div className="lv-project-form"><input id="lv-project-goal" autoFocus maxLength={300} value={goal} placeholder="Pronóstico por horas para iPhone y web, con fondos animados" onChange={(event) => setGoal(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setGoal(space.goal ?? ""); onEditing(false); } }} />
      <button type="button" onClick={() => { setGoal(space.goal ?? ""); onEditing(false); }}>Cancelar</button><button className="primary" disabled={!goal.trim() || Boolean(busy)}>{busy ? <LoaderCircle size={14} className="spin" /> : null} Guardar</button></div>
    {error && <p className="error">{error}</p>}
  </form>;
  if (!space.projectStatus) return null;

  const byId = new Map(videos.map((video) => [video.id, video]));
  const items = (found ?? []).filter((item) => byId.has(item.videoId));
  const shown = all ? items : items.slice(0, SHOWN);
  return <section className={`lv-project ${active ? "" : "done"}`} aria-label={`Proyecto ${space.name}`}>
    <header><Target size={17} /><p><strong>{active ? "Proyecto activo" : "Proyecto terminado"}</strong> {space.goal}</p>
      {active && <button className="icon" onClick={() => onEditing(true)} title="Cambiar de qué va" aria-label="Cambiar de qué va"><Pencil size={13} /></button>}
      <button disabled={Boolean(busy)} onClick={() => void act("status", { action: active ? "finish" : "reopen" })}>{active ? "Terminar" : "Reabrir"}</button>
    </header>
    {active && <div className="lv-project-found">
      <h3>Podrían servirte{items.length > 0 && <small>{items.length}</small>}{items.length > 1 && <button disabled={Boolean(busy)} onClick={() => void act("all", { action: "accept", ids: items.map((item) => item.videoId) }, () => setFound([]))}>Añadir todos</button>}</h3>
      {found === null ? <p className="empty"><LoaderCircle size={14} className="spin" /> Buscando en lo que ya guardaste…</p> : !items.length && !error && <p className="empty">Nada nuevo por ahora. Lo que guardes y encaje aparecerá aquí.</p>}
      {shown.map((item) => { const video = byId.get(item.videoId)!; const art = sourceArtwork(video); return <div key={item.videoId} className="lv-project-row">
        <button className="open" onClick={() => onOpen(item.videoId)}><span>{art && <img src={art} alt="" loading="lazy" referrerPolicy="no-referrer" />}</span><b>{video.title}<small>{item.reason}</small></b></button>
        <button className="yes" disabled={Boolean(busy)} onClick={() => void act(item.videoId, { action: "accept", ids: [item.videoId] }, () => drop(item.videoId))} title="Añadir al proyecto" aria-label={`Añadir ${video.title}`}><Check size={15} /></button>
        <button disabled={Boolean(busy)} onClick={() => void act(item.videoId, { action: "reject", ids: [item.videoId] }, () => drop(item.videoId))} title="Descartar" aria-label={`Descartar ${video.title}`}><X size={15} /></button>
      </div>; })}
      {items.length > SHOWN && <button className="more" onClick={() => setAll((current) => !current)}>{all ? "Ver menos" : `Ver los ${items.length}`}</button>}
    </div>}
    {notes.length > 0 && <div className="lv-project-notes"><h3>Ideas y notas<small>{notes.length}</small></h3><div>{notes.slice(0, 8).map((note) => <button key={note.id} onClick={() => onOpen(note.id)}><FileText size={13} /> {note.title}</button>)}</div></div>}
    {error && <p className="error">{error}</p>}
  </section>;
}
