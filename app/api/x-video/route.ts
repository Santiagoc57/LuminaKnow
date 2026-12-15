import { existsSync } from "node:fs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { mediaFilePath } from "@/lib/media";
import { downloadXVideo, xVideoName } from "@/lib/transcript";
import { parseXUrl } from "@/lib/utils";

export const runtime = "nodejs";
export const maxDuration = 300;

// ▶ en un post de X con video: devuelve la copia local, bajándola primero si todavía no está.
export async function POST(request: Request) {
  try {
    await requireProfile();
    const { url } = z.object({ url: z.string().max(400) }).parse(await request.json());
    const parsed = parseXUrl(url);
    const name = parsed && xVideoName(parsed.url);
    if (!parsed || !name) return NextResponse.json({ error: "Enlace de X no válido." }, { status: 400 });
    if (!existsSync(mediaFilePath(name))) await downloadXVideo(parsed.url).catch(() => null);
    if (!existsSync(mediaFilePath(name))) return NextResponse.json({ error: "No pudimos traer el video de X." }, { status: 502 });
    return NextResponse.json({ url: `/api/media/${name}` });
  } catch (error) { return apiError(error); }
}
