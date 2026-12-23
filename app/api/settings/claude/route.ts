import { NextResponse } from "next/server";
import { z } from "zod";
import { requireProfile } from "@/lib/auth";
import { claudeConnected, connectClaude, disconnectClaude } from "@/lib/claude-link";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";

export async function GET() {
  try { await requireProfile(); return NextResponse.json({ connected: claudeConnected() }); } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    await requireProfile();
    const { connected } = z.object({ connected: z.boolean() }).parse(await request.json());
    if (connected) connectClaude(); else disconnectClaude();
    return NextResponse.json({ connected: claudeConnected() });
  } catch (error) { return apiError(error); }
}
