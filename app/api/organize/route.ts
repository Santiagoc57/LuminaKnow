import { z } from "zod";
import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { INBOX_LIMIT, planInbox } from "@/lib/organize";

export const runtime = "nodejs";

// Propone a qué espacio va cada cosa de la bandeja. No cambia nada: se aplica desde la app con lo que aceptes.
export async function POST(request: Request) {
  try {
    await requireProfile();
    const { videoIds } = z.object({ videoIds: z.array(z.string().min(1).max(80)).min(1).max(INBOX_LIMIT) }).parse(await request.json());
    return NextResponse.json(await planInbox(videoIds));
  } catch (error) { return apiError(error); }
}
