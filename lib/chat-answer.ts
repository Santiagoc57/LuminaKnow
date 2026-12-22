import type { Citation } from "./types";

// Las respuestas se guardan como texto con secciones marcadas (@@GUARDADOS…). Si la IA no las usa, o el chat es antiguo, todo queda en «body».
export type AnswerPick = { refs: number[]; label: string; reason: string };
export type ParsedAnswer = { topic: string; body: string; picks: AnswerPick[]; related: AnswerPick[]; missing: string; next: string[] };
export type AnswerSource = { videoId: string; title: string; url: string; sourceType: Citation["sourceType"]; refs: number[]; citations: Citation[] };
export type ResolvedPick = { source: AnswerSource; label: string; reason: string };

const SECTION = /^[\s#*_]*@@\s*(TEMA|GUARDADOS|RELACIONADOS|FALTA|SEGUIR)\b[\s*_:]*(.*)$/i;
const BULLET = /^\s*(?:[-•*]|\d+[.)])\s+/;
const MARKS = /\[S\d+[^\]]*\]/g;

export const ANSWER_FORMAT = `Escribe la respuesta con estas partes, en este orden. Las líneas que empiezan por @@ se copian tal cual:
@@TEMA
El tema de la conversación en una frase corta, bien escrita y sin citas (máximo 70 caracteres). Corrige las faltas de la pregunta.
@@RESPUESTA
Primero la conclusión, en 1 a 3 frases directas. Añade más detalle solo si la pregunta lo pide: listas con «- », pasos numerados, títulos «### » o una tabla Markdown cuando pidan comparar. No repitas aquí la lista de guardados.
@@GUARDADOS
Solo si varios guardados distintos ayudan a responder. Entre 2 y 5, del más útil al menos útil, uno por línea y sin repetir el mismo título: - [S1] Función | Por qué sirve para esto, en una frase corta (máximo 110 caracteres)
La función son una o dos palabras, sin el título del guardado (por ejemplo: Inspiración, Componentes, Diseño a código). El título ya se muestra aparte: no lo escribas.
@@RELACIONADOS
Opcional, hasta 4 con el mismo formato: guardados cercanos al tema que no responden del todo.
@@FALTA
Opcional: en una frase, lo que se pidió y no está en las fuentes.
@@SEGUIR
De 2 a 3 preguntas cortas (máximo 45 caracteres) para continuar, escritas como las diría la persona, que se puedan responder con estas fuentes: - pregunta
Omite las secciones opcionales que no apliquen. Descarta las fuentes que no respondan: es mejor dar dos buenas que cinco flojas. Las líneas de una misma fuente pueden tener varias marcas [S]; usa la más relevante.`;

const clean = (text: string) => text.replace(MARKS, "").replace(/\*\*/g, "").replace(/[ \t]{2,}/g, " ").replace(/\s+([.,;:])/g, "$1").replace(/[ \t]+$/gm, "").trim();

