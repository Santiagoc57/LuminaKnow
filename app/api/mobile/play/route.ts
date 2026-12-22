import fs from "node:fs";
import { z } from "zod";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson } from "@/lib/extension-http";
import { mediaFilePath } from "@/lib/media";
import { signedMediaUrl } from "@/lib/media-response";
import { mobileMedia } from "@/lib/mobile-media";

export const runtime = "nodejs";
export const maxDuration = 300;

// ▶ en el celular: entrega un enlace temporal a la copia del Mac, bajándola antes si hace falta.
export async function POST(request: Request) {
  try {
    requireExtensionProfile(request);
    const { id } = z.object({ id: z.string().min(1) }).parse(await request.json());
    const media = mobileMedia(id);
    if (!media) return extensionJson(request, { error: "Esta fuente no tiene un archivo para abrir." }, { status: 404 });
    if (!fs.existsSync(mediaFilePath(media.name)) && media.fetch) await media.fetch().catch(() => null);
    if (!fs.existsSync(mediaFilePath(media.name))) return extensionJson(request, { error: "Tu Mac no pudo traer el archivo. Ábrelo en el original." }, { status: 502 });
    return extensionJson(request, { url: signedMediaUrl(media.name), kind: media.kind });
  } catch (error) { return extensionError(request, error); }
}
