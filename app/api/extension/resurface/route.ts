import { z } from "zod";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson, extensionOptions } from "@/lib/extension-http";
import { relatedToPage } from "@/lib/page-related";

export const runtime = "nodejs";

const requestSchema = z.object({
  url: z.string().trim().url(),
  title: z.string().trim().transform((value) => value.slice(0, 240)).default(""),
  description: z.string().trim().transform((value) => value.slice(0, 2_000)).default(""),
});

export function OPTIONS(request: Request) { return extensionOptions(request); }

// «3 guardados sobre esto»: lo que ya tienes sobre el tema de la página que estás viendo.
export async function POST(request: Request) {
  try {
    requireExtensionProfile(request);
    const found = await relatedToPage(requestSchema.parse(await request.json()));
    return extensionJson(request, { items: found.map((item) => ({ id: item.id, title: item.title, url: item.url, luminaUrl: `/?video=${encodeURIComponent(item.id)}`, sourceType: item.sourceType, thumbnailUrl: item.thumbnailUrl, savedAt: item.savedAt, reason: "Trata de lo mismo" })) });
  } catch (error) { return extensionError(request, error); }
}
