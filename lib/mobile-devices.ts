import { getDb } from "./db";
import { createExtensionToken, hasExtensionToken, revokeExtensionToken } from "./extension-auth";
import { makeId } from "./utils";

// Cada celular vinculado tiene su propio código de acceso: vincular o quitar uno no toca los demás.
export type MobileDevice = { id: string; name: string; createdAt: string; lastSeenAt: string };

const key = (profileId: string) => `mobile_devices:${profileId}`;

function stored(profileId: string): MobileDevice[] {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(key(profileId)) as { value: string } | undefined;
  try { return row ? JSON.parse(row.value) as MobileDevice[] : []; } catch { return []; }
}
function save(profileId: string, devices: MobileDevice[]) {
  getDb().prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key(profileId), JSON.stringify(devices));
}

export function listMobileDevices(profileId: string): MobileDevice[] {
  // El celular vinculado antes de que hubiera varios sigue funcionando con su código de siempre.
  const legacy = hasExtensionToken(profileId, "mobile") ? [{ id: "", name: "Celular", createdAt: "", lastSeenAt: "" }] : [];
  return [...legacy, ...stored(profileId)];
}

export function addMobileDevice(profileId: string, name: string) {
  const id = makeId("cel");
  return getDb().transaction(() => {
    const token = createExtensionToken(profileId, "mobile", id);
    const now = new Date().toISOString();
    save(profileId, [...stored(profileId), { id, name: name.trim().slice(0, 40) || "Celular", createdAt: now, lastSeenAt: now }]);
    return token;
  })();
}

export function removeMobileDevice(profileId: string, id: string) {
  getDb().transaction(() => {
    revokeExtensionToken(profileId, "mobile", id);
    if (id) save(profileId, stored(profileId).filter((device) => device.id !== id));
  })();
}

export function touchMobileDevice(profileId: string, id: string) {
  const devices = stored(profileId);
  const device = devices.find((item) => item.id === id);
  // Con saber el día y la hora aproximada basta: no se escribe en cada consulta.
  if (!device || Date.now() - Date.parse(device.lastSeenAt) < 10 * 60_000) return;
  device.lastSeenAt = new Date().toISOString();
  save(profileId, devices);
}
