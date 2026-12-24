import { getDb } from "./db";
import { getAIProvider } from "./ai";
import { askJson } from "./ask-json";
import { meaningPrints, normalized } from "./semantic-search";
import { listSmartSpaces } from "./spaces";
import { cosineSimilarity } from "./utils";

// Un espacio propuesto todavía no existe: su id es «new:…» hasta que lo aceptas.
export type OrganizePlan = { newSpaces: Array<{ id: string; name: string }>; placements: Array<{ videoId: string; spaceId: string; reason: string }>; usedAI: boolean };

type Source = { id: string; title: string; gist: string; tags: string };

function loadSources(ids: string[]) {
  if (!ids.length) return [];
  const rows = getDb().prepare(`
    SELECT v.id, COALESCE(NULLIF(v.custom_title, ''), v.title) AS title, v.description, v.summary_json AS summaryJson,
      COALESCE((SELECT group_concat(t.name, ', ') FROM video_tags vt JOIN tags t ON t.id = vt.tag_id WHERE vt.video_id = v.id), '') AS tags
    FROM videos v WHERE v.id IN (${ids.map(() => "?").join(",")})
  `).all(...ids) as Array<{ id: string; title: string; description: string; summaryJson: string | null; tags: string }>;
  return rows.map((row): Source => {
    let gist = "";
    try { const summary = JSON.parse(row.summaryJson || "null") as { gist?: string; cardSummary?: string } | null; gist = summary?.gist || summary?.cardSummary || ""; } catch { gist = ""; }
    return { id: row.id, title: row.title.slice(0, 160), gist: (gist || row.description || "").replace(/\s+/g, " ").slice(0, 260), tags: row.tags };
  });
}

// Pista local (sin internet): a qué espacio se parece más cada fuente, comparando con lo que ya hay dentro.
async function localHints(videoIds: string[], spaces: Array<{ id: string; itemIds: string[] }>) {
  const prints = await meaningPrints();
  const centers = spaces.flatMap((space) => {
    const members = space.itemIds.map((id) => prints.get(id)).filter((print) => print !== undefined) as Float32Array[];
    if (!members.length) return [];
    const center = new Float32Array(members[0].length);
    for (const print of members) for (let index = 0; index < center.length; index += 1) center[index] += print[index];
    return [{ id: space.id, center: normalized(center), size: members.length }];
  });
  const hints = new Map<string, Array<{ spaceId: string; score: number }>>();
  for (const id of videoIds) {
    const print = prints.get(id);
    if (!print) continue;
    hints.set(id, centers.map((space) => ({ spaceId: space.id, score: cosineSimilarity(print, space.center) })).sort((a, b) => b.score - a.score).slice(0, 3));
  }
  return hints;
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["newSpaces", "placements"],
  properties: {
    newSpaces: { type: "array", items: { type: "object", additionalProperties: false, required: ["spaceId", "name"], properties: { spaceId: { type: "string" }, name: { type: "string" } } } },
    placements: { type: "array", items: { type: "object", additionalProperties: false, required: ["videoId", "spaceId", "reason"], properties: {
      videoId: { type: "string" }, spaceId: { type: "string" }, reason: { type: "string" },
    } } },
  },
};

export const INBOX_LIMIT = 150;
const MIN_NEW_SPACE = 4;

