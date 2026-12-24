import { embedTexts, currentEmbeddingModel, hasAIKey } from "./ai";
import { getDb } from "./db";
import { cosineSimilarity } from "./utils";

// Búsqueda por significado: compara la pregunta con las «huellas» (embeddings) de resúmenes, transcripciones,
// notas y descripciones de imágenes. Encuentra «sillas de roble» al buscar «madera» aunque la palabra no aparezca.
const queryCache = new Map<string, Float32Array>();
const MIN_SCORE = Number(process.env.LUMINA_SEMANTIC_MIN_SCORE ?? 0.65);
// Si hay una coincidencia muy fuerte, solo se muestran las que están cerca de ella.
const RELATIVE_WINDOW = 0.08;

function vector(buffer: Buffer) {
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / Float32Array.BYTES_PER_ELEMENT);
}

async function queryVector(query: string) {
  const key = query.trim().toLocaleLowerCase("es");
  const cached = queryCache.get(key);
  if (cached) return cached;
  const [embedding] = await embedTexts([query], "query");
  if (!embedding) return null;
  const result = new Float32Array(embedding);
  queryCache.set(key, result);
  if (queryCache.size > 300) queryCache.delete(queryCache.keys().next().value!);
  return result;
}

// Por defecto la búsqueda por significado corre en este Mac (sin internet ni Gemini).
// LUMINA_SEMANTIC_PROVIDER=gemini vuelve a usar las huellas de Gemini.
const LOCAL_MIN_SCORE = Number(process.env.LUMINA_LOCAL_MIN_SCORE ?? 0.84);
const LOCAL_WINDOW = 0.035;
let lastSync = 0;

async function localSearch(query: string, limit: number) {
  const { embedLocal, syncLocalVectors } = await import("./local-embeddings");
  if (Date.now() - lastSync > 20_000) { await syncLocalVectors(); lastSync = Date.now(); }
  const [target] = await embedLocal([query], "query");
  const rows = getDb().prepare("SELECT l.video_id AS videoId, l.vector FROM local_vectors l JOIN videos v ON v.id = l.video_id WHERE v.archived_at IS NULL").all() as Array<{ videoId: string; vector: Buffer }>;
  const goal = new Float32Array(target);
  const best = new Map<string, number>();
  for (const row of rows) {
    const score = cosineSimilarity(goal, vector(row.vector));
    if (score > (best.get(row.videoId) ?? -1)) best.set(row.videoId, score);
  }
  const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
  const cutoff = Math.max(LOCAL_MIN_SCORE, (ranked[0]?.[1] ?? 0) - LOCAL_WINDOW);
  return ranked.filter(([, score]) => score >= cutoff).slice(0, limit).map(([id, score]) => ({ id, score: Math.round(score * 1000) / 1000 }));
}

export async function semanticSearch(query: string, limit = 40) {
  if (query.trim().length < 3) return [];
  if ((process.env.LUMINA_SEMANTIC_PROVIDER || "local") === "local") {
    try { return await localSearch(query, limit); }
    catch { /* sin modelo local (por ejemplo, sin haberlo descargado): se intenta con Gemini */ }
  }
  if (!hasAIKey()) return [];
  const model = currentEmbeddingModel();
  const target = await queryVector(query);
  if (!target) return [];
  const rows = getDb().prepare(`
    SELECT r.video_id AS videoId, r.embedding FROM retrieval_units r JOIN videos v ON v.id = r.video_id
    WHERE r.embedding IS NOT NULL AND r.embedding_model = ? AND v.archived_at IS NULL
  `).all(model) as Array<{ videoId: string; embedding: Buffer }>;
  const best = new Map<string, number>();
  for (const row of rows) {
    const candidate = vector(row.embedding);
    if (candidate.length !== target.length) continue;
    const score = cosineSimilarity(target, candidate);
    if (score > (best.get(row.videoId) ?? -1)) best.set(row.videoId, score);
  }
  const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
  const cutoff = Math.max(MIN_SCORE, (ranked[0]?.[1] ?? 0) - RELATIVE_WINDOW);
  return ranked.filter(([, score]) => score >= cutoff).slice(0, limit).map(([id, score]) => ({ id, score: Math.round(score * 1000) / 1000 }));
}

// «Parecidos»: otras fuentes de tu biblioteca que hablan de lo mismo que esta, aunque no compartan etiqueta,
// espacio ni palabras. Usa la huella de lo esencial de cada fuente (título, descripción, resumen y notas) y le
// resta la huella media de toda la biblioteca: así destaca de qué trata cada una y no lo que todas comparten.
const SIMILAR_MIN_SCORE = Number(process.env.LUMINA_SIMILAR_MIN_SCORE ?? 0.11);

export function normalized(values: Float32Array) {
  let size = 0;
  for (const value of values) size += value * value;
  size = Math.sqrt(size) || 1;
  return values.map((value) => value / size);
}

