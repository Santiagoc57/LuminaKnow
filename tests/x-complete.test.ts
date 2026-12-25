import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.LUMINA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-xcomplete-"));

test("los posts del celular se completan una vez, sin gastar IA si ya estaban enteros", async () => {
  const { getDb } = await import("../lib/db");
  const { completeXPost, looksCut, pendingXPosts } = await import("../lib/x-complete");
  assert.ok(looksCut("Una idea larga… https://t.co/abc pic.twitter.com/x"));
  assert.equal(looksCut("Pienso… luego existo."), false);
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO profiles(id, name, pin_hash, avatar_color, created_at) VALUES('p', 'P', 'x', '#000', ?)").run(now);
  const add = (id: string, text: string, created: string, source = "x-oembed", status = "saved") => {
    db.prepare("INSERT INTO videos(id, youtube_id, source_type, url, title, channel, thumbnail_url, transcript_source, status, added_by, created_at, updated_at) VALUES(?, ?, 'x', ?, 'Título', '', '', ?, ?, 'p', ?, ?)").run(id, id, `https://x.com/a/status/${id}`, source, status, created, now);
    db.prepare("INSERT INTO source_items(id, video_id, external_id, ordinal, url, text, preview_url, created_at) VALUES(?, ?, ?, 0, ?, ?, '', ?)").run(`i${id}`, id, id, `https://x.com/a/status/${id}`, text, now);
  };
  add("1", "Texto cortado…", "2026-11-01T00:00:00.000Z");
  add("2", "Texto entero", "2026-11-01T00:00:00.000Z");
  add("3", "Nuevo y corto", "2027-01-01T00:00:00.000Z");
  add("4", "Ya leído…", "2027-01-01T00:00:00.000Z", "x-thread-public");
  assert.deepEqual(pendingXPosts().map((post) => post.id).sort(), ["1", "3"]);
  assert.deepEqual(pendingXPosts(), [], "no se entregan dos veces a la vez");
  const item = (externalId: string, text: string) => ({ externalId, url: `https://x.com/a/status/${externalId}`, authorName: "Ana", authorHandle: "a", avatarUrl: "", text, publishedAt: "", previewUrl: "" });
  assert.equal(completeXPost("1", []).updated, false);
  assert.equal(completeXPost("1", [item("999", "Otro post distinto")]).updated, false);
  assert.equal(completeXPost("1", [item("1", "Texto cortado que ahora sí llega hasta el final"), item("11", "Segunda parte del hilo")]).updated, true);
  assert.deepEqual(db.prepare("SELECT text FROM source_items WHERE video_id = '1' ORDER BY ordinal").all().length, 2);
  assert.equal((db.prepare("SELECT status FROM videos WHERE id = '1'").get() as { status: string }).status, "saved", "lo guardado sin IA sigue sin IA");
  assert.equal(completeXPost("3", [{ ...item("3", "Nuevo y corto"), previewUrl: "https://pbs.twimg.com/media/A" }]).updated, false);
  assert.equal((db.prepare("SELECT thumbnail_url AS t FROM videos WHERE id = '3'").get() as { t: string }).t, "https://pbs.twimg.com/media/A");
  assert.deepEqual(db.prepare("SELECT video_id AS id FROM source_items WHERE json_extract(metadata_json, '$.completed') = 1 GROUP BY video_id ORDER BY 1").all(), [{ id: "1" }, { id: "3" }]);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n, 0);

  // Comentarios pedidos desde el celular, también para un post que ya estaba completo.
  db.prepare("UPDATE videos SET want_replies = 3 WHERE id IN ('1', '4')").run();
  assert.deepEqual(pendingXPosts(), [], "una extensión anterior no recibe estos posts");
  assert.deepEqual(pendingXPosts({ replies: true }).map((post) => [post.id, post.replies]), [["4", true]], "el otro sigue prestado");
  const want = (id: string) => (db.prepare("SELECT want_replies AS n FROM videos WHERE id = ?").get(id) as { n: number }).n;
  const rows = (id: string) => db.prepare("SELECT external_id AS e, ordinal AS o, COALESCE(json_extract(metadata_json, '$.depth'), 0) AS d FROM source_items WHERE video_id = ? ORDER BY ordinal").all(id);
  const full = [item("1", "Texto cortado que ahora sí llega hasta el final"), item("11", "Segunda parte del hilo")];
  assert.equal(completeXPost("1", full, true).updated, false);
  assert.equal(want("1"), 2, "sin comentarios a la vista se vuelve a probar");
  const comment = (id: string) => ({ ...item(id, `Comentario ${id}`), depth: 1 });
  assert.equal(completeXPost("1", [full[0], comment("21"), comment("22")], true).updated, true);
  assert.equal(want("1"), 0);
  assert.deepEqual(rows("1"), [{ e: "1", o: 0, d: 0 }, { e: "11", o: 1, d: 0 }, { e: "21", o: 2, d: 1 }, { e: "22", o: 3, d: 1 }], "el hilo guardado no se pierde");
  db.prepare("UPDATE videos SET want_replies = 3 WHERE id = '1'").run();
  assert.equal(completeXPost("1", [...full, item("12", "Tercera parte"), comment("21")], true).updated, true);
  assert.deepEqual(rows("1").map((row) => (row as { e: string }).e), ["1", "11", "12", "21", "22"], "crece el hilo sin perder comentarios");

  const { createExtensionToken } = await import("../lib/extension-auth");
  const { POST } = await import("../app/api/mobile/action/route");
  const token = createExtensionToken("p", "mobile");
  const act = (body: object) => POST(new Request("http://localhost/api/mobile/action", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  assert.equal((await act({ action: "card", id: "2", cardDisplay: "text", withReplies: true })).status, 200);
  assert.deepEqual(db.prepare("SELECT card_display AS c, want_replies AS n FROM videos WHERE id = '2'").get(), { c: "text", n: 3 });
  await act({ action: "card", id: "2", withReplies: false });
  assert.deepEqual(db.prepare("SELECT card_display AS c, want_replies AS n FROM videos WHERE id = '2'").get(), { c: "text", n: 0 });
});
