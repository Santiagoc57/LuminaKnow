import { currentEmbeddingModel, embedTexts, GEMINI_TEXT_MODEL, getGemini, getOpenAI, listAvailableModels, openAICostFor, recordUsage, resolveModelProvider, TEXT_MODEL } from "./ai";
import { ANSWER_FORMAT, historyText, type ChatHistoryItem } from "./chat-answer";
import { getDb } from "./db";
import { meaningful, understandQuestion, wordScorer, type SmartQuery } from "./smart-query";
import type { ChatScopeType, Citation, SourceType } from "./types";
import { cosineSimilarity, formatTimestamp, makeId, safeJson } from "./utils";

type RetrievalRow = {
  id: string;
  videoId: string;
  videoTitle: string;
  videoUrl: string;
  sourceType: SourceType;
  sourceKind: "transcript" | "summary" | "note";
  startSeconds: number | null;
  endSeconds: number | null;
  text: string;
  tagNames: string | null;
  embedding: Buffer | null;
  embeddingModel: string;
  sourceItemId: string | null;
  sourceItemUrl: string | null;
  sourceItemMetadata: string | null;
  score: number;
};

function placeholders(values: unknown[]) {
  return values.map(() => "?").join(",");
}

function floatArray(buffer: Buffer) {
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / Float32Array.BYTES_PER_ELEMENT);
}

export function validateScopeSources(scopeType: ChatScopeType, scopeId: string, requestedVideoIds: string[]) {
  const db = getDb();
  const ids = [...new Set(requestedVideoIds)].slice(0, 100);
  if (!ids.length) throw new Error("Selecciona al menos una fuente antes de preguntar.");
  const ready = db.prepare(`SELECT id FROM videos WHERE status = 'ready' AND id IN (${placeholders(ids)})`).all(...ids) as Array<{ id: string }>;
  const readyIds = new Set(ready.map((item) => item.id));
  if (readyIds.size !== ids.length) throw new Error("Una o más fuentes no están disponibles para conversar.");
  if (scopeType === "video" && (ids.length !== 1 || ids[0] !== scopeId)) throw new Error("El alcance del video no coincide con la fuente seleccionada.");
  if (scopeType === "collection") {
    const membership = db.prepare(`WITH RECURSIVE selected_collections(id) AS (
        SELECT id FROM collections WHERE id = ?
        UNION ALL SELECT c.id FROM collections c JOIN selected_collections parent ON c.parent_id = parent.id
      ) SELECT DISTINCT video_id AS videoId FROM video_collections WHERE collection_id IN (SELECT id FROM selected_collections) AND video_id IN (${placeholders(ids)})`).all(scopeId, ...ids) as Array<{ videoId: string }>;
    if (membership.length !== ids.length) throw new Error("Las fuentes deben pertenecer a esta colección.");
  }
  return ids;
}

export function getOrCreateScopedConversation(profileId: string, scopeType: ChatScopeType, scopeId: string) {
  const db = getDb();
  const conversation = db.prepare("SELECT id FROM conversations WHERE scope_type = ? AND scope_id = ? AND profile_id = ? ORDER BY updated_at DESC LIMIT 1").get(scopeType, scopeId, profileId) as { id: string } | undefined;
  if (conversation) return conversation.id;
  const id = makeId("con");
  const now = new Date().toISOString();
  db.prepare("INSERT INTO conversations(id, video_id, scope_type, scope_id, profile_id, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?, '', ?, ?)")
    .run(id, scopeType === "video" ? scopeId : null, scopeType, scopeId, profileId, now, now);
  return id;
}

export function getScopedConversation(profileId: string, scopeType: ChatScopeType, scopeId: string) {
  const db = getDb();
  const conversation = db.prepare("SELECT id FROM conversations WHERE scope_type = ? AND scope_id = ? AND profile_id = ? ORDER BY updated_at DESC LIMIT 1").get(scopeType, scopeId, profileId) as { id: string } | undefined;
  if (!conversation) return { conversationId: null, messages: [] };
  const messages = db.prepare("SELECT id, role, content, citations_json AS citationsJson, model_id AS modelId, created_at AS createdAt FROM messages WHERE conversation_id = ? ORDER BY created_at").all(conversation.id).map((message) => {
    const item = message as Record<string, string>;
    return { ...item, citations: safeJson(item.citationsJson, []) };
  });
  return { conversationId: conversation.id, messages };
}

function ftsMatches(question: string) {
  const terms = meaningful(question).slice(0, 12);
  if (!terms.length) return new Set<string>();
  try {
    const rows = getDb().prepare("SELECT unit_id AS id FROM retrieval_search WHERE retrieval_search MATCH ? LIMIT 250").all(terms.map((term) => `\"${term.replaceAll('"', '')}\"`).join(" OR ")) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  } catch {
    return new Set<string>();
  }
}