let libraryMean: Float32Array | null = null;
// Huella de «de qué trata» cada fuente, ya centrada respecto a toda la biblioteca.
export async function meaningPrints(includeId?: string) {
  const { syncLocalVectors } = await import("./local-embeddings");
  if (Date.now() - lastSync > 20_000) { await syncLocalVectors(); lastSync = Date.now(); }
  const rows = getDb().prepare(`
    SELECT l.video_id AS videoId, l.vector FROM local_vectors l
    JOIN videos v ON v.id = l.video_id LEFT JOIN retrieval_units r ON r.id = l.unit_id
    WHERE (v.archived_at IS NULL OR v.id = ?) AND (substr(l.unit_id, 1, 6) = 'basic_' OR r.source_kind IN ('summary', 'note'))
  `).all(includeId ?? "") as Array<{ videoId: string; vector: Buffer }>;
  const sums = new Map<string, Float32Array>();
  for (const row of rows) {
    const values = vector(row.vector);
    const sum = sums.get(row.videoId) ?? new Float32Array(values.length);
    if (sum.length !== values.length) continue;
    for (let index = 0; index < values.length; index += 1) sum[index] += values[index];
    sums.set(row.videoId, sum);
  }
  const prints = new Map([...sums].map(([id, sum]) => [id, normalized(sum)]));
  libraryMean = null;
  if (prints.size < 3) return prints;
  const size = prints.values().next().value!.length;
  const mean = new Float32Array(size);
  for (const print of prints.values()) for (let index = 0; index < size; index += 1) mean[index] += print[index] / prints.size;
  libraryMean = mean;
  for (const [id, print] of prints) prints.set(id, normalized(print.map((value, index) => value - mean[index])));
  return prints;
}

// La huella de un texto corto (el título de una página, el objetivo de un proyecto), comparable con las de meaningPrints:
// llámala después de ella. Los textos cortos se parecen entre sí solo por ser cortos, así que se les resta su propia
// media, sacada de los títulos de la biblioteca. Se calcula en este Mac.
let titlesMean: { size: number; mean: Float32Array } | null = null;
export async function textPrint(text: string) {
  const { embedLocal } = await import("./local-embeddings");
  const [own] = await embedLocal([text], "passage");
  const print = normalized(new Float32Array(own));
  if (!libraryMean) return print;
  const { total } = getDb().prepare("SELECT COUNT(*) AS total FROM videos WHERE archived_at IS NULL").get() as { total: number };
  if (!titlesMean || Math.abs(total - titlesMean.size) > Math.max(20, titlesMean.size * 0.2)) {
    const titles = (getDb().prepare("SELECT substr(COALESCE(NULLIF(custom_title, ''), title), 1, 90) AS title FROM videos WHERE archived_at IS NULL AND length(title) > 12 ORDER BY id LIMIT 120").all() as Array<{ title: string }>).map((row) => row.title);
    const vectors = titles.length >= 8 ? (await embedLocal(titles, "passage")).map((values) => normalized(new Float32Array(values))) : [];
    titlesMean = { size: total, mean: vectors.length ? libraryMean.map((_, index) => vectors.reduce((sum, values) => sum + values[index], 0) / vectors.length) : libraryMean };
  }
  const { mean } = titlesMean;
  return normalized(print.map((value, index) => value - mean[index]));
}

function rankAgainst(seed: Float32Array, prints: Map<string, Float32Array>, skip: Set<string>, limit: number, minScore = SIMILAR_MIN_SCORE) {
  const ranked = [...prints.entries()].filter(([id]) => !skip.has(id)).map(([id, print]) => [id, cosineSimilarity(seed, print)] as const).sort((a, b) => b[1] - a[1]);
  const cutoff = Math.max(minScore, (ranked[0]?.[1] ?? 0) * 0.6);
  return ranked.filter(([, score]) => score >= cutoff).slice(0, limit).map(([id, score]) => ({ id, score: Math.round(score * 1000) / 1000 }));
}

export async function similarByMeaning(videoId: string, limit = 30) {
  const prints = await meaningPrints(videoId);
  const seed = prints.get(videoId);
  if (!seed) return null;
  if (prints.size < 3) return [];
  return rankAgainst(seed, prints, new Set([videoId]), limit);
}

// «Buscar más para esta etiqueta»: fuentes sin la etiqueta que tratan de lo mismo que las que ya la tienen.
export async function suggestForTag(tagId: string, limit = 40) {
  const tagged = new Set((getDb().prepare("SELECT video_id AS id FROM video_tags WHERE tag_id = ?").all(tagId) as Array<{ id: string }>).map((row) => row.id));
  const prints = await meaningPrints();
  const members = [...tagged].map((id) => prints.get(id)).filter((print) => print !== undefined) as Float32Array[];
  if (!members.length || prints.size < 3) return [];
  const center = new Float32Array(members[0].length);
  for (const print of members) for (let index = 0; index < center.length; index += 1) center[index] += print[index];
  // Con pocas fuentes de ejemplo, la huella del grupo es menos segura: se pide un poco más de parecido.
  return rankAgainst(normalized(center), prints, tagged, limit, members.length < 3 ? 0.16 : SIMILAR_MIN_SCORE);
}
