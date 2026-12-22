import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getAIProvider } from "./ai";
import { localClip } from "./clip-format";
import { getDb, refreshVideoSearch } from "./db";
import { mediaFilePath, saveMediaFile } from "./media";
import { makeId } from "./utils";
import { scheduleJob } from "./worker";

const run = promisify(execFile);

export const MAX_CLIP_BYTES = 300 * 1024 * 1024;

// La extensión puede mentir: se miran los primeros bytes para no guardar cualquier cosa como audio o video.
export function looksLikeClip(head: Buffer) {
  const text = head.toString("latin1");
  return text.slice(4, 8) === "ftyp" || text.startsWith("OggS") || text.startsWith("fLaC") || text.startsWith("ID3") || (text.startsWith("RIFF") && text.slice(8, 12) === "WAVE")
    || (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)
    || ["moov", "mdat", "wide", "free"].includes(text.slice(4, 8));
}

async function durationOf(file: string) {
  try { const { stdout } = await run("/usr/bin/afinfo", [file], { timeout: 10_000 }); return Math.round(Number(stdout.match(/estimated duration: ([\d.]+)/)?.[1] || 0)); } catch { return 0; }
}

// Portada de un video: el mismo fotograma que muestra el Finder.
async function posterOf(id: string, file: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-poster-"));
  try {
    await run("/usr/bin/qlmanage", ["-t", "-s", "900", "-o", directory, file], { timeout: 20_000 });
    const image = fs.readdirSync(directory).find((name) => name.endsWith(".png"));
    return image ? saveMediaFile(`${id}.png`, fs.readFileSync(path.join(directory, image))) : "";
  } catch { return ""; } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

// Mueve el archivo recibido a los medios de LUMINA, y lo transcribe y resume como cualquier audio.
export async function createClipSource(input: { file: string; extension: string; fileName: string; profileId: string }) {
  const db = getDb();
  const digest = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(input.file)) digest.update(chunk as Buffer);
  const hash = `clip:${digest.digest("hex").slice(0, 40)}`;
  const find = () => db.prepare("SELECT id FROM videos WHERE source_type = 'audio' AND youtube_id = ?").get(hash) as { id: string } | undefined;
  const existing = find();
  if (existing) return { id: existing.id, duplicate: true };
  const id = makeId("clip");
  const url = `local://clip/${id}.${input.extension}`;
  const clip = localClip(url);
  if (!clip) throw new Error("Ese formato de audio o video no es compatible.");
  const target = mediaFilePath(clip.name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(input.file, target);
  const [duration, poster] = await Promise.all([durationOf(target), clip.video ? posterOf(id, target) : ""]);
  const title = input.fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 200) || (clip.video ? "Video del celular" : "Audio del celular");
  const now = new Date().toISOString();
  const jobId = getAIProvider() === "none" ? null : makeId("job");
  // Otro envío del mismo archivo pudo terminar mientras se preparaba la portada.
  const raced = find();
  if (raced) { fs.rmSync(target, { force: true }); fs.rmSync(mediaFilePath(`${id}.png`), { force: true }); return { id: raced.id, duplicate: true }; }
  db.transaction(() => {
    db.prepare(`
      INSERT INTO videos(id, youtube_id, source_type, source_published_at, url, title, custom_title, channel, thumbnail_url, description, duration_seconds, source_language, transcript_source, status, added_by, created_at, updated_at)
      VALUES(?, ?, 'audio', '', ?, ?, '', '', ?, '', ?, '', '', ?, ?, ?, ?)
    `).run(id, hash, url, title, poster, duration, jobId ? "queued" : "needs_transcript", input.profileId, now, now);
    if (jobId) db.prepare("INSERT INTO jobs(id, video_id, kind, status, created_at, updated_at) VALUES(?, ?, 'audio', 'queued', ?, ?)").run(jobId, id, now, now);
  })();
  refreshVideoSearch(id);
  if (jobId) scheduleJob(jobId, id, "audio");
  return { id, duplicate: false };
}
