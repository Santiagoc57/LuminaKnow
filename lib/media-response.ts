import crypto from "node:crypto";
import fs from "node:fs";
import { NextResponse } from "next/server";
import { mediaPathFromUrl, mimeForMediaName } from "./media";

const MAX_PART = 8 * 1024 * 1024;

// Entrega un archivo de medios. Audio y video van por partes (Range): se puede adelantar sin cargarlos enteros.
export function mediaResponse(name: string, range: string | null) {
  const file = mediaPathFromUrl(`/api/media/${name}`);
  const mime = mimeForMediaName(name);
  if (!file || !mime || !fs.existsSync(file)) return NextResponse.json({ error: "Archivo no encontrado." }, { status: 404 });
  const headers = { "Content-Type": mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" };
  if (!/^(audio|video)\//.test(mime)) return new NextResponse(new Uint8Array(fs.readFileSync(/* turbopackIgnore: true */ file)), { headers });
  const size = fs.statSync(file).size;
  const match = /^bytes=(\d*)-(\d*)$/.exec((range || "").trim());
  const partial = Boolean(match && (match[1] || match[2]));
  let start = 0;
  let end = size - 1;
  if (match && partial) {
    if (match[1]) { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1; }
    else start = Math.max(0, size - Number(match[2]));
    if (start >= size || start > end) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    end = Math.min(end, start + MAX_PART - 1);
  }
  const chunk = Buffer.alloc(end - start + 1);
  const handle = fs.openSync(file, "r");
  try { fs.readSync(handle, chunk, 0, chunk.length, start); } finally { fs.closeSync(handle); }
  return new NextResponse(new Uint8Array(chunk), { status: partial ? 206 : 200, headers: { ...headers, "Accept-Ranges": "bytes", "Content-Length": String(chunk.length), ...(partial ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) } });
}

// El reproductor del celular no puede mandar su código de acceso, así que recibe un enlace firmado que vence.
const shared = globalThis as { __luminaMediaKey?: Buffer };
const LINK_MS = 6 * 60 * 60_000;
function sign(name: string, expires: number) {
  shared.__luminaMediaKey ??= crypto.randomBytes(32);
  return crypto.createHmac("sha256", shared.__luminaMediaKey).update(`${name}|${expires}`).digest("base64url");
}
export function signedMediaUrl(name: string) {
  const expires = Date.now() + LINK_MS;
  return `/api/mobile/media/${name}?e=${expires}&k=${sign(name, expires)}`;
}
export function validMediaLink(name: string, expires: string | null, key: string | null) {
  const until = Number(expires);
  if (!until || until < Date.now() || !key) return false;
  const expected = Buffer.from(sign(name, until));
  const actual = Buffer.from(key);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
