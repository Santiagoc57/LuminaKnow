import { z } from "zod";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson } from "@/lib/extension-http";
import { answerSources, parseAnswer, readableAnswer, resolvePicks, type ChatHistoryItem } from "@/lib/chat-answer";
import { generateChatAnswer } from "@/lib/scoped-chat";

export const runtime = "nodejs";

// Chat desde el celular: a una fuente (id) o a toda la biblioteca. Responde la Mac, así que solo funciona en casa.
export async function POST(request: Request) {
  try {
    requireExtensionProfile(request);
    const body = z.object({ question: z.string().trim().min(2).max(2_000), id: z.string().min(1).optional(),
      history: z.array(z.object({ question: z.string().max(2_000), answer: z.string().max(12_000), sources: z.array(z.object({ id: z.string(), title: z.string() })).max(30) })).max(4).optional() }).parse(await request.json());
    const answer = await generateChatAnswer({ question: body.question, videoIds: body.id ? [body.id] : [], modelId: "auto",
      history: (body.history ?? []).flatMap((turn): ChatHistoryItem[] => [
        { role: "user", content: turn.question, citations: [] },
        { role: "assistant", content: `${turn.answer}${turn.sources.length ? `\nGuardados mostrados: ${turn.sources.map((source) => `«${source.title}»`).join(", ")}` : ""}`,
          citations: turn.sources.map((source) => ({ startSeconds: 0, endSeconds: 0, label: "", text: "", videoId: source.id, videoTitle: source.title })) },
      ]) });
    // Las marcas [S1] no le dicen nada al celular: se quitan y las fuentes van aparte, primero las recomendadas.
    const found = answerSources(answer.content, answer.citations);
    const parsed = parseAnswer(answer.content);
    const { picks, related } = resolvePicks(parsed, found);
    const listed = new Set([...picks, ...related].map((pick) => pick.source));
    const card = (group: "best" | "more") => (pick: (typeof picks)[number]) => ({ id: pick.source.videoId, title: pick.source.title, label: pick.label, reason: pick.reason, group });
    const others = found.filter((source) => !listed.has(source)).map((source) => ({ source, label: "", reason: "" }));
    const sources = [...picks.map(card("best")), ...[...related, ...others].map(card("more"))].filter((source) => source.id);
    const content = readableAnswer(answer.content, answer.citations, undefined, false).replace(/[ \t]+[—–-][ \t]*(?=[.:,*]|$)/gm, "")
      // En el celular una tabla no cabe: cada fila pasa a ser un punto de la lista.
      .replace(/^\s*\|?[\s:|-]*--[\s:|-]*\n/gm, "").replace(/^\s*\|(.+)\|\s*$/gm, (_, row: string) => `- ${row.split("|").map((cell) => cell.trim()).filter(Boolean).join(" · ")}`);
    return extensionJson(request, { content, sources, next: parsed.next });
  } catch (error) { return extensionError(request, error); }
}
