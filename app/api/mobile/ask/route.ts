import { z } from "zod";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson } from "@/lib/extension-http";
import { answerSources, parseAnswer, readableAnswer, resolvePicks } from "@/lib/chat-answer";
import { generateChatAnswer } from "@/lib/scoped-chat";

export const runtime = "nodejs";

// Chat desde el celular: a una fuente (id) o a toda la biblioteca. Responde la Mac, así que solo funciona en casa.
export async function POST(request: Request) {
  try {
    requireExtensionProfile(request);
    const body = z.object({ question: z.string().trim().min(2).max(2_000), id: z.string().min(1).optional() }).parse(await request.json());
    const answer = await generateChatAnswer({ question: body.question, videoIds: body.id ? [body.id] : [], modelId: "auto" });
    // Las marcas [S1] no le dicen nada al celular: se quitan y las fuentes van aparte, primero las recomendadas.
    const found = answerSources(answer.content, answer.citations);
    const { picks, related } = resolvePicks(parseAnswer(answer.content), found);
    const sources = [...new Set([...picks, ...related].map((pick) => pick.source).concat(found))].filter((source) => source.videoId).map((source) => ({ id: source.videoId, title: source.title }));
    const content = readableAnswer(answer.content, answer.citations).replace(/[ \t]+[—–-][ \t]*(?=[.:,*]|$)/gm, "")
      // En el celular una tabla no cabe: cada fila pasa a ser un punto de la lista.
      .replace(/^\s*\|?[\s:|-]*--[\s:|-]*\n/gm, "").replace(/^\s*\|(.+)\|\s*$/gm, (_, row: string) => `- ${row.split("|").map((cell) => cell.trim()).filter(Boolean).join(" · ")}`);
    return extensionJson(request, { content, sources });
  } catch (error) { return extensionError(request, error); }
}
