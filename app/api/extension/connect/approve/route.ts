import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { answerConnect, pendingConnects } from "@/lib/extension-connect";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";

export async function GET() {
  try { await requireProfile(); return NextResponse.json({ pending: pendingConnects() }); } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    const profile = await requireProfile();
    const body = await request.json() as { id?: string; allow?: boolean };
    return NextResponse.json({ ok: answerConnect(String(body.id || ""), profile.id, body.allow !== false) });
  } catch (error) { return apiError(error); }
}
