import { NextResponse } from "next/server";
import { mediaResponse, validMediaLink } from "@/lib/media-response";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ name: string }> }) {
  const { name } = await context.params;
  const query = new URL(request.url).searchParams;
  if (!validMediaLink(name, query.get("e"), query.get("k"))) return NextResponse.json({ error: "Este enlace venció. Ábrelo otra vez desde LUMINA." }, { status: 403 });
  return mediaResponse(name, request.headers.get("range"));
}
