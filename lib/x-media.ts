import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getDb } from "./db";
import { BROWSERS } from "./page-shot";
import { ytDlpPath } from "./transcript";
import { parseXUrl } from "./utils";

const run = promisify(execFile);
export type XMedia = { previewUrl: string; avatarUrl: string };
const MEDIA = /https:\/\/pbs\.twimg\.com\/(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\/[^"'\s<)]+/i;
const AVATAR = /https:\/\/pbs\.twimg\.com\/profile_images\/[^"'\s<)]+/i;

export function mediaInEmbed(html: string): XMedia {
  const pick = (pattern: RegExp) => (html.match(pattern)?.[0] || "").split(/&(?:quot|#39|#34|apos);/)[0].replaceAll("&amp;", "&");
  return { previewUrl: pick(MEDIA).replace(/([?&]name=)\w+$/, "$1large"), avatarUrl: pick(AVATAR) };
}

// El texto público de X no trae la imagen. Con video, la da el mismo programa que lo descarga; con fotos, el post
// incrustado oficial de X, abierto en el Chrome sin ventana con el que LUMINA ya captura páginas.
async function lookUp(url: string): Promise<XMedia> {
  const id = parseXUrl(url)?.postId;
  if (!id) return { previewUrl: "", avatarUrl: "" };
  try {
    const { stdout } = await run(ytDlpPath(), ["-J", "--no-warnings", "--no-playlist", url], { maxBuffer: 20 * 1024 * 1024, timeout: 45_000 });
    const thumbnail = (JSON.parse(stdout) as { thumbnail?: string } | null)?.thumbnail || "";
    if (thumbnail) return { previewUrl: thumbnail.replace(/\?name=\w+$/, ""), avatarUrl: "" };
  } catch { /* no es un video */ }
  const browser = BROWSERS.find((candidate) => fs.existsSync(candidate));
  if (!browser) return { previewUrl: "", avatarUrl: "" };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-x-"));
  try {
    const { stdout } = await run(browser, ["--headless=new", "--disable-gpu", "--mute-audio", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, "--window-size=600,1200", "--virtual-time-budget=9000", "--dump-dom", `https://platform.twitter.com/embed/Tweet.html?id=${id}&dnt=true&lang=es`], { maxBuffer: 20 * 1024 * 1024, timeout: 45_000 });
    return mediaInEmbed(stdout);
  } catch { return { previewUrl: "", avatarUrl: "" }; }
  finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

// De uno en uno: si llegan veinte enlaces juntos del celular, no se abren veinte navegadores.
let line: Promise<unknown> = Promise.resolve();
export function findXMedia(url: string): Promise<XMedia> {
  const next = line.then(() => lookUp(url));
  line = next.catch(() => undefined);
  return next;
}

const MAX_TRIES = 3;
let repairing = false;
// Posts que se guardaron como enlace y quedaron sin su imagen: se completan solos, sin volver a gastar IA.
export async function completeMissingXMedia(find = findXMedia, hasMedia?: (url: string) => Promise<boolean>) {
  if (repairing) return { checked: 0, completed: 0 };
  repairing = true;
  try {
    const db = getDb();
    const check = hasMedia ?? (async (url: string) => (await (await import("./x-post")).extractXPost(url)).hasMedia);
    const rows = db.prepare(`
      SELECT s.id, s.video_id AS videoId, s.ordinal, s.url, s.metadata_json AS metadata FROM source_items s JOIN videos v ON v.id = s.video_id
      WHERE v.source_type = 'x' AND v.transcript_source = 'x-oembed' AND v.status IN ('ready', 'saved') AND s.preview_url = '' AND s.url <> ''
      ORDER BY v.created_at DESC, s.ordinal
    `).all() as Array<{ id: string; videoId: string; ordinal: number; url: string; metadata: string }>;
    let checked = 0, completed = 0;
    for (const row of rows) {
      let metadata: Record<string, unknown> = {};
      try { metadata = JSON.parse(row.metadata || "{}"); } catch { /* se rehace */ }
      const tries = Number(metadata.mediaTries || 0);
      if (metadata.textOnly || tries >= MAX_TRIES) continue;
      checked += 1;
      let gone = false;
      const expected = await check(row.url).catch((error) => { gone = /eliminada/.test(error instanceof Error ? error.message : ""); return null; });
      if (expected === null) {
        // Borrado de X: tras tres veces se deja en paz. Sin conexión no cuenta como intento.
        if (gone) db.prepare("UPDATE source_items SET metadata_json = ? WHERE id = ?").run(JSON.stringify({ ...metadata, mediaTries: tries + 1 }), row.id);
        continue;
      }
      const media = expected ? await find(row.url) : { previewUrl: "", avatarUrl: "" };
      const next = expected ? { ...metadata, avatarUrl: media.avatarUrl || metadata.avatarUrl || "", mediaTries: tries + 1 } : { ...metadata, textOnly: true };
      db.transaction(() => {
        db.prepare("UPDATE source_items SET preview_url = ?, metadata_json = ? WHERE id = ? AND preview_url = ''").run(media.previewUrl, JSON.stringify(next), row.id);
        if (media.previewUrl) db.prepare("UPDATE videos SET thumbnail_url = CASE WHEN thumbnail_url = '' THEN ? ELSE thumbnail_url END, updated_at = ? WHERE id = ?").run(media.previewUrl, new Date().toISOString(), row.videoId);
      })();
      if (media.previewUrl) completed += 1;
    }
    if (completed) console.log(`[LUMINA] ${completed} posts de X recuperaron su imagen.`);
    return { checked, completed };
  } finally { repairing = false; }
}

let soon: NodeJS.Timeout | undefined;
// Tras guardar un post sin analizarlo. Si ya se está completando otro, espera su turno.
export function completeXMediaSoon(delay = 5_000) {
  clearTimeout(soon);
  soon = setTimeout(() => { if (repairing) completeXMediaSoon(30_000); else void completeMissingXMedia().catch(() => undefined); }, delay);
  soon.unref();
}

export function scheduleXMediaRepair() {
  const state = globalThis as { __luminaXMediaTimer?: NodeJS.Timeout };
  if (state.__luminaXMediaTimer) return;
  const go = () => { void completeMissingXMedia().catch((error) => console.warn("[LUMINA] No se pudieron completar los posts de X:", error instanceof Error ? error.message : error)); };
  setTimeout(go, 3 * 60_000).unref();
  state.__luminaXMediaTimer = setInterval(go, 60 * 60_000);
  state.__luminaXMediaTimer.unref();
}