// Plan para la bandeja: a qué espacio va cada cosa suelta y qué espacios nuevos harían falta. No cambia nada: solo propone.
export async function planInbox(videoIds: string[]): Promise<OrganizePlan> {
  const spaces = listSmartSpaces();
  const sources = loadSources(videoIds.slice(0, INBOX_LIMIT));
  if (!sources.length) return { newSpaces: [], placements: [], usedAI: false };
  let hints = new Map<string, Array<{ spaceId: string; score: number }>>();
  try { if (spaces.length) hints = await localHints(sources.map((source) => source.id), spaces); } catch { /* sin modelo local: solo la IA */ }
  const local = () => sources.flatMap((source) => {
    const best = hints.get(source.id)?.[0];
    if (!best || best.score < 0.18) return [];
    const space = spaces.find((item) => item.id === best.spaceId)!;
    return [{ videoId: source.id, spaceId: best.spaceId, reason: `Se parece a lo que ya tienes en «${space.name}».` }];
  });
  if (getAIProvider() === "none") return { newSpaces: [], placements: local(), usedAI: false };
  // Claves cortas: con más de cien elementos, los ids largos solo gastan y confunden.
  const titles = new Map(loadSources(spaces.flatMap((space) => space.itemIds.slice(-6))).map((source) => [source.id, source.title]));
  const spaceBrief = spaces.map((space, index) => ({ spaceId: `e${index + 1}`, name: space.name, rule: space.query || "", examples: space.itemIds.slice(-6).map((id) => titles.get(id)).filter(Boolean) }));
  const itemBrief = sources.map((source, index) => ({ videoId: `v${index + 1}`, title: source.title, about: source.gist.slice(0, 180), tags: source.tags.slice(0, 160), closestSpaces: (hints.get(source.id) ?? []).map((hint) => spaces.find((space) => space.id === hint.spaceId)?.name).filter(Boolean) }));
  const prompt = `Ordena la bandeja de una biblioteca personal. Cada elemento de BANDEJA todavía no está en ningún espacio.

ESPACIOS que ya existen (con ejemplos de lo que contienen):
${JSON.stringify(spaceBrief)}

BANDEJA:
${JSON.stringify(itemBrief)}

1. Si un elemento pertenece claramente a un espacio existente, ponlo ahí.
2. Para lo que no encaje, propón en "newSpaces" hasta 6 espacios nuevos (spaceId "n1", "n2"…). Cada uno debe reunir al menos ${MIN_NEW_SPACE} elementos de la bandeja y servir para algo concreto que la persona querría volver a consultar. Nombre en español, de 1 a 4 palabras, claro y distinto de los que ya existen. Nada de cajones como «Varios» u «Otros».
3. Lo que no encaje en ninguno no lo incluyas en "placements": es mejor dejarlo suelto que forzarlo.

Cada elemento va a un solo espacio. "closestSpaces" es una pista automática, no una orden. En "reason" explica en español, en menos de 10 palabras, por qué va ahí.`;
  try {
    const answer = await askJson<{ newSpaces: Array<{ spaceId: string; name: string }>; placements: OrganizePlan["placements"] }>("organize_inbox", "Eres un bibliotecario digital cuidadoso. Escribes en español.", prompt, SCHEMA);
    const existing = new Map(spaces.map((space, index) => [`e${index + 1}`, space.id]));
    const fresh = new Map<string, { id: string; name: string }>();
    for (const space of answer.newSpaces ?? []) {
      const name = space.name.trim().slice(0, 60);
      // Si propone uno que ya existe con otro nombre de clave, se usa el que hay.
      const twin = spaces.find((item) => item.name.toLocaleLowerCase("es") === name.toLocaleLowerCase("es"));
      if (twin) existing.set(space.spaceId, twin.id);
      else if (name && !existing.has(space.spaceId) && ![...fresh.values()].some((item) => item.name.toLocaleLowerCase("es") === name.toLocaleLowerCase("es"))) fresh.set(space.spaceId, { id: `new:${space.spaceId}`, name });
    }
    const seen = new Set<string>();
    const placed = (answer.placements ?? []).flatMap((item) => {
      const source = sources[Number(item.videoId.slice(1)) - 1];
      const spaceId = existing.get(item.spaceId) ?? fresh.get(item.spaceId)?.id;
      if (!/^v\d+$/.test(item.videoId) || !source || !spaceId || seen.has(source.id)) return [];
      seen.add(source.id);
      return [{ videoId: source.id, spaceId, reason: item.reason.trim().slice(0, 120) }];
    });
    const newSpaces = [...fresh.values()].filter((space) => placed.filter((item) => item.spaceId === space.id).length >= MIN_NEW_SPACE);
    const usable = new Set([...existing.values(), ...newSpaces.map((space) => space.id)]);
    return { newSpaces, placements: placed.filter((item) => usable.has(item.spaceId)), usedAI: true };
  } catch (error) {
    console.warn("[LUMINA] La IA no pudo ordenar la bandeja:", error instanceof Error ? error.message.slice(0, 200) : error);
    return { newSpaces: [], placements: local(), usedAI: false };
  }
}
