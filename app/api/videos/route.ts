import { z } from "zod";
import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { listVideos } from "@/lib/data";
import { apiError } from "@/lib/http";
import { saveLink } from "@/lib/save-link";
import type { SourceType, VideoStatus } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    await requireProfile();
    const params = new URL(request.url).searchParams;
    const booleanParam = (name: string) => params.has(name) ? params.get(name) === "true" : undefined;
    const allowedStatuses: VideoStatus[] = ["saved", "queued", "extracting", "indexing", "summarizing", "ready", "needs_transcript", "failed"];
    const statuses = params.getAll("status").filter((value): value is VideoStatus => allowedStatuses.includes(value as VideoStatus));
    return NextResponse.json({ videos: listVideos({
      q: params.get("q") || "",
      sourceType: ["youtube", "x", "reddit", "web"].includes(params.get("sourceType") || "") ? params.get("sourceType") as SourceType : undefined,
      collectionId: params.get("collectionId") || undefined,
      tagIds: params.getAll("tagId"),
      author: params.get("author") || undefined,
      statuses,
      dateFrom: params.get("dateFrom") || undefined,
      dateTo: params.get("dateTo") || undefined,
      publishedFrom: params.get("publishedFrom") || undefined,
      publishedTo: params.get("publishedTo") || undefined,
      hasNotes: booleanParam("hasNotes"),
      hasSummary: booleanParam("hasSummary"),
      thread: params.get("thread") === "thread" || params.get("thread") === "single" ? params.get("thread") as "thread" | "single" : undefined,
      sort: ["recent", "oldest", "title", "author"].includes(params.get("sort") || "") ? params.get("sort") as "recent" | "oldest" | "title" | "author" : "recent",
    }) });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const profile = await requireProfile();
    const input = z.object({
      url: z.string().trim().min(1),
      mode: z.enum(["save", "process"]).default("process"),
      title: z.string().trim().max(200).optional(),
      tagIds: z.array(z.string().trim().min(1).max(80)).max(5).default([]),
    }).parse(await request.json());
    const result = await saveLink({ ...input, profileId: profile.id });
    return NextResponse.json(result, { status: result.duplicate ? 200 : 201 });
  } catch (error) {
    return apiError(error);
  }
}
