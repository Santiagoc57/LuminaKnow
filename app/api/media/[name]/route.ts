import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { mediaResponse } from "@/lib/media-response";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ name: string }> }) {
  try {
    await requireProfile();
    return mediaResponse((await context.params).name, request.headers.get("range"));
  } catch (error) { return apiError(error); }
}
