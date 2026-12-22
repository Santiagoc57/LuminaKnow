"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { ArrowUpRight, Bookmark, Check, ChevronRight, LoaderCircle, Sparkles, UserRound } from "lucide-react";
import { answerSources, briefForAI, briefForPerson, parseAnswer, readableAnswer, resolvePicks, type AnswerSource, type ResolvedPick } from "@/lib/chat-answer";
import type { AppVideo, Citation, ConversationMessage } from "@/lib/types";
import { formatTimestamp } from "@/lib/utils";

const BULLET = /^\s*[-•*]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line: string) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

// Líneas seguidas que cumplen lo mismo, desde una posición.
function run(lines: string[], from: number, matches: (line: string) => boolean) {
  const end = lines.findIndex((line, index) => index >= from && !matches(line));
  return lines.slice(from, end < 0 ? undefined : end);
}

// Texto de la IA con formato: párrafos, títulos, listas, tablas, **negritas** y citas [S n] como números que abren su guardado.
function AnswerText({ content, sources, onOpen }: { content: string; sources: AnswerSource[]; onOpen: (source: AnswerSource) => void }) {
  const inline = (text: string): ReactNode[] => text.split(/(\*\*[^*]+\*\*|`[^`]+`|(?:\[S\d+[^\]]*\][ \t]*)+)/g).filter(Boolean).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={index}>{inline(part.slice(2, -2))}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>;
    if (/^\[S\d/.test(part)) {
      const numbers = [...new Set([...part.matchAll(/\[S(\d+)/g)].map((match) => sources.findIndex((source) => source.refs.includes(Number(match[1])))))].filter((number) => number >= 0);
      return <span key={index} className="cite-group">{numbers.map((number) => <button key={number} type="button" className="cite-num" title={sources[number].title} aria-label={`Abrir ${sources[number].title}`} onClick={() => onOpen(sources[number])}>{number + 1}</button>)}</span>;
    }
    return part;
  });

  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let at = 0;
  const special = (line: string, next = "") => !line.trim() || /^#{1,6}\s/.test(line) || BULLET.test(line) || NUMBER.test(line) || (line.includes("|") && TABLE_RULE.test(next) && next.includes("-"));
  while (at < lines.length) {
    const line = lines[at];
    const key = at;
    if (!line.trim()) { at += 1; continue; }
    const heading = line.match(/^#{1,6}\s+(.*)$/) || line.match(/^\s*\*\*([^*]+)\*\*:?\s*$/);
    if (heading) { blocks.push(<h4 key={key}>{inline(heading[1])}</h4>); at += 1; continue; }
    if (line.includes("|") && TABLE_RULE.test(lines[at + 1] || "")) {
      const table = run(lines, at, (item) => item.includes("|"));
      const [head, , ...rows] = table;
      at += table.length;
      blocks.push(<div key={key} className="answer-table"><table><thead><tr>{cells(head).map((cell, index) => <th key={index}>{inline(cell)}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={index}>{cells(row).map((cell, column) => <td key={column}>{inline(cell)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    if (BULLET.test(line)) { const items = run(lines, at, (item) => BULLET.test(item)); at += items.length; blocks.push(<ul key={key}>{items.map((item, index) => <li key={index}>{inline(item.replace(BULLET, ""))}</li>)}</ul>); continue; }
    if (NUMBER.test(line)) { const items = run(lines, at, (item) => NUMBER.test(item)); at += items.length; blocks.push(<ol key={key} start={Number(line.match(/\d+/)?.[0] || 1)}>{items.map((item, index) => <li key={index}>{inline(item.replace(NUMBER, ""))}</li>)}</ol>); continue; }
    const paragraph = [line];
    at += 1;
    while (at < lines.length && !special(lines[at], lines[at + 1])) { paragraph.push(lines[at]); at += 1; }
    blocks.push(<p key={key}>{paragraph.map((item, index) => <span key={index}>{index > 0 && <br />}{inline(item)}</span>)}</p>);
  }
  return <div className="answer-text">{blocks}</div>;
}

function kindName(source: AnswerSource) {
  if (source.url === "" ) return "Nota o archivo";
  return source.sourceType === "x" ? "X" : source.sourceType === "reddit" ? "Reddit" : source.sourceType === "web" ? "Artículo" : source.sourceType === "youtube" ? "YouTube" : "Guardado";
}

// Momentos exactos del video citados: llevan al original en ese segundo.
function moments(source: AnswerSource) {
  if (source.sourceType !== "youtube" || !source.url) return [];
  const seen = new Set<number>();
  return source.citations.filter((citation) => citation.sourceKind === "transcript" && !seen.has(Math.floor(citation.startSeconds)) && seen.add(Math.floor(citation.startSeconds))).slice(0, 4)
    .map((citation) => ({ label: formatTimestamp(citation.startSeconds), href: `${source.url}${source.url.includes("?") ? "&" : "?"}t=${Math.floor(citation.startSeconds)}s` }));
}

function SourceCard({ pick, number, video, onOpen }: { pick: ResolvedPick; number: number; video?: AppVideo; onOpen: (source: AnswerSource) => void }) {
  const { source } = pick;
  const times = moments(source);
  return <li className="answer-source">
    <button type="button" className="answer-source-open" onClick={() => onOpen(source)}>
      <span className="answer-source-art" style={video?.thumbnailUrl ? { backgroundImage: `url("${video.thumbnailUrl}")` } : undefined}>{!video?.thumbnailUrl && kindName(source)}</span>
      <span className="answer-source-text"><span className="answer-source-label"><b className="cite-num">{number}</b>{pick.label || kindName(source)}</span><strong>{source.title}</strong>{pick.reason && <small>{pick.reason}</small>}</span>
    </button>
    {times.length > 0 && <span className="answer-source-times">{times.map((time) => <a key={time.href} href={time.href} target="_blank" rel="noreferrer" title="Ver ese momento en YouTube">{time.label}</a>)}</span>}
    {source.url && <a className="answer-source-original" href={source.url} target="_blank" rel="noreferrer" title="Abrir el original" aria-label={`Abrir el original de ${source.title}`}><ArrowUpRight size={15} /></a>}
  </li>;
}

function ActionButton({ icon, label, done, title, run }: { icon: ReactNode; label: string; done: string; title: string; run: () => Promise<unknown> }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const click = async () => {
    setState("busy");
    try { await run(); setState("done"); } catch { setState("error"); }
    window.setTimeout(() => setState("idle"), 2_600);
  };
  return <button type="button" className={`answer-save ${state}`} disabled={state === "busy"} title={title} onClick={() => void click()}>
    {state === "busy" ? <LoaderCircle className="spin" size={12} /> : state === "done" ? <Check size={12} /> : icon}{state === "done" ? done : state === "error" ? "No se pudo · reintentar" : label}
  </button>;
}

// Guarda una respuesta como nota en tu biblioteca, con sus fuentes al final.
async function saveAsNote(content: string, citations: Citation[], question: string) {
  const sources = answerSources(content, citations);
  const topic = parseAnswer(content).topic;
  const title = topic || (question || "Respuesta de LUMINA").slice(0, 90);
  const body = readableAnswer(content, citations, (_, index) => `[${index + 1}]`);
  const list = sources.map((source, index) => `${index + 1}. ${source.title}${source.url ? ` — ${source.url}` : ""}`).join("\n");
  const response = await fetch("/api/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: `# ${title}\n\n${question ? `> ${question}\n\n` : ""}${body}${list ? `\n\n## Fuentes\n${list}` : ""}` }) });
  if (!response.ok) throw new Error("No se pudo guardar la nota.");
}

export function ChatAnswer({ message, questions, videos, last, onOpenSource, onAsk }: {
  message: ConversationMessage;
  questions: string[];
  videos: AppVideo[];
  last: boolean;
  onOpenSource: (id: string) => void;
  onAsk: (question: string) => void;
}) {
  const { content, citations } = message;
  const question = questions.at(-1) || "";
  const parsed = parseAnswer(content);
  const sources = answerSources(content, citations);
  const { picks, related } = resolvePicks(parsed, sources);
  const videoOf = (source: AnswerSource) => videos.find((video) => video.id === source.videoId);
  // Si el guardado ya no existe en LUMINA, queda su enlace original.
  const open = (source: AnswerSource) => { if (videoOf(source)) onOpenSource(source.videoId); else if (source.url) window.open(source.url, "_blank", "noopener"); };
  const shown = new Set([...picks, ...related].map((pick) => pick.source));
  // Lo citado en el texto que no quedó en ninguna lista también se puede abrir.
  const others = sources.filter((source) => !shown.has(source)).map((source): ResolvedPick => ({ source, label: "", reason: "" }));
  const extra = picks.length ? [...related, ...others] : related.length ? related : [];
  const cards = (list: ResolvedPick[]) => <ul className="answer-sources">{list.map((pick) => <SourceCard key={pick.source.videoId || pick.source.title} pick={pick} number={sources.indexOf(pick.source) + 1} video={videoOf(pick.source)} onOpen={open} />)}</ul>;
  const details = (id: string) => { const summary = videos.find((video) => video.id === id)?.summary; return summary ? [summary.gist, ...(summary.keyPoints || []).slice(0, 3).map((point) => point.text)] : []; };

  return <div className="chat-answer">
    <AnswerText content={parsed.body} sources={sources} onOpen={open} />
    {picks.length > 0 && <section><h5>Lo que mejor responde</h5>{cards(picks)}</section>}
    {parsed.missing && <div className="answer-missing"><b>Lo que falta</b><AnswerText content={parsed.missing} sources={sources} onOpen={open} /></div>}
    {extra.length > 0 && <details className="answer-more"><summary><ChevronRight size={14} />También relacionados · {extra.length}</summary>{cards(extra)}</details>}
    {!picks.length && others.length > 0 && <details className="answer-more" open={others.length <= 3}><summary><ChevronRight size={14} />Fuentes · {others.length}</summary>{cards(others)}</details>}
    <div className="answer-actions">
      <ActionButton icon={<UserRound size={12} />} label="Copiar para una persona" done="Copiado" title="Un mensaje breve con los enlaces y por qué mirar cada uno" run={() => navigator.clipboard.writeText(briefForPerson(content, citations))} />
      <ActionButton icon={<Sparkles size={12} />} label="Copiar para una IA" done="Copiado" title="Tu pregunta, lo que dice cada fuente, los enlaces y lo que falta" run={() => navigator.clipboard.writeText(briefForAI(content, citations, questions.slice(-5), details))} />
      <ActionButton icon={<Bookmark size={12} />} label="Guardar como nota" done="Guardada en tu biblioteca" title="Guardar esta respuesta como nota en tu biblioteca" run={() => saveAsNote(content, citations, question)} />
    </div>
    {last && parsed.next.length > 0 && <section className="answer-next"><h5>Sigue por aquí</h5><div>{parsed.next.map((item) => <button key={item} type="button" onClick={() => onAsk(item)}>{item}</button>)}</div></section>}
  </div>;
}
