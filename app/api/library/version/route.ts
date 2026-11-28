import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { libraryFingerprint } from "@/lib/icloud-sync";

export const runtime = "nodejs";

// Huella corta de la biblioteca: la ventana la consulta cada pocos segundos y solo recarga si cambió
// (algo guardado desde la extensión, el celular, Telegram, una carpeta vigilada o el otro Mac).
export async function GET() {
  try {
    await requireProfile();
    const version = crypto.createHash("sha1").update(libraryFingerprint()).digest("hex").slice(0, 16);
    return NextResponse.json({ version }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
