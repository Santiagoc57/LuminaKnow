import { getDb, refreshVideoSearch } from "./db";
import { makeId, parseXUrl } from "./utils";
import { scheduleJob } from "./worker";

// Un post enviado como enlace (el celular) llega con el texto cortado y sin el resto del hilo: X no da más sin sesión.
// La extensión lo abre un momento en una pestaña de fondo de tu navegador, lo lee y lo devuelve completo.
export type XPageItem = { externalId: string; url: string; authorName: string; authorHandle: string; avatarUrl: string; text: string; publishedAt: string; previewUrl: string; depth?: number };

// Los anteriores a esta función solo se abren si se nota que les falta texto.
const EVERY_POST_SINCE = "2026-12-24T22:00:00.000Z";
const MAX_TRIES = 3;
export const REPLY_TRIES = 3;
const LEASE = 10 * 60_000;
const lent = new Map<string, number>();

type Row = { id: string; url: string; text: string; status: string; createdAt: string; metadata: string; previewUrl: string; wantReplies: number };
const parse = (value: string): Record<string, unknown> => { try { return JSON.parse(value || "{}"); } catch { return {}; } };
export const looksCut = (text: string) => /(…|\.\.\.)(\s*(https?:\/\/|pic\.)\S+)*\s*$/.test(text);

const SELECT = `SELECT v.id, v.url, v.status, v.created_at AS createdAt, v.want_replies AS wantReplies, COALESCE(s.text, '') AS text, COALESCE(s.metadata_json, '{}') AS metadata, COALESCE(s.preview_url, '') AS previewUrl
  FROM videos v JOIN source_items s ON s.video_id = v.id AND s.ordinal = 0
  WHERE v.source_type = 'x' AND v.archived_at IS NULL AND v.status IN ('ready', 'saved', 'failed') AND (v.want_replies > 0 OR COALESCE(v.transcript_source, '') IN ('', 'x-oembed'))`;

// «replies»: la extensión sabe traer comentarios. A una versión anterior no se le entregan esos posts.
export function pendingXPosts({ limit = 2, replies = false } = {}) {
  const now = Date.now();
  return (getDb().prepare(`${SELECT} ORDER BY v.created_at DESC`).all() as Row[]).filter((row) => {
    if ((lent.get(row.id) ?? 0) >= now) return false;
    if (row.wantReplies > 0) return replies;
    const metadata = parse(row.metadata);
    return !metadata.completed && Number(metadata.browserTries || 0) < MAX_TRIES
      && (row.createdAt >= EVERY_POST_SINCE || row.status === "failed" || looksCut(row.text));
  }).slice(0, limit).map((row) => { lent.set(row.id, now + LEASE); return { id: row.id, url: row.url, replies: row.wantReplies > 0 }; });
}

