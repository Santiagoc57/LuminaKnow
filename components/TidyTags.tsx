"use client";

import { Check, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { playSound } from "@/lib/sounds";
import type { TagChange, TagTidyPlan } from "@/lib/tag-tidy";

async function ask<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/maintenance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "No se pudo completar.");
  return data as T;
}

const REMOVED = "";

// «Ordenar etiquetas»: une las que dicen lo mismo y quita las que no ayudan. Nada cambia hasta que aceptas.
export function TidyTagsPanel({ onClose, onApplied }: { onClose: () => void; onApplied: () => void | Promise<void> }) {
  const [plan, setPlan] = useState<TagTidyPlan | null>(null);
  const [undo, setUndo] = useState<{ at: string; count: number } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  useEffect(() => {
    let alive = true;
    ask<{ undo: { at: string; count: number } | null }>({ action: "tidy-info" }).then((result) => { if (alive) setUndo(result.undo); }).catch(() => {});
    ask<TagTidyPlan>({ action: "tidy-plan" })
      .then((result) => { if (!alive) return; setPlan(result); setChosen(new Set(result.changes.map((change) => change.id))); })
      .catch((cause) => { if (alive) setError(cause instanceof Error ? cause.message : "No se pudo armar el plan."); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const groups = new Map<string, { name: string; items: TagChange[] }>();
  for (const change of plan?.changes ?? []) {
    const key = change.into?.id ?? REMOVED;
    groups.set(key, { name: change.into?.name ?? "Quitar", items: [...(groups.get(key)?.items ?? []), change] });
  }
  const ordered = [...groups].sort(([a, one], [b, two]) => Number(a === REMOVED) - Number(b === REMOVED) || two.items.length - one.items.length || one.name.localeCompare(two.name, "es"));
  const toggle = (ids: string[]) => setChosen((current) => { const next = new Set(current); const all = ids.every((id) => next.has(id)); ids.forEach((id) => all ? next.delete(id) : next.add(id)); return next; });
  const run = async (work: () => Promise<string>) => {
    setBusy(true); setError("");
    try { setDone(await work()); playSound("done"); await onApplied(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo completar."); }
    finally { setBusy(false); }
  };
  const apply = () => run(async () => {
    const { changed } = await ask<{ changed: number }>({ action: "tidy-apply", changes: plan!.changes.filter((change) => chosen.has(change.id)).map((change) => ({ id: change.id, intoId: change.into?.id ?? null })) });
    setUndo({ at: new Date().toISOString(), count: changed });
    return `Listo: ${changed} etiquetas menos. Tus guardados siguen igual.`;
  });
  const revert = () => run(async () => {
    const { restored } = await ask<{ restored: number }>({ action: "tidy-undo" });
    setUndo(null);
    return `Volvieron ${restored} etiquetas.`;
  });

  return createPortal(<div className="lv-tagmore-backdrop lv-tidy" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="lv-tagmore lv-organize" role="dialog" aria-modal="true" aria-label="Ordenar etiquetas">
      <header><div><h2>Ordenar etiquetas</h2><small>{done || error ? "" : !plan ? "La IA compara tus etiquetas. Puede tardar un minuto." : `${plan.changes.length} de ${plan.total} se pueden unir o quitar. Toca para desmarcar; nada cambia hasta que aceptes.`}</small></div><button onClick={onClose} aria-label="Cerrar"><X size={15} /></button></header>
      <div className="lv-tagmore-list">
        {done ? <p className="lv-tagmore-empty">{done}</p> : error && !plan ? <p className="lv-tagmore-empty">{error}</p>
          : !plan ? <p className="lv-tagmore-empty"><LoaderCircle size={14} className="spin" /> Comparando…</p>
          : !ordered.length ? <p className="lv-tagmore-empty">Tus etiquetas ya están en orden.</p>
          : ordered.map(([key, group]) => <section key={key} className="lv-tidy-group">
            <h3><button onClick={() => toggle(group.items.map((item) => item.id))} title="Marcar o desmarcar el grupo">{key === REMOVED ? "Quitar" : <>Quedan en <b>{group.name}</b></>}<small>{group.items.length}</small></button></h3>
            <div>{group.items.map((item) => { const on = chosen.has(item.id); return <button key={item.id} className={on ? "on" : ""} aria-pressed={on} title={item.reason} onClick={() => toggle([item.id])}>{on && <Check size={11} />}{item.name}{item.uses > 1 && <small>{item.uses}</small>}</button>; })}</div>
          </section>)}
      </div>
      <footer>{error && plan ? <small className="error">{error}</small> : undo && <small>{done ? "" : `Última vez: ${undo.count} cambios. `}<button className="link" disabled={busy} onClick={() => void revert()}>Deshacer</button></small>}
        {done || !plan?.changes.length ? <button className="primary" onClick={onClose}>Cerrar</button> : <><button className="ghost" onClick={onClose}>Cancelar</button><button className="primary" disabled={busy || !chosen.size} onClick={() => void apply()}>{busy ? "Ordenando…" : `Aceptar (${chosen.size})`}</button></>}
      </footer>
    </div>
  </div>, document.body);
}
