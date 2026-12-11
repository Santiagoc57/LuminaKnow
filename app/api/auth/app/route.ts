import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";
import { createSessionToken, sessionCookie } from "@/lib/auth";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";

// LUMINA.app de este Mac entra sin PIN: trae la llave que solo tu usuario puede leer
// (~/Library/Application Support/LUMINA/app-key). El celular y otros aparatos no la tienen y siguen con PIN.
export async function POST() {
  try {
    const sent = (await cookies()).get("lumina_app_key")?.value || "";
    const keyFile = path.join(os.homedir(), "Library", "Application Support", "LUMINA", "app-key");
    const key = fs.existsSync(keyFile) ? fs.readFileSync(keyFile, "utf8").trim() : "";
    const ok = key.length >= 32 && sent.length === key.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(key));
    if (!ok) return NextResponse.json({ ok: false }, { status: 401 });
    const profile = getDb().prepare("SELECT id FROM profiles ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
    if (!profile) return NextResponse.json({ ok: false }, { status: 401 });
    const response = NextResponse.json({ ok: true });
    response.cookies.set(sessionCookie(createSessionToken(profile.id)));
    return response;
  } catch (error) { return apiError(error); }
}
