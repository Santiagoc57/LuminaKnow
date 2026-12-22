import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAIProvider } from "@/lib/ai";
import { clipExtension } from "@/lib/clip-format";
import { createClipSource, looksLikeClip, MAX_CLIP_BYTES } from "@/lib/clips";
import { getDb } from "@/lib/db";
import { requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson } from "@/lib/extension-http";
import { createPdfSource, isPdfBytes, MAX_PDF_BYTES } from "@/lib/pdf";
import { makeId } from "@/lib/utils";
import { scheduleJob } from "@/lib/worker";

export const runtime = "nodejs";
export const maxDuration = 900;

// PDF, audio o video compartido desde el celular. Llega tal cual (sin convertir a texto) y se escribe en disco
// a medida que entra, para que un video largo no llene la memoria.
export async function POST(request: Request) {
  let directory = "";
  try {
    const profile = requireExtensionProfile(request);
    if (!request.body) throw new Error("El archivo llegó vacío.");
    let name = "";
    try { name = decodeURIComponent(request.headers.get("x-lumina-name") || ""); } catch { /* queda sin nombre */ }
    name = path.basename(name).slice(0, 200);
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-movil-"));
    const file = path.join(directory, "archivo");
    const output = fs.openSync(file, "w");
    let size = 0;
    try {
      for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > MAX_CLIP_BYTES) throw new Error("El archivo supera los 300 MB.");
        fs.writeSync(output, chunk);
      }
    } finally { fs.closeSync(output); }
    // Si la conexión se cortó a medias, no se guarda un archivo incompleto.
    const expected = Number(request.headers.get("content-length") || 0);
    if (!size || (expected && expected !== size)) throw new Error("El archivo llegó incompleto. Se volverá a intentar.");
    const head = Buffer.alloc(16);
    const handle = fs.openSync(file, "r");
    try { fs.readSync(handle, head, 0, 16, 0); } finally { fs.closeSync(handle); }

    let result: { id: string; duplicate: boolean };
    if (isPdfBytes(head)) {
      if (size > MAX_PDF_BYTES) throw new Error("El PDF supera los 80 MB.");
      result = await createPdfSource({ bytes: new Uint8Array(fs.readFileSync(file)), profileId: profile.id, fileName: name });
      if (!result.duplicate && getAIProvider() !== "none") {
        // Como los enlaces del celular: se analiza solo, sin pedirlo en el Mac.
        const db = getDb();
        const jobId = makeId("job");
        const now = new Date().toISOString();
        db.transaction(() => {
          db.prepare("UPDATE videos SET status = 'queued', updated_at = ? WHERE id = ?").run(now, result.id);
          db.prepare("INSERT INTO jobs(id, video_id, kind, status, created_at, updated_at) VALUES(?, ?, 'pdf', 'queued', ?, ?)").run(jobId, result.id, now, now);
        })();
        scheduleJob(jobId, result.id, "pdf");
      }
    } else {
      const extension = clipExtension(name, request.headers.get("content-type") || "");
      if (!extension || !looksLikeClip(head)) throw new Error("LUMINA acepta PDF, audio y video. Este archivo es de otro tipo.");
      result = await createClipSource({ file, extension, fileName: name, profileId: profile.id });
    }
    const row = getDb().prepare("SELECT COALESCE(NULLIF(custom_title, ''), title) AS title FROM videos WHERE id = ?").get(result.id) as { title: string } | undefined;
    return extensionJson(request, { ...result, title: row?.title || name, luminaUrl: `/?video=${encodeURIComponent(result.id)}` }, { status: result.duplicate ? 200 : 201 });
  } catch (error) { return extensionError(request, error); }
  finally { if (directory) fs.rmSync(directory, { recursive: true, force: true }); }
}
