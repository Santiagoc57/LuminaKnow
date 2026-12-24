import { getDb, refreshVideoSearch } from "./db";
import { makeId, parseXUrl } from "./utils";
import { scheduleJob } from "./worker";

// Un post enviado como enlace (el celular) llega con el texto cortado y sin el resto del hilo: X no da más sin sesión.
// La extensión lo abre un momento en una pestaña de fondo de tu navegador, lo lee y lo devuelve completo.
export type XPageItem = { externalId: string; url: string; authorName: string; authorHandle: string; avatarUrl: string; text: string; publishedAt: string; previewUrl: string };

// Los anteriores a esta función solo se abren si se nota que les falta texto.
const EVERY_POST_SINCE = "2026-12-24T22:00:00.000Z";
const MAX_TRIES = 3;
const LEASE = 10 * 60_000;
const lent = new Map<string, number>();

type Row = { id: string; url: string; text: string; status: string; createdAt: string; metadata: string; previewUrl: string };
const parse = (value: string): Record<string, unknown> => { try { return JSON.parse(value || "{}"); } catch { return {}; } };
export const looksCut = (text: string) => /(…|\.\.\.)(\s*(https?:\/\/|pic\.)\S+)*\s*$/.test(text);

const SELECT = `SELECT v.id, v.url, v.status, v.created_at AS createdAt, COALESCE(s.text, '') AS text, COALESCE(s.metadata_json, '{}') AS metadata, COALESCE(s.preview_url, '') AS previewUrl
  FROM videos v JOIN source_items s ON s.video_id = v.id AND s.ordinal = 0
  WHERE v.source_type = 'x' AND v.archived_at IS NULL AND v.status IN ('ready', 'saved', 'failed') AND COALESCE(v.transcript_source, '') IN ('', 'x-oembed')`;

export function pendingXPosts(limit = 2) {
  const now = Date.now();
  return (getDb().prepare(`${SELECT} ORDER BY v.created_at DESC`).all() as Row[]).filter((row) => {
    const metadata = parse(row.metadata);
    return !metadata.completed && Number(metadata.browserTries || 0) < MAX_TRIES && (lent.get(row.id) ?? 0) < now
      && (row.createdAt >= EVERY_POST_SINCE || row.status === "failed" || looksCut(row.text));
  }).slice(0, limit).map((row) => { lent.set(row.id, now + LEASE); return { id: row.id, url: row.url }; });
}

export function completeXPost(id: string, items: XPageItem[]) {
  const db = getDb();
  const row = db.prepare(`${SELECT} AND v.id = ?`).get(id) as Row | undefined;
  if (!row) return { updated: false };
  const metadata = parse(row.metadata);
  const first = items[0];
  const readable = items.filter((item) => item.text || item.previewUrl);
  // Tiene que ser el mismo post, no una página de error o de inicio de sesión.
  if (!first || !readable.length || first.externalId !== parseXUrl(row.url)?.postId) {
    db.prepare("UPDATE source_items SET metadata_json = ? WHERE video_id = ? AND ordinal = 0").run(JSON.stringify({ ...metadata, browserTries: Number(metadata.browserTries || 0) + 1 }), id);
    return { updated: false };
  }
  const now = new Date().toISOString();
  const plain = (text: string) => text.replace(/(https?:\/\/|pic\.)\S+/g, "").replace(/[\s…]+/g, " ").trim();
  const grew = readable.length > 1 || row.status === "failed" || plain(first.text).length > plain(row.text).length + 15;
  if (!grew) {
    // Ya estaba entero: solo se anota (y se le pone la imagen si le faltaba), sin volver a gastar IA.
    db.transaction(() => {
      db.prepare("UPDATE source_items SET preview_url = CASE WHEN preview_url = '' THEN ? ELSE preview_url END, metadata_json = ? WHERE video_id = ? AND ordinal = 0")
        .run(first.previewUrl, JSON.stringify({ ...metadata, avatarUrl: metadata.avatarUrl || first.avatarUrl, completed: true }), id);
      if (first.previewUrl) db.prepare("UPDATE videos SET thumbnail_url = CASE WHEN thumbnail_url = '' THEN ? ELSE thumbnail_url END, updated_at = ? WHERE id = ?").run(first.previewUrl, now, id);
    })();
    return { updated: false };
  }
  // Lo guardado sin analizar sigue sin pasar por la IA.
  const jobId = row.status === "saved" ? null : makeId("job");
  const line = first.text.split("\n").find(Boolean) || "";
  const title = line.length > 110 ? `${line.slice(0, 107).trim()}…` : line;
  db.transaction(() => {
    db.prepare(`UPDATE videos SET title = CASE WHEN ? <> '' THEN ? ELSE title END, channel = ?, description = ?, source_published_at = CASE WHEN ? <> '' THEN ? ELSE source_published_at END,
      thumbnail_url = CASE WHEN ? <> '' THEN ? ELSE thumbnail_url END, thread_status = ?, transcript_source = 'x-thread-public', status = ?, error = '', updated_at = ? WHERE id = ?`)
      .run(title, title, first.authorHandle ? `${first.authorName} (@${first.authorHandle})` : first.authorName, readable.map((item) => item.text).join("\n\n").slice(0, 3_000), first.publishedAt, first.publishedAt,
        first.previewUrl, first.previewUrl, readable.length > 1 ? "complete" : "single", jobId ? "queued" : row.status, now, id);
    db.prepare("DELETE FROM source_items WHERE video_id = ?").run(id);
    const insert = db.prepare("INSERT INTO source_items(id, video_id, external_id, ordinal, url, author_name, author_handle, text, published_at, preview_url, metadata_json, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    readable.forEach((item, index) => insert.run(makeId("item"), id, item.externalId || `item-${index}`, index, item.url || row.url, item.authorName, item.authorHandle, item.text, item.publishedAt, item.previewUrl || (index === 0 ? row.previewUrl : ""),
      JSON.stringify({ avatarUrl: item.avatarUrl, depth: 0, kind: index === 0 ? "post" : "reply", capturedBy: "extension", completed: true }), now));
    if (jobId) db.prepare("INSERT INTO jobs(id, video_id, kind, status, created_at, updated_at) VALUES(?, ?, 'local-items', 'queued', ?, ?)").run(jobId, id, now, now);
  })();
  refreshVideoSearch(id);
  if (jobId) scheduleJob(jobId, id, "local-items");
  return { updated: true };
}
