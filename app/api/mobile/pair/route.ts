import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/http";
import { redeemPairCode } from "@/lib/mobile-pair";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const { code, name } = z.object({ code: z.string().trim().min(6).max(12), name: z.string().max(80).default("") }).parse(await request.json());
    return NextResponse.json({ token: redeemPairCode(code, name) });
  } catch (error) { return apiError(error); }
}
