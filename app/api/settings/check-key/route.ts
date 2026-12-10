import { z } from "zod";
import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { getGeminiKey, getOpenAIKey } from "@/lib/secrets";
import { apiError } from "@/lib/http";
import { EMBEDDING_MODEL, TEXT_MODEL, TRANSCRIPTION_MODEL } from "@/lib/ai";

// Prueba una clave de IA (la que acabas de pegar o la guardada) con una consulta que no gasta nada: listar modelos.
async function probe(provider: "openai" | "gemini", key: string) {
  const response = provider === "openai"
    ? await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(12_000) })
    : await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(12_000) });
  if (response.ok && provider === "openai") {
    // Una clave puede ser válida pero de un proyecto sin modelos permitidos: se revisan los que usa LUMINA.
    const list = await response.json().catch(() => null) as { data?: Array<{ id: string }> } | null;
    const available = new Set((list?.data || []).map((model) => model.id));
    if (!available.size) return { ok: false, message: "La clave entra, pero su proyecto no tiene modelos habilitados (OpenAI → Proyecto → Límites → permitir modelos)" };
    const missing = [TEXT_MODEL, TRANSCRIPTION_MODEL, EMBEDDING_MODEL].filter((model) => !available.has(model));
    if (missing.length) return { ok: false, message: `Funciona, pero falta permiso para: ${missing.join(", ")}` };
    return { ok: true, message: "Funciona · resúmenes, transcripción y búsqueda" };
  }
  if (response.ok) return { ok: true, message: "Funciona" };
  const body = await response.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
  const detail = body?.error?.message || "";
  if (response.status === 401 || response.status === 403 || response.status === 400) {
    if (/expired/i.test(detail)) return { ok: false, message: "La clave caducó" };
    return { ok: false, message: "La clave no es válida" };
  }
  if (response.status === 429) return { ok: false, message: /quota|billing/i.test(detail) ? "Sin saldo o sin cuota en la cuenta" : "Demasiadas consultas; prueba en un momento" };
  return { ok: false, message: `El servicio respondió ${response.status}` };
}

export async function POST(request: Request) {
  try {
    await requireProfile();
    const data = z.object({ provider: z.enum(["openai", "gemini"]), key: z.string().trim().max(400).optional() }).parse(await request.json());
    const key = data.key || (data.provider === "openai" ? getOpenAIKey() : getGeminiKey());
    if (!key) return NextResponse.json({ ok: false, message: "No hay clave" });
    try {
      return NextResponse.json(await probe(data.provider, key));
    } catch {
      return NextResponse.json({ ok: false, message: "Sin conexión a internet" });
    }
  } catch (error) {
    return apiError(error);
  }
}
