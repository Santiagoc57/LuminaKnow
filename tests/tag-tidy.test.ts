import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Antes de cargar nada de lib: así ninguna de las dos pruebas ve la biblioteca real.
process.env.LUMINA_DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "lumina-tidy-test-"));

test("los cambios propuestos por la IA se vuelven seguros", async () => {
  const { safeChanges } = await import("../lib/tag-tidy");
  const tag = (id: string, name: string, uses: number) => ({ id, name, uses, level: "free" });
  const a = tag("a", "diseño de interfaz", 8), b = tag("b", "diseño de interfaces", 19), c = tag("c", "interfaz", 1), d = tag("d", "GPT 5", 1), e = tag("e", "GPT 6.3", 9), f = tag("f", "fondo", 1), g = tag("g", "fondos", 1);
  const all = [a, b, c, d, e, f, g];
  const merge = (tagId: string, intoId: string) => ({ tagId, action: "merge", intoId, reason: "" });
  const result = safeChanges([merge("a", "b"), merge("b", "a"), merge("c", "a"), merge("d", "e"), { tagId: "f", action: "remove", intoId: "", reason: "" }, merge("g", "f"), merge("x", "a"), merge("e", "inventada")], all, new Map(all.map((item) => [item.id, all])));
  assert.deepEqual(result.map((item) => [item.id, item.into?.id ?? null]), [["a", "b"], ["c", "b"], ["f", null]]);
});

test("ordenar etiquetas une, quita, recuerda y se deshace por completo", async () => {
  global.__luminaDb = undefined;
  const { getDb } = await import("../lib/db");
  const { createNote } = await import("../lib/notes");
  const { ensureFreeTag, syncAiFreeTags } = await import("../lib/free-tags");
  const { applyTagTidy, undoTagTidy, tagTidyUndoInfo } = await import("../lib/tag-tidy");
  const db = getDb();
  db.prepare("INSERT INTO profiles(id, name, pin_hash, avatar_color, created_at) VALUES('p', 'Prueba', 'x', '#000', ?)").run(new Date().toISOString());
  const one = createNote({ content: "Uno", profileId: "p" }).id;
  const two = createNote({ content: "Dos", profileId: "p" }).id;
  syncAiFreeTags(one, ["diseño de interfaces", "fondo"]);
  syncAiFreeTags(two, ["interfaz gráfica", "Figma"]);
  const id = (name: string) => (db.prepare("SELECT id FROM tags WHERE name = ?").get(name) as { id: string } | undefined)?.id ?? "";
  const names = (videoId: string) => (db.prepare("SELECT t.name FROM video_tags vt JOIN tags t ON t.id = vt.tag_id WHERE vt.video_id = ? ORDER BY t.name").all(videoId) as Array<{ name: string }>).map((row) => row.name);
  const mine = ensureFreeTag("Mía").id;
  const before = [names(one), names(two)];
  const { changed } = applyTagTidy([{ id: id("interfaz gráfica"), intoId: id("diseño de interfaces") }, { id: id("fondo"), intoId: null }, { id: mine, intoId: null }]);
  assert.equal(changed, 2, "la que creó la persona no se toca");
  assert.deepEqual(names(one), ["diseño de interfaces"]);
  assert.deepEqual(names(two), ["diseño de interfaces", "Figma"]);
  syncAiFreeTags(two, ["interfaz gráfica", "fondo", "Figma"]);
  assert.deepEqual(names(two), ["diseño de interfaces", "Figma"], "la IA no las vuelve a crear");
  assert.equal(tagTidyUndoInfo()?.count, 2);
  undoTagTidy();
  assert.deepEqual([names(one), names(two)], before);
  assert.equal(tagTidyUndoInfo(), null);
});