function pickFrom(line: string): AnswerPick | null {
  const refs = [...line.matchAll(/\[S(\d+)/g)].map((match) => Number(match[1]));
  if (!refs.length) return null;
  const text = clean(line.replace(BULLET, ""));
  const cut = text.indexOf("|");
  return cut < 0 ? { refs, label: "", reason: text } : { refs, label: text.slice(0, cut).trim(), reason: text.slice(cut + 1).trim() };
}

export function parseAnswer(content: string): ParsedAnswer {
  const parts: Record<string, string[]> = { TEMA: [], RESPUESTA: [], GUARDADOS: [], RELACIONADOS: [], FALTA: [], SEGUIR: [] };
  let current = "RESPUESTA";
  for (const line of content.replace(/\r/g, "").split("\n")) {
    const heading = line.match(SECTION) || line.match(/^[\s#*_]*@@\s*(RESPUESTA)\b[\s*_:]*(.*)$/i);
    if (heading) { current = heading[1].toUpperCase(); if (heading[2]) parts[current].push(heading[2]); }
    else parts[current].push(line);
  }
  const picks = (lines: string[]) => lines.map(pickFrom).filter((pick): pick is AnswerPick => pick !== null);
  return {
    topic: clean(parts.TEMA.join(" ")).replace(/\.$/, ""),
    body: parts.RESPUESTA.join("\n").trim(),
    picks: picks(parts.GUARDADOS),
    related: picks(parts.RELACIONADOS),
    missing: parts.FALTA.join(" ").replace(/\s+/g, " ").trim().replace(BULLET, ""),
    next: parts.SEGUIR.map((line) => clean(line.replace(BULLET, ""))).filter(Boolean).slice(0, 3),
  };
}

// Las citas son de fragmentos; aquí se juntan por guardado, en el orden en que aparecen.
export function answerSources(content: string, citations: Citation[]): AnswerSource[] {
  // Los chats antiguos no guardan el número [S n]: se deduce por orden de aparición.
  const order = [...new Set([...content.matchAll(/\[S(\d+)/g)].map((match) => Number(match[1])))];
  const hasRefs = citations.some((citation) => citation.ref);
  const sources = new Map<string, AnswerSource>();
  citations.forEach((citation, index) => {
    const key = citation.videoId || citation.videoUrl || citation.label;
    const ref = hasRefs ? citation.ref : order[index];
    const source = sources.get(key) || { videoId: citation.videoId || "", title: citation.videoTitle || citation.label, url: /^https?:/i.test(citation.videoUrl || "") ? citation.videoUrl! : "", sourceType: citation.sourceType, refs: [], citations: [] };
    if (ref) source.refs.push(ref);
    source.citations.push(citation);
    sources.set(key, source);
  });
  return [...sources.values()];
}

export function resolvePicks(parsed: ParsedAnswer, sources: AnswerSource[]) {
  const used = new Set<AnswerSource>();
  const resolve = (picks: AnswerPick[]) => picks.flatMap((pick): ResolvedPick[] => {
    const source = sources.find((item) => pick.refs.some((ref) => item.refs.includes(ref)));
    if (!source || used.has(source)) return [];
    used.add(source);
    return [{ source, label: shortLabel(pick.label, source.title), reason: pick.reason }];
  });
  const picks = resolve(parsed.picks);
  return { picks, related: resolve(parsed.related) };
}

// La IA a veces repite el título en la etiqueta («Título»: inspiración): queda solo la función, y si aun así es larga, nada.
function shortLabel(label: string, title: string) {
  const text = label.replace(title, "").replace(/^[«"“][^»"”]*[»"”]/, "").replace(/^[\s:—–\-|]+|[\s:.]+$/g, "");
  return text.length > 34 ? "" : text.charAt(0).toLocaleUpperCase("es") + text.slice(1);
}

const pickLine = (pick: ResolvedPick) => `- **${pick.source.title}**${pick.reason ? `: ${pick.reason}` : ""}`;

// Respuesta legible sin marcas de sección, para el celular y las notas. «mark» decide qué queda de cada cita.
export function readableAnswer(content: string, citations: Citation[], mark: (source: AnswerSource, index: number) => string = () => "", lists = true) {
  const parsed = parseAnswer(content);
  const sources = answerSources(content, citations);
  const { picks, related } = resolvePicks(parsed, sources);
  const cite = (text: string) => text.replace(/([ \t]*)\[S(\d+)[^\]]*\]/g, (_, space: string, ref: string) => {
    const index = sources.findIndex((source) => source.refs.includes(Number(ref)));
    const shown = index < 0 ? "" : mark(sources[index], index);
    return shown && `${space}${shown}`;
  }).replace(/[ \t]+([.,:;])/g, "$1");
  return [
    cite(parsed.body),
    lists && picks.length ? `### Lo que mejor responde\n${picks.map(pickLine).join("\n")}` : "",
    lists && related.length ? `### También relacionados\n${related.map(pickLine).join("\n")}` : "",
    parsed.missing ? `**Lo que falta:** ${cite(parsed.missing)}` : "",
  ].filter(Boolean).join("\n\n");
}

const plain = (text: string) => clean(text).replace(/^#{1,4}\s+/gm, "");
const shareable = (content: string, citations: Citation[]) => {
  const parsed = parseAnswer(content);
  const sources = answerSources(content, citations);
  const { picks } = resolvePicks(parsed, sources);
  return { parsed, items: picks.length ? picks : sources.map((source) => ({ source, label: "", reason: "" })) };
};

// Mensaje para enviar a alguien: qué es, qué concluir y qué mirar.
export function briefForPerson(content: string, citations: Citation[]) {
  const { parsed, items } = shareable(content, citations);
  return [
    parsed.topic ? `Te comparto unas referencias sobre: ${parsed.topic}.` : "Te comparto unas referencias que pueden servirte.",
    plain(parsed.body),
    items.length ? `Qué mirar:\n\n${items.map(({ source, reason }, index) => [`${index + 1}. ${source.title}`, reason && `   ${reason}`, source.url && `   ${source.url}`].filter(Boolean).join("\n")).join("\n\n")}` : "",
    parsed.missing ? `Ten en cuenta: ${plain(parsed.missing)}` : "",
  ].filter(Boolean).join("\n\n");
}

// Contexto para pegar en otra IA: objetivo, contenido de cada fuente, vacíos y cómo usarlo.
export function briefForAI(content: string, citations: Citation[], questions: string[], details: (videoId: string) => string[] = () => []) {
  const { parsed, items } = shareable(content, citations);
  const sources = items.map(({ source, reason }, index) => {
    const facts = details(source.videoId).filter(Boolean);
    const says = facts.length ? facts : source.citations.map((citation) => citation.text.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 2);
    return [`### ${index + 1}. ${source.title}`, source.url ? `- Enlace: ${source.url}` : "- Enlace: no tiene (archivo o nota personal)", reason && `- Por qué importa: ${reason}`, says.length && `- Qué dice:\n${says.map((item) => `  - ${item}`).join("\n")}`].filter(Boolean).join("\n");
  });
  return [
    `# Contexto${parsed.topic ? `: ${parsed.topic}` : ""}`,
    // «¿Y cuál es mejor?» no se entiende sola: van también las preguntas anteriores.
    questions.length > 1 ? `## Mis preguntas, en orden\n${questions.map((question, index) => `${index + 1}. ${question.trim()}`).join("\n")}` : `## Mi pregunta\n${questions[0]?.trim() || parsed.topic}`,
    `## Lo que sé hasta ahora\n${plain(parsed.body)}`,
    sources.length ? `## Fuentes que guardé\n\n${sources.join("\n\n")}` : "",
    parsed.missing ? `## Lo que falta\n${plain(parsed.missing)}` : "",
    "## Cómo usar esto\nParte de estas fuentes y ábrelas si puedes. Separa lo que dicen de lo que aportes tú, y pregúntame lo que te falte antes de darlo por hecho.",
  ].filter(Boolean).join("\n\n");
}

export type ChatHistoryItem = { role: "user" | "assistant"; content: string; citations: Citation[] };

// Últimos mensajes para que la IA entienda «¿y cuál es mejor?». Los números [S n] cambian en cada pregunta: van los títulos.
export function historyText(history: ChatHistoryItem[]) {
  return history.slice(-6).map((item) => {
    if (item.role === "user") return `PERSONA: ${item.content.slice(0, 800)}`;
    return `LUMINA: ${readableAnswer(item.content, item.citations, (source) => `(«${source.title}»)`).slice(0, 1_800)}`;
  }).join("\n\n");
}
