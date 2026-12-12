import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { suggestForTag } from "@/lib/semantic-search";

export const runtime = "nodejs";

// Fuentes a las que también les quedaría esta etiqueta (se calcula en este Mac).
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireProfile();
    const { id } = await context.params;
    return NextResponse.json({ suggestions: await suggestForTag(id) });
  } catch (error) { return apiError(error); }
}
