import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { findSimilarSources } from "@/lib/similar";
import { similarByMeaning } from "@/lib/semantic-search";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireProfile();
    const { id } = await context.params;
    // ?by=meaning → «Parecidos» (de qué trata); sin nada → «Misma vibra» (cómo se ve).
    if (new URL(request.url).searchParams.get("by") === "meaning") {
      const similar = await similarByMeaning(id);
      if (!similar) return NextResponse.json({ error: "Esta fuente todavía no tiene huella para comparar. Prueba en un momento." }, { status: 404 });
      return NextResponse.json({ similar });
    }
    const similar = findSimilarSources(id);
    if (!similar) return NextResponse.json({ error: "Esta fuente aún no tiene una huella visual para comparar." }, { status: 404 });
    return NextResponse.json({ similar });
  } catch (error) { return apiError(error); }
}
