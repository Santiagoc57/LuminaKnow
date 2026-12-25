import { getDb } from "@/lib/db";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson, extensionOptions } from "@/lib/extension-http";
import { itemTagState } from "@/lib/extension-item";
import { thumbnailFor } from "@/lib/thumbs";

export const runtime = "nodejs";

export function OPTIONS(request: Request) { return extensionOptions(request); }

// El aviso de la extensión pide aquí la foto, el título, el enlace y las etiquetas reales (y vuelve a preguntar mientras la IA termina).
export async function GET(request: Request) {
  try {
    requireExtensionProfile(request);
    const id = new URL(request.url).searchParams.get("id") || "";
    if (!id) throw new Error("Falta la fuente.");
    const row = getDb().prepare("SELECT url, COALESCE(NULLIF(custom_title, ''), title) AS title FROM videos WHERE id = ?").get(id) as { url: string; title: string } | undefined;
    // La miniatura va dentro de la respuesta: muchas páginas (X, por ejemplo) no dejan cargar imágenes de otra dirección.
    const thumb = row ? await thumbnailFor(id, 320).catch(() => null) : null;
    return extensionJson(request, { ...itemTagState(id), url: row?.url || "", title: row?.title || "", thumb: thumb ? `data:image/webp;base64,${Buffer.from(thumb).toString("base64")}` : "" });
  } catch (error) { return extensionError(request, error); }
}
