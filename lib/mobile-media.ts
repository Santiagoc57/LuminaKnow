import { getDb } from "./db";
import { localClip } from "./clip-format";
import { downloadTikTokVideo, downloadXVideo, xVideoName, X_VIDEO_THUMB } from "./transcript";

export type MobileMediaKind = "video" | "audio" | "pdf" | "";

// Qué se puede abrir en el celular desde la copia del Mac: videos de X y TikTok, tus audios y videos, y los PDF.
export function mediaKindOf(source: { sourceType: string; url: string; previews: Array<{ url: string; preview: string }> }): MobileMediaKind {
  if (source.sourceType === "pdf") return "pdf";
  const clip = localClip(source.url);
  if (clip) return clip.video ? "video" : "audio";
  if (source.sourceType === "audio" && /\/video\/\d{8,}/.test(source.url) && source.url.includes("tiktok.com")) return "video";
  return source.sourceType === "x" && source.previews.some((item) => X_VIDEO_THUMB.test(item.preview) && xVideoName(item.url)) ? "video" : "";
}

export function mobileMedia(id: string): { name: string; kind: MobileMediaKind; fetch?: () => Promise<unknown> } | null {
  const db = getDb();
  const video = db.prepare("SELECT source_type AS sourceType, url, thumbnail_url AS thumbnail FROM videos WHERE id = ?").get(id) as { sourceType: string; url: string; thumbnail: string } | undefined;
  if (!video) return null;
  const items = db.prepare("SELECT url, preview_url AS preview FROM source_items WHERE video_id = ? ORDER BY ordinal").all(id) as Array<{ url: string; preview: string }>;
  const previews = [...items, { url: video.url, preview: video.thumbnail }];
  const kind = mediaKindOf({ sourceType: video.sourceType, url: video.url, previews });
  if (!kind) return null;
  if (kind === "pdf") return { name: `${id}.pdf`, kind };
  const clip = localClip(video.url);
  if (clip) return { name: clip.name, kind };
  if (video.sourceType === "x") {
    const post = previews.find((item) => X_VIDEO_THUMB.test(item.preview) && xVideoName(item.url))!;
    return { name: xVideoName(post.url)!, kind, fetch: () => downloadXVideo(post.url) };
  }
  return { name: `tiktok_${video.url.match(/\/video\/(\d{8,})/)![1]}.mp4`, kind, fetch: () => downloadTikTokVideo(video.url) };
}
