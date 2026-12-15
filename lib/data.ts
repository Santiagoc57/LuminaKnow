import { getDb } from "./db";
import { listHighlights } from "./highlights";
import type { Highlight } from "./types";

// Columnas para listados: todo menos la transcripción completa (pesada y no se usa en las tarjetas).
const LIST_COLUMNS = "v.id, v.youtube_id, v.url, v.title, v.channel, v.thumbnail_url, v.duration_seconds, v.description, v.source_language, v.output_language, v.status, v.summary_json, v.transcript_source, v.error, v.added_by, v.created_at, v.updated_at, v.ready_at, v.custom_title, v.source_type, v.source_published_at, v.thread_status, v.archived_at, v.resurfaced_at, v.consumed_at, v.top_position, v.link_status, v.link_checked_at, v.snapshot_saved_at, v.card_display";
import visionLabels from "./vision-labels-es.json";
import type { AppVideo, LibraryCollection, SourceItem, SourceType } from "./types";
import { safeJson } from "./utils";
import { normalizeSummary, summaryNeedsTimestampNormalization } from "./summary";

type VideoRow = {
  id: string;
  youtube_id: string;
  source_type: AppVideo["sourceType"];
  source_published_at: string;
  thread_status: AppVideo["threadStatus"];
  url: string;
  title: string;
  custom_title: string;
  channel: string;
  thumbnail_url: string;
  duration_seconds: number;
  description: string;
  source_language: string;
  status: AppVideo["status"];
  summary_json: string | null;
  transcript_source: string;
  error: string;
  archived_at: string | null;
  resurfaced_at: string | null;
  consumed_at: string | null;
  snapshot_saved_at?: string | null;
  link_status?: string | null;
  top_position: number | null;
  card_display?: string;
  created_at: string;
  updated_at: string;
  added_by_name: string;
};

export type LibraryFilters = {
  q?: string;
  sourceType?: SourceType;
  collectionId?: string;
  tagIds?: string[];
  author?: string;
  statuses?: AppVideo["status"][];
  dateFrom?: string;
  dateTo?: string;
  publishedFrom?: string;
  publishedTo?: string;
  hasNotes?: boolean;
  hasSummary?: boolean;
  thread?: "thread" | "single";
  sort?: "recent" | "oldest" | "title" | "author";
  archived?: boolean;
};

export function listCollections(): LibraryCollection[] {
  return getDb().prepare(`
    SELECT id, name, color, description, parent_id AS parentId, sort_order AS sortOrder, updated_at AS updatedAt
    FROM collections ORDER BY parent_id, sort_order, name COLLATE NOCASE
  `).all() as LibraryCollection[];
}

export function collectionDescendantIds(collectionId: string) {
  return (getDb().prepare(`
    WITH RECURSIVE descendants(id) AS (
      SELECT id FROM collections WHERE id = ?
      UNION ALL
      SELECT c.id FROM collections c JOIN descendants d ON c.parent_id = d.id
    ) SELECT id FROM descendants
  `).all(collectionId) as Array<{ id: string }>).map((item) => item.id);
}

export function tagDescendantIds(tagId: string) {
  return (getDb().prepare(`
    SELECT ? AS id
    UNION
    SELECT child_tag_id AS id FROM tag_relations WHERE parent_tag_id = ?
  `).all(tagId, tagId) as Array<{ id: string }>).map((item) => item.id);
}

