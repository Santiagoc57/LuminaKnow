import { getAIProvider } from "./ai";
import { askJson } from "./ask-json";
import { getDb, refreshVideoSearch } from "./db";
import { freeTagKey } from "./free-tags";
import { syncVideoMemberships } from "./knowledge";
import { embedLocal } from "./local-embeddings";
import { similarTagPairs } from "./tag-merge";
import { ensureFolderRules } from "./spaces";
import { cosineSimilarity } from "./utils";

// «Ordenar etiquetas»: une las que dicen lo mismo y quita las que no ayudan a encontrar nada.
// Solo propone; se aplica lo que aceptes y la última vez se puede deshacer.

type Tag = { id: string; name: string; level: string; uses: number };
export type TagChange = { id: string; name: string; uses: number; into: { id: string; name: string } | null; reason: string };
export type TagTidyPlan = { changes: TagChange[]; total: number; usedAI: boolean };
type RawChange = { tagId: string; action: string; intoId: string; reason: string };

const UNDO_KEY = "tag_tidy_undo";
const BATCH = 45;
const isCatalog = (tag: Tag) => tag.level === "primary" || tag.level === "secondary";
// «GPT 6.3» y «GPT 5» se parecen mucho, pero no son lo mismo.
const numbers = (name: string) => (name.match(/\d+/g) ?? []).sort().join(" ");

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["changes"],
  properties: { changes: { type: "array", items: { type: "object", additionalProperties: false, required: ["tagId", "action", "intoId", "reason"], properties: {
    tagId: { type: "string" }, action: { type: "string", enum: ["merge", "remove"] }, intoId: { type: "string" }, reason: { type: "string" },
  } } } },
};

function allTags() {
  return getDb().prepare("SELECT t.id, t.name, t.level, COUNT(vt.video_id) AS uses FROM tags t LEFT JOIN video_tags vt ON vt.tag_id = t.id WHERE t.active = 1 AND t.archived_at IS NULL GROUP BY t.id").all() as Tag[];
}

// Las que pusiste tú no se tocan, ni las que comparten palabra con la regla de un espacio: podrían sacar cosas de él.
function movable(tags: Tag[]) {
  const db = getDb();
  ensureFolderRules(db);
  const mine = new Set((db.prepare("SELECT DISTINCT tag_id AS id FROM video_tags WHERE origin = 'manual' UNION SELECT id FROM tags WHERE kind = 'manual'").all() as Array<{ id: string }>).map((row) => row.id));
  const rules = (db.prepare("SELECT query FROM collections WHERE query <> ''").all() as Array<{ query: string }>).flatMap((row) => freeTagKey(row.query).split(" ")).filter((word) => word.length > 3);
  return tags.filter((tag) => !isCatalog(tag) && !mine.has(tag.id) && !freeTagKey(tag.name).split(" ").some((word) => rules.includes(word)));
}

async function nearest(candidates: Tag[], targets: Tag[]) {
  const vectors = (await embedLocal(targets.map((tag) => tag.name), "query")).map((values) => Float32Array.from(values));
  const byId = new Map(targets.map((tag, index) => [tag.id, vectors[index]]));
  return new Map(candidates.map((tag): [string, readonly Tag[]] => {
    const own = byId.get(tag.id);
    if (!own) return [tag.id, []];
    const ranked = targets.map((target, index) => ({ target, score: cosineSimilarity(own, vectors[index]) })).filter(({ target }) => target.id !== tag.id).sort((one, two) => two.score - one.score).map(({ target }) => target);
    // Lo más parecido, y además los temas del catálogo y las etiquetas asentadas que más se acercan.
    return [tag.id, [...new Set([...ranked.slice(0, 7), ...ranked.filter((target) => isCatalog(target)).slice(0, 4), ...ranked.filter((target) => target.uses >= 3).slice(0, 4)])]];
  }));
}

