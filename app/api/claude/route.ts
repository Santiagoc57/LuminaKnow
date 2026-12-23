import { NextResponse } from "next/server";
import { isClaudeRequest } from "@/lib/claude-link";
import { claudeCall, runClaudeTool } from "@/lib/claude-tools";
import { apiError } from "@/lib/http";

export const runtime = "nodejs";

// Lo que pide el puente de Claude (scripts/claude/lumina-mcp.mjs), con la llave de este Mac.
export async function POST(request: Request) {
  try {
    if (!isClaudeRequest(request)) return NextResponse.json({ error: "Claude no está conectado." }, { status: 401 });
    return NextResponse.json(await runClaudeTool(claudeCall.parse(await request.json())));
  } catch (error) { return apiError(error); }
}
