import { NextResponse } from "next/server";
import { retagStatus, startRetagLibrary } from "@/lib/retag";
import { z } from "zod";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { checkLinks, findDuplicates, listLinkProblems } from "@/lib/maintenance";
import { backfillSnapshots } from "@/lib/snapshots";
import { applyTagTidy, planTagTidy, tagTidyUndoInfo, undoTagTidy } from "@/lib/tag-tidy";
import { retitleLibrary } from "@/lib/retitle";

// Mantenimiento de la biblioteca: duplicados y enlaces rotos.
export async function GET() {
  try {
    await requireProfile();
    return NextResponse.json({ duplicates: findDuplicates(), broken: listLinkProblems() });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  try {
    await requireProfile();
    const body = await request.json();
    const { action } = z.object({ action: z.enum(["check-links", "snapshots", "retag", "retag-status", "tidy-info", "tidy-plan", "tidy-apply", "tidy-undo", "retitle"]) }).parse(body);
    if (action === "retitle") return NextResponse.json({ changed: await retitleLibrary() });
    if (action === "tidy-info") return NextResponse.json({ undo: tagTidyUndoInfo() });
    if (action === "tidy-plan") return NextResponse.json(await planTagTidy());
    if (action === "tidy-apply") {
      const { changes } = z.object({ changes: z.array(z.object({ id: z.string().min(1).max(80), intoId: z.string().min(1).max(80).nullable() })).min(1).max(2_000) }).parse(body);
      return NextResponse.json(applyTagTidy(changes));
    }
    if (action === "tidy-undo") return NextResponse.json(undoTagTidy());
    if (action === "check-links") return NextResponse.json({ broken: await checkLinks() });
    if (action === "snapshots") return NextResponse.json(await backfillSnapshots());
    if (action === "retag") return NextResponse.json(startRetagLibrary());
    if (action === "retag-status") return NextResponse.json(retagStatus());
    return NextResponse.json({ ok: true });
  } catch (error) { return apiError(error); }
}