// Convierte lo que dijo la IA en cambios seguros: sin inventos, sin cadenas y sin parejas que se unan entre sí.
export function safeChanges(raw: RawChange[], candidates: Tag[], options: Map<string, readonly Tag[]>): TagChange[] {
  const own = new Map(candidates.map((tag) => [tag.id, tag]));
  const plan = new Map<string, { tag: Tag; into: Tag | null; reason: string }>();
  for (const change of raw) {
    const tag = own.get(change.tagId);
    if (!tag || plan.has(tag.id)) continue;
    const into = change.action === "merge" ? options.get(tag.id)?.find((option) => option.id === change.intoId) : null;
    if (into === undefined || (into && numbers(into.name) !== numbers(tag.name))) continue;
    // Una etiqueta que ya reúne varias cosas no se diluye en un tema amplio del catálogo ni se quita.
    if (tag.uses >= 3 && (!into || isCatalog(into))) continue;
    plan.set(tag.id, { tag, into, reason: change.reason.trim().slice(0, 90) });
  }
  // Si dos se señalan mutuamente (o en círculo), se queda la más usada.
  for (const start of plan.values()) {
    const path = [start];
    let next = start.into && plan.get(start.into.id);
    while (next && !path.includes(next)) { path.push(next); next = next.into && plan.get(next.into.id); }
    if (next) plan.delete(path.slice(path.indexOf(next)).sort((a, b) => b.tag.uses - a.tag.uses || a.tag.name.length - b.tag.name.length)[0].tag.id);
  }
  return [...plan.values()].flatMap(({ tag, into, reason }) => {
    let target = into;
    while (target && plan.has(target.id)) target = plan.get(target.id)!.into;
    if (into && (!target || numbers(target.name) !== numbers(tag.name))) return []; // la de destino se quita: mejor dejarla
    return [{ id: tag.id, name: tag.name, uses: tag.uses, into: target && { id: target.id, name: target.name }, reason }];
  });
}

export async function planTagTidy(): Promise<TagTidyPlan> {
  const tags = allTags();
  const candidates = movable(tags);
  const unused = candidates.filter((tag) => !tag.uses).map((tag): TagChange => ({ id: tag.id, name: tag.name, uses: 0, into: null, reason: "Ningún guardado la usa" }));
  const used = candidates.filter((tag) => tag.uses);
  const allowed = new Set(used.map((tag) => tag.id));
  const byName = () => safeChanges(similarTagPairs(200).filter((pair) => allowed.has(pair.merge.id)).map((pair) => ({ tagId: pair.merge.id, action: "merge", intoId: pair.keep.id, reason: pair.reason })), used, new Map(used.map((tag) => [tag.id, tags])));
  if (getAIProvider() === "none" || !used.length) return { changes: [...byName(), ...unused], total: tags.length, usedAI: false };
  let options: Map<string, readonly Tag[]>;
  try { options = await nearest(used, tags.filter((tag) => tag.uses || isCatalog(tag))); }
  catch { return { changes: [...byName(), ...unused], total: tags.length, usedAI: false }; }

  const ask = async (batch: Tag[]) => {
    const brief = batch.map((tag) => ({ tagId: tag.id, name: tag.name, uses: tag.uses, options: options.get(tag.id)!.map((option) => ({ intoId: option.id, name: option.name, uses: option.uses })) }));
    const prompt = `Estas etiquetas las puso una IA en una biblioteca personal y hay demasiadas. Devuelve SOLO las que conviene cambiar; las demás se quedan como están.

- "merge": una de sus "options" sirve igual o mejor para reunir lo mismo. Pon su intoId. Vale en dos casos:
  a) dice lo mismo (sinónimo, traducción, singular o plural, otra forma de escribirla);
  b) es un tema común con uses 1, y la opción es el tema al que pertenece y donde la persona iría a buscarlo («estabilidad emocional» → «Salud mental», «cuadrícula web» → «Diseño web»). El detalle no se pierde: está en el título y el resumen de lo guardado.
  Prefiere como destino la opción más usada que siga siendo precisa.
- "remove": palabra suelta y genérica que no ayuda a encontrar nada («fondo», «ajustes», «comentarios»), y ninguna opción encaja. intoId vacío.

No toques nombres propios (personas, marcas, herramientas, apps, modelos, lugares, obras, leyes, hechos históricos), salvo que la opción sea exactamente lo mismo escrito de otra forma. No unas versiones distintas de un producto ni una herramienta con su empresa. La opción tiene que ser verdad para cualquier cosa que llevara la etiqueta: si solo se relacionan de lejos, no la incluyas.
En "reason", en español, menos de 9 palabras.

ETIQUETAS:
${JSON.stringify(brief)}`;
    return (await askJson<{ changes: RawChange[] }>("tag_tidy", "Eres un bibliotecario cuidadoso: ordenas sin perder información.", prompt, SCHEMA)).changes ?? [];
  };
  // Las de nombre parecido van juntas; cuatro tandas a la vez.
  const sorted = [...used].sort((a, b) => a.name.localeCompare(b.name, "es"));
  const batches = Array.from({ length: Math.ceil(sorted.length / BATCH) }, (_, index) => sorted.slice(index * BATCH, (index + 1) * BATCH));
  const raw: RawChange[] = [];
  let failed: unknown = null;
  let answered = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) {
      try { raw.push(...await ask(batch)); answered += 1; } catch (error) { failed = error; }
    }
  }));
  if (!answered) throw failed instanceof Error ? failed : new Error("La IA no respondió. Inténtalo otra vez.");
  return { changes: [...safeChanges(raw, used, options), ...unused], total: tags.length, usedAI: true };
}

