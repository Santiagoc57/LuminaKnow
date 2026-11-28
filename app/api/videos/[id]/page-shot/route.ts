import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { apiError } from "@/lib/http";
import { fullPageShot } from "@/lib/page-shot";

export const runtime = "nodejs";

// Captura de la página completa de una web (se genera la primera vez que se abre la tarjeta).
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireProfile();
    const { id } = await context.params;
    const row = getDb().prepare("SELECT url, source_type AS type FROM videos WHERE id = ?").get(id) as { url: string; type: string } | undefined;
    if (!row || row.type !== "web") return NextResponse.json({ error: "No disponible." }, { status: 404 });
    const bytes = await fullPageShot(id, row.url);
    if (!bytes) return NextResponse.json({ error: "No se pudo capturar la página." }, { status: 404 });
    return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  } catch (error) { return apiError(error); }
}
