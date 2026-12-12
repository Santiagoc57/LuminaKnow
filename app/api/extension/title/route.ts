import { z } from "zod";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson, extensionOptions } from "@/lib/extension-http";
import { extractXPost } from "@/lib/x-post";
import { proposeTitleFor, proposeTitleFromText } from "@/lib/retitle";

export const runtime = "nodejs";

export function OPTIONS(request: Request) { return extensionOptions(request); }

// «✦ Proponer título» del diálogo: un título según para qué sirve lo que guardas. No guarda nada.
export async function POST(request: Request) {
  try {
    requireExtensionProfile(request);
    const body = z.object({ id: z.string().max(80).optional(), url: z.string().max(2_000).default(""), title: z.string().max(400).default(""), text: z.string().max(6_000).default(""), author: z.string().max(200).default("") }).parse(await request.json());
    if (body.id) return extensionJson(request, { title: await proposeTitleFor(body.id) });
    let text = body.text.trim();
    // En X a veces no se puede leer el texto del post desde la página: se pide el texto público.
    if (!text && /^https:\/\/(x|twitter)\.com\//.test(body.url)) { try { text = (await extractXPost(body.url)).description; } catch { text = ""; } }
    if (!text && !body.title.trim()) throw new Error("No hay texto para proponer un título.");
    return extensionJson(request, { title: await proposeTitleFromText({ title: body.title, author: body.author, text: text || body.title }) });
  } catch (error) { return extensionError(request, error); }
}
