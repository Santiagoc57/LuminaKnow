import { connectStatus, startConnect } from "@/lib/extension-connect";
import { extensionError, extensionJson, extensionOptions } from "@/lib/extension-http";

export const runtime = "nodejs";

export function OPTIONS(request: Request) { return extensionOptions(request); }

// Solo desde este Mac (dirección local), nunca desde otro aparato de la red. Firefox a veces no manda
// «Origin» en las peticiones de la extensión: se acepta sin origen, pero nunca el de una página web.
// La puerta real es que tú pulses «Permitir» en LUMINA; la consulta de estado además exige el secreto.
const fromExtension = (request: Request) => {
  const origin = request.headers.get("origin") || "";
  const okOrigin = !origin || origin === "null" || /^(chrome-extension|moz-extension):\/\//.test(origin);
  return okOrigin && /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test((request.headers.get("x-forwarded-for") || "").split(",")[0].trim());
};

export async function POST(request: Request) {
  try {
    if (!fromExtension(request)) return extensionJson(request, { error: "Solo la extensión puede pedir conexión." }, { status: 403 });
    const body = await request.json().catch(() => ({})) as { browser?: string };
    return extensionJson(request, startConnect(String(body.browser || "Navegador")));
  } catch (error) { return extensionError(request, error); }
}

export async function GET(request: Request) {
  try {
    if (!fromExtension(request)) return extensionJson(request, { error: "Solo la extensión." }, { status: 403 });
    const url = new URL(request.url);
    return extensionJson(request, connectStatus(url.searchParams.get("id") || "", url.searchParams.get("secret") || ""));
  } catch (error) { return extensionError(request, error); }
}
