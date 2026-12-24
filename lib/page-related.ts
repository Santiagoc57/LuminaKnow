import { getDb } from "./db";
import { meaningPrints, textPrint } from "./semantic-search";
import { cosineSimilarity } from "./utils";

// Qué guardaste sobre lo mismo que la página que estás viendo. Todo se calcula en este Mac: lo que visitas no sale de aquí.
// El listón es alto a propósito, el aviso solo vale la pena si acierta: tiene que parecerse en el significado y además
// compartir alguna palabra poco común de tu biblioteca («hernia», «onboarding»), no «crear» ni «guía».
const MIN_SCORE = 0.29;
const MIN_SCORE_TWO_WORDS = 0.2;
const NEAR_BEST = 0.62;
const COMMON = 0.12;
const GENERIC = new Set("con las los del que por una uno the and for you are sus mas muy sin son ser para como sobre desde entre hasta donde cuando este esta estos estas todo todos tiene hacer mejor mejores nuevo nueva guia paso pasos completa complete with from your that this what how best free gratis online home page inicio examples ejemplos template templates today hoy tips using create crear make build learn aprende tutorial precio precios company empresa official oficial video videos 2024 2025 2026 2027".split(" "));

// Raíz de cinco letras: junta «animaciones» con «animations» y «fascismo» con «fascista».
export function wordRoots(text: string) {
  const words = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").match(/[a-z0-9]{3,}/g) ?? [];
  return new Set(words.filter((word) => !GENERIC.has(word)).map((word) => word.slice(0, 5)));
}

// «animaciones para apps - Buscar con Google» → «animaciones para apps».
export function pageTopic(title: string, description: string) {
  const subject = title.replace(/^\(\d+\)\s*/, "").replace(/\s+[-–—|]\s+(buscar con google|google search|google|bing|duckduckgo|youtube|youtube music)\s*$/i, "").replace(/\s+at duckduckgo$/i, "").trim();
  const words = subject.match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  // «Inicio», «Bandeja de entrada»: sin un tema claro no se busca nada.
  if (words.length < 2) return "";
  return [subject, description.trim()].filter(Boolean).join(". ").slice(0, 700);
}

const address = (value: string) => { try { const url = new URL(value); return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}${url.search}`; } catch { return value; } };

type Row = { id: string; url: string; title: string; sourceType: string; thumbnailUrl: string; savedAt: string; text: string };

export async function relatedToPage(page: { url: string; title: string; description: string }, limit = 6) {
  const topic = pageTopic(page.title, page.description);
  if (!topic) return [];
  const prints = await meaningPrints();
  if (prints.size < 3) return [];
  const seed = await textPrint(topic);
  const rows = getDb().prepare(`
    SELECT v.id, v.url, COALESCE(NULLIF(v.custom_title, ''), v.title) AS title, v.source_type AS sourceType, v.thumbnail_url AS thumbnailUrl, v.created_at AS savedAt,
      COALESCE(NULLIF(v.custom_title, ''), v.title) || ' ' || substr(v.description, 1, 600) || ' ' || COALESCE(json_extract(v.summary_json, '$.gist'), '') || ' ' || COALESCE((SELECT group_concat(t.name, ' ') FROM video_tags vt JOIN tags t ON t.id = vt.tag_id WHERE vt.video_id = v.id), '') AS text
    FROM videos v WHERE v.archived_at IS NULL AND v.status <> 'failed'
  `).all() as Row[];
  const roots = new Map(rows.map((row) => [row.id, wordRoots(row.text)]));
  const topicRoots = [...wordRoots(topic)];
  const rareRoots = topicRoots.filter((root) => { const uses = [...roots.values()].filter((set) => set.has(root)).length; return uses > 0 && uses <= Math.max(3, rows.length * COMMON); });
  if (!rareRoots.length) return [];
  const ranked = rows.flatMap((row) => {
    const print = prints.get(row.id);
    const score = print ? cosineSimilarity(seed, print) : -1;
    const has = roots.get(row.id)!;
    if (!rareRoots.some((root) => has.has(root)) || address(row.url) === address(page.url)) return [];
    const shared = topicRoots.filter((root) => has.has(root)).length;
    return score >= (shared > 1 ? MIN_SCORE_TWO_WORDS : MIN_SCORE) ? [{ row, score }] : [];
  }).sort((a, b) => b.score - a.score);
  const cutoff = (ranked[0]?.score ?? 0) * NEAR_BEST;
  return ranked.filter((item) => item.score >= cutoff).slice(0, limit).map(({ row, score }) => ({ id: row.id, url: row.url, title: row.title, sourceType: row.sourceType, thumbnailUrl: row.thumbnailUrl, savedAt: row.savedAt, score }));
}
