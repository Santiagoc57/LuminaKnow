import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("varios celulares, archivos, etiquetas y enlaces de medios", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "lumina-mobile-test-"));
  process.env.LUMINA_DATA_DIR = directory;
  global.__luminaDb = undefined;
  const { getDb } = await import("../lib/db");
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO profiles(id, name, pin_hash, avatar_color, created_at) VALUES('p', 'Prueba', 'x', '#000', ?)").run(now);
  const { createExtensionToken, profileForExtensionToken } = await import("../lib/extension-auth");
  const { createPairCode, redeemPairCode } = await import("../lib/mobile-pair");
  const { listMobileDevices, removeMobileDevice } = await import("../lib/mobile-devices");

  const legacy = createExtensionToken("p", "mobile");
  const first = redeemPairCode(createPairCode("p").code, "Pixel");
  const second = redeemPairCode(createPairCode("p").code, "Galaxy");
  for (const token of [legacy, first, second]) assert.equal(profileForExtensionToken(token)?.id, "p", "vincular otro no desconecta a los demás");
  const devices = listMobileDevices("p");
  assert.deepEqual(devices.map((device) => device.name), ["Celular", "Pixel", "Galaxy"]);
  removeMobileDevice("p", devices[1].id);
  assert.equal(profileForExtensionToken(first), null);
  assert.ok(profileForExtensionToken(second) && profileForExtensionToken(legacy));
  assert.equal(profileForExtensionToken(second.replace(devices[2].id, devices[1].id)), null, "el código de un celular no sirve para otro");
  removeMobileDevice("p", "");
  assert.equal(profileForExtensionToken(legacy), null);
  assert.ok(profileForExtensionToken(second));

  const { POST: upload } = await import("../app/api/mobile/file/route");
  const send = (body: Buffer, name: string, type: string, token = second) => upload(new Request("http://localhost/api/mobile/file", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": type, "X-Lumina-Name": encodeURIComponent(name) }, body: new Uint8Array(body) }));
  const wav = Buffer.alloc(44 + 16_000); wav.write("RIFF", 0); wav.writeUInt32LE(36 + 16_000, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(16_000, 40);
  const saved = await send(wav, "Reunión café.wav", "audio/wav");
  assert.equal(saved.status, 201);
  const clip = await saved.json() as { id: string; title: string };
  assert.equal(clip.title, "Reunión café");
  assert.equal(((await (await send(wav, "otra.wav", "audio/wav")).json()) as { duplicate: boolean }).duplicate, true);
  assert.equal((await send(Buffer.from("<html>no soy un audio</html>"), "falso.mp3", "audio/mpeg")).ok, false);
  assert.equal((await send(wav, "x.wav", "audio/wav", first)).status, 401);

  const { POST: play } = await import("../app/api/mobile/play/route");
  const { GET: media } = await import("../app/api/mobile/media/[name]/route");
  const link = await (await play(new Request("http://localhost/api/mobile/play", { method: "POST", headers: { Authorization: `Bearer ${second}` }, body: JSON.stringify({ id: clip.id }) }))).json() as { url: string; kind: string };
  assert.equal(link.kind, "audio");
  const open = (url: string, range = "") => media(new Request(`http://localhost${url}`, { headers: range ? { Range: range } : {} }), { params: Promise.resolve({ name: url.split("/").pop()!.split("?")[0] }) });
  const part = await open(link.url, "bytes=0-99");
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-99/${wav.length}`);
  assert.equal((await open(link.url, "bytes=-10")).headers.get("content-length"), "10");
  assert.equal((await open(link.url, "bytes=999999-")).status, 416);
  assert.equal((await open(link.url.replace(/k=.*/, "k=falso"))).status, 403);

  const { addManualTags } = await import("../lib/manual-tags");
  addManualTags(clip.id, ["Ideas sueltas", "ideas suelta"]);
  assert.equal((db.prepare("SELECT COUNT(*) AS total FROM video_tags WHERE video_id = ? AND origin = 'manual'").get(clip.id) as { total: number }).total, 1);

  const { mobileLibrary } = await import("../lib/mobile-library");
  const library = mobileLibrary();
  assert.equal(library.items[0].url, "");
  assert.equal(library.items[0].media, "audio");
  assert.ok(library.tags.includes("Ideas sueltas"));

  const { deleteMediaForVideo } = await import("../lib/media");
  deleteMediaForVideo(clip.id);
  assert.deepEqual((await fs.readdir(path.join(directory, "media"))).filter((name) => name.endsWith(".wav")), []);
  db.close(); global.__luminaDb = undefined;
  await fs.rm(directory, { recursive: true, force: true });
});

test("los nombres automáticos de archivo dejan paso al titular de la IA", async () => {
  const { isAutomaticFileName } = await import("../lib/headline");
  assert.ok(isAutomaticFileName("AUD 20261221 WA0003"));
  assert.ok(isAutomaticFileName("WhatsApp Audio 2026 12 21 at 10.15.22"));
  assert.ok(!isAutomaticFileName("Entrevista Marta"));
});
