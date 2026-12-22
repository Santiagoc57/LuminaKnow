import { getDb, refreshVideoSearch } from "./db";
import { ensureFreeTag } from "./free-tags";
import { syncVideoMemberships } from "./knowledge";

const LIMITS: Record<string, number> = { primary: 3, secondary: 2, free: 12 };

// Etiquetas que eliges tú por su nombre: usa la que ya existe o crea una libre.
// Respeta los mismos topes que el Mac; las tuyas desplazan a las que puso la IA.
export function addManualTags(videoId: string, names: string[]) {
  const db = getDb();
  db.transaction(() => {
    for (const name of names) {
      const tag = ensureFreeTag(name);
      const current = db.prepare("SELECT vt.tag_id AS id, vt.origin FROM video_tags vt JOIN tags t ON t.id = vt.tag_id WHERE vt.video_id = ? AND t.level = ? ORDER BY vt.confidence").all(videoId, tag.level) as Array<{ id: string; origin: string }>;
      if (current.some((row) => row.id === tag.id)) { db.prepare("UPDATE video_tags SET origin = 'manual', confidence = 1 WHERE video_id = ? AND tag_id = ?").run(videoId, tag.id); continue; }
      if (current.length >= (LIMITS[tag.level] ?? 12)) {
        const replaceable = current.find((row) => row.origin !== "manual");
        if (!replaceable) continue;
        db.prepare("DELETE FROM video_tags WHERE video_id = ? AND tag_id = ?").run(videoId, replaceable.id);
      }
      db.prepare("INSERT INTO video_tags(video_id, tag_id, origin, confidence) VALUES(?, ?, 'manual', 1)").run(videoId, tag.id);
    }
  })();
  syncVideoMemberships(videoId);
  refreshVideoSearch(videoId);
}
