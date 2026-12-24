import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.LUMINA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-xmedia-"));

test("lee la primera imagen del post incrustado y no confunde la foto de perfil", async () => {
  const { mediaInEmbed } = await import("../lib/x-media");
  const html = '<img src="https://pbs.twimg.com/profile_images/1/a_normal.jpg"><img src="https://pbs.twimg.com/media/AAA?format=jpg&amp;name=small"><img src="https://pbs.twimg.com/media/BBB?format=jpg&amp;name=small">';
  assert.deepEqual(mediaInEmbed(html), { previewUrl: "https://pbs.twimg.com/media/AAA?format=jpg&name=large", avatarUrl: "https://pbs.twimg.com/profile_images/1/a_normal.jpg" });
  assert.equal(mediaInEmbed('<div style="background-image: url(&quot;https://pbs.twimg.com/ext_tw_video_thumb/1/a.jpg&quot;)">').previewUrl, "https://pbs.twimg.com/ext_tw_video_thumb/1/a.jpg");
  assert.equal(mediaInEmbed("<p>solo texto</p>").previewUrl, "");
});

test("completa los posts sin imagen, una vez, sin tocar lo demás", async () => {
  const { getDb } = await import("../lib/db");
  const { completeMissingXMedia } = await import("../lib/x-media");
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO profiles(id, name, pin_hash, avatar_color, created_at) VALUES('p', 'P', 'x', '#000', ?)").run(now);
  const add = (id: string, preview = "") => {
    db.prepare("INSERT INTO videos(id, youtube_id, source_type, url, title, channel, thumbnail_url, transcript_source, status, added_by, created_at, updated_at) VALUES(?, ?, 'x', ?, 'Título', '', ?, 'x-oembed', 'ready', 'p', ?, ?)").run(id, id, `https://x.com/a/status/${id}`, preview, now, now);
    db.prepare("INSERT INTO source_items(id, video_id, external_id, ordinal, url, text, preview_url, created_at) VALUES(?, ?, ?, 0, ?, 'Texto', ?, ?)").run(`i${id}`, id, id, `https://x.com/a/status/${id}`, preview, now);
  };
  add("1"); add("2"); add("3", "https://pbs.twimg.com/media/YA"); add("4"); add("5");
  const asked: string[] = [];
  const find = async (url: string) => { asked.push(url); return { previewUrl: "https://pbs.twimg.com/media/N", avatarUrl: "" }; };
  const has = async (url: string) => { if (url.endsWith("/4")) throw new Error("fetch failed"); if (url.endsWith("/5")) throw new Error("Puede haber sido eliminada"); return url.endsWith("/1"); };
  assert.equal((await completeMissingXMedia(find, has)).completed, 1);
  await completeMissingXMedia(find, has); await completeMissingXMedia(find, has);
  assert.deepEqual(asked, ["https://x.com/a/status/1"]);
  // Solo queda pendiente el que falló por conexión: ni el de solo texto ni el borrado se vuelven a pedir.
  assert.equal((await completeMissingXMedia(find, has)).checked, 1);
  const thumb = (id: string) => (db.prepare("SELECT thumbnail_url AS t FROM videos WHERE id = ?").get(id) as { t: string }).t;
  assert.deepEqual(["1", "2", "3"].map(thumb), ["https://pbs.twimg.com/media/N", "", "https://pbs.twimg.com/media/YA"]);
});