export function listVideos(input: string | LibraryFilters = ""): AppVideo[] {
  const db = getDb();
  const filters: LibraryFilters = typeof input === "string" ? { q: input } : input;
  const query = filters.q?.trim() || "";
  let rows: VideoRow[];
  if (query) {
    try {
      rows = db.prepare(`
        SELECT ${LIST_COLUMNS}, p.name AS added_by_name
        FROM library_search s
        JOIN videos v ON v.id = s.video_id
        JOIN profiles p ON p.id = v.added_by
        WHERE library_search MATCH ?
        ORDER BY rank
      `).all(query.split(/\s+/).map((part) => `${part.replace(/["']/g, "")}*`).join(" ")) as VideoRow[];
    } catch {
      rows = [];
    }
  } else {
    rows = db.prepare(`
      SELECT ${LIST_COLUMNS}, p.name AS added_by_name
      FROM videos v JOIN profiles p ON p.id = v.added_by
      ORDER BY v.created_at DESC
    `).all() as VideoRow[];
  }
  const relations = rows.length > 3 ? loadRelations() : undefined;
  let videos = rows.filter((row) => Boolean(row.archived_at) === Boolean(filters.archived)).map((row) => hydrateVideo(row, false, relations));
  if (filters.sourceType) videos = videos.filter((video) => video.sourceType === filters.sourceType);
  if (filters.statuses?.length) videos = videos.filter((video) => filters.statuses!.includes(video.status));
  if (filters.author) videos = videos.filter((video) => video.channel.toLocaleLowerCase().includes(filters.author!.toLocaleLowerCase()));
  if (filters.tagIds?.length) {
    const acceptedByFilter = filters.tagIds.map((id) => new Set(tagDescendantIds(id)));
    videos = videos.filter((video) => acceptedByFilter.every((accepted) => video.tags.some((tag) => accepted.has(tag.id))));
  }
  if (filters.collectionId) {
    const ids = new Set(collectionDescendantIds(filters.collectionId));
    videos = videos.filter((video) => video.collections.some((collection) => ids.has(collection.id)));
  }
  const inDateRange = (value: string, from?: string, to?: string) => {
    if (!value && (from || to)) return false;
    const time = value ? new Date(value).getTime() : 0;
    if (from && time < new Date(from).getTime()) return false;
    if (to && time > new Date(`${to}T23:59:59.999`).getTime()) return false;
    return true;
  };
  videos = videos.filter((video) => inDateRange(video.createdAt, filters.dateFrom, filters.dateTo));
  videos = videos.filter((video) => inDateRange(video.sourcePublishedAt, filters.publishedFrom, filters.publishedTo));
  if (filters.hasNotes != null) videos = videos.filter((video) => Boolean(video.note?.content.trim()) === filters.hasNotes);
  if (filters.hasSummary != null) videos = videos.filter((video) => Boolean(video.summary) === filters.hasSummary);
  if (filters.thread) videos = videos.filter((video) => {
    if (video.sourceType !== "x" && video.sourceType !== "reddit") return false;
    return (video.sourceItems.length > 1 ? "thread" : "single") === filters.thread;
  });
  return videos.sort((a, b) => {
    if (filters.sort === "oldest") return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (filters.sort === "title") return a.title.localeCompare(b.title, "es");
    if (filters.sort === "author") return a.channel.localeCompare(b.channel, "es");
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

export function getVideo(id: string) {
  const row = getDb().prepare(`
    SELECT v.*, p.name AS added_by_name
    FROM videos v JOIN profiles p ON p.id = v.added_by
    WHERE v.id = ?
  `).get(id) as VideoRow | undefined;
  return row ? hydrateVideo(row, true) : null;
}

type VisualRow = { videoId: string; text: string; labels: string; colors: string; width: number; height: number; description: string; objects: string; aiModel: string; error: string; hasPrint: number };
const VISUAL_COLUMNS = "video_id AS videoId, text, labels_json AS labels, colors_json AS colors, width, height, description, objects_json AS objects, ai_model AS aiModel, error, length(feature_print) > 0 AS hasPrint";

function visualAnalysis(videoId: string): AppVideo["visual"] {
  return mapVisual(getDb().prepare(`SELECT ${VISUAL_COLUMNS} FROM visual_analysis WHERE video_id = ?`).get(videoId) as VisualRow | undefined);
}

function mapVisual(row: VisualRow | undefined): AppVideo["visual"] {
  if (!row) return null;
  const names = visionLabels as Record<string, string>;
  return {
    text: row.text,
    labels: safeJson<Array<{ id: string; confidence: number }>>(row.labels, []).map((label) => ({ ...label, name: names[label.id] || label.id.replaceAll("_", " ") })),
    colors: safeJson<Array<{ hex: string; share: number }>>(row.colors, []),
    width: row.width,
    height: row.height,
    description: row.description,
    objects: safeJson<string[]>(row.objects, []),
    aiModel: row.aiModel,
    error: row.error,
    hasPrint: Boolean(row.hasPrint),
  };
}

const PDF_LIST_TEXT_LIMIT = 20_000;

// Un PDF puede tener cientos de páginas: los listados llevan solo el inicio y el detalle lo trae completo.
function trimPdfItems(items: SourceItem[]) {
  let budget = PDF_LIST_TEXT_LIMIT;
  const kept: SourceItem[] = [];
  for (const item of items) {
    if (budget <= 0) break;
    kept.push({ ...item, text: item.text.slice(0, budget) });
    budget -= item.text.length;
  }
  return kept;
}

// Todo lo relacionado con las fuentes en unas pocas consultas (no varias por fuente): con miles de fuentes
// es la diferencia entre segundos y milisegundos.
type TagRow = Omit<AppVideo["tags"][number], "parentIds" | "active"> & { parentIdsCsv: string; active: number; videoId: string };
type Relations = {
  tags: Map<string, TagRow[]>;
  collections: Map<string, AppVideo["collections"]>;
  notes: Map<string, NonNullable<AppVideo["note"]>>;
  items: Map<string, Array<Omit<SourceItem, "metadata"> & { metadataJson: string }>>;
  highlights: Map<string, Highlight[]>;
  visual: Map<string, VisualRow>;
};

function groupBy<T extends { videoId: string }>(rows: T[]) {
  const map = new Map<string, T[]>();
  for (const row of rows) { const list = map.get(row.videoId); if (list) list.push(row); else map.set(row.videoId, [row]); }
  return map;
}

function loadRelations(): Relations {
  const db = getDb();
  const tags = db.prepare(`
    SELECT vt.video_id AS videoId, t.id, COALESCE(t.catalog_key, '') AS catalogKey, t.name, t.color, t.level, t.sort_order AS sortOrder, t.active,
      COALESCE(rel.parents, '') AS parentIdsCsv
    FROM video_tags vt JOIN tags t ON t.id = vt.tag_id
    LEFT JOIN (SELECT child_tag_id, GROUP_CONCAT(parent_tag_id) AS parents FROM tag_relations GROUP BY child_tag_id) rel ON rel.child_tag_id = t.id
    WHERE t.active = 1 AND t.level IN ('primary', 'secondary', 'free')
    ORDER BY vt.video_id, CASE t.level WHEN 'primary' THEN 0 WHEN 'secondary' THEN 1 ELSE 2 END, CASE WHEN vt.origin = 'manual' THEN 0 ELSE 1 END, vt.confidence DESC, t.sort_order, t.name COLLATE NOCASE
  `).all() as TagRow[];
  const collections = db.prepare("SELECT vc.video_id AS videoId, c.id, c.name, c.color FROM collections c JOIN video_collections vc ON vc.collection_id = c.id ORDER BY c.name").all() as Array<AppVideo["collections"][number] & { videoId: string }>;
  const notes = db.prepare("SELECT n.video_id AS videoId, n.content, n.updated_at AS updatedAt, p.name AS updatedByName FROM notes n JOIN profiles p ON p.id = n.updated_by").all() as Array<NonNullable<AppVideo["note"]> & { videoId: string }>;
  const items = db.prepare(`
    SELECT video_id AS videoId, id, external_id AS externalId, ordinal, url, author_name AS authorName, author_handle AS authorHandle, text, published_at AS publishedAt, preview_url AS previewUrl, metadata_json AS metadataJson
    FROM source_items ORDER BY video_id, ordinal
  `).all() as Array<Omit<SourceItem, "metadata"> & { metadataJson: string; videoId: string }>;
  const highlights = db.prepare("SELECT id, video_id AS videoId, quote, note, origin, created_at AS createdAt FROM highlights ORDER BY created_at").all() as Highlight[];
  const visual = db.prepare(`SELECT ${VISUAL_COLUMNS} FROM visual_analysis`).all() as VisualRow[];
  return {
    tags: groupBy(tags),
    collections: new Map([...groupBy(collections)].map(([id, list]) => [id, list.map(({ videoId: _videoId, ...item }) => item)])),
    notes: new Map(notes.map(({ videoId, ...note }) => [videoId, note])),
    items: groupBy(items),
    highlights: groupBy(highlights),
    visual: new Map(visual.map((row) => [row.videoId, row])),
  };
}

function hydrateVideo(row: VideoRow, full = false, relations?: Relations): AppVideo {
  const db = getDb();
  const tags = (relations ? (relations.tags.get(row.id) ?? []) : db.prepare(`
    SELECT t.id, COALESCE(t.catalog_key, '') AS catalogKey, t.name, t.color, t.level,
      t.sort_order AS sortOrder, t.active,
      COALESCE((SELECT GROUP_CONCAT(parent_tag_id) FROM tag_relations WHERE child_tag_id = t.id), '') AS parentIdsCsv
    FROM tags t
    JOIN video_tags vt ON vt.tag_id = t.id WHERE vt.video_id = ?
      AND t.active = 1 AND t.level IN ('primary', 'secondary', 'free')
    ORDER BY CASE t.level WHEN 'primary' THEN 0 WHEN 'secondary' THEN 1 ELSE 2 END, CASE WHEN vt.origin = 'manual' THEN 0 ELSE 1 END, vt.confidence DESC, t.sort_order, t.name COLLATE NOCASE
  `).all(row.id) as TagRow[]).map((tag) => {
    const { parentIdsCsv, videoId: _videoId, ...rest } = tag;
    return { ...rest, parentIds: parentIdsCsv ? parentIdsCsv.split(",") : [], active: Boolean(tag.active) };
  }) as AppVideo["tags"];
  const collections = relations ? (relations.collections.get(row.id) ?? []) : db.prepare(`
    SELECT c.id, c.name, c.color FROM collections c
    JOIN video_collections vc ON vc.collection_id = c.id WHERE vc.video_id = ? ORDER BY c.name
  `).all(row.id) as AppVideo["collections"];
  const note = relations ? relations.notes.get(row.id) : db.prepare(`
    SELECT n.content, n.updated_at AS updatedAt, p.name AS updatedByName
    FROM notes n JOIN profiles p ON p.id = n.updated_by WHERE n.video_id = ?
  `).get(row.id) as AppVideo["note"] | undefined;
  const sourceItemRows = relations ? (relations.items.get(row.id) ?? []) : db.prepare(`
    SELECT id, external_id AS externalId, ordinal, url, author_name AS authorName,
      author_handle AS authorHandle, text, published_at AS publishedAt, preview_url AS previewUrl,
      metadata_json AS metadataJson
    FROM source_items WHERE video_id = ? ORDER BY ordinal
  `).all(row.id) as Array<Omit<SourceItem, "metadata"> & { metadataJson: string }>;
  const allItems = sourceItemRows.map(({ metadataJson, ...item }) => { const { videoId: _videoId, ...rest } = item as typeof item & { videoId?: string }; return { ...rest, metadata: safeJson<SourceItem["metadata"]>(metadataJson, {}) }; });
  const sourceItems = row.source_type === "pdf" && !full ? trimPdfItems(allItems) : allItems;
  const rawSummary = safeJson<unknown>(row.summary_json, null);
  const needsSummaryNormalization = summaryNeedsTimestampNormalization(rawSummary);
  const evidenceChunks = needsSummaryNormalization
    ? db.prepare("SELECT start_seconds AS startSeconds, text FROM transcript_chunks WHERE video_id = ? ORDER BY ordinal").all(row.id) as Array<{ startSeconds: number; text: string }>
    : [];
  const summary = normalizeSummary(rawSummary, evidenceChunks);
  if (needsSummaryNormalization && summary) db.prepare("UPDATE videos SET summary_json = ? WHERE id = ?").run(JSON.stringify(summary), row.id);
  return {
    id: row.id,
    youtubeId: row.youtube_id,
    sourceType: row.source_type || "youtube",
    sourcePublishedAt: row.source_published_at || "",
    url: row.url,
    title: row.custom_title || row.title,
    channel: row.channel,
    thumbnailUrl: row.thumbnail_url,
    durationSeconds: row.duration_seconds,
    description: row.description,
    sourceLanguage: row.source_language,
    status: row.status,
    summary,
    transcriptSource: row.transcript_source,
    error: row.error,
    highlights: relations ? (relations.highlights.get(row.id) ?? []) : listHighlights(row.id),
    visual: relations ? mapVisual(relations.visual.get(row.id)) : visualAnalysis(row.id),
    archivedAt: row.archived_at ?? null,
    resurfacedAt: row.resurfaced_at ?? null,
    consumedAt: row.consumed_at ?? null,
    snapshotSavedAt: row.snapshot_saved_at ?? null,
    linkStatus: row.link_status ?? null,
    topPosition: row.top_position ?? null,
    cardDisplay: row.card_display === "image" || row.card_display === "text" ? row.card_display : "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    addedByName: row.added_by_name,
    tags,
    collections,
    note: note ?? null,
    sourceItems,
    threadStatus: row.thread_status || (sourceItems.length > 1 ? "complete" : "single"),
  };
}

export function getVideoTranscript(videoId: string) {
  return getDb().prepare(`
    SELECT id, ordinal, start_seconds AS startSeconds, end_seconds AS endSeconds, text
    FROM transcript_chunks WHERE video_id = ? ORDER BY ordinal
  `).all(videoId);
}

export function getConversation(videoId: string, profileId: string) {
  const db = getDb();
  const conversation = db.prepare("SELECT id FROM conversations WHERE video_id = ? AND profile_id = ?")
    .get(videoId, profileId) as { id: string } | undefined;
  if (!conversation) return [];
  return db.prepare(`
    SELECT id, role, content, citations_json AS citationsJson, created_at AS createdAt
    FROM messages WHERE conversation_id = ? ORDER BY created_at
  `).all(conversation.id).map((message) => {
    const item = message as Record<string, string>;
    return { ...item, citations: safeJson(item.citationsJson, []) };
  });
}
