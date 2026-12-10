import { connectStatus, startConnect } from "@/lib/extension-connect";
import { extensionError, extensionJson, extensionOptions } from "@/lib/extension-http";

export const runtime = "nodejs";

export function OPTIONS(request: Request) { return extensionOptions(request); }

// Solo la extensión (origen moz-extension:// o chrome-extension://) puede pedir conexión.
// Y solo desde este Mac (dirección de origen local), nunca desde otro aparato de la red de la casa.
const fromExtension = (request: Request) => /^(chrome-extension|moz-extension):\/\//.test(request.headers.get("origin") || "") && /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test((request.headers.get("x-forwarded-for") || "").split(",")[0].trim());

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
