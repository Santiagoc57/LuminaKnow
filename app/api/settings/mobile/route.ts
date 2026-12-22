import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { apiError } from "@/lib/http";
import { mobileHttpsStatus } from "@/lib/mobile-https";
import { listMobileDevices, removeMobileDevice } from "@/lib/mobile-devices";
import { createPairCode } from "@/lib/mobile-pair";

export const runtime = "nodejs";

function status(profileId: string) {
  const https = mobileHttpsStatus();
  const devices = listMobileDevices(profileId);
  const address = https.addresses[0] || "";
  return {
    connected: devices.length > 0,
    devices,
    https,
    appUrl: address ? `https://${address}:${https.port}/m/index.html` : "",
    certUrl: address ? `http://${address}:${process.env.PORT || 3000}/api/mobile/ca` : "",
  };
}

export async function GET() {
  try { const profile = await requireProfile(); return NextResponse.json(status(profile.id)); } catch (error) { return apiError(error); }
}

export async function POST() {
  try { const profile = await requireProfile(); return NextResponse.json({ ...status(profile.id), ...createPairCode(profile.id) }); } catch (error) { return apiError(error); }
}

// Desvincula solo el celular indicado.
export async function DELETE(request: Request) {
  try { const profile = await requireProfile(); const id = new URL(request.url).searchParams.get("id"); if (id === null) throw new Error("Falta decir qué celular."); removeMobileDevice(profile.id, id); return NextResponse.json(status(profile.id)); } catch (error) { return apiError(error); }
}
