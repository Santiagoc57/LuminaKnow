import fs from "node:fs";
import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { mediaPathFromUrl, mimeForMediaName } from "@/lib/media";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ name: string }> }) {
  try {
    await requireProfile();
    const { name } = await context.params;
    const file = mediaPathFromUrl(`/api/media/${name}`);
    const mime = mimeForMediaName(name);
    if (!file || !mime || !fs.existsSync(file)) return NextResponse.json({ error: "Imagen no encontrada." }, { status: 404 });
    // Videos: por partes (Range), para poder adelantar sin cargarlo entero.
    if (mime.startsWith("video/")) {
      const size = fs.statSync(file).size;
      const match = /bytes=(\d*)-(\d*)/.exec(request.headers.get("range") || "");
      const start = match && match[1] ? Number(match[1]) : 0;
      const end = match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      const handle = fs.openSync(file, "r");
      const chunk = Buffer.alloc(end - start + 1);
      fs.readSync(handle, chunk, 0, chunk.length, start); fs.closeSync(handle);
      return new NextResponse(new Uint8Array(chunk), { status: match ? 206 : 200, headers: { "Content-Type": mime, "Accept-Ranges": "bytes", "Content-Length": String(chunk.length), ...(match ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}), "Cache-Control": "private, max-age=86400" } });
    }
    return new NextResponse(new Uint8Array(fs.readFileSync(/* turbopackIgnore: true */ file)), {
      headers: { "Content-Type": mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) { return apiError(error); }
}
