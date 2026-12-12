import { getDb } from "./db";
import { ensureBudget, getAIProvider, getGemini, getOpenAI, GEMINI_TEXT_MODEL, openAICostFor, recordUsage, TAG_MODEL } from "./ai";
import { meaningPrints, normalized } from "./semantic-search";
import { listSmartSpaces } from "./spaces";
import { cosineSimilarity } from "./utils";

export type OrganizePlan = { placements: Array<{ videoId: string; spaceId: string; reason: string }>; usedAI: boolean };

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
  required: ["placements"],
  properties: {
    placements: { type: "array", items: { type: "object", additionalProperties: false, required: ["videoId", "spaceId", "reason"], properties: {
      videoId: { type: "string" }, spaceId: { type: "string" }, reason: { type: "string" },
    } } },
  },
};

// Plan para la bandeja: a qué espacio va cada cosa que todavía no está en ninguno. No cambia nada: solo propone.
export async function planInbox(videoIds: string[]): Promise<OrganizePlan> {
  const spaces = listSmartSpaces();
  if (!spaces.length) throw new Error("Primero crea algún espacio: el plan reparte lo de la bandeja entre tus espacios.");
  const sources = loadSources(videoIds.slice(0, 40));
  if (!sources.length) return { placements: [], usedAI: false };
  let hints = new Map<string, Array<{ spaceId: string; score: number }>>();
  try { hints = await localHints(sources.map((source) => source.id), spaces); } catch { /* sin modelo local: solo la IA */ }
  const local = () => sources.flatMap((source) => {
    const best = hints.get(source.id)?.[0];
    if (!best || best.score < 0.18) return [];
    const space = spaces.find((item) => item.id === best.spaceId)!;
    return [{ videoId: source.id, spaceId: best.spaceId, reason: `Se parece a lo que ya tienes en «${space.name}».` }];
  });
  const provider = getAIProvider();
  if (provider === "none") return { placements: local(), usedAI: false };
  const titles = new Map(loadSources(spaces.flatMap((space) => space.itemIds.slice(-6))).map((source) => [source.id, source.title]));
  const spaceBrief = spaces.map((space) => ({ spaceId: space.id, name: space.name, rule: space.query || "", examples: space.itemIds.slice(-6).map((id) => titles.get(id)).filter(Boolean) }));
  const itemBrief = sources.map((source) => ({ videoId: source.id, title: source.title, about: source.gist, tags: source.tags, closestSpaces: (hints.get(source.id) ?? []).map((hint) => spaces.find((space) => space.id === hint.spaceId)?.name).filter(Boolean) }));
  const prompt = `Ordena la bandeja de una biblioteca personal. Cada elemento de BANDEJA todavía no está en ningún espacio.\n\nESPACIOS (con ejemplos de lo que ya contienen):\n${JSON.stringify(spaceBrief)}\n\nBANDEJA:\n${JSON.stringify(itemBrief)}\n\nPara cada elemento elige el spaceId del espacio al que claramente pertenece, o "" si ninguno encaja bien. Es mejor dejarlo en la bandeja que forzarlo. "closestSpaces" es una pista automática, no una orden. En "reason" explica en español, en menos de 12 palabras, por qué va ahí (vacío si "").`;
  try {
    ensureBudget();
    let parsed: { placements?: OrganizePlan["placements"] } = {};
    if (provider === "gemini") {
      const response = await getGemini()!.models.generateContent({ model: GEMINI_TEXT_MODEL, contents: prompt, config: { systemInstruction: "Eres un bibliotecario digital cuidadoso. Responde únicamente JSON válido, en español.", responseMimeType: "application/json", responseJsonSchema: SCHEMA } });
      parsed = JSON.parse(response.text || "{}");
      const usage = response.usageMetadata;
      if (usage) recordUsage("organize_inbox", GEMINI_TEXT_MODEL, usage.promptTokenCount || 0, usage.candidatesTokenCount || 0, 0);
    } else {
      const response = await getOpenAI()!.responses.create({ model: TAG_MODEL, input: [{ role: "system", content: "Eres un bibliotecario digital cuidadoso. Responde en español." }, { role: "user", content: prompt }], text: { format: { type: "json_schema", name: "organize_inbox", strict: true, schema: SCHEMA } } });
      parsed = JSON.parse(response.output_text || "{}");
      if (response.usage) recordUsage("organize_inbox", TAG_MODEL, response.usage.input_tokens, response.usage.output_tokens, openAICostFor(TAG_MODEL, response.usage.input_tokens, response.usage.output_tokens));
    }
    const known = new Set(spaces.map((space) => space.id));
    const wanted = new Set(sources.map((source) => source.id));
    const seen = new Set<string>();
    const placements = (parsed.placements ?? []).filter((item) => wanted.has(item.videoId) && known.has(item.spaceId) && !seen.has(item.videoId) && seen.add(item.videoId))
      .map((item) => ({ videoId: item.videoId, spaceId: item.spaceId, reason: item.reason.trim().slice(0, 120) }));
    return { placements, usedAI: true };
  } catch {
    return { placements: local(), usedAI: false };
  }
}
