import crypto from "node:crypto";
import { createExtensionToken } from "./extension-auth";

// Vincular la extensión sin copiar códigos: la extensión pide permiso, la ventana de LUMINA
// (donde ya iniciaste sesión) muestra «¿Conectar Firefox?» y con un clic queda conectada.
type ConnectRequest = { id: string; secret: string; browser: string; createdAt: number; token?: string; denied?: boolean };
const TTL = 5 * 60_000;
const store = ((globalThis as { __luminaConnect?: Map<string, ConnectRequest> }).__luminaConnect ??= new Map());

function sweep() { const now = Date.now(); for (const [id, item] of store) if (now - item.createdAt > TTL) store.delete(id); }

export function startConnect(browser: string) {
  sweep();
  if (store.size >= 5) throw new Error("Demasiadas solicitudes de conexión. Espera unos minutos.");
  const item: ConnectRequest = { id: crypto.randomBytes(9).toString("base64url"), secret: crypto.randomBytes(24).toString("base64url"), browser: browser.slice(0, 30) || "Navegador", createdAt: Date.now() };
  store.set(item.id, item);
  return { id: item.id, secret: item.secret };
}

export function connectStatus(id: string, secret: string) {
  sweep();
  const item = store.get(id);
  if (!item || !crypto.timingSafeEqual(Buffer.from(item.secret.padEnd(64)), Buffer.from(String(secret).slice(0, 64).padEnd(64)))) return { status: "expired" as const };
  if (item.denied) { store.delete(id); return { status: "denied" as const }; }
  if (!item.token) return { status: "pending" as const };
  store.delete(id);
  return { status: "approved" as const, token: item.token };
}

export function pendingConnects() {
  sweep();
  return [...store.values()].filter((item) => !item.token && !item.denied).map(({ id, browser, createdAt }) => ({ id, browser, createdAt }));
}

export function answerConnect(id: string, profileId: string, allow: boolean) {
  const item = store.get(id);
  if (!item) return false;
  if (allow) item.token = createExtensionToken(profileId); else item.denied = true;
  return true;
}