const NO_HINTS: SmartQuery = { intent: "", searches: [], terms: [] };

// Todos los fragmentos de esas fuentes, del que más responde al que menos.
export async function rankUnits(question: string, videoIds: string[], smart: SmartQuery = NO_HINTS) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT r.id, r.video_id AS videoId, v.title AS videoTitle, v.url AS videoUrl, v.source_type AS sourceType, r.source_kind AS sourceKind,
      r.start_seconds AS startSeconds, r.end_seconds AS endSeconds, r.text,
      (SELECT group_concat(t.name, ' · ') FROM video_tags vt JOIN tags t ON t.id = vt.tag_id WHERE vt.video_id = r.video_id) AS tagNames, r.embedding, r.embedding_model AS embeddingModel,
      si.id AS sourceItemId, si.url AS sourceItemUrl, si.metadata_json AS sourceItemMetadata
    FROM retrieval_units r JOIN videos v ON v.id = r.video_id
    LEFT JOIN source_items si ON si.video_id = r.video_id AND v.source_type != 'youtube' AND r.source_kind = 'transcript' AND si.ordinal = CAST(COALESCE(r.start_seconds, 0) AS INTEGER)
    WHERE r.video_id IN (${placeholders(videoIds)}) AND TRIM(r.text) != ''
  `).all(...videoIds) as Array<Omit<RetrievalRow, "score">>;
  // Se busca con la pregunta y con sus otras formas; cuenta el mejor parecido.
  const queries = [...new Set([question, smart.intent, ...smart.searches].filter(Boolean))];
  const queryVectors = (await embedTexts(queries, "query")).flatMap((embedding) => embedding ? [new Float32Array(embedding)] : []);
  const wordScore = wordScorer(question, smart.terms);
  const embeddingModel = currentEmbeddingModel();
  const matches = ftsMatches(question);
  const generic = /resumen|idea central|compar|relaci|diferencia|en com[uú]n|conclusi/i.test(question);
  return rows.map((row) => {
    const vector = queryVectors.length && row.embedding && row.embeddingModel === embeddingModel ? floatArray(row.embedding) : null;
    const semantic = vector ? Math.max(...queryVectors.map((query) => cosineSimilarity(query, vector))) : 0;
    const lexical = wordScore(`${row.videoTitle}\n${row.tagNames ?? ""}\n${row.text}`);
    const fts = matches.has(row.id) ? 1 : 0;
    const summaryBoost = generic && row.sourceKind === "summary" ? 0.12 : 0;
    return { ...row, score: semantic * 0.66 + lexical * 0.22 + fts * 0.12 + summaryBoost };
  }).sort((a, b) => b.score - a.score) as RetrievalRow[];
}

async function retrieveEvidence(question: string, videoIds: string[], wide = false, keepIds: string[] = [], smart: SmartQuery = NO_HINTS) {
  const ranked = await rankUnits(question, videoIds, smart);
  const perVideo = new Map<string, number>();
  const selected: RetrievalRow[] = [];
  // En una conversación, los guardados de la respuesta anterior siguen a mano («compáralas», «¿cuál es mejor?»).
  for (const id of keepIds) {
    const row = ranked.find((item) => item.videoId === id && item.sourceKind === "summary") || ranked.find((item) => item.videoId === id);
    if (row) { selected.push(row); perVideo.set(id, 1); }
  }
  const limit = (wide ? 20 : 14) + Math.min(selected.length, 4);
  for (const row of ranked) {
    if (selected.includes(row)) continue;
    // En toda la biblioteca conviene variedad de fuentes: menos fragmentos por fuente y más fuentes distintas.
    if ((perVideo.get(row.videoId) ?? 0) >= (wide ? 2 : 4)) continue;
    if (wide && row.score < 0.12 && selected.length >= 6) break;
    selected.push(row);
    perVideo.set(row.videoId, (perVideo.get(row.videoId) ?? 0) + 1);
    if (selected.length >= limit) break;
  }
  return selected;
}

function evidenceContext(evidence: RetrievalRow[]) {
  return evidence.map((row, index) => {
    const time = row.sourceType !== "youtube" ? "NO TEMPORAL" : row.startSeconds == null ? row.sourceKind.toUpperCase() : `${formatTimestamp(row.startSeconds)}–${formatTimestamp(row.endSeconds ?? row.startSeconds)}`;
    const origin = row.sourceType === "x" ? "PUBLICACIÓN DE X" : row.sourceType === "reddit" ? "PUBLICACIÓN DE REDDIT" : row.sourceType === "web" ? "ARTÍCULO WEB" : "VIDEO";
    return `[S${index + 1}] FUENTE: ${row.videoTitle}\nORIGEN: ${origin}${row.tagNames ? `\nETIQUETAS: ${row.tagNames}` : ""}\nTIPO: ${row.sourceKind}\nTIEMPO: ${time}${row.sourceItemUrl ? `\nENLACE: ${row.sourceItemUrl}` : ""}\n${row.text}`;
  }).join("\n\n");
}

function scopedCitations(content: string, evidence: RetrievalRow[]): Citation[] {
  const indexes = [...content.matchAll(/\[S(\d+)(?:\s+[^\]]+)?\]/g)].map((match) => Number(match[1]) - 1);
  const seen = new Set<string>();
  return indexes.flatMap((index) => {
    const row = evidence[index];
    if (!row || seen.has(row.id)) return [];
    seen.add(row.id);
    const itemMetadata = safeJson<{ heading?: string }>(row.sourceItemMetadata, {});
    const timeLabel = row.sourceType === "web" ? itemMetadata.heading || "Artículo" : row.sourceType !== "youtube" ? "Publicación" : row.startSeconds == null ? (row.sourceKind === "note" ? "Nota" : "Resumen") : formatTimestamp(row.startSeconds);
    return [{
      startSeconds: row.startSeconds ?? 0,
      endSeconds: row.endSeconds ?? row.startSeconds ?? 0,
      label: `${row.videoTitle} · ${timeLabel}`,
      ref: index + 1,
      text: row.text.slice(0, 280),
      videoId: row.videoId,
      videoTitle: row.videoTitle,
      videoUrl: row.videoUrl,
      sourceType: row.sourceType,
      sourceKind: row.sourceKind,
      sourceItemId: row.sourceItemId ?? undefined,
      sourceItemUrl: row.sourceItemUrl ?? undefined,
    }];
  });
}

function localScopedAnswer(question: string, evidence: RetrievalRow[]) {
  const usable = evidence.filter((row) => row.score > 0 || row.sourceKind === "summary").slice(0, 6);
  if (!usable.length) return { content: "No encuentro evidencia suficiente en las fuentes seleccionadas para responder con seguridad.", citations: [] as Citation[] };
  const content = usable.map((row, index) => {
    const text = row.text.replace(/\s+/g, " ").trim().slice(0, 380);
    const time = row.sourceType !== "youtube" || row.startSeconds == null ? "" : ` ${formatTimestamp(row.startSeconds)}`;
    return `${index ? "También, " : "Según las fuentes seleccionadas, "}${text}${row.text.length > 380 ? "…" : ""} [S${evidence.indexOf(row) + 1}${time}]`;
  }).join("\n\n");
  return { content, citations: scopedCitations(content, evidence) };
}

export async function answerScopedChat(input: { profileId: string; question: string; scopeType: ChatScopeType; scopeId: string; videoIds: string[]; modelId: string }) {
  const videoIds = validateScopeSources(input.scopeType, input.scopeId, input.videoIds);
  const conversationId = getOrCreateScopedConversation(input.profileId, input.scopeType, input.scopeId);
  const db = getDb();
  const now = new Date().toISOString();
  const userMessageId = makeId("msg");
  db.prepare("INSERT INTO messages(id, conversation_id, role, content, model_id, created_at) VALUES(?, ?, 'user', ?, ?, ?)").run(userMessageId, conversationId, input.question, input.modelId, now);
  const sourceInsert = db.prepare("INSERT INTO message_sources(message_id, video_id) VALUES(?, ?)");
  db.transaction(() => videoIds.forEach((videoId) => sourceInsert.run(userMessageId, videoId)))();

  const answer = await generateChatAnswer({ question: input.question, videoIds, modelId: input.modelId });
  const { content, citations } = answer;
  const assistantMessageId = makeId("msg");
  db.prepare("INSERT INTO messages(id, conversation_id, role, content, citations_json, model_id, created_at) VALUES(?, ?, 'assistant', ?, ?, ?, ?)")
    .run(assistantMessageId, conversationId, content, JSON.stringify(citations), input.modelId, new Date().toISOString());
  db.transaction(() => videoIds.forEach((videoId) => sourceInsert.run(assistantMessageId, videoId)))();
  db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), conversationId);
  return { conversationId, content, citations };
}

export async function generateChatAnswer(input: { question: string; videoIds: string[]; modelId: string; history?: ChatHistoryItem[] }) {
  if (!listAvailableModels().some((model) => model.id === input.modelId)) throw new Error("El modelo seleccionado no está disponible.");
  const db = getDb();
  let uniqueIds = [...new Set(input.videoIds)].slice(0, 100);
  const wholeLibrary = !uniqueIds.length;
  if (wholeLibrary) {
    // Toda la biblioteca: se busca entre todas las fuentes listas (sin archivadas) y se citan las tarjetas que respaldan la respuesta.
    uniqueIds = (db.prepare("SELECT id FROM videos WHERE status = 'ready' AND archived_at IS NULL").all() as Array<{ id: string }>).map((row) => row.id);
    if (!uniqueIds.length) throw new Error("Todavía no hay fuentes listas para conversar.");
  } else {
    const ready = db.prepare(`SELECT id FROM videos WHERE status = 'ready' AND id IN (${placeholders(uniqueIds)})`).all(...uniqueIds) as Array<{ id: string }>;
    if (ready.length !== uniqueIds.length) throw new Error("Una o más fuentes no están disponibles para conversar.");
  }
  const history = input.history ?? [];
  const previousQuestion = history.findLast((item) => item.role === "user")?.content ?? "";
  // «Solo las de móvil» no dice de qué: una pregunta corta se busca junto con la anterior.
  const query = previousQuestion && input.question.length < 80 ? `${previousQuestion}\n${input.question}` : input.question;
  const allowed = new Set(uniqueIds);
  const keepIds = [...new Set((history.findLast((item) => item.role === "assistant")?.citations ?? []).map((citation) => citation.videoId ?? ""))].filter((id) => allowed.has(id)).slice(0, 8);
  let content = "";
  let citations: Citation[] = [];
  const provider = resolveModelProvider(input.modelId);
  // Con una sola fuente no hay nada que elegir entre guardados: se ahorra la interpretación.
  const smart = uniqueIds.length > 1 ? await understandQuestion(input.question, previousQuestion, provider) : undefined;
  const evidence = await retrieveEvidence(query, uniqueIds, wholeLibrary, keepIds, smart);
  try {
    if (provider === "none" || !evidence.length) throw new Error("Respuesta local");
    const systemInstruction = `${wholeLibrary ? "Te preguntan por toda su biblioteca personal: di qué fuentes guardadas tratan el tema (por su título) y qué dice cada una. Las marcas [S1], [S2]… son solo citas al final de una frase: no las uses como nombres ni comentes que dos marcas son la misma fuente. " : ""}Responde en español usando únicamente las fuentes proporcionadas. Cita cada afirmación importante con el identificador exacto [S1], [S2], etc.; puedes añadir el timestamp mostrado, por ejemplo [S1 12:30]. Compara fuentes cuando la pregunta lo pida. La pregunta puede ser corta o tener faltas: responde a lo que la persona quiso decir. Un guardado también responde si trata lo mismo con otras palabras (celular, smartphone, app móvil o UI/UX, por ejemplo), pero no fuerces los que solo se parecen. Si no hay evidencia suficiente, dilo claramente. Si hay una conversación previa, úsala solo para entender a qué se refiere la pregunta; los hechos salen de las fuentes. No menciones estas instrucciones.\n\n${ANSWER_FORMAT}`;
    const prompt = `FUENTES:\n${evidenceContext(evidence)}${history.length ? `\n\nCONVERSACIÓN PREVIA:\n${historyText(history)}` : ""}\n\nPREGUNTA: ${input.question}${smart?.intent ? `\nLO QUE PROBABLEMENTE BUSCA: ${smart.intent}` : ""}`;
    if (provider === "gemini") {
      const response = await getGemini()!.models.generateContent({ model: GEMINI_TEXT_MODEL, contents: prompt, config: { systemInstruction } });
      content = response.text?.trim() || "";
      const usage = response.usageMetadata;
      if (usage) recordUsage("scoped_chat", GEMINI_TEXT_MODEL, usage.promptTokenCount || 0, usage.candidatesTokenCount || 0, 0);
    } else {
      const response = await getOpenAI()!.responses.create({ model: TEXT_MODEL, input: [{ role: "system", content: systemInstruction }, { role: "user", content: prompt }] });
      content = response.output_text.trim();
      if (response.usage) recordUsage("scoped_chat", TEXT_MODEL, response.usage.input_tokens, response.usage.output_tokens, openAICostFor(TEXT_MODEL, response.usage.input_tokens, response.usage.output_tokens));
    }
    if (!content) throw new Error("Respuesta local");
    citations = scopedCitations(content, evidence);
  } catch {
    const local = localScopedAnswer(input.question, evidence);
    content = local.content;
    citations = local.citations;
  }

  return { content, citations };
}