type Undo = { at: string; tags: Array<Record<string, unknown>>; links: Array<Record<string, unknown>>; relations: Array<Record<string, unknown>>; added: Array<{ videoId: string; tagId: string }>; keys: string[] };

function refresh(videoIds: Iterable<string>) {
  for (const id of new Set(videoIds)) { syncVideoMemberships(id); refreshVideoSearch(id); }
}

export function applyTagTidy(changes: Array<{ id: string; intoId: string | null }>) {
  const db = getDb();
  const tags = new Map(allTags().map((tag) => [tag.id, tag]));
  const allowed = new Set(movable([...tags.values()]).map((tag) => tag.id));
  const leaving = new Set(changes.map((change) => change.id));
  const undo: Undo = { at: new Date().toISOString(), tags: [], links: [], relations: [], added: [], keys: [] };
  db.transaction(() => {
    for (const { id, intoId } of changes) {
      const tag = tags.get(id);
      if (!tag || !allowed.has(id) || undo.tags.some((row) => row.id === id)) continue;
      if (intoId && (!tags.has(intoId) || leaving.has(intoId))) continue;
      const links = db.prepare("SELECT * FROM video_tags WHERE tag_id = ?").all(id) as Array<Record<string, unknown>>;
      undo.tags.push(db.prepare("SELECT * FROM tags WHERE id = ?").get(id) as Record<string, unknown>);
      undo.links.push(...links);
      undo.relations.push(...db.prepare("SELECT * FROM tag_relations WHERE parent_tag_id = ? OR child_tag_id = ?").all(id, id) as Array<Record<string, unknown>>);
      if (intoId) for (const link of links) {
        const { changes: added } = db.prepare("INSERT OR IGNORE INTO video_tags(video_id, tag_id, origin, confidence) VALUES(?, ?, ?, ?)").run(link.video_id, intoId, link.origin, link.confidence);
        if (added) undo.added.push({ videoId: String(link.video_id), tagId: intoId });
      }
      // La IA no la vuelve a crear: usará la de destino, o ninguna.
      const key = freeTagKey(tag.name);
      if (key) {
        db.prepare("UPDATE tag_aliases SET tag_id = ? WHERE tag_id = ?").run(intoId, id);
        db.prepare("INSERT INTO tag_aliases(key, tag_id) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET tag_id = excluded.tag_id").run(key, intoId);
        undo.keys.push(key);
      }
      db.prepare("DELETE FROM knowledge_nodes WHERE node_type = 'tag' AND ref_id = ?").run(id);
      db.prepare("DELETE FROM tags WHERE id = ?").run(id);
    }
    if (undo.tags.length) db.prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(UNDO_KEY, JSON.stringify(undo));
  })();
  refresh(undo.links.map((link) => String(link.video_id)));
  return { changed: undo.tags.length };
}

function lastUndo() {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(UNDO_KEY) as { value: string } | undefined;
  try { return row ? JSON.parse(row.value) as Undo : null; } catch { return null; }
}

export function tagTidyUndoInfo() {
  const undo = lastUndo();
  return undo ? { at: undo.at, count: undo.tags.length } : null;
}

export function undoTagTidy() {
  const db = getDb();
  const undo = lastUndo();
  if (!undo) throw new Error("No hay nada que deshacer.");
  const insert = (table: string, row: Record<string, unknown>) => {
    const columns = Object.keys(row);
    db.prepare(`INSERT OR IGNORE INTO ${table}(${columns.join(", ")}) VALUES(${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => row[column]));
  };
  const exists = (table: string, id: unknown) => Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
  db.transaction(() => {
    undo.tags.forEach((row) => insert("tags", row));
    // Las que añadiste tú después se respetan.
    undo.added.forEach(({ videoId, tagId }) => db.prepare("DELETE FROM video_tags WHERE video_id = ? AND tag_id = ? AND origin <> 'manual'").run(videoId, tagId));
    undo.links.filter((row) => exists("videos", row.video_id) && exists("tags", row.tag_id)).forEach((row) => insert("video_tags", row));
    undo.relations.filter((row) => exists("tags", row.parent_tag_id) && exists("tags", row.child_tag_id)).forEach((row) => insert("tag_relations", row));
    undo.keys.forEach((key) => db.prepare("DELETE FROM tag_aliases WHERE key = ?").run(key));
    db.prepare("DELETE FROM settings WHERE key = ?").run(UNDO_KEY);
  })();
  refresh([...undo.links.map((link) => String(link.video_id)), ...undo.added.map((link) => link.videoId)]);
  return { restored: undo.tags.length };
}
