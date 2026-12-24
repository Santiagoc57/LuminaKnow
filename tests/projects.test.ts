import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.LUMINA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-projects-"));

test("un proyecto exige objetivo, recuerda lo descartado y se puede terminar", async () => {
  const { getDb } = await import("../lib/db");
  const { createSmartSpace, listSmartSpaces } = await import("../lib/spaces");
  const { getProject, projectSuggestions, putInSpace, rejectSuggestions, saveProject } = await import("../lib/projects");
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO profiles(id, name, pin_hash, avatar_color, created_at) VALUES('p', 'P', 'x', '#000', ?)").run(now);
  for (const id of ["a", "b", "c"]) db.prepare("INSERT INTO videos(id, youtube_id, source_type, url, title, channel, thumbnail_url, status, added_by, created_at, updated_at) VALUES(?, ?, 'web', ?, ?, '', '', 'ready', 'p', ?, ?)").run(id, id, `https://e.com/${id}`, `Guardado ${id}`, now, now);
  const space = createSmartSpace({ name: "App de clima" });
  assert.throws(() => saveProject(space.id, { status: "active" }), /de qué va/);
  saveProject(space.id, { goal: "Pronóstico por horas", status: "active" });
  for (const [id, state] of [["a", "new"], ["b", "new"], ["c", "no"]]) db.prepare("INSERT INTO project_suggestions(collection_id, video_id, state, reason, score, created_at) VALUES(?, ?, ?, 'Sirve', 1, ?)").run(space.id, id, state, now);
  assert.equal(listSmartSpaces().find((item) => item.id === space.id)?.waiting, 2);
  putInSpace(space.id, ["a"]);
  rejectSuggestions(space.id, ["b"]);
  assert.deepEqual(projectSuggestions(space.id), []);
  // Al cambiar el objetivo se vuelve a mirar todo, menos lo descartado a mano.
  saveProject(space.id, { goal: "Fondos animados" });
  assert.deepEqual(db.prepare("SELECT video_id AS id, state FROM project_suggestions").all(), [{ id: "b", state: "rejected" }]);
  saveProject(space.id, { status: "done" });
  assert.deepEqual([getProject(space.id)?.status, listSmartSpaces().find((item) => item.id === space.id)?.waiting], ["done", 0]);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM video_collections WHERE collection_id = ?").get(space.id) as { n: number }).n, 1);
});

test("el aviso al navegar solo busca cuando la página tiene un tema claro", async () => {
  const { pageTopic, wordRoots } = await import("../lib/page-related");
  assert.equal(pageTopic("animaciones para apps - Buscar con Google", ""), "animaciones para apps");
  assert.equal(pageTopic("Inicio", "Tu cuenta"), "");
  assert.ok(wordRoots("animaciones").has("anima") && wordRoots("Animated").has("anima"));
  assert.equal(wordRoots("cómo crear la mejor guía").has("mejor"), false);
});
