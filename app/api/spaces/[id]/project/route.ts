import { NextResponse } from "next/server";
import { z } from "zod";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { getProject, projectSuggestions, putInSpace, refreshProject, rejectSuggestions, saveProject } from "@/lib/projects";

export const runtime = "nodejs";
export const maxDuration = 120;

const ids = z.array(z.string().min(1)).min(1).max(100);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), goal: z.string().trim().min(1, "Escribe en una línea de qué va el proyecto.").max(300) }),
  z.object({ action: z.enum(["finish", "reopen", "remove"]) }),
  z.object({ action: z.enum(["accept", "reject"]), ids }),
]);

// Lo que LUMINA propone para un proyecto activo. La primera vez mira toda la biblioteca y tarda unos segundos.
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireProfile();
    const { id } = await context.params;
    if (!getProject(id)) return NextResponse.json({ error: "Espacio no encontrado." }, { status: 404 });
    let error = "";
    await refreshProject(id).catch((cause) => { error = cause instanceof Error ? cause.message : "No se pudo buscar."; });
    return NextResponse.json({ suggestions: projectSuggestions(id), error });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireProfile();
    const { id } = await context.params;
    if (!getProject(id)) return NextResponse.json({ error: "Espacio no encontrado." }, { status: 404 });
    const body = schema.parse(await request.json());
    if (body.action === "save") saveProject(id, { goal: body.goal, status: "active" });
    else if (body.action === "accept") putInSpace(id, body.ids);
    else if (body.action === "reject") rejectSuggestions(id, body.ids);
    else saveProject(id, { status: body.action === "finish" ? "done" : body.action === "reopen" ? "active" : "" });
    return NextResponse.json({ ok: true });
  } catch (error) { return apiError(error); }
}
