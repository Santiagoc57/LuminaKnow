import { z } from "zod";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson, extensionOptions } from "@/lib/extension-http";
import { completeXPost, pendingXPosts } from "@/lib/x-complete";

export const runtime = "nodejs";

const text = (limit: number) => z.string().trim().default("").transform((value) => value.slice(0, limit));
const url = z.string().trim().url().catch("");
const schema = z.object({
  id: z.string().min(1).max(80),
  withReplies: z.boolean().default(false),
  items: z.array(z.object({ externalId: text(80), url, authorName: text(160), authorHandle: text(80), avatarUrl: url, text: text(20_000), publishedAt: text(80), previewUrl: url, depth: z.number().int().min(0).max(30).catch(0) })).max(80).default([]),
});

export function OPTIONS(request: Request) { return extensionOptions(request); }

// Posts de X que llegaron como enlace y conviene leer desde el navegador.
export async function GET(request: Request) {
  try { requireExtensionProfile(request); return extensionJson(request, { posts: pendingXPosts({ replies: new URL(request.url).searchParams.get("replies") === "1" }) }); }
  catch (error) { return extensionError(request, error); }
}

export async function POST(request: Request) {
  try {
    requireExtensionProfile(request);
    const { id, items, withReplies } = schema.parse(await request.json());
    return extensionJson(request, completeXPost(id, items, withReplies));
  } catch (error) { return extensionError(request, error); }
}
