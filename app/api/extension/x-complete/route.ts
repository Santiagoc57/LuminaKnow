import { z } from "zod";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson, extensionOptions } from "@/lib/extension-http";
import { completeXPost, pendingXPosts } from "@/lib/x-complete";

export const runtime = "nodejs";

const text = (limit: number) => z.string().trim().default("").transform((value) => value.slice(0, limit));
const url = z.string().trim().url().catch("");
const schema = z.object({
  id: z.string().min(1).max(80),
  items: z.array(z.object({ externalId: text(80), url, authorName: text(160), authorHandle: text(80), avatarUrl: url, text: text(20_000), publishedAt: text(80), previewUrl: url })).max(25).default([]),
});

export function OPTIONS(request: Request) { return extensionOptions(request); }

// Posts de X que llegaron como enlace y conviene leer desde el navegador.
export async function GET(request: Request) {
  try { requireExtensionProfile(request); return extensionJson(request, { posts: pendingXPosts() }); }
  catch (error) { return extensionError(request, error); }
}

export async function POST(request: Request) {
  try {
    requireExtensionProfile(request);
    const { id, items } = schema.parse(await request.json());
    return extensionJson(request, completeXPost(id, items));
  } catch (error) { return extensionError(request, error); }
}
