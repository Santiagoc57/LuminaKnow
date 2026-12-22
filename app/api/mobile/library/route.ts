import { mobileDeviceId, requireExtensionProfile } from "@/lib/extension-auth";
import { extensionError, extensionJson } from "@/lib/extension-http";
import { touchMobileDevice } from "@/lib/mobile-devices";
import { mobileLibrary, pruneMobileThumbs } from "@/lib/mobile-library";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// La biblioteca completa en versión ligera para la app del celular (ver y leer sin conexión).
export async function GET(request: Request) {
  try {
    const profile = requireExtensionProfile(request);
    touchMobileDevice(profile.id, mobileDeviceId(request));
    const library = mobileLibrary();
    pruneMobileThumbs(library.items.map((item) => `${item.id}-${item.thumb}.webp`));
    return extensionJson(request, library, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return extensionError(request, error); }
}
