import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "./db";
import { listVideos } from "./data";
import { listSmartSpaces } from "./spaces";
import { spaceQueryMatches } from "./library-query";
import { dailyIdeas } from "./daily-review";
import { mediaKindOf, type MobileMediaKind } from "./mobile-media";
import { isProvisionalSummary } from "./summary";
import { isTikTokUrl } from "./utils";
import type { AppVideo, LibraryTag } from "./types";

// Copia ligera de la biblioteca para el celular: lo necesario para buscar y leer sin conexión
// (sin transcripciones, sin vectores, sin conversaciones). Viaja solo por la red de casa.

export type MobileItem = {
  id: string;
  title: string;
  author: string;
  type: string;
  url: string;
  createdAt: string;
  consumedAt: string | null;
  pinned: boolean;
  status: string;
  gist: string;
  why: string;
  // Marca de origen, para el color del título (como en el Mac).
  brand: string;
  // Lo que se puede abrir desde la copia del Mac: video, audio o PDF.
  media: MobileMediaKind;
  points: string[];
  takeaways: string[];
  imageText: string;
  tags: Array<{ name: string; catalog: boolean }>;
  folderIds: string[];
  note: { content: string; updatedAt: string } | null;
  highlights: Array<{ quote: string; note: string }>;
  thumb: string;
};

export function listCatalogTags(): LibraryTag[] {
  return (getDb().prepare(`
    SELECT t.id, COALESCE(t.catalog_key, '') AS catalogKey, t.name, t.color, t.level, t.sort_order AS sortOrder, t.active,
      COALESCE((SELECT GROUP_CONCAT(parent_tag_id) FROM tag_relations WHERE child_tag_id = t.id), '') AS parentIdsCsv
    FROM tags t WHERE t.active = 1 AND t.level IN ('primary', 'secondary')
  `).all() as Array<Omit<LibraryTag, "parentIds" | "active"> & { parentIdsCsv: string; active: number }>).map(({ parentIdsCsv, ...tag }) => ({ ...tag, active: Boolean(tag.active), parentIds: parentIdsCsv ? parentIdsCsv.split(",") : [] }));
}

// Cambia cuando cambia la imagen: el celular solo vuelve a bajar las miniaturas nuevas.
export function thumbVersion(thumbnailUrl: string) {
  return thumbnailUrl ? crypto.createHash("sha1").update(thumbnailUrl).digest("hex").slice(0, 12) : "";
}

function points(video: AppVideo) {
  const summary = video.summary;
  if (!summary) return [];
  const fromSections = (summary.sections ?? []).flatMap((section) => section.points.map((point) => point.text));
  return (fromSections.length ? fromSections : summary.keyPoints.map((point) => point.text)).filter(Boolean).slice(0, 10);
}

// «¿Por qué te debería importar?», con el mismo respaldo que en el Mac para lo guardado antes de esa pregunta.
function why(video: AppVideo) {
  const summary = video.summary;
  if (!summary) return "";
  if (summary.whyItMatters?.trim()) return summary.whyItMatters.trim();
  const takeaways = isProvisionalSummary(summary.takeaways) ? [] : summary.takeaways.filter((text) => text.trim());
  const texts = takeaways.length ? takeaways : summary.keyPoints.map((point) => point.text).filter(Boolean);
  return texts.slice(0, 3).map((text) => text.trim().replace(/([^.!?…])$/, "$1.")).join(" ");
}

function brand(video: AppVideo) {
  if (["x", "reddit", "youtube", "pdf"].includes(video.sourceType)) return video.sourceType;
  if (video.sourceType === "audio") return isTikTokUrl(video.url) ? "tiktok" : "";
  if (video.sourceType !== "web") return "";
  let host = "";
  try { host = new URL(video.url).hostname; } catch { host = ""; }
  return host.endsWith("substack.com") || video.sourceItems.some((item) => item.metadata?.sourceKind === "substack") ? "substack" : "";
}

export function toMobileItem(video: AppVideo, folderIds: string[]): MobileItem {
  return {
    id: video.id,
    title: video.title,
    author: video.channel,
    type: video.sourceType,
    url: video.sourceType === "note" || /^(lumina|local):/.test(video.url) ? "" : video.url,
    createdAt: video.createdAt,
    consumedAt: video.consumedAt ?? null,
    pinned: video.topPosition !== null && video.topPosition !== undefined,
    status: video.status,
    gist: video.summary?.cardSummary || video.summary?.gist || (video.sourceType === "note" ? "" : video.description.slice(0, 400)),
    why: why(video),
    brand: brand(video),
    media: mediaKindOf({ sourceType: video.sourceType, url: video.url, previews: [...video.sourceItems.map((item) => ({ url: item.url, preview: item.previewUrl })), { url: video.url, preview: video.thumbnailUrl }] }),
    points: points(video),
    takeaways: (video.summary?.takeaways ?? []).slice(0, 6),
    imageText: video.visual?.description || "",
    tags: video.tags.map((tag) => ({ name: tag.name, catalog: tag.level !== "free" })),
    folderIds,
    note: video.note?.content.trim() ? { content: video.note.content, updatedAt: video.note.updatedAt } : null,
    highlights: (video.highlights ?? []).slice(0, 30).map((highlight) => ({ quote: highlight.quote, note: highlight.note })),
    thumb: thumbVersion(video.thumbnailUrl),
  };
}

function tagChoices() {
  return (getDb().prepare(`
    SELECT t.name FROM tags t LEFT JOIN video_tags vt ON vt.tag_id = t.id
    WHERE t.active = 1 AND t.level IN ('primary', 'secondary', 'free')
    GROUP BY t.id ORDER BY COUNT(vt.video_id) DESC, t.name LIMIT 400
  `).all() as Array<{ name: string }>).map((row) => row.name);
}

export function mobileLibrary() {
  const videos = listVideos("");
  const catalog = listCatalogTags();
  const folders = listSmartSpaces();
  const membership = new Map<string, string[]>();
  for (const folder of folders) {
    const manual = new Set(folder.itemIds);
    const excluded = new Set(folder.excludedIds ?? []);
    for (const video of videos) {
      if (!manual.has(video.id) && !(folder.query && !excluded.has(video.id) && spaceQueryMatches(folder.query, video, catalog))) continue;
      membership.set(video.id, [...(membership.get(video.id) ?? []), folder.id]);
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    folders: folders.map((folder) => ({ id: folder.id, name: folder.name, color: folder.color })),
    // Para elegir etiquetas al guardar: las del catálogo y las tuyas, primero las más usadas.
    tags: tagChoices(),
    // Ideas para repasar hoy (las mismas que en el Mac).
    daily: dailyIdeas(videos).map((idea) => ({ id: idea.videoId, title: idea.title, quote: idea.quote, note: idea.note, kind: idea.kind })),
    items: videos.map((video) => toMobileItem(video, membership.get(video.id) ?? [])),
  };
}

// Las miniaturas del celular de fuentes borradas (o con otra imagen) no se quedan en el disco.
export function pruneMobileThumbs(keep: string[]) {
  const dir = path.join(process.env.LUMINA_DATA_DIR || path.join(/* turbopackIgnore: true */ process.cwd(), "data"), "mobile-thumbs");
  if (!fs.existsSync(dir)) return;
  const wanted = new Set(keep);
  for (const name of fs.readdirSync(dir)) if (!wanted.has(name)) fs.rmSync(path.join(dir, name), { force: true });
}