export function completeXPost(id: string, items: XPageItem[], withReplies = false) {
  const db = getDb();
  const row = db.prepare(`${SELECT} AND v.id = ?`).get(id) as Row | undefined;
  if (!row) return { updated: false };
  const metadata = parse(row.metadata);
  const first = items[0];
  const readable = items.filter((item) => item.text || item.previewUrl);
  // Comentarios pedidos: si no llega ninguno se vuelve a probar un par de veces (X a veces no los muestra).
  const replies = withReplies ? readable.filter((item) => item !== first && (item.depth ?? 0) > 0) : [];
  const thread = readable.filter((item) => item === first || !(item.depth ?? 0));
  if (withReplies && row.wantReplies > 0) db.prepare("UPDATE videos SET want_replies = ? WHERE id = ?").run(replies.length ? 0 : row.wantReplies - 1, id);
  // Tiene que ser el mismo post, no una página de error o de inicio de sesión.
  if (!first || !thread.length || first.externalId !== parseXUrl(row.url)?.postId) {
    db.prepare("UPDATE source_items SET metadata_json = ? WHERE video_id = ? AND ordinal = 0").run(JSON.stringify({ ...metadata, browserTries: Number(metadata.browserTries || 0) + 1 }), id);
    return { updated: false };
  }
  const now = new Date().toISOString();
  const plain = (text: string) => text.replace(/(https?:\/\/|pic\.)\S+/g, "").replace(/[\s…]+/g, " ").trim();
  const stored = (db.prepare("SELECT id, ordinal, metadata_json AS metadata FROM source_items WHERE video_id = ? ORDER BY ordinal").all(id) as Array<{ id: string; ordinal: number; metadata: string }>)
    .map((item) => ({ ...item, reply: Number(parse(item.metadata).depth || 0) > 0 }));
  const storedReplies = stored.filter((item) => item.reply);
  const storedThread = stored.length - storedReplies.length;
  const threadGrew = thread.length > storedThread || row.status === "failed" || (thread.length === storedThread && plain(first.text).length > plain(row.text).length + 15);
  const moreReplies = replies.length > storedReplies.length;
  if (!threadGrew && !moreReplies) {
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
  db.transaction(() => {
    const insert = db.prepare("INSERT INTO source_items(id, video_id, external_id, ordinal, url, author_name, author_handle, text, published_at, preview_url, metadata_json, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const add = (item: XPageItem, ordinal: number, depth: number) => insert.run(makeId("item"), id, item.externalId || `item-${ordinal}`, ordinal, item.url || row.url, item.authorName, item.authorHandle, item.text, item.publishedAt, item.previewUrl || (ordinal === 0 ? row.previewUrl : ""),
      JSON.stringify({ avatarUrl: item.avatarUrl, depth, kind: ordinal === 0 ? "post" : "reply", capturedBy: "extension", completed: true }), now);
    if (threadGrew) {
      const line = first.text.split("\n").find(Boolean) || "";
      const title = line.length > 110 ? `${line.slice(0, 107).trim()}…` : line;
      db.prepare(`UPDATE videos SET title = CASE WHEN ? <> '' THEN ? ELSE title END, channel = ?, description = ?, source_published_at = CASE WHEN ? <> '' THEN ? ELSE source_published_at END,
        thumbnail_url = CASE WHEN ? <> '' THEN ? ELSE thumbnail_url END, thread_status = ? WHERE id = ?`)
        .run(title, title, first.authorHandle ? `${first.authorName} (@${first.authorHandle})` : first.authorName, thread.map((item) => item.text).join("\n\n").slice(0, 3_000), first.publishedAt, first.publishedAt,
          first.previewUrl, first.previewUrl, thread.length > 1 ? "complete" : "single", id);
      db.prepare("DELETE FROM source_items WHERE video_id = ? AND COALESCE(json_extract(metadata_json, '$.depth'), 0) = 0").run(id);
      // Los comentarios que ya estaban se corren para dejar sitio al hilo (primero lejos, para no chocar entre sí).
      db.prepare("UPDATE source_items SET ordinal = ordinal + 10000 WHERE video_id = ?").run(id);
      storedReplies.forEach((item, index) => db.prepare("UPDATE source_items SET ordinal = ? WHERE id = ?").run(thread.length + index, item.id));
      thread.forEach((item, index) => add(item, index, 0));
    } else {
      db.prepare("UPDATE source_items SET metadata_json = ? WHERE video_id = ? AND ordinal = 0").run(JSON.stringify({ ...metadata, completed: true }), id);
    }
    if (moreReplies) {
      db.prepare("DELETE FROM source_items WHERE video_id = ? AND json_extract(metadata_json, '$.depth') > 0").run(id);
      const { next } = db.prepare("SELECT MAX(ordinal) + 1 AS next FROM source_items WHERE video_id = ?").get(id) as { next: number };
      replies.forEach((item, index) => add(item, next + index, 1));
    }
    db.prepare("UPDATE videos SET transcript_source = 'x-thread-public', status = ?, error = '', updated_at = ? WHERE id = ?").run(jobId ? "queued" : row.status, now, id);
    if (jobId) db.prepare("INSERT INTO jobs(id, video_id, kind, status, created_at, updated_at) VALUES(?, ?, 'local-items', 'queued', ?, ?)").run(jobId, id, now, now);
  })();
  refreshVideoSearch(id);
  if (jobId) scheduleJob(jobId, id, "local-items");
  return { updated: true };
}
